import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runInterruptHook } from "../src/interrupt.js";
import { loadManifest } from "../src/manifest.js";

test("gen 批量中断时已出图的输入要记账（否则重跑重复扣额度）", async (t) => {
  // 起因：cmdBatch 早在 0.34.24 就有了「增量落盘 + 中断钩子」，gen 批量（多图）没有——
  // 中断后已下载的图不在清单里，重跑 --skip-existing 会重新建任务、二次扣额度。
  // 区分点同 batch 用例：第 2 张落在 2 秒节流窗口内（只在内存），第 3 张永远卡住。
  const { setFetch, resetFetch } = await import("../src/net.js");
  const { setSink } = await import("../src/output.js");
  const { main } = await import("../src/cli.js");

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pw-intgen-"));
  const photos = path.join(root, "in");
  const outDir = path.join(root, "out");
  fs.mkdirSync(photos);
  fs.mkdirSync(outDir);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7]);
  for (const n of ["a.png", "b.png", "c.png"]) fs.writeFileSync(path.join(photos, n), png);

  const OSS = "https://picwishsz.oss-cn-shenzhen.aliyuncs.com";
  const ok = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });
  let tasks = 0;
  let release;
  const gate = new Promise((r) => (release = r));
  setFetch(async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    const p = new URL(u).pathname;
    if (u.includes("vips/all-free-counts")) return ok({ status: 200, data: { vip: "0", llm_chat_num_gm30: "9" } });
    if (p.endsWith("/image/conversations") && method === "POST") return ok({ status: 200, data: { conversation_id: "conv-1" } });
    if (u.includes("authorizations/oss")) {
      // gen 带 -i 参考图时先走 OSS 上传，假服务要给齐 bucket/endpoint/objects/credential
      const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
      const objects = {};
      for (const n of body.filenames || []) objects[n] = `pub/${n}`;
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
    if (u.startsWith(OSS) && method === "PUT") return ok({ data: { resource_id: "rid-1" } });
    if (p.endsWith("/tasks/login/image-messages") && method === "POST") {
      tasks += 1;
      if (tasks === 3) await gate; // 第三张卡住，模拟服务端排队
      return ok({ status: 200, data: { task_id: `t-${tasks}` } });
    }
    if (p.endsWith("/tasks/login/image-messages/batch")) {
      const ids = (new URL(u).searchParams.get("task_ids") || "").split(",").filter(Boolean);
      const items = {};
      for (const id of ids) {
        items[id] = { task_id: id, state: 1, progress: 100, answer: [{ file: `${OSS}/${id}.png` }] };
      }
      return ok({ status: 200, data: { items } });
    }
    if (u.startsWith(OSS) && method === "GET") {
      return { ok: true, status: 200, arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) };
    }
    return ok({ status: 200, data: {} });
  });
  setSink({ out: () => {}, err: () => {} });
  const saved = { ...process.env };
  process.env.PWISH_TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";
  process.env.PWISH_CONFIG_DIR = path.join(root, "cfg");
  process.env.PWISH_NO_AUTO_UPGRADE = "1";
  t.after(() => {
    resetFetch();
    setSink(null);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fs.rmSync(root, { recursive: true, force: true });
  });

  const running = main(["batch", "gen", photos, "--prompt", "白底商品图", "-o", outDir, "--concurrency", "1"]);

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
