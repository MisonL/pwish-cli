import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { main } from "../src/cli.js";
import { UserError } from "../src/config.js";
import { setSink } from "../src/output.js";
import { resetFetch, setFetch } from "../src/net.js";
import { runInterruptHook, setInterruptHook } from "../src/interrupt.js";

/**
 * 「部分成功」在批量工具路径上的退出码。
 *
 * batch <工具> 里某项出图成功、但只落盘了一部分（多候选图里有一张下载失败），
 * 以前 okFlag 只看「有没有落盘」，会把这项算成整条成功、退出码 0——
 * 脚本会以为文件拿全了。这里钉住：partial 单列、不算 ok、退出码 7。
 */

const OSS = "https://picwishsz.oss-cn-shenzhen.aliyuncs.com";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

function bytes(b) {
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

test("batch <工具> 某项只落盘部分图：记 partial 且退出码 7", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-bgpart-"));
  const photos = path.join(dir, "photos");
  const outDir = path.join(dir, "out");
  fs.mkdirSync(photos);
  fs.writeFileSync(path.join(photos, "a.png"), PNG);
  t.after(() => {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  let uploadSeq = 0;
  setFetch(async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    const p = new URL(u).pathname;
    const json = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });
    if (u.includes("vips/all-free-counts")) return json({ status: 200, data: { vip: "0", cutout_num: "50" } });
    if (u.includes("authorizations/oss")) {
      const body = JSON.parse(init.body);
      const objects = {};
      for (const n of body.filenames || []) objects[n] = `pub/${++uploadSeq}-${n}`;
      return json({
        status: 200,
        data: {
          bucket: "picwishsz",
          endpoint: "oss-cn-shenzhen.aliyuncs.com",
          objects,
          credential: { access_key_id: "id", access_key_secret: "sec", security_token: "tok" },
        },
      });
    }
    if (u.startsWith(OSS) && method === "PUT") return json({ data: { resource_id: "rid-1" } });
    if (u.startsWith(OSS) && method === "GET") {
      if (u.includes("bad")) return { ok: false, status: 404, text: async () => "not found" };
      return { ok: true, status: 200, arrayBuffer: async () => bytes(PNG) };
    }
    if (p.endsWith("/tasks/login/segmentation") && method === "POST") return json({ status: 200, data: { task_id: "cut-1" } });
    if (p.includes("/tasks/login/segmentation/")) {
      return json({ status: 200, data: { state: 1, progress: 100, answer: [{ file: `${OSS}/cut.png` }] } });
    }
    if (p.endsWith("/tasks/login/background") && method === "POST") return json({ status: 200, data: { task_id: "bg-1" } });
    if (p.includes("/tasks/login/background/")) {
      return json({
        status: 200,
        data: { state: 1, progress: 100, answer: [{ file: `${OSS}/good.png` }, { file: `${OSS}/bad.png` }] },
      });
    }
    throw new Error(`假服务未模拟：${method} ${u}`);
  });

  let out = "";
  setSink((c) => {
    out += c;
  });
  const saved = { token: process.env.PWISH_TOKEN, base: process.env.PWISH_API_BASE };
  process.env.PWISH_TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";
  process.env.PWISH_API_BASE = "http://127.0.0.1:1/api";
  let code;
  try {
    code = (await main(["batch", "bg", photos, "--prompt", "纯白背景", "-o", outDir, "--json"])) ?? 0;
  } catch (err) {
    if (err instanceof UserError) code = err.code === "NO_TOKEN" ? 3 : 2;
    else code = 1;
  } finally {
    setSink(null);
    if (saved.token === undefined) delete process.env.PWISH_TOKEN;
    else process.env.PWISH_TOKEN = saved.token;
    if (saved.base === undefined) delete process.env.PWISH_API_BASE;
    else process.env.PWISH_API_BASE = saved.base;
  }

  const payload = JSON.parse(out);
  assert.equal(code, 7, `部分落盘应为 7，实际 ${code}`);
  assert.equal(payload.partial, 1, "应记一项部分成功");
  assert.equal(payload.ok, 0, "只落盘一部分不能算整条成功");
});

