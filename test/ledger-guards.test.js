import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { hasInterruptHook, runInterruptHook, setInterruptHook } from "../src/interrupt.js";
import { resetFetch, setFetch } from "../src/net.js";
import { main } from "../src/cli.js";
import { setSink } from "../src/output.js";

const OSS = "https://picwishsz.oss-cn-shenzhen.aliyuncs.com";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 5, 5]);
const TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";

function bytes(b) {
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

/** 把「清单目录」占成普通文件，逼 saveManifest 失败。返回恢复函数。 */
function breakManifests() {
  const dir = path.join(process.env.PWISH_CONFIG_DIR, "manifests");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.writeFileSync(dir, "占位");
  return () => fs.rmSync(dir, { force: true });
}

function useEnv(t, { base = "http://127.0.0.1:1/api" } = {}) {
  const saved = { token: process.env.PWISH_TOKEN, base: process.env.PWISH_API_BASE };
  process.env.PWISH_TOKEN = TOKEN;
  process.env.PWISH_API_BASE = base;
  t.after(() => {
    if (saved.token === undefined) delete process.env.PWISH_TOKEN;
    else process.env.PWISH_TOKEN = saved.token;
    if (saved.base === undefined) delete process.env.PWISH_API_BASE;
    else process.env.PWISH_API_BASE = saved.base;
  });
}

test("gen 批量：有失败 + 记账失败同时发生，提示仍要打出来（退 1）", async (t) => {
  // 上一轮只把提示移到 partial 判断之前，还落在 return 1 之后——
  // 既有失败又有记账失败时用户仍然看不到「重跑会重复扣额度」。
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pw-genledger-"));
  const photos = path.join(root, "in");
  fs.mkdirSync(photos);
  fs.writeFileSync(path.join(photos, "a.png"), PNG);
  fs.writeFileSync(path.join(photos, "b.png"), PNG);
  const restore = breakManifests();
  t.after(() => {
    resetFetch();
    restore();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const ok = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });
  let creates = 0;
  setFetch(async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    const p = new URL(u).pathname;
    if (u.includes("vips/all-free-counts")) return ok({ status: 200, data: { vip: "0", llm_chat_num_gm30: "9" } });
    if (p.endsWith("/image/conversations")) return ok({ status: 200, data: { conversation_id: "c1" } });
    if (u.includes("authorizations/oss")) {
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
    if (u.startsWith(OSS) && method === "PUT") return ok({ data: { resource_id: "rid" } });
    if (u.startsWith(OSS) && method === "GET") return { ok: true, status: 200, arrayBuffer: async () => bytes(PNG) };
    if (p.endsWith("/tasks/login/image-messages") && method === "POST") {
      creates += 1;
      // 第 2 张建单失败，制造「有失败 + 记账失败」
      if (creates === 2) {
        return { ok: false, status: 500, text: async () => JSON.stringify({ status: 15028, message: "server error" }) };
      }
      return ok({ status: 200, data: { task_id: "t-1" } });
    }
    if (p.endsWith("/tasks/login/image-messages/batch")) {
      const item = { task_id: "t-1", state: 1, progress: 100, answer: [{ file: `${OSS}/a.png` }] };
      return ok({ status: 200, data: { items: { "t-1": item } } });
    }
    return ok({ status: 200, data: {} });
  });

  let out = "";
  setSink((c) => {
    out += c;
  });
  useEnv(t);
  let code;
  try {
    code = (await main(["batch", "gen", photos, "--prompt", "白底商品图", "-o", path.join(root, "out")])) ?? 0;
  } finally {
    setSink(null);
  }

  assert.equal(code, 1, `有失败应为 1，实际 ${code}`);
  assert.match(out, /处理清单没写进去/, `有失败时也要能看见记账丢失：${out}`);
});

test("worker 抛错时中断钩子要被摘掉（单槽钩子不能残留）", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pw-hookthrow-"));
  const photos = path.join(root, "in");
  fs.mkdirSync(photos);
  fs.writeFileSync(path.join(photos, "a.png"), PNG);
  t.after(() => {
    resetFetch();
    setInterruptHook(null);
    fs.rmSync(root, { recursive: true, force: true });
  });

  const ok = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });
  setFetch(async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    const p = new URL(u).pathname;
    if (u.includes("vips/all-free-counts")) return ok({ status: 200, data: { vip: "0", cutout_num: "50" } });
    if (u.includes("authorizations/oss")) {
      return ok({
        status: 200,
        data: {
          bucket: "picwishsz",
          endpoint: "oss-cn-shenzhen.aliyuncs.com",
          objects: { "a.png": "pub/a.png" },
          credential: { access_key_id: "i", access_key_secret: "s", security_token: "t" },
        },
      });
    }
    if (u.startsWith(OSS) && method === "PUT") return ok({ data: { resource_id: "rid" } });
    if (u.startsWith(OSS) && method === "GET") return { ok: true, status: 200, arrayBuffer: async () => bytes(PNG) };
    if (p.endsWith("/tasks/login/segmentation") && method === "POST") return ok({ status: 200, data: { task_id: "t-1" } });
    if (p.includes("/tasks/login/segmentation/")) {
      return ok({ status: 200, data: { state: 1, progress: 100, answer: [{ file: `${OSS}/a.png` }] } });
    }
    return ok({ status: 200, data: {} });
  });

  useEnv(t);
  // 输出层抛错会从 worker 冒出去：钩子是单槽的，异常路径上不摘就会残留，
  // 同进程的下一次执行会拿上一条命令的清单去刷盘。
  setSink(() => {
    throw new Error("sink boom");
  });
  await assert.rejects(() => main(["batch", "cutout", photos, "-o", path.join(root, "out")]), /sink boom/);
  setSink(null);

  assert.equal(hasInterruptHook(), false, "异常路径不能留下钩子");
  runInterruptHook(); // 没有钩子时调用必须安全（不能被上一条命令的回调影响）
});

