import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "../src/api.js";
import { resolveTask, taskImageUrls, TOOL_TASK_ENDPOINTS } from "../src/tasks.js";
import { setFetch, resetFetch } from "../src/net.js";

/**
 * 真实用户旅程里发现的 bug：
 * 刚跑完的抠图任务，`pwish task <id>` 报「未找到 / 已过期」，但其实它还活着。
 *
 * 根因：工具任务不在对话消息表里，`/image-messages` 会回 state=15021 占位；
 * 正确的查询入口是各个工具自己的轮询接口（`/segmentation/<id>` 等）。
 *
 * 这些用例用注入 fetch 的假服务，不消耗额度。
 */

const TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";

function clientWith(handler) {
  setFetch(handler);
  return createClient({ token: TOKEN, base: "http://127.0.0.1:1/api" });
}

const ok = (data) => ({
  ok: true,
  status: 200,
  text: async () => JSON.stringify({ status: 200, data }),
  headers: { get: () => null },
});
const err = (status, body) => ({
  ok: false,
  status,
  text: async () => JSON.stringify(body),
  headers: { get: () => null },
});

test("resolveTask 在对话接口查不到时，用工具轮询接口反查到任务", async (t) => {
  t.after(() => resetFetch());
  const id = "04b9e90f-1920-499e-bd5a-08f77d40cfd2";
  const client = clientWith(async (url) => {
    const p = new URL(String(url)).pathname;
    if (p.includes("image-messages/batch")) {
      // 对话接口只给 state=15021 占位，没有 message_id/task_id
      return ok({ items: { [id]: { state: 15021, error: "task request exceed time" } } });
    }
    if (p.includes("image-messages/")) return err(200, { status: 20001, message: "不存在" });
    if (p.includes("suite/task")) return err(200, { status: 15021, message: "not found" });
    if (p.endsWith(`/segmentation/${id}`)) {
      return ok({ task_id: id, state: 1, progress: 100, image: "https://x.example/a.png" });
    }
    return err(200, { status: 15002, message: "task id error" });
  });

  const found = await resolveTask(client, id);
  assert.equal(found.kind, "tool");
  assert.equal(found.tool, "cutout");
  assert.deepEqual(taskImageUrls(found), ["https://x.example/a.png"]);
});

test("工具任务结果里没有 answer 时也能取出 URL（image / image_N / images 数组）", async () => {
  const { taskImageUrls } = await import("../src/tasks.js");
  assert.deepEqual(taskImageUrls({ kind: "tool", item: { image: "https://x/one.png" } }), ["https://x/one.png"]);
  assert.deepEqual(taskImageUrls({ kind: "tool", item: { images: ["https://x/a.png", "https://x/b.png"] } }), [
    "https://x/a.png",
    "https://x/b.png",
  ]);
  assert.deepEqual(taskImageUrls({ kind: "tool", item: { answer: [{ file: "https://x/z.png" }] } }), [
    "https://x/z.png",
  ]);
});

test("所有 14 个工具都有反查接口；复用接口只查一次", async (t) => {
  t.after(() => resetFetch());
  const id = "abcd-1234";
  const queried = [];
  const client = clientWith(async (url) => {
    const p = new URL(String(url)).pathname;
    if (p.includes("image-messages")) return err(200, { status: 15021 });
    if (p.includes("suite/task") || p.includes("conversation")) return err(200, { status: 15021 });
    const match = Object.entries(TOOL_TASK_ENDPOINTS).find(([, ep]) => p.endsWith(`/${ep}/${id}`));
    if (match) {
      queried.push(match[1]);
      if (match[1] === "tasks/login/external/gem-image-edit") {
        return ok({ task_id: id, state: 1, image: "https://x/gem.png" });
      }
      return err(200, { status: 15002 });
    }
    return err(200, { status: 15002 });
  });

  // 多个工具共用一个 gem-image-edit 接口，反查时不能重复打
  const found = await resolveTask(client, id);
  assert.equal(found.kind, "tool");
  assert.equal(queried.filter((e) => e === "tasks/login/external/gem-image-edit").length, 1);
});

test("id 形态校验：UUID 与纯数字放行，截断短码拒绝", async () => {
  const { looksLikeTaskId } = await import("../src/cli.js");
  assert.equal(looksLikeTaskId("b402abf1"), false, "8 位短码不是完整 id");
  assert.equal(looksLikeTaskId("97d3a0ba-0902-4164-bfaa-38c45c1c9101"), true);
  assert.equal(looksLikeTaskId("785218"), true, "格式转换是纯数字 id");
  assert.equal(looksLikeTaskId("yes"), false);
});

test("工具接口并发探测：不命中时也不会串行拖成十几秒", async (t) => {
  t.after(() => resetFetch());
  // 每个接口都假装慢 120ms；串行 12 个接口要 1.4s，并发应接近 120ms
  const client = clientWith(async (url) => {
    const p = new URL(String(url)).pathname;
    await new Promise((r) => setTimeout(r, 120));
    if (p.includes("image-messages")) return err(200, { status: 15021 });
    return err(200, { status: 15002 });
  });
  const started = Date.now();
  const found = await resolveTask(client, "11111111-1111-4111-8111-111111111111");
  const elapsed = Date.now() - started;
  assert.equal(found, null);
  assert.ok(elapsed < 900, `并发探测应远快于串行，实际 ${elapsed}ms`);
});
