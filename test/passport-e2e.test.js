import assert from "node:assert/strict";
import test from "node:test";
import { resetFetch, setFetch } from "../src/net.js";
import { loginWithPassword, pollWechatQr, requestWechatQr, describeStatus } from "../src/passport.js";

/**
 * 登录链路端到端（假 passport 服务，零真实请求）。
 *
 * 这些函数此前完全没被测过：只有 describeStatus 的文案映射有单测，
 * 原因是它们用裸 fetch（setFetch 注入不进去）。改走 netFetch 之后才能覆盖。
 */

const TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";

function fakePassport(handler) {
  const calls = [];
  setFetch(async (url, init) => {
    const u = new URL(String(url));
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ path: u.pathname, query: Object.fromEntries(u.searchParams), method: init?.method, body, headers: init?.headers });
    const payload = handler(u, body);
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
  });
  return calls;
}

test("手机号登录：走 login/telephone，密码只进 POST body", async (t) => {
  const calls = fakePassport(() => ({ status: 200, data: { api_token: TOKEN, user_id: 10000001 } }));
  t.after(() => resetFetch());

  const out = await loginWithPassword({ account: "13800138000", password: "s3cret" });
  assert.equal(out.token, TOKEN);
  assert.equal(out.userId, 10000001);

  const call = calls[0];
  assert.equal(call.path, "/base/passport/v2/login/telephone");
  assert.equal(call.method, "POST");
  assert.deepEqual(call.body, { telephone: "13800138000", password: "s3cret" });
  assert.equal(call.query.product_id, "482");
  assert.equal(call.query.language, "zh");
  assert.ok(!JSON.stringify(call.query).includes("s3cret"), "密码不能出现在 URL/query 里");
  assert.equal(call.headers.Origin, "https://picwish.cn", "passport 校验来源");
});

test("邮箱登录：走 login/email，字段名是 account", async (t) => {
  const calls = fakePassport(() => ({ status: 200, data: { api_token: TOKEN, user_id: 7 } }));
  t.after(() => resetFetch());

  await loginWithPassword({ account: "a@b.com", password: "pw" });
  assert.equal(calls[0].path, "/base/passport/v2/login/email");
  assert.deepEqual(calls[0].body, { account: "a@b.com", password: "pw" });
});

test("账号/密码格式本地拦截，不发请求", async (t) => {
  const calls = fakePassport(() => {
    throw new Error("不该发请求");
  });
  t.after(() => resetFetch());

  await assert.rejects(() => loginWithPassword({ account: "abc", password: "pw" }), /手机号或邮箱/);
  await assert.rejects(() => loginWithPassword({ account: "13800138000", password: "" }), /密码/);
  assert.equal(calls.length, 0);
});

test("账号密码错误时给出可读文案，不泄漏原始响应", async (t) => {
  fakePassport(() => ({ status: 10001, message: "password incorrect" }));
  t.after(() => resetFetch());

  await assert.rejects(() => loginWithPassword({ account: "13800138000", password: "wrong" }), (err) => {
    assert.ok(err.code, "要有可判定的错误码");
    assert.doesNotMatch(err.message, /password incorrect/, "原始英文响应不该直接甩给用户");
    // 原始响应只挂在 payload 上（供 PWISH_DEBUG 排障），不进给人看的 message
    assert.ok(!String(err.message).includes("password incorrect"), "用户文案不能含服务端英文原文");
    return true;
  });
});

test("微信二维码：申请 → 等待 → 拿到 token", async (t) => {
  let polls = 0;
  const calls = fakePassport((u) => {
    // 注意 /login/qrcode 也以 /qrcode 结尾，必须精确匹配申请接口
    if (u.pathname.endsWith("/v2/qrcode")) {
      return { status: 200, data: { hash_key: "hk-1", url: "https://example.test/qr.png" } };
    }
    // login/qrcode：第一次还没扫，第二次拿到 token
    polls += 1;
    if (polls === 1) return { status: 11314 };
    return { status: 200, data: { api_token: TOKEN, user_id: 42 } };
  });
  t.after(() => resetFetch());

  const qr = await requestWechatQr();
  assert.deepEqual(qr, { hashKey: "hk-1", qrUrl: "https://example.test/qr.png" });
  assert.equal(calls[0].body.client_id, "wxd6d7038d8f2449ea", "微信开放平台 app id");

  const waiting = await pollWechatQr("hk-1");
  assert.equal(waiting.status, "waiting", "11314 是「还没扫」");

  const done = await pollWechatQr("hk-1");
  assert.equal(done.status, "ok");
  assert.equal(done.token, TOKEN);
  assert.equal(done.userId, 42);
});

test("二维码失效时明确报错，而不是一直等", async (t) => {
  fakePassport(() => ({ status: 11308 }));
  t.after(() => resetFetch());
  await assert.rejects(() => pollWechatQr("hk"), /已失效/);
});

test("二维码接口没返回内容时报错", async (t) => {
  fakePassport(() => ({ status: 200, data: {} }));
  t.after(() => resetFetch());
  await assert.rejects(() => requestWechatQr(), /无法获取微信二维码/);
});

test("describeStatus 覆盖常见状态码", () => {
  assert.match(describeStatus(200), /./);
  assert.match(describeStatus(10001), /./);
  assert.match(describeStatus(-1, "兜底文案"), /兜底文案/);
});

test("登录超时按文档给退出码 1（不是参数错误 2）", async () => {
  const { spawn } = await import("node:child_process");
  const path = await import("node:path");
  const bin = path.join(import.meta.dirname, "..", "bin", "pwish.js");
  const started = Date.now();
  const res = await new Promise((resolve) => {
    const child = spawn(process.execPath, [bin, "login", "--no-open", "--timeout", "1"], {
      env: { ...process.env, PWISH_CONFIG_DIR: "/tmp/pwish-login-timeout", PWISH_NO_AUTO_UPGRADE: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code, out }));
  });
  assert.equal(res.code, 1, `等待超时应为 1，实际 ${res.code}\n${res.out}`);
  assert.match(res.out, /超时/);
  // 超时设 1 秒，整条命令不该跑出十几秒（openBrowser 以前不受控，实测要 9s）
  assert.ok(Date.now() - started < 15_000, `超时 1 秒的命令跑了 ${Date.now() - started}ms`);
});
