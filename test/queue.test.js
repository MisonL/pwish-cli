import assert from "node:assert/strict";
import test from "node:test";
import { main } from "../src/cli.js";
import { setSink } from "../src/output.js";
import { resetFetch, setFetch } from "../src/net.js";

/** `pwish queue` 要能把「排队中」的任务列出来，而不只是给个数字。 */

const TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";

function fakeQueue(data) {
  return async (url) => {
    if (String(url).includes("task-queue")) return { ok: true, status: 200, text: async () => JSON.stringify({ status: 200, data }) };
    throw new Error(`未模拟：${url}`);
  };
}

async function runQueue(t, data) {
  setFetch(fakeQueue(data));
  t.after(resetFetch);
  let out = "";
  setSink((chunk) => {
    out += chunk;
  });
  const saved = { token: process.env.PWISH_TOKEN, base: process.env.PWISH_API_BASE };
  process.env.PWISH_TOKEN = TOKEN;
  process.env.PWISH_API_BASE = "http://127.0.0.1:1/api";
  try {
    const code = await main(["queue"]);
    return { code: code ?? 0, out };
  } finally {
    setSink(null);
    if (saved.token === undefined) delete process.env.PWISH_TOKEN;
    else process.env.PWISH_TOKEN = saved.token;
    if (saved.base === undefined) delete process.env.PWISH_API_BASE;
    else process.env.PWISH_API_BASE = saved.base;
  }
}

test("空队列时给出明确的「没有任务」提示，而不是只甩一行 0", async (t) => {
  const { code, out } = await runQueue(t, {
    task_queue_status: "running",
    running_count: 0,
    queued_count: 0,
    running_list: null,
    queued_list: null,
  });
  assert.equal(code, 0);
  assert.match(out, /没有运行中或排队的任务/);
});

test("有排队任务时逐条列出（带序号与提示词）", async (t) => {
  const { code, out } = await runQueue(t, {
    task_queue_status: "running",
    running_count: 1,
    queued_count: 2,
    running_list: [{ message_id: "m-run", queue_status: 1, dispatch_status: 2, prompt: "正在出的图" }],
    queued_list: [
      { message_id: "m-1", prompt: "第一张待出" },
      { task_id: "t-2", prompt: "第二张待出" },
    ],
  });
  assert.equal(code, 0);
  assert.match(out, /运行中：/);
  assert.match(out, /m-run/);
  assert.match(out, /排队中（按顺序）：/);
  assert.match(out, /1\.\s*m-1\s+第一张待出/);
  assert.match(out, /2\.\s*t-2\s+第二张待出/);
});

test("字段缺失时不会崩，id 退化为 ?", async (t) => {
  const { code, out } = await runQueue(t, {
    task_queue_status: "running",
    queued_count: 1,
    queued_list: [{ prompt: "没有 id 的任务" }],
  });
  assert.equal(code, 0);
  assert.match(out, /\?/);
});
