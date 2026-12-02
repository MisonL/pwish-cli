import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { main } from "../src/cli.js";
import { UserError } from "../src/config.js";
import { setSink } from "../src/output.js";
import { resetFetch, setFetch } from "../src/net.js";

const TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";
const OSS_HOST = "https://picwishsz.oss-cn-shenzhen.aliyuncs.com";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

function json(obj, status = 200) {
  return {
    ok: status < 400,
    status,
    text: async () => JSON.stringify(obj),
    arrayBuffer: async () => PNG.buffer.slice(PNG.byteOffset, PNG.byteOffset + PNG.byteLength),
  };
}

function png(url) {
  // 下载内容要跟 URL 的扩展名一致：落盘扩展名现在以真实字节为准，
  // 假服务一律返回 PNG 会让 .jpg 的断言失真
  const isJpg = /\.jpe?g$/i.test(String(url));
  const buf = isJpg ? JPG : PNG;
  return {
    ok: true,
    status: 200,
    text: async () => (isJpg ? "jpg" : "png"),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  };
}

/** 假接口：上传授权、OSS PUT、工具建任务/轮询、结果下载、额度查询。 */
function fakeApi({ answerFor = () => "out.png", onCreate } = {}) {
  const calls = [];
  let uploadSeq = 0;

  const impl = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    calls.push({ url: u, method, body: init.body && typeof init.body === "string" ? safeJson(init.body) : init.body });

    if (u.includes("vips/all-free-counts")) {
      return json({ status: 200, data: { cutout_num: "50", product_restore: "50", vip: "0" } });
    }
    if (u.includes("authorizations/oss")) {
      const body = safeJson(init.body);
      const objects = {};
      for (const name of body.filenames || []) objects[name] = `pub/${name}-${++uploadSeq}`;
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
    // OSS 主机：PUT 是上传（换 resource_id），GET 是下载结果图
    if (u.startsWith(`${OSS_HOST}/`) && method === "PUT") {
      const key = u.slice(OSS_HOST.length + 1);
      return json({ data: { resource_id: `rid-${key}` } });
    }
    const gemEdit = /tasks\/login\/(external\/gem-image-edit|external\/image-translate|scale|segmentation)$/;
    if (method === "POST" && gemEdit.test(new URL(u).pathname)) {
      const body = safeJson(init.body);
      onCreate?.({ path: new URL(u).pathname, body });
      return json({ status: 200, data: { task_id: `task-${calls.length}` } });
    }
    const pollMatch = u.match(/tasks\/login\/(external\/gem-image-edit|external\/image-translate|scale|segmentation)\/(task-\d+)/);
    if (pollMatch) {
      const endpoint = pollMatch[1];
      const file = `${OSS_HOST}/${answerFor()}`;
      // 各接口返回结构不同：商品还原/抠图用 answer[]，翻译用 images[]，变清晰用 image
      const data =
        endpoint === "external/image-translate"
          ? { task_id: pollMatch[2], images: [{ image: file }] }
          : endpoint === "scale"
            ? { task_id: pollMatch[2], image: file }
            : { task_id: pollMatch[2], answer: [{ file }] };
      return json({ status: 200, data: { state: 1, progress: 100, ...data } });
    }
    if (u.startsWith(`${OSS_HOST}/`) && method === "GET") return png(u);
    throw new Error(`假接口没有模拟：${method} ${u}`);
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

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-e2e-tools-"));
  const outDir = path.join(dir, "out");
  const a = path.join(dir, "product.png");
  const b = path.join(dir, "ref.png");
  fs.writeFileSync(a, PNG);
  fs.writeFileSync(b, PNG);
  t.after(() => {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, outDir, a, b };
}

/** 复刻 bin/pwish.js 的错误映射，这样在进程内也能断言退出码。 */
/** 复刻 bin/pwish.js 的错误映射，结果行通过 output 的 sink 收集（不改 process.stdout）。 */
async function capture(fn) {
  let out = "";
  setSink((chunk) => {
    out += chunk;
  });
  try {
    const code = await fn();
    return { code: code ?? 0, out };
  } catch (err) {
    out += `${err.message}\n`;
    if (err instanceof UserError) return { code: err.code === "NO_TOKEN" ? 3 : 2, out };
    return { code: 1, out };
  } finally {
    setSink(null);
  }
}

function withEnv(env, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  return Promise.resolve(fn()).finally(restore);
}

test("whitebg 端到端：上传 2 张图 → 建任务 → 轮询 → 下载（本地假接口）", async (t) => {
  const { outDir, a, b } = setup(t);
  const created = [];
  const api = fakeApi({ answerFor: () => "restored.png", onCreate: (x) => created.push(x) });
  setFetch(api.impl);

  const res = await withEnv({ PWISH_TOKEN: TOKEN, PWISH_API_BASE: "http://127.0.0.1:1/api" }, () =>
    capture(() => main(["whitebg", "-i", a, "-i", b, "-o", outDir, "--json"])),
  );

  assert.equal(res.code, 0);
  const payload = JSON.parse(res.out);
  assert.equal(payload.tool, "whitebg");
  assert.equal(payload.images.length, 1);
  assert.equal(payload.files.length, 1);

  const create = created.find((c) => c.path.endsWith("/tasks/login/external/gem-image-edit"));
  assert.ok(create, "应该调用商品还原接口");
  assert.equal(create.body.source_resource_ids.length, 2, "必须上传两张图并一起提交");
  assert.equal(create.body.from, "product-restore");
  assert.equal(create.body.template_type, 1);

  const files = fs.readdirSync(outDir);
  assert.equal(files.length, 1);
  assert.ok(files[0].includes("whitebg"), `文件名应带工具名：${files[0]}`);
  assert.equal(fs.statSync(path.join(outDir, files[0])).size, PNG.length);
});

test("whitebg 只给一张图：退出码 2 且不发任何请求", async (t) => {
  const { outDir, a } = setup(t);
  const api = fakeApi();
  setFetch(api.impl);

  const res = await withEnv({ PWISH_TOKEN: TOKEN, PWISH_API_BASE: "http://127.0.0.1:1/api" }, () =>
    capture(() => main(["whitebg", "-i", a, "-o", outDir])),
  );

  assert.equal(res.code, 2);
  assert.match(res.out, /正好 2 张图/);
  assert.equal(api.calls.length, 0, "参数校验必须在联网前完成");
});

test("batch cutout --json --concurrency 2：并发执行、JSON 可解析、逐项成功", async (t) => {
  const { dir, outDir } = setup(t);
  const batchDir = path.join(dir, "batch");
  fs.mkdirSync(batchDir);
  for (const name of ["a.png", "b.png", "c.png"]) fs.writeFileSync(path.join(batchDir, name), PNG);

  let inFlight = 0;
  let maxInFlight = 0;
  const api = fakeApi();
  // 并发统计要在「建任务」前后留下窗口
  const base = api.impl;
  setFetch(async (url, init) => {
    const isCreate = (init?.method || "GET") === "POST" && /tasks\/login\/segmentation$/.test(new URL(String(url)).pathname);
    if (isCreate) {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 60));
    }
    try {
      return await base(url, init);
    } finally {
      if (isCreate) inFlight -= 1;
    }
  });

  const res = await withEnv({ PWISH_TOKEN: TOKEN, PWISH_API_BASE: "http://127.0.0.1:1/api" }, () =>
    capture(() => main(["batch", "cutout", batchDir, "-o", outDir, "--json", "--concurrency", "2"])),
  );

  assert.equal(res.code, 0);
  const payload = JSON.parse(res.out);
  assert.equal(payload.total, 3);
  assert.equal(payload.ok, 3);
  assert.equal(payload.results.filter((r) => r.ok).length, 3);
  assert.ok(maxInFlight >= 2, `应该真的并发（实测最大并发 ${maxInFlight}）`);
  assert.ok(maxInFlight <= 2, `并发不应超过 --concurrency 上限（实测 ${maxInFlight}）`);
  assert.equal(fs.readdirSync(outDir).length, 3);
});