test("处理清单写不进去时退出码 7：下次 --skip-existing 会重复提交", async (t) => {
  // 磁盘满 / 只读 / 目录被占，清单就落不了盘。本次结果没问题，但重跑会二次扣额度，
  // 所以退出码必须是 7，不能是干净的 0。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-ledgerlost-"));
  const photos = path.join(dir, "photos");
  const outDir = path.join(dir, "out");
  fs.mkdirSync(photos);
  fs.writeFileSync(path.join(photos, "a.png"), PNG);
  // 把「清单目录」占成一个普通文件：mkdirSync 会失败 → saveManifest 抛错
  const cfgRoot = process.env.PWISH_CONFIG_DIR;
  assert.ok(cfgRoot, "测试必须在 setup.js 的隔离配置目录里跑");
  const manifests = path.join(cfgRoot, "manifests");
  fs.rmSync(manifests, { recursive: true, force: true });
  fs.writeFileSync(manifests, "占位：让 mkdir 失败");
  t.after(() => {
    resetFetch();
    fs.rmSync(manifests, { force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  setFetch(async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    const p = new URL(u).pathname;
    const json = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });
    if (u.includes("vips/all-free-counts")) return json({ status: 200, data: { vip: "0", cutout_num: "50" } });
    if (u.includes("authorizations/oss")) {
      return json({
        status: 200,
        data: {
          bucket: "picwishsz",
          endpoint: "oss-cn-shenzhen.aliyuncs.com",
          objects: { "a.png": "pub/a.png" },
          credential: { access_key_id: "id", access_key_secret: "sec", security_token: "tok" },
        },
      });
    }
    if (u.startsWith(OSS) && method === "PUT") return json({ data: { resource_id: "rid-1" } });
    if (u.startsWith(OSS) && method === "GET") return { ok: true, status: 200, arrayBuffer: async () => bytes(PNG) };
    if (p.endsWith("/tasks/login/segmentation") && method === "POST") return json({ status: 200, data: { task_id: "cut-9" } });
    if (p.includes("/tasks/login/segmentation/")) {
      return json({ status: 200, data: { state: 1, progress: 100, answer: [{ file: `${OSS}/cut9.png` }] } });
    }
    throw new Error(`假服务未模拟：${method} ${u}`);
  });

  let out = "";
  const saved = { token: process.env.PWISH_TOKEN, base: process.env.PWISH_API_BASE };
  process.env.PWISH_TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";
  process.env.PWISH_API_BASE = "http://127.0.0.1:1/api";
  t.after(() => {
    if (saved.token === undefined) delete process.env.PWISH_TOKEN;
    else process.env.PWISH_TOKEN = saved.token;
    if (saved.base === undefined) delete process.env.PWISH_API_BASE;
    else process.env.PWISH_API_BASE = saved.base;
  });

  let code;
  setSink((c) => {
    out += c;
  });
  try {
    code = (await main(["batch", "cutout", photos, "-o", outDir, "--json"])) ?? 0;
  } finally {
    setSink(null);
  }

  const payload = JSON.parse(out);
  assert.equal(payload.ok, 1, "图片本身应该处理成功");
  assert.equal(payload.ledgerWriteFailed, true, "JSON 里要标出记账失败");
  assert.equal(code, 7, `记账失败必须退 7，不能是 0（实际 ${code}）`);

  // 文本模式：这句提示必须在退出判断之前打，否则「有失败/部分成功」时永远看不见
  const outDir2 = path.join(dir, "out2");
  out = "";
  let textCode;
  setSink((c) => {
    out += c;
  });
  try {
    textCode = (await main(["batch", "cutout", photos, "-o", outDir2])) ?? 0;
  } finally {
    setSink(null);
  }
  assert.equal(textCode, 7, `文本模式记账失败也要退 7，实际 ${textCode}`);
  assert.match(out, /处理清单没写进去/, `要让用户知道重跑会重复扣额度：${out}`);
});

test("--dry-run 早退时不留中断钩子（同进程多次调用不会刷上一条的清单）", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-dryhook-"));
  const photos = path.join(dir, "photos");
  fs.mkdirSync(photos);
  fs.writeFileSync(path.join(photos, "a.png"), PNG);
  t.after(() => {
    resetFetch();
    setInterruptHook(null);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  setFetch(async (url) => {
    const u = String(url);
    if (u.includes("vips/all-free-counts")) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ status: 200, data: { vip: "0", cutout_num: "50" } }) };
    }
    throw new Error(`dry-run 不该打创建接口：${u}`);
  });

  const { main } = await import("../src/cli.js");
  setSink({ out: () => {}, err: () => {} });
  const saved = { token: process.env.PWISH_TOKEN, base: process.env.PWISH_API_BASE };
  process.env.PWISH_TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";
  process.env.PWISH_API_BASE = "http://127.0.0.1:1/api";

  // 先装一个「自己的」钩子：main 若在早退前注册了自己的钩子并留下，就会把它顶掉
  let mine = 0;
  setInterruptHook(() => {
    mine += 1;
  });
  try {
    await main(["batch", "cutout", photos, "--dry-run", "-o", path.join(dir, "out")]);
  } finally {
    setSink(null);
    if (saved.token === undefined) delete process.env.PWISH_TOKEN;
    else process.env.PWISH_TOKEN = saved.token;
    if (saved.base === undefined) delete process.env.PWISH_API_BASE;
    else process.env.PWISH_API_BASE = saved.base;
  }
  runInterruptHook();
  assert.equal(mine, 1, "早退路径不能留下 main 自己的钩子");
});

