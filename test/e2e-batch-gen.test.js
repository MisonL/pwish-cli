import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { main } from "../src/cli.js";
import { UserError } from "../src/config.js";
import { setSink } from "../src/output.js";
import { resetFetch, setFetch } from "../src/net.js";

/**
 * `batch gen` 的端到端测试：目录里每张图各生成一张，提示词来自 --prompt 或 --prompt-file。
 * 全走本地假服务，零网络；重点验证「提示词与图片的对应关系」和条数校验。
 */

const TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";
const OSS = "https://picwishsz.oss-cn-shenzhen.aliyuncs.com";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);

function bytes(buf) {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

function json(obj) {
  return { ok: true, status: 200, text: async () => JSON.stringify(obj) };
}

function fakeService({ failFor = () => false } = {}) {
  const calls = [];
  let seq = 0;
  let taskSeq = 0;
  const impl = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    const parsed = new URL(u);
    const body = typeof init.body === "string" ? safeJson(init.body) : null;
    calls.push({ path: parsed.pathname, method, body, query: Object.fromEntries(parsed.searchParams) });

    if (u.includes("vips/all-free-counts")) return json({ status: 200, data: { vip: "0" } });
    if (parsed.pathname.endsWith("/image/conversations")) return json({ status: 200, data: { conversation_id: "conv-1" } });
    if (u.includes("authorizations/oss")) {
      const objects = {};
      for (const n of body.filenames || []) objects[n] = `pub/${++seq}-${n}`;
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
    if (u.startsWith(`${OSS}/`)) {
      if (method === "PUT") return json({ data: { resource_id: `rid-${seq}`, width: 800, height: 600 } });
      return { ok: true, status: 200, arrayBuffer: async () => bytes(PNG) };
    }
    if (parsed.pathname.endsWith("/tasks/login/image-messages") && method === "POST") {
      taskSeq += 1;
      return json({ status: 200, data: { task_id: `task-${taskSeq}`, message_id: `msg-${taskSeq}` } });
    }
    if (parsed.pathname.endsWith("/tasks/login/image-messages/batch")) {
      const ids = (parsed.searchParams.get("task_ids") || "").split(",").filter(Boolean);
      const items = {};
      for (const id of ids) {
        items[id] = failFor(id)
          ? { task_id: id, state: -1, progress: 100, error: "生成失败" }
          : { task_id: id, state: 1, progress: 100, answer: [{ file: `${OSS}/${id}.png` }] };
      }
      return json({ status: 200, data: { items } });
    }
    throw new Error(`假服务未模拟：${method} ${u}`);
  };
  return { impl, calls };
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function workspace(t, files = ["b.png", "a.png", "c.png"]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-bgen-"));
  const photos = path.join(dir, "photos");
  const outDir = path.join(dir, "out");
  fs.mkdirSync(photos);
  for (const name of files) fs.writeFileSync(path.join(photos, name), PNG);
  t.after(() => {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, photos, outDir };
}

async function runCLI(argv) {
  let out = "";
  setSink((chunk) => {
    out += chunk;
  });
  try {
    const code = await main(argv);
    return { code: code ?? 0, out };
  } catch (err) {
    out += `${err.message}\n`;
    if (err instanceof UserError) return { code: err.code === "NO_TOKEN" ? 3 : 2, out };
    return { code: 1, out };
  } finally {
    setSink(null);
  }
}

function withEnv(fn) {
  const saved = { token: process.env.PWISH_TOKEN, base: process.env.PWISH_API_BASE };
  process.env.PWISH_TOKEN = TOKEN;
  process.env.PWISH_API_BASE = "http://127.0.0.1:1/api";
  return Promise.resolve(fn()).finally(() => {
    if (saved.token === undefined) delete process.env.PWISH_TOKEN;
    else process.env.PWISH_TOKEN = saved.token;
    if (saved.base === undefined) delete process.env.PWISH_API_BASE;
    else process.env.PWISH_API_BASE = saved.base;
  });
}

test("batch gen --prompt-file：每行对应一张图，顺序按文件名排序", async (t) => {
  const { photos, outDir, dir } = workspace(t);
  const promptFile = path.join(dir, "prompts.txt");
  fs.writeFileSync(promptFile, "第一张的描述\n第二张的描述\n第三张的描述\n");
  const api = fakeService();
  setFetch(api.impl);

  const res = await withEnv(() =>
    runCLI(["batch", "gen", photos, "--prompt-file", promptFile, "-o", outDir, "--json"]),
  );
  assert.equal(res.code, 0, res.out);

  const creates = api.calls.filter((c) => c.method === "POST" && c.path.endsWith("/tasks/login/image-messages"));
  assert.equal(creates.length, 3, "3 张图应各建一个任务");

  // 文件名排序是 a.png → b.png → c.png，所以提示词按此顺序对应
  assert.deepEqual(
    creates.map((c) => c.body.prompt),
    ["第一张的描述", "第二张的描述", "第三张的描述"],
  );
  assert.equal(creates[0].body.conversation_id, "conv-1", "整批共用一个会话");

  const payload = JSON.parse(res.out);
  assert.equal(payload.total, 3);
  assert.equal(payload.ok, 3);
  assert.equal(fs.readdirSync(outDir).length, 3);
});

test("batch gen --prompt-file 只有 1 行时复用到所有图", async (t) => {
  const { photos, outDir, dir } = workspace(t);
  const promptFile = path.join(dir, "one.txt");
  fs.writeFileSync(promptFile, "统一的白底商品图\n");
  const api = fakeService();
  setFetch(api.impl);

  const res = await withEnv(() => runCLI(["batch", "gen", photos, "--prompt-file", promptFile, "-o", outDir]));
  assert.equal(res.code, 0, res.out);

  const prompts = api.calls
    .filter((c) => c.method === "POST" && c.path.endsWith("/tasks/login/image-messages"))
    .map((c) => c.body.prompt);
  assert.deepEqual(prompts, ["统一的白底商品图", "统一的白底商品图", "统一的白底商品图"]);
});

test("batch gen 提示词条数与图片数不一致：退出码 2 且零请求", async (t) => {
  const { photos, outDir, dir } = workspace(t);
  const promptFile = path.join(dir, "two.txt");
  fs.writeFileSync(promptFile, "只有一条\n第二条\n");
  const api = fakeService();
  setFetch(api.impl);

  const res = await withEnv(() => runCLI(["batch", "gen", photos, "--prompt-file", promptFile, "-o", outDir]));
  assert.equal(res.code, 2);
  assert.match(res.out, /数量必须一致/);
  assert.deepEqual(api.calls, [], "参数校验必须在联网前完成");
});

test("batch gen 单张失败不影响其它张，退出码 1 且汇总失败数", async (t) => {
  const { photos, outDir } = workspace(t, ["a.png", "b.png"]);
  const api = fakeService({ failFor: (id) => id === "task-1" });
  setFetch(api.impl);

  const res = await withEnv(() => runCLI(["batch", "gen", photos, "--prompt", "白底图", "-o", outDir, "--json"]));
  assert.equal(res.code, 1, res.out);

  const payload = JSON.parse(res.out);
  assert.equal(payload.total, 2);
  assert.equal(payload.failed, 1);
  assert.equal(payload.ok, 1);
  assert.equal(payload.results.filter((r) => r.ok).length, 1, "成功的那张仍要产出");
});

test("batch gen 支持目录与单文件混传，且不重复处理", async (t) => {
  const { photos, outDir } = workspace(t, ["a.png", "b.png"]);
  const extra = path.join(photos, "b.png"); // 与目录内容重复
  const api = fakeService();
  setFetch(api.impl);

  const res = await withEnv(() => runCLI(["batch", "gen", photos, extra, "--prompt", "白底图", "-o", outDir]));
  assert.equal(res.code, 0, res.out);
  const creates = api.calls.filter((c) => c.method === "POST" && c.path.endsWith("/tasks/login/image-messages"));
  assert.equal(creates.length, 2, "重复文件不应被处理两次");
});

test("batch gen -n 2 时一张成一张败：partial 计入退出码 7，不算 ok", async (t) => {
  // 出图成功但只拿到部分张，以前会被记成「整条成功」、退出码 0
  const { photos, outDir } = workspace(t, ["only.png"]);
  const api = fakeService({ failFor: (id) => id === "task-2" });
  setFetch(api.impl);

  // 必须走 withEnv：否则本地靠 ~/.config 里的真实登录态能过，CI 上直接 NO_TOKEN
  const { code, out } = await withEnv(() =>
    runCLI(["batch", "gen", photos, "--prompt", "一只杯子", "-n", "2", "-o", outDir, "--json"]),
  );
  assert.equal(code, 7, `部分成功应为 7，实际 ${code}\n${out}`);

  const payload = JSON.parse(out);
  assert.equal(payload.total, 1);
  assert.equal(payload.ok, 0, "只出了一部分图不能算 ok");
  assert.equal(payload.partial, 1, "应记一项部分成功");
  assert.equal(payload.failed, 0);
  assert.equal(payload.ok + payload.partial + payload.failed + payload.skipped, payload.total, "总数应闭合");
});

test("batch gen --skip-existing：跳过已处理的图，且提示词不会错位", async (t) => {
  // 这个功能最容易出错的地方是「过滤输入时把提示词数组也剪错位」：
  // 跳过第 1 张后，第 2 张不该拿到第 1 张的提示词。
  const { photos, outDir, dir } = workspace(t, ["a.png", "b.png"]);
  const promptFile = path.join(dir, "prompts.txt");
  fs.writeFileSync(promptFile, "给 a 的提示词\n给 b 的提示词\n");
  const api = fakeService();
  setFetch(api.impl);

  const args = ["batch", "gen", photos, "--prompt-file", promptFile, "-o", outDir, "--json"];
  const first = await withEnv(() => runCLI(args));
  assert.equal(first.code, 0, first.out);
  const before = api.calls.filter((c) => c.method === "POST" && c.path.endsWith("/tasks/login/image-messages")).length;
  assert.equal(before, 2);

  // 让 a.png 变成「已处理」，只有 b.png 需要重跑
  fs.writeFileSync(path.join(photos, "b.png"), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from([9, 9])]));

  const second = await withEnv(() => runCLI([...args, "--skip-existing"]));
  assert.equal(second.code, 0, second.out);
  const payload = JSON.parse(second.out);
  assert.equal(payload.skippedExisting, 1, "a.png 应当被跳过");
  assert.equal(payload.total, 1, "本次只处理 1 张");

  const creates = api.calls.filter((c) => c.method === "POST" && c.path.endsWith("/tasks/login/image-messages"));
  assert.equal(creates.length, before + 1, "只应多建一个任务");
  assert.equal(creates.at(-1).body.prompt, "给 b 的提示词", "提示词必须跟着对应的图走，不能错位");
});

test("batch gen 全跳过时 JSON 与正常路径同形（含 skipped / downloadsFailed）", async (t) => {
  // 工具批量那一侧修过一次，gen 侧漏了同样的字段，脚本要对全跳过写特例
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-genallskip-"));
  const photos = path.join(dir, "photos");
  fs.mkdirSync(photos);
  const img = path.join(photos, "a.png");
  fs.writeFileSync(img, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  t.after(() => {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const svc = fakeService();
  setFetch(svc.impl);

  const { manifestPath, saveManifest } = await import("../src/manifest.js");
  const { inputFingerprint } = await import("../src/manifest.js");
  const outDir = path.join(dir, "out");
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(path.dirname(manifestPath(outDir)), { recursive: true, mode: 0o700 });
  const m = { version: 1, done: {} };
  // gen 的指纹带模型：密钥是 `gen:<模型 key>`，默认模型 gemini-3
  m.done[inputFingerprint(img, "gen:gemini-3")] = { at: new Date().toISOString(), tool: "gen", file: img };
  saveManifest(outDir, m);

  const res = await withEnv(() => runCLI(["batch", "gen", photos, "--prompt", "白底", "-o", outDir, "--skip-existing", "--json"]));
  assert.equal(res.code, 0, res.out);
  const payload = JSON.parse(res.out);
  for (const k of ["tool", "total", "ok", "partial", "failed", "skipped", "skippedExisting", "downloadsFailed", "results"]) {
    assert.ok(k in payload, `全跳过时缺字段 ${k}：${res.out}`);
  }
  assert.equal(payload.skippedExisting, 1);
  assert.deepEqual(payload.downloadsFailed, []);
});

test("batch gen 额度耗尽：退出码 5（gen 侧也要熔断）", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-genquota-"));
  const photos = path.join(dir, "photos");
  const outDir = path.join(dir, "out");
  fs.mkdirSync(photos);
  for (const n of ["a.png", "b.png"]) fs.writeFileSync(path.join(photos, n), PNG);
  t.after(() => {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // gen 的假服务没有 quotaErrorFor 开关，这里自己接管：建任务就回「算粒不足」
  let creates = 0;
  setFetch(async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    const parsed = new URL(u);
    if (u.includes("vips/all-free-counts")) return json({ status: 200, data: { vip: "0" } });
    if (parsed.pathname.endsWith("/image/conversations")) return json({ status: 200, data: { conversation_id: "conv-1" } });
    if (u.includes("authorizations/oss")) {
      const body = safeJson(init.body);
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
    if (parsed.pathname.endsWith("/tasks/login/image-messages") && method === "POST") {
      creates += 1;
      return json({ status: 15546, message: "insufficient VIP balance" });
    }
    throw new Error(`假服务未模拟：${method} ${u}`);
  });
  const res = await withEnv(() => runCLI(["batch", "gen", photos, "--prompt", "白底", "-o", outDir, "--json"]));
  assert.equal(res.code, 5, `额度耗尽应退 5，实际 ${res.code}\n${res.out}`);
  const payload = JSON.parse(res.out);
  assert.ok(payload.failed >= 1, "应有失败项");
  assert.ok(payload.skipped >= 1, "熔断后剩下的记为 skipped");
  assert.equal(creates, 1, `额度耗尽后不该继续建任务，实际建了 ${creates} 个`);
});