test("收尾落盘时报错（persist 内部 log 抛）也要摘钩子", async (t) => {
  // 上一轮的 catch 只包住 Promise.all，收尾的 persist(true) 在 try 之外：
  // 它内部 catch 里的 log 一旦抛（sink 异常），清理就被跳过。现在收尾也进 try、清理走 finally。
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pw-finalthrow-"));
  const photos = path.join(root, "in");
  fs.mkdirSync(photos);
  fs.writeFileSync(path.join(photos, "a.png"), PNG);
  const restore = breakManifests(); // 让 persist 内部走 catch → log(...) → 抛
  t.after(() => {
    resetFetch();
    restore();
    setInterruptHook(null);
    fs.rmSync(root, { recursive: true, force: true });
  });

  const ok = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });
  setFetch(async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    const p = new URL(u).pathname;
    if (u.includes("vips/all-free-counts")) return ok({ status: 200, data: { vip: "0", cutout_num: "50" } });
    if (u.includes("authorizations/oss")) {
      return ok({
        status: 200,
        data: {
          bucket: "picwishsz",
          endpoint: "oss-cn-shenzhen.aliyuncs.com",
          objects: { "a.png": "pub/a.png" },
          credential: { access_key_id: "i", access_key_secret: "s", security_token: "t" },
        },
      });
    }
    if (u.startsWith(OSS) && method === "PUT") return ok({ data: { resource_id: "rid" } });
    if (u.startsWith(OSS) && method === "GET") return { ok: true, status: 200, arrayBuffer: async () => bytes(PNG) };
    if (p.endsWith("/tasks/login/segmentation") && method === "POST") return ok({ status: 200, data: { task_id: "t-1" } });
    if (p.includes("/tasks/login/segmentation/")) {
      return ok({ status: 200, data: { state: 1, progress: 100, answer: [{ file: `${OSS}/a.png` }] } });
    }
    return ok({ status: 200, data: {} });
  });

  useEnv(t);
  // 数一下 say/log 被调用几次：让「清单写入失败」那句警告抛错
  let calls = 0;
  setSink(() => {
    calls += 1;
    if (calls > 1) throw new Error("sink boom at persist");
  });
  await assert.rejects(() => main(["batch", "cutout", photos, "-o", path.join(root, "out")]));
  setSink(null);

  assert.equal(hasInterruptHook(), false, "收尾落盘抛错也要摘钩子");
});
