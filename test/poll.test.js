import assert from "node:assert/strict";
import test from "node:test";
import { pollTask } from "../src/tasks.js";

const fast = { intervalMs: 1, timeoutMs: 2000 };

test("pollTask 在 state=1 时返回结果", async () => {
  let n = 0;
  const data = await pollTask(
    async () => {
      n += 1;
      return n < 3 ? { state: 0, progress: 10 } : { state: 1, progress: 100, image: "x.png" };
    },
    fast,
  );
  assert.equal(data.state, 1);
  assert.equal(n, 3);
});

test("pollTask 容忍偶发查询失败", async () => {
  let n = 0;
  const data = await pollTask(
    async () => {
      n += 1;
      if (n < 3) throw new Error("socket hang up");
      return { state: 1, progress: 100 };
    },
    fast,
  );
  assert.equal(data.state, 1);
});

test("pollTask 连续失败到上限后抛出原始错误", async () => {
  await assert.rejects(
    () =>
      pollTask(
        async () => {
          throw new Error("网络请求失败");
        },
        { ...fast, maxConsecutiveErrors: 2 },
      ),
    /网络请求失败/,
  );
});

test("pollTask 遇到 state<0 立即失败并带原因", async () => {
  await assert.rejects(() => pollTask(async () => ({ state: -1, error: "task failed" }), fast), /任务失败（state=-1）：task failed/);
});

test("pollTask 超时给出可执行提示", async () => {
  await assert.rejects(
    () => pollTask(async () => ({ state: 0, progress: 5 }), { intervalMs: 2, timeoutMs: 30 }),
    /等待超时.*pwish task/,
  );
});

test("pollTask 把已用时长透传给 onProgress", async () => {
  const seen = [];
  await pollTask(
    async () => ({ state: 1, progress: 100 }),
    { ...fast, onProgress: (p) => seen.push(p) },
  );
  assert.equal(seen.length, 1);
  assert.equal(typeof seen[0].elapsedMs, "number");
});

test("任务失败时保留业务错误码，批量模式才能识别额度耗尽", async () => {
  const { pollTask } = await import("../src/tasks.js");
  await assert.rejects(
    () =>
      pollTask(async () => ({ state: 15546, code: "CREDIT_NOT_ENOUGH", error: "insufficient VIP balance" }), {
        intervalMs: 2,
        timeoutMs: 200,
      }),
    (err) => {
      assert.equal(err.code, "CREDIT_NOT_ENOUGH", "错误码不能丢，否则批量会继续建任务");
      assert.match(err.message, /算粒不足|额度/);
      return true;
    },
  );
});

test("state=15021 立即判失败并说明已过期，而不是等到超时", async () => {
  const { pollTask } = await import("../src/tasks.js");
  const started = Date.now();
  await assert.rejects(
    () => pollTask(async () => ({ state: 15021 }), { intervalMs: 2, timeoutMs: 5000 }),
    /已过期/,
  );
  assert.ok(Date.now() - started < 1000, "应该立即失败，不该轮询到超时");
});

test("连续网络错误放弃时，带上已观测到的任务状态（别让用户只能重跑）", async () => {
  const { pollTask } = await import("../src/tasks.js");
  let calls = 0;
  await assert.rejects(
    () =>
      pollTask(
        async () => {
          calls += 1;
          // 第一次给一个「还在跑」的状态，之后连续报网络错误
          if (calls === 1) return { task_id: "t-1", state: 0, progress: 42 };
          const err = new Error("fetch failed");
          err.code = "NETWORK_ERROR";
          throw err;
        },
        { intervalMs: 1, timeoutMs: 5000, maxConsecutiveErrors: 3 },
      ),
    (err) => {
      assert.equal(err.code, "NETWORK_ERROR");
      assert.ok(err.payload, "要挂上最后一次观测，否则任务 id 和进度全丢");
      assert.equal(err.payload.task_id, "t-1");
      assert.equal(err.payload.progress, 42);
      return true;
    },
  );
});