test("batch 遇到未知工具：退出码 2，且不发请求", async (t) => {
  const { dir, outDir } = setup(t);
  const api = fakeApi();
  setFetch(api.impl);

  const res = await withEnv({ PWISH_TOKEN: TOKEN, PWISH_API_BASE: "http://127.0.0.1:1/api" }, () =>
    capture(() => main(["batch", "not-a-tool", dir, "-o", outDir])),
  );

  assert.equal(res.code, 2);
  assert.match(res.out, /未知工具|可用工具/);
  assert.equal(api.calls.length, 0);
});


test("upscale 端到端：--type text --scale 2 正确下发并落盘 .jpg", async (t) => {
  const { outDir, a } = setup(t);
  const bodies = [];
  const api = fakeApi({ answerFor: () => "up.jpg", onCreate: (x) => bodies.push(x) });
  setFetch(api.impl);

  const res = await withEnv({ PWISH_TOKEN: TOKEN, PWISH_API_BASE: "http://127.0.0.1:1/api" }, () =>
    capture(() => main(["upscale", a, "--type", "text", "--scale", "2", "-o", outDir])),
  );

  assert.equal(res.code, 0, res.out);
  const created = bodies.find((b) => b.path.endsWith("/tasks/login/scale"));
  assert.ok(created, "应该调用变清晰接口");
  assert.equal(created.body.type, 2, "text 应映射成 type=2");
  assert.equal(created.body.scale_factor, 2);

  const files = fs.readdirSync(outDir);
  assert.equal(files.length, 1);
  assert.ok(files[0].endsWith(".jpg"), `变清晰默认输出 jpg：${files[0]}`);
});

