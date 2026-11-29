import assert from "node:assert/strict";
import test from "node:test";
import { main } from "../src/cli.js";
import { UserError } from "../src/config.js";
import { setSink } from "../src/output.js";
import { resetFetch, setFetch } from "../src/net.js";

/**
 * `--json` 契约：stdout 必须只有一份 JSON，进度/提示一律走 stderr。
 * 脚本（jq / Python）直接管道消费 stdout 时，混进一行提示就整体解析失败。
 */

const TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";

function json(obj) {
  return { ok: true, status: 200, text: async () => JSON.stringify(obj) };
}

function fakeApi() {
  return async (url) => {
    const u = String(url);
    if (u.includes("vips/all-free-counts")) {
      return json({
        status: 200,
        data: { vip: "0", segmentation_login_num: "10", llm_chat_num_general: "3", free_point: 0, all_free_point: 0 },
      });
    }
    if (u.includes("image/conversations")) return json({ status: 200, data: { total: 0, page: 1, items: [] } });
    if (u.includes("task-queue")) {
      return json({ status: 200, data: { task_queue_status: "running", running_count: 0, queued_count: 0 } });
    }
    throw new Error(`未模拟：${u}`);
  };
}

async function captured(argv) {
  let out = "";
  setSink((chunk) => {
    out += chunk;
  });
  const saved = { token: process.env.PWISH_TOKEN, base: process.env.PWISH_API_BASE };
  process.env.PWISH_TOKEN = TOKEN;
  process.env.PWISH_API_BASE = "http://127.0.0.1:1/api";
  try {
    const code = await main(argv);
    return { code: code ?? 0, out };
  } catch (err) {
    if (err instanceof UserError) return { code: 2, out };
    throw err;
  } finally {
    setSink(null);
    if (saved.token === undefined) delete process.env.PWISH_TOKEN;
    else process.env.PWISH_TOKEN = saved.token;
    if (saved.base === undefined) delete process.env.PWISH_API_BASE;
    else process.env.PWISH_API_BASE = saved.base;
  }
}

for (const argv of [
  ["models", "--json"],
  ["quota", "--json"],
  ["whoami", "--json"],
  ["history", "--json"],
  ["queue", "--json"],
]) {
  test(`${argv[0]} --json 的 stdout 是纯净 JSON`, async (t) => {
    setFetch(fakeApi());
    t.after(resetFetch);
    const { code, out } = await captured(argv);
    assert.equal(code, 0, out);
    // 必须是完整 JSON：解析失败说明混入了提示文字
    const parsed = JSON.parse(out);
    assert.equal(typeof parsed, "object");
    assert.ok(out.trim().startsWith("{") || out.trim().startsWith("["), `开头不是 JSON：${out.slice(0, 60)}`);
  });
}
