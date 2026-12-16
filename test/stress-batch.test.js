import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { main } from "../src/cli.js";
import { setSink } from "../src/output.js";
import { resetFetch, setFetch } from "../src/net.js";

/**
 * 并发压测（假服务，零网络零额度）：验证
 *  - 同时在飞的建任务请求不超过 --concurrency
 *  - 12 张图全部产出、文件名互不冲突、没有残留 .part
 *  - 单张失败不影响其它张
 *  - 额度耗尽后剩下的任务立即跳过，不再继续打服务端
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

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function fakeService({ latencyMs = 15, failFor = () => false, quotaErrorFor = () => false } = {}) {
  const stats = { inFlight: 0, maxInFlight: 0, tasks: 0 };
  let seq = 0;
  const impl = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    const parsed = new URL(u);
    const body = typeof init.body === "string" ? safeJson(init.body) : null;

    if (u.includes("vips/all-free-counts")) return json({ status: 200, data: { vip: "0", segmentation_login_num: "100" } });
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
    if (parsed.pathname.endsWith("/tasks/login/segmentation") && method === "POST") {
      stats.tasks += 1;
      stats.inFlight += 1;
      stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
      const taskNo = stats.tasks;
      try {
        await delay(latencyMs);
        if (quotaErrorFor(taskNo)) {
          // 实测真实响应：状态码 15546 → CREDIT_NOT_ENOUGH（幽灵模特额度 0 时就是这个）
          return json({ status: 15546, message: "insufficient VIP balance" });
        }
        const id = `t-${taskNo}`;
        return json({ status: 200, data: { task_id: id } });
      } finally {
        stats.inFlight -= 1;
      }
    }
    if (parsed.pathname.includes("/tasks/login/segmentation/")) {
      const id = parsed.pathname.split("/").pop();
      if (failFor(id)) return json({ status: 200, data: { task_id: id, state: -1, error: "任务失败" } });
      return json({ status: 200, data: { task_id: id, state: 1, progress: 100, image: `${OSS}/${id}.png` } });
    }
    throw new Error(`未模拟：${method} ${u}`);
  };
  return { impl, stats };
}

function safeJson(t) {
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
}

function workspace(t, count) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-stress-"));
  const photos = path.join(dir, "photos");
  const outDir = path.join(dir, "out");
  fs.mkdirSync(photos);
  for (let i = 0; i < count; i += 1) fs.writeFileSync(path.join(photos, `p${String(i).padStart(2, "0")}.png`), PNG);
  t.after(() => {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { photos, outDir };
}

async function runCLI(argv) {
  let out = "";
  setSink((chunk) => {
    out += chunk;
  });
  const saved = { token: process.env.PWISH_TOKEN, base: process.env.PWISH_API_BASE };
  process.env.PWISH_TOKEN = TOKEN;
  process.env.PWISH_API_BASE = "http://127.0.0.1:1/api";
  try {
    return { code: (await main(argv)) ?? 0, out };
  } finally {
    setSink(null);
    if (saved.token === undefined) delete process.env.PWISH_TOKEN;
    else process.env.PWISH_TOKEN = saved.token;
    if (saved.base === undefined) delete process.env.PWISH_API_BASE;
    else process.env.PWISH_API_BASE = saved.base;
  }
}

test("并发 4 跑 12 张：在飞请求不超过 4，全部产出且文件名不冲突", async (t) => {
  const { photos, outDir } = workspace(t, 12);
  const api = fakeService({ latencyMs: 20 });
  setFetch(api.impl);

  const { code, out } = await runCLI(["batch", "cutout", photos, "-o", outDir, "--concurrency", "4", "--json"]);
  assert.equal(code, 0, out);

  assert.equal(api.stats.tasks, 12, "应建 12 个任务");
  assert.ok(api.stats.maxInFlight <= 4, `并发超过上限：${api.stats.maxInFlight}`);
  assert.ok(api.stats.maxInFlight >= 2, `并发没有生效（最大只有 ${api.stats.maxInFlight}）`);

  const payload = JSON.parse(out);
  assert.equal(payload.ok, 12);
  assert.equal(payload.partial, 0);
  assert.equal(payload.failed, 0);

  const files = fs.readdirSync(outDir);
  assert.equal(files.length, 12, `应有 12 个文件，实际 ${files.length}`);
  assert.equal(new Set(files).size, 12, "文件名不应重复");
  assert.ok(files.every((f) => !f.endsWith(".part")), "不应残留 .part 临时文件");
});

test("并发下单张失败只影响自己，其它照常产出", async (t) => {
  const { photos, outDir } = workspace(t, 6);
  const api = fakeService({ latencyMs: 10, failFor: (id) => id === "t-3" });
  setFetch(api.impl);

  const { code, out } = await runCLI(["batch", "cutout", photos, "-o", outDir, "--concurrency", "3", "--json"]);
  assert.equal(code, 1, "有失败时退出码 1");
  const payload = JSON.parse(out);
  assert.equal(payload.total, 6);
  assert.equal(payload.failed, 1);
  assert.equal(payload.ok, 5);
  assert.equal(payload.partial, 0);
  assert.equal(fs.readdirSync(outDir).length, 5);
});

test("额度耗尽后立即停手，剩下的任务不再打服务端", async (t) => {
  const { photos, outDir } = workspace(t, 12);
  // 第 3 个建任务请求开始返回额度不足
  const api = fakeService({ latencyMs: 10, quotaErrorFor: (no) => no >= 3 });
  setFetch(api.impl);

  const { code, out } = await runCLI(["batch", "cutout", photos, "-o", outDir, "--concurrency", "2", "--json"]);
  // 额度耗尽统一给 5（与单图一致）：脚本看到 5 知道该充值/换模型，看到 1 会以为任务坏了
  assert.equal(code, 5);
  const payload = JSON.parse(out);
  assert.ok(payload.failed >= 1, "应有失败项");
  assert.ok(payload.skipped > 0, `应有跳过的任务，实际 skipped=${payload.skipped}`);
  assert.ok(api.stats.tasks < 12, `额度耗尽后不该继续建任务，实际建了 ${api.stats.tasks} 个`);
  // 三类互斥（partial 单列），加上跳过要等于总数
  assert.equal(payload.ok + payload.partial + payload.failed + payload.skipped, 12, "总数应该闭合");
});