test("translate 端到端：语言码下发、从 images[].image 取结果", async (t) => {
  const { outDir, a } = setup(t);
  const bodies = [];
  const api = fakeApi({ answerFor: () => "trans.jpg", onCreate: (x) => bodies.push(x) });
  setFetch(api.impl);

  const res = await withEnv({ PWISH_TOKEN: TOKEN, PWISH_API_BASE: "http://127.0.0.1:1/api" }, () =>
    capture(() => main(["translate", a, "--from", "CHS", "--to", "ENG", "-o", outDir, "--json"])),
  );

  assert.equal(res.code, 0, res.out);
  const payload = JSON.parse(res.out);
  assert.equal(payload.images.length, 1);

  const created = bodies.find((b) => b.path.endsWith("/tasks/login/external/image-translate"));
  assert.ok(created, "应该调用图片翻译接口");
  assert.equal(created.body.source_language, "CHS");
  assert.equal(created.body.target_language, "ENG");
  assert.deepEqual(created.body.source_resource_ids.length, 1);
  assert.equal(fs.readdirSync(outDir).length, 1);
});

test("translate 拒绝 auto 源语言：本地拦下、零请求", async (t) => {
  const { outDir, a } = setup(t);
  const api = fakeApi();
  setFetch(api.impl);

  const res = await withEnv({ PWISH_TOKEN: TOKEN, PWISH_API_BASE: "http://127.0.0.1:1/api" }, () =>
    capture(() => main(["translate", a, "--from", "auto", "--to", "ENG", "-o", outDir])),
  );

  assert.equal(res.code, 2, "参数错误按输入错误退出（以前是 1，混成任务失败）");
  assert.match(res.out, /不支持自动识别源语言/);
  // 额度预检会查一次 free-counts，除此之外不应上传或建任务
  const wasteful = api.calls.filter((c) => /authorizations\/oss|image-translate/.test(c.url));
  assert.equal(wasteful.length, 0, "本地拦下后不应上传或建任务");
});


test("下载失败会自动重试，成功后照常落盘", async (t) => {
  const { outDir, a } = setup(t);
  const api = fakeApi({ answerFor: () => "ok.png" });
  let attempts = 0;
  setFetch(async (url, init) => {
    // 只让结果下载的第一次失败
    if (String(url).includes("/ok.png")) {
      attempts += 1;
      if (attempts === 1) return { ok: false, status: 502, text: async () => "bad gateway" };
    }
    return api.impl(url, init);
  });

  const res = await withEnv({ PWISH_TOKEN: TOKEN, PWISH_API_BASE: "http://127.0.0.1:1/api" }, () =>
    capture(() => main(["cutout", a, "-o", outDir])),
  );

  assert.equal(res.code, 0, res.out);
  assert.equal(attempts, 2, "第一次失败后应重试一次");
  assert.equal(fs.readdirSync(outDir).length, 1);
});

