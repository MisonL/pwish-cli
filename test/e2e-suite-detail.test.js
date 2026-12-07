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
 * 套图 / 详情图端到端用例（假接口，零真实额度）。
 *
 * 这两个是 README 的头牌功能，此前只有「结果解析」单测，CLI 一层零覆盖：
 * 请求体字段错了、场景过滤错了、--no-plan 没跳过第一步，都发现不了。
 * 所以这里不只跑通链路，还断言服务端真正收到的 body。
 *
 * 用进程内 main() + setFetch 注入（而不是 spawn 真实 bin）：OSS 域名是
 * bucket.endpoint 拼出来的，本地假 HTTP 服务拦不住，只有 fetch 注入能覆盖上传/下载。
 */

const TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";
const OSS = "https://picwishsz.oss-cn-shenzhen.aliyuncs.com";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 3, 4, 5, 6]);

function bytes(buf) {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

function json(obj) {
  return { ok: true, status: 200, text: async () => JSON.stringify(obj) };
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * @param {{kind: "suite"|"detail", prompts: Record<string, string>, scenes?: string[]}} opts
 */
function fakeService({ kind, prompts, images = 1 }) {
  const calls = [];
  let uploadSeq = 0;
  const impl = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    const parsed = new URL(u);
    // PWISH_API_BASE 带 /api 前缀，匹配前先去掉
    const apiPath = parsed.pathname.replace(/^\/api(?=\/)/, "");
    const body = typeof init.body === "string" ? safeJson(init.body) : null;
    calls.push({ url: u, path: apiPath, method, body, query: Object.fromEntries(parsed.searchParams) });

    if (u.includes("vips/all-free-counts")) {
      return json({ status: 200, data: { vip: "1", vip_detail: { is_vip: 1 }, llm_chat_suite: 5, llm_chat_detail: 5 } });
    }
    if (u.includes("authorizations/oss")) {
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
    // OSS：PUT 上传返回 resource_id，GET 下载返回图片字节
    if (u.startsWith(`${OSS}/`)) {
      if (method === "PUT") return json({ data: { resource_id: `rid-${uploadSeq}`, width: 800, height: 600 } });
      return { ok: true, status: 200, arrayBuffer: async () => bytes(PNG) };
    }
    if (u.includes("/image/conversations")) return json({ status: 200, data: { conversation_id: `conv-${kind}` } });

    // 服务端只有一套端点：套图与详情图共用，靠 body.from 区分
    // （detail.js 实际请求的就是 tasks/login/suite/prompt 与 tasks/login/suite）
    if (apiPath === "/tasks/login/suite/prompt" && method === "POST") {
      return json({ status: 200, data: { task_id: "prompt-1" } });
    }
    if (apiPath === "/tasks/login/suite/prompt/prompt-1") {
      return json({ status: 200, data: { state: 1, progress: 100, prompts, selling_points: "服务端补的卖点" } });
    }
    if (apiPath === "/tasks/login/suite" && method === "POST") {
      return json({ status: 200, data: { task_id: `gen-${kind}` } });
    }
    if (apiPath === `/tasks/login/suite/gen-${kind}`) {
      const items = {};
      for (const scene of Object.keys(prompts || {})) {
        items[scene] = {
          state: 1,
          progress: 100,
          answer: Array.from({ length: images }, (_, i) => ({ file: `${OSS}/out/${scene}-${i}.png` })),
        };
      }
      return json({ status: 200, data: { state: 1, progress: 100, items } });
    }

    throw new Error(`假服务未模拟：${method} ${u}`);
  };
  return { impl, calls, posts: (p) => calls.filter((c) => c.path === p && c.method === "POST") };
}

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-sd-"));
  const outDir = path.join(dir, "out");
  const photo = path.join(dir, "product.png");
  fs.writeFileSync(photo, PNG);
  t.after(() => {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, outDir, photo };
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
    if (err instanceof UserError) return { code: err.code === "NO_TOKEN" ? 3 : 2, out, err };
    return { code: 1, out, err };
  } finally {
    setSink(null);
  }
}

async function withEnv(fn) {
  const saved = { token: process.env.PWISH_TOKEN, base: process.env.PWISH_API_BASE };
  process.env.PWISH_TOKEN = TOKEN;
  process.env.PWISH_API_BASE = "http://127.0.0.1:1/api";
  try {
    return await fn();
  } finally {
    if (saved.token === undefined) delete process.env.PWISH_TOKEN;
    else process.env.PWISH_TOKEN = saved.token;
    if (saved.base === undefined) delete process.env.PWISH_API_BASE;
    else process.env.PWISH_API_BASE = saved.base;
  }
}

test("suite：AI 写提示词 → 按场景出图 → 下载，请求体字段正确", async (t) => {
  const { outDir, photo } = setup(t);
  const prompts = { main: "主图提示词", selling: "卖点图提示词" };
  const api = fakeService({ kind: "suite", prompts });
  setFetch(api.impl);

  const res = await withEnv(() =>
    runCLI([
      "suite", "-i", photo, "--selling", "保温杯 24h",
      "--scenes", "main,selling", "-o", outDir, "--json",
    ]),
  );

  assert.equal(res.code, 0, res.out);
  const payload = JSON.parse(res.out);
  assert.equal(payload.ok, true);
  assert.deepEqual(Object.keys(payload.scenes).sort(), ["main", "selling"], "两个场景都要出图");
  assert.equal(payload.conversationId, "conv-suite");
  assert.equal(payload.files.length, 2, "两张图都要落盘");

  const promptPost = api.posts("/tasks/login/suite/prompt")[0];
  assert.ok(promptPost, "第一个 POST 应该是写提示词");
  assert.equal(promptPost.body.from, "suite-prompt", "from 字段决定服务端走哪条链路");
  assert.equal(promptPost.body.site, "amazon");
  assert.deepEqual(promptPost.body.scene, ["main", "selling"]);
  assert.equal(promptPost.body.selling_points, "保温杯 24h");
  assert.equal(promptPost.body.source_resource_ids.length, 1, "商品图必须先上传换 resource_id");

  const genPost = api.posts("/tasks/login/suite")[0];
  assert.ok(genPost, "第二个 POST 应该是出图");
  assert.equal(genPost.body.from, "design-suite");
  assert.deepEqual(genPost.body.prompts, prompts, "第一步写好的提示词必须下发");
  assert.equal(genPost.body.conversation_id, "conv-suite");
  assert.equal(typeof genPost.body.model_type, "number", "model_type 是数字 id");
  assert.ok(genPost.body.quality, "quality 不能为空");
});

test("suite --no-plan 跳过 AI 写提示词，直接用场景名出图", async (t) => {
  const { outDir, photo } = setup(t);
  const api = fakeService({ kind: "suite", prompts: { main: "p" } });
  setFetch(api.impl);

  const res = await withEnv(() =>
    runCLI(["suite", "-i", photo, "--selling", "x", "--scenes", "main", "--no-plan", "-o", outDir, "--json"]),
  );

  assert.equal(res.code, 0, res.out);
  assert.equal(api.posts("/tasks/login/suite/prompt").length, 0, "--no-plan 不该请求提示词任务");
  assert.equal(api.posts("/tasks/login/suite").length, 1, "应该直接出图");
});

test("suite：没给卖点时采用服务端推断的卖点", async (t) => {
  const { outDir, photo } = setup(t);
  const api = fakeService({ kind: "suite", prompts: { main: "p" } });
  setFetch(api.impl);

  const res = await withEnv(() => runCLI(["suite", "-i", photo, "--scenes", "main", "-o", outDir, "--json"]));
  assert.equal(res.code, 0, res.out);
  const payload = JSON.parse(res.out);
  assert.equal(payload.sellingPoints, "服务端补的卖点", "没给卖点时应该用服务端推断的");
});

test("detail：AI 写模块文案 → 按模块出图，请求体走 design-detail", async (t) => {
  const { outDir, photo } = setup(t);
  const prompts = { poster: "海报文案", feature: "功能文案" };
  const api = fakeService({ kind: "detail", prompts });
  setFetch(api.impl);

  const res = await withEnv(() =>
    runCLI([
      "detail", "-i", photo, "--selling", "保温杯",
      "--scenes", "poster,feature", "-o", outDir, "--json",
    ]),
  );

  assert.equal(res.code, 0, res.out);
  const payload = JSON.parse(res.out);
  assert.equal(payload.ok, true);
  assert.deepEqual(Object.keys(payload.scenes).sort(), ["feature", "poster"]);

  // 端点与套图相同，靠 from 区分：detail-prompt / design-detail
  const promptPost = api.posts("/tasks/login/suite/prompt")[0];
  assert.equal(promptPost.body.from, "detail-custom-prompt", "详情图写文案的 from 值与套图不同");
  const genPost = api.posts("/tasks/login/suite")[0];
  assert.equal(genPost.body.from, "design-detail");
  assert.deepEqual(genPost.body.prompts, prompts);
});

test("suite：未知场景名在本地就拦下，不发请求", async (t) => {
  const { photo } = setup(t);
  const api = fakeService({ kind: "suite", prompts: { main: "p" } });
  setFetch(api.impl);

  const res = await withEnv(() => runCLI(["suite", "-i", photo, "--scenes", "main,nosuch"]));
  assert.equal(res.code, 2, "场景名错误是参数错误");
  assert.match(res.out, /未知场景/);
  assert.equal(api.posts("/tasks/login/suite/prompt").length, 0, "不该发任何请求");
});

test("suite：非法 --ratio / --mode 在本地拦下", async (t) => {
  const { photo } = setup(t);
  const api = fakeService({ kind: "suite", prompts: { main: "p" } });
  setFetch(api.impl);

  const bad1 = await withEnv(() => runCLI(["suite", "-i", photo, "--selling", "x", "--ratio", "7:3"]));
  assert.equal(bad1.code, 2);
  assert.match(bad1.out, /--ratio/);

  const bad2 = await withEnv(() => runCLI(["suite", "-i", photo, "--selling", "x", "--mode", "bogus"]));
  assert.equal(bad2.code, 2);
  assert.match(bad2.out, /--mode/);

  assert.equal(api.calls.length, 0, "参数错误不该触网");
});

test("suite：商品图不存在时报参数错误，不发请求", async (t) => {
  setup(t);
  const api = fakeService({ kind: "suite", prompts: { main: "p" } });
  setFetch(api.impl);

  const res = await withEnv(() => runCLI(["suite", "-i", "/nope/missing.png", "--selling", "x"]));
  assert.equal(res.code, 2);
  assert.match(res.out, /商品图不存在/);
  assert.equal(api.calls.length, 0);
});

test("detail：0 字节商品图在本地拦下（不上传、不扣额度）", async (t) => {
  const { dir } = setup(t);
  const api = fakeService({ kind: "detail", prompts: { poster: "p" } });
  setFetch(api.impl);
  const empty = path.join(dir, "empty.png");
  fs.writeFileSync(empty, "");

  const res = await withEnv(() => runCLI(["detail", "-i", empty, "--selling", "x"]));
  assert.equal(res.code, 2);
  assert.match(res.out, /0 字节|空的/);
  assert.equal(api.calls.length, 0, "坏文件不该上传");
});

test("suite：服务端少回场景时要报部分成功（退出码 7），不能静默当全成", async (t) => {
  // 改前：byScene 是「服务端给了什么就算什么」，请求 2 个只回 1 个时退出码仍是 0，
  // 脚本据此以为整套图齐了——而额度是按请求的 2 个场景扣的。
  const { outDir, photo } = setup(t);
  const api = fakeService({ kind: "suite", prompts: { main: "主图" } });
  setFetch(api.impl);

  const res = await withEnv(() =>
    runCLI(["suite", "-i", photo, "--selling", "x", "--scenes", "main,selling", "-o", outDir, "--json"]),
  );

  assert.equal(res.code, 7, `缺场景必须退出 7，实际 ${res.code}\n${res.out}`);
  const payload = JSON.parse(res.out);
  assert.equal(payload.ok, false, "少场景不能算 ok");
  assert.equal(payload.partial, true);
  assert.deepEqual(payload.missingScenes, ["selling"], "缺的场景要如实报出来");
});

test("suite --no-plan 且没给卖点：本地就拦下，不上传不建单", async (t) => {
  // 改前：卖点为空时 --no-plan 跳过 AI 写提示词，把空 selling_points 直送服务端，
  // 上传和建单（扣额度）之后才被拒。
  const { outDir, photo } = setup(t);
  const api = fakeService({ kind: "suite", prompts: { main: "p" } });
  setFetch(api.impl);

  const res = await withEnv(() => runCLI(["suite", "-i", photo, "--scenes", "main", "--no-plan", "-o", outDir]));
  assert.equal(res.code, 2, `应当按用法错误退出 2，实际 ${res.code}`);
  assert.match(res.out, /卖点/);
  assert.equal(api.calls.length, 0, "本地拦截，不该发出任何请求");
});