test("batch 里额度耗尽：退出码 5（和单图一致），不是笼统的 1", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-bquota-"));
  const photos = path.join(dir, "photos");
  const outDir = path.join(dir, "out");
  fs.mkdirSync(photos);
  fs.writeFileSync(path.join(photos, "a.png"), PNG);
  fs.writeFileSync(path.join(photos, "b.png"), PNG);
  t.after(() => {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  setFetch(async (url, init = {}) => {
    const u = String(url);
    const json = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });
    if (u.includes("vips/all-free-counts")) return json({ status: 200, data: { vip: "0", cutout_num: "50" } });
    if (u.includes("authorizations/oss")) {
      const body = JSON.parse(init.body);
      return json({
        status: 200,
        data: {
          bucket: "picwishsz",
          endpoint: "oss-cn-shenzhen.aliyuncs.com",
          objects: Object.fromEntries((body.filenames || []).map((n) => [n, `pub/${n}`])),
          credential: { access_key_id: "id", access_key_secret: "sec", security_token: "tok" },
        },
      });
    }
    if (u.startsWith(OSS)) return json({ data: { resource_id: "rid" } });
    // 建任务就回「算粒不足」：批量应当熔断，并把退出码给成 5
    return json({ status: 15546, message: "insufficient VIP balance" });
  });

  let out = "";
  setSink((c) => {
    out += c;
  });
  const saved = { token: process.env.PWISH_TOKEN, base: process.env.PWISH_API_BASE };
  process.env.PWISH_TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";
  process.env.PWISH_API_BASE = "http://127.0.0.1:1/api";
  let code;
  try {
    code = (await main(["batch", "cutout", photos, "-o", outDir, "--json"])) ?? 0;
  } finally {
    setSink(null);
    if (saved.token === undefined) delete process.env.PWISH_TOKEN;
    else process.env.PWISH_TOKEN = saved.token;
    if (saved.base === undefined) delete process.env.PWISH_API_BASE;
    else process.env.PWISH_API_BASE = saved.base;
  }
  assert.equal(code, 5, `额度耗尽应退 5，实际 ${code}\n${out}`);
  const payload = JSON.parse(out.slice(out.indexOf("{")));
  // 第一个撞到额度就熔断：另一个进 skipped（不是 failed），这正是「别把剩下的都撞一遍」
  assert.equal(payload.failed, 1, "第一件失败");
  assert.equal(payload.skipped, 1, "熔断后剩下的记为 skipped");
});