test("下载始终失败时：退出码 7、保留 URL、不吞掉已生成的结果", async (t) => {
  const { outDir, a } = setup(t);
  const api = fakeApi({ answerFor: () => "dead.png" });
  setFetch(async (url, init) => {
    if (String(url).includes("/dead.png")) return { ok: false, status: 403, text: async () => "denied" };
    return api.impl(url, init);
  });

  const res = await withEnv({ PWISH_TOKEN: TOKEN, PWISH_API_BASE: "http://127.0.0.1:1/api" }, () =>
    capture(() => main(["cutout", a, "-o", outDir, "--json"])),
  );

  assert.equal(res.code, 7, res.out);
  const payload = JSON.parse(res.out);
  assert.equal(payload.images.length, 1, "生成的 URL 必须保留");
  assert.equal(payload.files.length, 0);
  assert.equal(payload.downloadsFailed.length, 1);
  assert.match(payload.downloadsFailed[0].url, /dead\.png/);
  assert.deepEqual(fs.readdirSync(outDir), [], "失败不应留下文件");
});

test("传目录当图片是参数错误（退出码 2），不是任务失败", async (t) => {
  const { dir } = setup(t);
  const api = fakeApi();
  setFetch(api.impl);

  const res = await withEnv({ PWISH_TOKEN: TOKEN, PWISH_API_BASE: "http://127.0.0.1:1/api" }, () =>
    capture(() => main(["cutout", dir, "-o", path.join(dir, "out")])),
  );
  assert.equal(res.code, 2, `目录应属参数错误，实际 ${res.code}`);
  assert.match(res.out, /不是文件|无法处理/, "应明确说是输入不可用");
  // 额度预检会先打一次只读接口；关键是**不该建任务**（那才会扣额度）
  assert.equal(api.calls.filter((c) => c.method === "POST").length, 0, "不该建任务，也不该上传");
});

test("单图工具等待期间会打进度，不是全程黑屏", async (t) => {
  const { outDir, a } = setup(t);
  const api = fakeApi({ answerFor: () => "out.png" });
  setFetch(api.impl);

  const res = await withEnv({ PWISH_TOKEN: TOKEN, PWISH_API_BASE: "http://127.0.0.1:1/api" }, () =>
    capture(() => main(["cutout", a, "-o", outDir])),
  );
  assert.equal(res.code, 0, res.out);
  // 进度走 stderr（log），结果行走 stdout（say），这里只断言「有进度这件事」发生过
  assert.match(res.out, /抠图去背景/, "应打印开始处理的行");
});

test("--quiet 时不打进度行（脚本只要结果）", async (t) => {
  const { outDir, a } = setup(t);
  const api = fakeApi({ answerFor: () => "out.png" });
  setFetch(api.impl);
  const { setQuiet } = await import("../src/output.js");
  setQuiet(true);
  t.after(() => setQuiet(false));

  // quiet 抑制的是 stderr（log），而 capture() 只收 stdout —— 以前这条断言
  // 在 stdout 上找一个只存在于 stderr 的字符串，永远为真（假绿）。
  const errLines = [];
  const orig = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk) => {
    errLines.push(String(chunk));
    return true;
  };
  t.after(() => {
    process.stderr.write = orig;
    setQuiet(false);
  });
  const res = await withEnv({ PWISH_TOKEN: TOKEN, PWISH_API_BASE: "http://127.0.0.1:1/api" }, () =>
    capture(() => main(["cutout", a, "-o", outDir, "--quiet"])),
  );
  assert.equal(res.code, 0, res.out);
  const errText = errLines.join("");
  assert.doesNotMatch(errText, /抠图去背景：/, `--quiet 下不该有进度行，实际 stderr：${errText}`);
  assert.doesNotMatch(errText, /\d+%/, "--quiet 下不该有百分比进度");
});

test("任务进行中会输出中间进度（不是只有结束时一行）", async (t) => {
  const { outDir, a } = setup(t);
  const lines = [];
  const { log } = await import("../src/output.js");
  const orig = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk) => {
    lines.push(String(chunk));
    return true;
  };
  t.after(() => {
    process.stderr.write = orig;
  });

  let polls = 0;
  const api = fakeApi({ answerFor: () => "out.png" });
  // 前两次返回 40%，之后完成
  const base = api.impl;
  setFetch(async (u, init) => {
    const url = String(u);
    // 轮询 URL 带 query（product_id/language），要用 pathname 判定而不是整串
    if (/tasks\/login\/segmentation\/task-\d+$/.test(new URL(url).pathname)) {
      polls += 1;
      const data = polls <= 2
        ? { state: 0, progress: 40 }
        : { state: 1, progress: 100, answer: [{ file: `${OSS_HOST}/out.png` }] };
      return { ok: true, status: 200, text: async () => JSON.stringify({ status: 200, data }), headers: { get: () => null } };
    }
    return base(u, init);
  });

  const res = await withEnv({ PWISH_TOKEN: TOKEN, PWISH_API_BASE: "http://127.0.0.1:1/api" }, () =>
    capture(() => main(["cutout", a, "-o", outDir])),
  );
  assert.equal(res.code, 0, res.out);
  const progressLines = lines.filter((l) => /40%/.test(l));
  assert.ok(progressLines.length >= 1, `应打印中间进度，实际输出：${lines.join("")}`);
  assert.ok(log, "log 应可用");
});

