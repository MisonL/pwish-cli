import assert from "node:assert/strict";
import test from "node:test";
import { describeApiError } from "../src/api.js";

test("describeApiError 用中文语义替换已知错误码", () => {
  const credit = describeApiError(15546, { message: "use count exceed" });
  assert.equal(credit.code, "CREDIT_NOT_ENOUGH");
  assert.match(credit.message, /算粒不足/);
  assert.match(credit.message, /use count exceed/);

  const unauth = describeApiError(401);
  assert.equal(unauth.code, "UNAUTHORIZED");
  assert.match(unauth.message, /重新执行 `pwish login`/);
});

test("describeApiError 对未知状态码保留原始信息", () => {
  const unknown = describeApiError(15599, { message: "something odd" });
  assert.equal(unknown.code, "API_15599");
  assert.match(unknown.message, /接口返回 15599/);
  assert.match(unknown.message, /something odd/);
});

test("describeApiError 在没有服务端 message 时也不产生空尾巴", () => {
  assert.equal(describeApiError(15500).message.includes(" · "), false);
  assert.equal(describeApiError(401).message.includes(" · "), false);
});

test("describeApiError 负数码同样映射（-16 / -30）", () => {
  assert.equal(describeApiError(-16).code, "IMAGE_POLICY_VIOLATION");
  assert.equal(describeApiError(-30).code, "INVALID_WORDS");
  assert.match(describeApiError(-30).message, /违禁词/);
});

test("GET 网络错误会重试，POST 不会重试", async () => {
  const { createClient } = await import("../src/api.js");
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls.push(url);
    throw Object.assign(new Error("socket hang up"), { name: "TypeError" });
  };
  try {
    const client = createClient({ token: "v2,1,482,deadbeefdeadbeefdeadbeefdeadbeef", apiBase: "https://example.test" });
    await assert.rejects(() => client.request("image/conversations"), /网络请求失败/);
    const getCalls = calls.length;
    assert.equal(getCalls, 2, "GET 默认 1 次 + 1 次重试（3 次 × 60s 会让只读命令静默挂 180s）");

    calls.length = 0;
    await assert.rejects(() => client.request("tasks/login/suite", { method: "POST", body: {} }), /网络请求失败/);
    assert.equal(calls.length, 1, "POST 只发一次");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("GET 遇到 502 会重试，POST 不会", async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    calls.push(opts?.method || "GET");
    return {
      ok: false,
      status: 502,
      text: async () => JSON.stringify({ status: 502, message: "bad gateway" }),
    };
  };
  try {
    const { createClient } = await import("../src/api.js");
    const client = createClient({ token: "v2,10000001,482,0123456789abcdef0123456789abcdef" });
    await assert.rejects(() => client.request("vips/all-free-counts"));
    assert.equal(calls.length, 2, "GET 默认重试 1 次（共 2 次请求）");

    calls.length = 0;
    await assert.rejects(() => client.request("tasks/login/scale", { method: "POST", body: {} }));
    assert.equal(calls.length, 1, "POST 不重试");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("网关 502 回 HTML 错误页时也会重试（真实故障形态）", async () => {
  const { createClient, isRetryable } = await import("../src/api.js");
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    calls.push(1);
    // 关键：HTML 错误页没有 JSON body，err.payload 为空，只能看 HTTP 状态
    return { ok: false, status: 502, text: async () => "<html><body>502 Bad Gateway</body></html>" };
  };
  try {
    const client = createClient({ token: "v2,1,482,deadbeefdeadbeefdeadbeefdeadbeef", apiBase: "https://example.test" });
    await assert.rejects(() => client.request("vips/all-free-counts"), /响应不是 JSON/);
    assert.equal(calls.length, 2, "HTML 502 也要重试一次");
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(isRetryable({ code: "BAD_RESPONSE", status: 503 }), true);
  assert.equal(isRetryable({ code: "BAD_RESPONSE", status: 400 }), false);
  assert.equal(isRetryable({ code: "NETWORK_ERROR" }), true);
});

test("响应体是字面量 null 时给出可读错误，而不是 TypeError", async () => {
  const { createClient } = await import("../src/api.js");
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => "null" });
  try {
    const client = createClient({ token: "v2,1,482,deadbeefdeadbeefdeadbeefdeadbeef", apiBase: "https://example.test" });
    await assert.rejects(() => client.request("vips/all-free-counts"), (err) => {
      assert.equal(err.code, "BAD_RESPONSE");
      assert.doesNotMatch(err.message, /TypeError|Cannot read/);
      return true;
    });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("业务码包在 5xx 里时不当网络错误重试", async () => {
  const { isRetryable, ApiError } = await import("../src/api.js");
  // 站点对「算粒不足」「服务端处理失败」回的是 HTTP 5xx + body.status=15xxx
  const quota = new ApiError("算粒不足", { status: 500, code: "CREDIT_NOT_ENOUGH" });
  assert.equal(isRetryable(quota), false, "重试 15546 不会让额度变多");
  const server = new ApiError("服务端处理失败", { status: 500, code: "SERVER_ERROR" });
  assert.equal(isRetryable(server), false, "15028 的文案就是「重试通常无效」");
  // 真正的传输层错误仍然可重试
  assert.equal(isRetryable(new ApiError("网关错误", { status: 502, code: "BAD_RESPONSE" })), true);
  assert.equal(isRetryable(new ApiError("限流", { status: 429, code: "API_429" })), true);
  const net = new Error("boom");
  net.code = "NETWORK_ERROR";
  assert.equal(isRetryable(net), true);
});

test("Retry-After 超过自动重试上限：不重试，把等待时长告诉用户", async () => {
  // 以前 Retry-After 被硬截到 30 秒：服务端说「等 5 分钟」，我们还是 30 秒后就补一枪，
  // 白跑一次还多占一次请求配额。现在超过上限直接失败并说明。
  const { resetFetch, setFetch } = await import("../src/net.js");
  const { createClient } = await import("../src/api.js");
  let calls = 0;
  setFetch(async () => {
    calls += 1;
    return {
      ok: false,
      status: 429,
      headers: { get: (k) => (String(k).toLowerCase() === "retry-after" ? "300" : null) },
      text: async () => JSON.stringify({ status: 429, message: "too many" }),
    };
  });
  try {
    const client = createClient({ token: "v2,10000001,482,0123456789abcdef0123456789abcdef" });
    await assert.rejects(
      () => client.request("/x"),
      (err) => {
        assert.match(err.message, /约 300 秒后再试/, `消息要说明等待时长：${err.message}`);
        assert.match(err.message, /超过自动重试上限/);
        return true;
      },
    );
    assert.equal(calls, 1, "不该再补一次请求");
  } finally {
    resetFetch();
  }
});
