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
 * 全部图片工具的参数化端到端测试。
 *
 * 目的是「每个工具真的能跑通并落盘」——0.18.1 的 `timestamp is not defined` 回归
 * 正是因为只有部分工具被真实跑过。这里用本地假接口覆盖全部 14 个工具，
 * 断言：请求打到正确的 endpoint、关键参数正确下发、结果按工具预期扩展名落盘。
 */

const TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";
const OSS = "https://picwishsz.oss-cn-shenzhen.aliyuncs.com";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 3, 4, 5, 6]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 3, 4, 5, 6]);

function bytes(buf) {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

function json(obj) {
  return { ok: true, status: 200, text: async () => JSON.stringify(obj) };
}

/**
 * 每个建任务接口的必填字段（依据真实服务端返回的校验错误归纳）。
 * 假服务用它拒收缺字段的请求——这是「测试不会假绿」的关键一环。
 */
const REQUIRED_FIELDS = {
  "/tasks/login/segmentation": ["source_resource_id", "output_type", "format"],
  "/tasks/login/scale": ["source_resource_id", "type", "scale_factor"],
  "/tasks/login/scale-pro": ["source_resource_id", "type"],
  "/tasks/login/auto-watermark-image": ["source_resource_id", "task_type"],
  "/tasks/login/colorization": ["source_resource_id"],
  "/tasks/login/external/remove-wrinkle": ["source_resource_id"],
  "/tasks/login/self-image-expand": ["source_resource_id", "horizontal_expansion_ratio", "vertical_expansion_ratio"],
  "/tasks/login/external/image-translate": ["source_resource_ids", "task_type", "source_language", "target_language"],
  "/tasks/login/external/gem-image-edit": ["source_resource_ids", "from", "model_type"],
  "/tasks/login/object-refine": ["source_resource_id", "mask_resource_id", "retouch_strength"],
  "/tasks/login/background": ["source_resource_id"],
  "/tasks/image-conversion": ["resource_id", "format"],
};

function requireFields(pathname, body) {
  const need = REQUIRED_FIELDS[pathname];
  if (!need) return null;
  for (const field of need) {
    const value = body?.[field];
    const empty =
      value === undefined ||
      value === null ||
      value === "" ||
      (Array.isArray(value) && value.length === 0);
    if (empty) return field;
  }
  return null;
}

/** 按 endpoint 建一个假服务：建任务/轮询/上传/下载全覆盖。 */
function fakeService({ pollData } = {}) {
  const answer = pollData || ((id) => ({ task_id: id, state: 1, progress: 100, image: `${OSS}/out.png` }));
  const calls = [];
  let uploadSeq = 0;
  const impl = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    const parsed = new URL(u);
    const body = typeof init.body === "string" ? safeJson(init.body) : null;
    calls.push({ url: u, path: parsed.pathname, method, body, query: Object.fromEntries(parsed.searchParams) });

    // 登录态探针（verifyToken 用）：缺了它，readQuota 会走进 400ms 重试后降级，
    // 每个工具的 dry-run 白等 400ms，而且「额度预检」根本没被验证
    if (u.includes("image/conversations")) return json({ status: 200, data: { items: [] } });
    if (u.includes("vips/all-free-counts")) return json({ status: 200, data: { vip: "0" } });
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
    if (u.startsWith(`${OSS}/`)) {
      // PUT 上传（返回 resource_id）与 GET 下载（返回图片字节）走同一主机
      // 真实 OSS 回调会带回宽高，扩图（--to）依赖它
      if (method === "PUT") return json({ data: { resource_id: `rid-${uploadSeq}`, width: 800, height: 600 } });
      // 落盘扩展名以真实字节为准，下载内容必须跟 URL 扩展名一致
      return { ok: true, status: 200, arrayBuffer: async () => bytes(/\.jpe?g$/i.test(u) ? JPG : PNG) };
    }
    // 轮询：GET <endpoint>/<taskId>
    const pollMatch = parsed.pathname.match(/^(.*)\/(task-\d+)$/);
    if (method === "GET" && pollMatch) return json({ status: 200, data: answer(pollMatch[2], pollMatch[1]) });
    // 建任务：缺关键字段就回业务错误。
    // 以前的假服务对任何 body 都返回成功，导致把 source_resource_id 删掉、
    // 把 task_type 改错这类回归全部测不出来。
    if (method === "POST" && /tasks\//.test(parsed.pathname)) {
      const missing = requireFields(parsed.pathname, body);
      if (missing) return json({ status: 15501, message: `missing field: ${missing}` });
      return json({ status: 200, data: { task_id: `task-${calls.length}`, original_format: "png" } });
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

function tmpWorkspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-all-"));
  const outDir = path.join(dir, "out");
  const photo = path.join(dir, "photo.png");
  const mask = path.join(dir, "mask.png");
  fs.writeFileSync(photo, PNG);
  fs.writeFileSync(mask, PNG);
  t.after(() => {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, outDir, photo, mask };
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

/** 每个工具：命令、额外参数、应命中的接口、期望扩展名、结果字段。 */
const CASES = [
  {
    name: "cutout",
    args: [],
    endpoint: "/tasks/login/segmentation",
    ext: ".png",
    // 抠图必须明确要透明底 PNG，否则站点会输出白底
    expectBody: { output_type: 1, format: "png", type: 0 },
  },
  { name: "upscale", args: [], endpoint: "/tasks/login/scale", ext: ".jpg", expectBody: { type: 1, scale_factor: 2, website: "zh" } },
  { name: "restore", args: [], endpoint: "/tasks/login/scale-pro", ext: ".jpg", expectBody: { type: 0 } },
  { name: "dewatermark", args: [], endpoint: "/tasks/login/auto-watermark-image", ext: ".png", expectBody: { task_type: 302 } },
  { name: "colorize", args: [], endpoint: "/tasks/login/colorization", ext: ".png" },
  { name: "wrinkle", args: [], endpoint: "/tasks/login/external/remove-wrinkle", ext: ".jpg", expectBody: { alpha: 0 } },
  {
    name: "expand",
    args: ["--to", "16:9"],
    endpoint: "/tasks/login/self-image-expand",
    ext: ".png",
    // 800x600 扩到 16:9 应该往左右补，上下为 0
    expectBody: (b) => assert.ok(b.left > 0 && b.right > 0 && b.top === 0 && b.bottom === 0, "16:9 应向左右外扩"),
  },
  {
    name: "translate",
    args: ["--to", "ENG"],
    endpoint: "/tasks/login/external/image-translate",
    ext: ".jpg",
    expectBody: { task_type: 349, source_language: "CHS", target_language: "ENG", img_trans_key: "aliyun" },
  },
  {
    name: "mannequin",
    args: ["--ratio", "1:1"],
    endpoint: "/tasks/login/external/gem-image-edit",
    ext: ".png",
    expectBody: { from: "ghost-model", model_type: 195, quality: "default", aspect_ratio: "1:1" },
  },
  {
    name: "flatlay",
    args: ["--ratio", "1:1"],
    endpoint: "/tasks/login/external/gem-image-edit",
    ext: ".png",
    expectBody: { from: "flat-lay", model_type: 195, quality: "high" },
  },
  {
    name: "bg",
    args: ["--prompt", "木质桌面"],
    endpoint: "/tasks/login/background",
    ext: ".jpg",
    expectBody: { prompt: "木质桌面" },
    // 内部先抠图（png）再换背景（jpg），两步结果 URL 的扩展名不同
    pollData: (id, p) => ({
      task_id: id,
      state: 1,
      progress: 100,
      image: `${OSS}/${p.includes("segmentation") ? "cut.png" : "bg.jpg"}`,
    }),
  },
  { name: "convert", args: ["--format", "jpg"], endpoint: "/tasks/image-conversion", ext: ".jpg", expectBody: { format: "jpg" } },
];

for (const c of CASES) {
  test(`${c.name} 端到端：命中 ${c.endpoint} 并落盘 ${c.ext}`, async (t) => {
    const { photo, outDir } = tmpWorkspace(t);
    // 服务端返回的结果 URL 自带扩展名，落盘名会跟着它走
    const api = fakeService({
      pollData: c.pollData || ((id) => ({ task_id: id, state: 1, progress: 100, image: `${OSS}/out${c.ext}` })),
    });
    setFetch(api.impl);

    const res = await withEnv(() => runCLI([c.name, photo, ...c.args, "-o", outDir]));
    assert.equal(res.code, 0, res.out);

    const created = api.calls.find((x) => x.method === "POST" && x.path.endsWith(c.endpoint));
    assert.ok(created, `应命中 ${c.endpoint}，实际请求：${api.calls.map((x) => x.path).join(", ")}`);

    // 请求体断言：只看 endpoint 和文件名会漏掉「字段悄悄删掉/改错」这类回归
    if (typeof c.expectBody === "function") {
      c.expectBody(created.body);
    } else if (c.expectBody) {
      for (const [key, want] of Object.entries(c.expectBody)) {
        assert.deepEqual(created.body?.[key], want, `${c.name} 的 ${key} 应为 ${JSON.stringify(want)}`);
      }
    }
    assert.ok(created.body?.source_resource_id || created.body?.source_resource_ids || created.body?.resource_id, "必须引用已上传的资源");

    const files = fs.readdirSync(outDir);
    assert.equal(files.length, 1, `应落盘 1 个文件，实际：${files.join(", ")}`);
    assert.ok(files[0].endsWith(c.ext), `期望扩展名 ${c.ext}，实际 ${files[0]}`);
    assert.ok(files[0].startsWith("photo-"), `文件名应带原图前缀：${files[0]}`);
    assert.ok(!files.some((f) => f.endsWith(".part")), "不应残留临时文件");
  });
}

test("erase 端到端：带蒙版上传两图并命中 object-refine", async (t) => {
  const { photo, mask, outDir } = tmpWorkspace(t);
  const api = fakeService({ pollData: (id) => ({ task_id: id, state: 1, progress: 100, answer: [{ file: `${OSS}/o.png` }] }) });
  setFetch(api.impl);

  const res = await withEnv(() => runCLI(["erase", photo, "--mask", mask, "-o", outDir]));
  assert.equal(res.code, 0, res.out);

  const created = api.calls.find((x) => x.method === "POST" && x.path.endsWith("/tasks/login/object-refine"));
  assert.ok(created, "应命中 object-refine");
  assert.ok(created.body.source_resource_id, "应带原图 resource_id");
  assert.ok(created.body.mask_resource_id, "应带蒙版 resource_id");
  assert.notEqual(created.body.source_resource_id, created.body.mask_resource_id, "两张图必须各传一次");
  assert.equal(fs.readdirSync(outDir).length, 1);
});

test("whitebg 端到端：两图提交到 gem-image-edit 且 template_type=1", async (t) => {
  const { photo, mask, outDir } = tmpWorkspace(t);
  const api = fakeService({ pollData: (id) => ({ task_id: id, state: 1, progress: 100, answer: [{ file: `${OSS}/w.png` }] }) });
  setFetch(api.impl);

  const res = await withEnv(() => runCLI(["whitebg", "-i", photo, "-i", mask, "-o", outDir]));
  assert.equal(res.code, 0, res.out);

  const created = api.calls.find((x) => x.method === "POST" && x.path.endsWith("/tasks/login/external/gem-image-edit"));
  assert.equal(created.body.source_resource_ids.length, 2);
  assert.equal(created.body.template_type, 1);
  assert.equal(created.body.from, "product-restore");
});

test("每个工具都接受 --dry-run 且不发建任务请求", async (t) => {
  const { photo, outDir } = tmpWorkspace(t);
  const api = fakeService();
  setFetch(api.impl);

  for (const c of CASES) {
    const res = await withEnv(() => runCLI([c.name, photo, ...c.args, "-o", outDir, "--dry-run"]));
    assert.equal(res.code, 0, `${c.name}: ${res.out}`);
    assert.match(res.out, /预计消耗/, `${c.name} 应打印预计消耗`);
  }
  const taskCalls = api.calls.filter((x) => x.method === "POST" && /tasks\//.test(x.path));
  assert.deepEqual(taskCalls, [], "--dry-run 不应创建任务");
});

test("每个工具的轮询都把 onProgress 透传下去（漏了会全程黑屏且不报错）", async () => {
  // 「参数在函数入口被解构掉」这类漏洞不会抛错，只会静默失效。
  // 这里不跑完整链路，只检查源码里每个 poll(...) 调用都带了进度回调——
  // 一次性把 14 个工具全盯住，比逐个写假服务稳。
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../src/tools.js", import.meta.url), "utf8");
  const polls = [...src.matchAll(/await poll\(client,[^;]*?;/gs)].map((m) => m[0]);
  assert.ok(polls.length >= 8, `poll 调用太少（${polls.length}），检查是不是正则失效了`);
  const missing = polls.filter((c) => !c.includes("onProgress"));
  assert.deepEqual(missing, [], `这些 poll 没传进度回调：\n${missing.join("\n")}`);
});

test("batch --skip-existing：第二次跑跳过已处理的输入，不再建任务", async (t) => {
  // 中断后重跑会重复扣额度，这是唯一没解决的一条。清单按「工具+真实路径+大小+mtime」记账。
  const { photo, outDir } = tmpWorkspace(t);
  const api = fakeService();
  setFetch(api.impl);

  const first = await withEnv(() => runCLI(["batch", "cutout", photo, "-o", outDir]));
  assert.equal(first.code, 0, first.out);
  const createsAfterFirst = api.calls.filter((c) => c.method === "POST" && c.path.includes("segmentation")).length;
  assert.equal(createsAfterFirst, 1, "第一次应当建一个任务");
  const { manifestPath } = await import("../src/manifest.js");
  assert.ok(fs.existsSync(manifestPath(outDir)), "应当写下处理清单（放配置目录，不污染输出目录）");
  assert.equal(
    fs.readdirSync(outDir).filter((f) => f.includes("manifest")).length,
    0,
    "输出目录里不能出现清单文件",
  );

  const second = await withEnv(() => runCLI(["batch", "cutout", photo, "-o", outDir, "--skip-existing", "--json"]));
  assert.equal(second.code, 0, `全部跳过应当成功：${second.out}`);
  const payload = JSON.parse(second.out);
  assert.equal(payload.skippedExisting, 1, "应当报告跳过 1 张");
  const createsAfterSecond = api.calls.filter((c) => c.method === "POST" && c.path.includes("segmentation")).length;
  assert.equal(createsAfterSecond, createsAfterFirst, "跳过时不能再建任务（会重复扣额度）");

  // 文件内容变了就不能再跳过：那是新输入
  fs.writeFileSync(photo, Buffer.concat([PNG, Buffer.from([7, 7])]));
  const third = await withEnv(() => runCLI(["batch", "cutout", photo, "-o", outDir, "--skip-existing"]));
  assert.equal(third.code, 0, third.out);
  const createsAfterThird = api.calls.filter((c) => c.method === "POST" && c.path.includes("segmentation")).length;
  assert.equal(createsAfterThird, createsAfterFirst + 1, "内容变了要重新处理");
});