test("已知免费工具（convert）跑完不多等 1.8 秒", async (t) => {
  // 关键：让「跑前」和「跑后」读到**同一个值**，才会触发 sleep(1800)。
  // convert 实测不扣次数，所以这个分支必然进入——而它是已知免费工具，不该等。
  const { outDir, a } = setup(t);
  setFetch(async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    if (u.includes("all-free-counts")) {
      // 前后完全一致的额度快照（数值型：toolRemain 只认 number）
      return json({ status: 200, data: { document_conversion_num: 5 } });
    }
    if (u.includes("authorizations/oss")) {
      const body = JSON.parse(init.body);
      const objects = {};
      for (const name of body.filenames || []) objects[name] = `pub/${name}`;
      return json({
        status: 200,
        data: {
          bucket: "picwishsz",
          endpoint: "oss-cn-shenzhen.aliyuncs.com",
          objects,
          credential: { access_key_id: "ak", access_key_secret: "sk", security_token: "st" },
        },
      });
    }
    if (u.startsWith(`${OSS_HOST}/`) && method === "PUT") {
      return json({ status: 200, data: { resource_id: "res-1", width: 10, height: 10 } });
    }
    if (u.includes("image-conversion")) {
      if (method === "POST") return json({ status: 200, data: { task_id: "conv-1" } });
      return json({ status: 200, data: { state: 1, progress: 100, image: `${OSS_HOST}/out.png` } });
    }
    if (u.startsWith(`${OSS_HOST}/`)) {
      return { ok: true, status: 200, arrayBuffer: async () => PNG, headers: { get: () => "image/png" } };
    }
    return json({ status: 402, message: `未模拟：${method} ${u}` });
  });

  const started = Date.now();
  const res = await withEnv({ PWISH_TOKEN: TOKEN, PWISH_API_BASE: "http://127.0.0.1:1/api" }, () =>
    capture(() => main(["convert", a, "--format", "png", "-o", outDir])),
  );
  const elapsed = Date.now() - started;
  assert.equal(res.code, 0, res.out);
  assert.ok(elapsed < 1500, `免费工具的额度回读不该等 1.8s，实际 ${elapsed}ms`);
});



test("--json 输出里带 quota 字段（before/remain/spent/stale）", async (t) => {
  const { outDir, a } = setup(t);
  const api = fakeApi({ answerFor: () => "out.png" });
  setFetch(api.impl);
  const res = await withEnv({ PWISH_TOKEN: TOKEN, PWISH_API_BASE: "http://127.0.0.1:1/api" }, () =>
    capture(() => main(["cutout", a, "-o", outDir, "--json"])),
  );
  assert.equal(res.code, 0, res.out);
  const payload = JSON.parse(res.out);
  assert.ok(payload.quota, "JSON 载荷里必须有 quota 字段");
  for (const field of ["before", "remain", "spent", "stale"]) {
    assert.ok(field in payload.quota, `quota 里缺少 ${field}`);
  }
  assert.equal(typeof payload.quota.stale, "boolean");
});

test("进度相同不重复打，变化时才打（以前每 3s 刷一行同样的 40%）", async () => {
  const { createProgressReporter } = await import("../src/output.js");
  const lines = [];
  const orig = process.stderr.write.bind(process.stderr);
  process.stderr.write = (c) => {
    lines.push(String(c));
    return true;
  };
  try {
    const report = createProgressReporter({ everyMs: 60_000 });
    report("task-1", 40);
    report("task-1", 40);
    report("task-1", 40);
    assert.equal(lines.length, 1, `同样的 40% 只该打一行，实际 ${lines.length}`);
    report("task-1", 70);
    assert.equal(lines.length, 2, "进度变化要打出来");
    report("task-2", 40);
    assert.equal(lines.length, 3, "不同任务各自独立计");
  } finally {
    process.stderr.write = orig;
  }
});
