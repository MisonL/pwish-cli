import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setInterruptHook, runInterruptHook } from "../src/interrupt.js";
import { loadManifest, manifestsDir, saveManifest, manifestPath } from "../src/manifest.js";

const BIN = fileURLToPath(new URL("../bin/pwish.js", import.meta.url));
const TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";

test("中断钩子：注册后能落盘，没注册也不炸", () => {
  let called = 0;
  runInterruptHook(); // 没有钩子：什么都不做
  setInterruptHook(() => (called += 1));
  runInterruptHook();
  assert.equal(called, 1);
  setInterruptHook(() => {
    throw new Error("落盘失败");
  });
  runInterruptHook(); // 抛错也必须被吞掉，不能挡住退出
  setInterruptHook(null);
});

test("批量中断时已成功的输入要记账（否则重跑重复扣额度）", async (t) => {
  // 关键区分点：第 1 张立即落盘，第 2 张落在 2 秒节流窗口内（只在内存里），
  // 第 3 张永远卡住。此时必须由中断钩子把第 2 张刷进清单——否则中断后重跑会重复提交、重复扣额度。
  const { setFetch, resetFetch } = await import("../src/net.js");
  const { setSink } = await import("../src/output.js");
  const { main } = await import("../src/cli.js");

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pw-int-"));
  const photos = path.join(root, "in");
  const outDir = path.join(root, "out");
  fs.mkdirSync(photos);
  fs.mkdirSync(outDir);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);
  for (const n of ["a.png", "b.png", "c.png"]) fs.writeFileSync(path.join(photos, n), png);

  const OSS = "https://picwishsz.oss-cn-shenzhen.aliyuncs.com";
  const ok = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });
  let seq = 0;
  let tasks = 0;
  let release;
  const gate = new Promise((r) => (release = r));
  setFetch(async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    const parsed = new URL(u);
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    if (u.includes("vips/all-free-counts")) return ok({ status: 200, data: { vip: "0", segmentation_login_num: "100" } });
    if (u.includes("authorizations/oss")) {
      const objects = {};
      for (const n of body.filenames || []) objects[n] = `pub/${++seq}-${n}`;
      return ok({
        status: 200,
        data: {
          bucket: "picwishsz",
          endpoint: "oss-cn-shenzhen.aliyuncs.com",
          objects,
          credential: { access_key_id: "i", access_key_secret: "s", security_token: "t" },
        },
      });
    }
    if (u.startsWith(`${OSS}/`)) {
      if (method === "PUT") return ok({ data: { resource_id: `rid-${seq}`, width: 800, height: 600 } });
      return { ok: true, status: 200, arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) };
    }
    if (parsed.pathname.endsWith("/tasks/login/segmentation") && method === "POST") {
      tasks += 1;
      if (tasks === 3) await gate; // 第三张卡住，模拟服务端排队
      return ok({ status: 200, data: { task_id: `t-${tasks}` } });
    }
    if (parsed.pathname.includes("/tasks/login/segmentation/")) {
      const id = parsed.pathname.split("/").pop();
      return ok({ status: 200, data: { task_id: id, state: 1, progress: 100, image: `${OSS}/out.png` } });
    }
    return ok({ status: 200, data: {} });
  });
  setSink({ out: () => {}, err: () => {} });
  const saved = { ...process.env };
  process.env.PWISH_TOKEN = TOKEN;
  process.env.PWISH_CONFIG_DIR = path.join(root, "cfg");
  process.env.PWISH_NO_AUTO_UPGRADE = "1";
  t.after(() => {
    resetFetch();
    setSink(null);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fs.rmSync(root, { recursive: true, force: true });
  });

  const running = main(["batch", "cutout", photos, "-o", outDir, "--concurrency", "1"]);

  const pick = () => fs.readdirSync(outDir).filter((n) => n.endsWith(".png"));
  const deadline = Date.now() + 20000;
  while (pick().length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  assert.ok(pick().length >= 2, `前两张应当已经落盘，实际 ${pick().length}`);
  assert.equal(tasks, 3, "第三张应当还在等，这样批量没结束");

  // 模拟信号处理：此刻落盘必须包含第 2 张（它在节流窗口内，只有内存里有记录）
  runInterruptHook();
  const keys = Object.keys(loadManifest(outDir).done || {});
  assert.ok(keys.length >= 2, `中断那一刻两张都要记账，实际只有 ${keys.length} 条：${keys.join("，")}`);

  release();
  await running;
});

test("清单写入合并已有记录：两个进程各写一半不会互相吞掉", () => {
  fs.rmSync(manifestsDir(), { recursive: true, force: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-merge-"));
  const out = path.join(dir, "out");
  saveManifest(out, { version: 1, done: { "k1": { at: "1" } } });
  saveManifest(out, { version: 1, done: { "k2": { at: "2" } } });
  const data = loadManifest(out);
  assert.deepEqual(Object.keys(data.done).sort(), ["k1", "k2"], "后写的不能覆盖先写的");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(manifestsDir(), { recursive: true, force: true });
});
