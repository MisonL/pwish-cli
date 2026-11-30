import assert from "node:assert/strict";
import test from "node:test";
import { resolveTask, taskImageUrls } from "../src/tasks.js";

/** 极简假 client：按 path 返回预置响应，模拟三种任务来源。 */
function fakeClient(routes) {
  return {
    async request(path) {
      const key = Object.keys(routes).find((k) => path.startsWith(k));
      if (!key) throw new Error(`unexpected path ${path}`);
      const route = routes[key];
      if (route.throw) throw new Error(route.throw);
      return { status: 200, data: route.data };
    },
  };
}

test("resolveTask 忽略批量接口对未知 id 返回的 15021 占位对象", async () => {
  const client = fakeClient({
    "tasks/login/image-messages/batch": {
      data: { items: { abc: { state: 15021, message_id: "", task_id: "", answer: null } } },
    },
    "tasks/login/suite/": { throw: "TASK_EXPIRED" },
    "image/conversations/": { throw: "not found" },
  });
  assert.equal(await resolveTask(client, "abc"), null);
});

test("resolveTask 能识别对话式任务", async () => {
  const client = fakeClient({
    "tasks/login/image-messages/batch": {
      data: { items: { t1: { message_id: "t1", state: 1, answer: [{ file: "https://cdn.example.com/a.png" }] } } },
    },
  });
  const resolved = await resolveTask(client, "t1");
  assert.equal(resolved.kind, "image");
  assert.deepEqual(taskImageUrls(resolved), ["https://cdn.example.com/a.png"]);
});

test("resolveTask 能识别套图/详情图任务并按场景取图", async () => {
  const client = fakeClient({
    "tasks/login/image-messages/batch": { throw: "not an image task" },
    "tasks/login/suite/": {
      data: {
        state: 1,
        items: {
          poster: { answer: [{ file: "https://cdn.example.com/p.png" }] },
          feature: { answer: [{ file: "https://cdn.example.com/f.png" }] },
        },
      },
    },
  });
  const resolved = await resolveTask(client, "s1");
  assert.equal(resolved.kind, "suite");
  assert.deepEqual(taskImageUrls(resolved), ["https://cdn.example.com/p.png", "https://cdn.example.com/f.png"]);
});

test("resolveTask 回退到会话并平铺取图", async () => {
  const client = fakeClient({
    "tasks/login/image-messages/batch": { throw: "not an image task" },
    "tasks/login/suite/": { throw: "expired" },
    "image/conversations/": {
      data: { items: [{ answer: [{ file: "https://cdn.example.com/c1.png" }] }, { answer: [{ file: "https://cdn.example.com/c2.png" }] }] },
    },
  });
  const resolved = await resolveTask(client, "conv1");
  assert.equal(resolved.kind, "conversation");
  assert.equal(taskImageUrls(resolved).length, 2);
});

// ---- message_id 解析（`pwish show` 给出的是 message_id，task/download 也要认） ----

test("批量接口占位后，单条消息接口能兜住 message_id", async () => {
  const client = fakeClient({
    "tasks/login/image-messages/batch": { data: { items: { "m-1": { state: 15021, message_id: "", task_id: "" } } } },
    "tasks/login/image-messages/": { data: { message_id: "m-1", status: 1, answer: [{ file: "https://x/a.png" }] } },
  });
  const resolved = await resolveTask(client, "m-1");
  assert.equal(resolved.kind, "image");
  assert.equal(resolved.item.message_id, "m-1");
});

test("过期任务（TASK_EXPIRED）不崩溃，返回 null", async () => {
  const client = fakeClient({
    "tasks/login/image-messages/batch": { data: { items: {} } },
    "tasks/login/image-messages/": { throw: "任务已过期（超过 1 小时）（TASK_EXPIRED）" },
    "tasks/login/suite/": { throw: "TASK_EXPIRED" },
    "image/conversations/": { throw: "not found" },
  });
  assert.equal(await resolveTask(client, "m-1"), null);
});

test("单条消息接口优先于套图与会话（避免多余请求）", async () => {
  const client = fakeClient({
    "tasks/login/image-messages/batch": { data: { items: {} } },
    "tasks/login/image-messages/": { data: { message_id: "m-2", answer: [{ file: "https://x/b.png" }] } },
  });
  const resolved = await resolveTask(client, "m-2");
  assert.equal(resolved.kind, "image");
  assert.equal(resolved.item.message_id, "m-2");
});

test("token 失效不能被伪装成「任务不存在」", async () => {
  const { resolveTask } = await import("../src/tasks.js");
  const client = {
    request: async () => {
      const err = new Error("token 无效或已过期，请重新登录");
      err.code = "UNAUTHORIZED";
      throw err;
    },
  };
  await assert.rejects(() => resolveTask(client, "abc"), (err) => {
    assert.equal(err.code, "UNAUTHORIZED", "登录态问题必须原样抛出，让人知道该重新登录");
    assert.doesNotMatch(err.message, /不存在/);
    return true;
  });
});
