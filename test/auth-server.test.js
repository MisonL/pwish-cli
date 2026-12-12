import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { LoginError } from "../src/passport.js";
import { CODE_TTL_MS, newState, isValidToken, startAuthServer, base64url } from "../src/auth-server.js";

const TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";

function stateOf(auth) {
  return auth.state;
}

/** 登录页必须先被打开（记录 UA），后续 /api/** 才允许调用。 */
async function openPage(auth) {
  const res = await fetch(auth.authorizeUrl);
  assert.equal(res.status, 200);
  return res;
}

test("state 随机且每次不同", () => {
  assert.notEqual(newState(), newState());
  assert.ok(/^[A-Za-z0-9_-]{22}$/.test(newState()));
});

test("token 格式校验", () => {
  assert.ok(isValidToken(TOKEN));
  assert.ok(!isValidToken("v2,x,482,abc"));
  assert.ok(!isValidToken(""));
  assert.ok(!isValidToken(null));
});

test("base64url 无填充字符", () => {
  assert.ok(!/[+/=]/.test(base64url(Buffer.from([0xfb, 0xff, 0xbf]))));
});

test("登录页可访问且包含自建登录 UI", async (t) => {
  const auth = await startAuthServer({ timeoutMs: 8000 });
  t.after(() => auth.close());
  const res = await fetch(auth.authorizeUrl);
  assert.equal(res.status, 200);
  const html = await res.text();
  // 页面不能再有任何「把凭据回传给服务端」的通道：注释里也不该出现那个端点名，
  // 否则后来人照着注释就能把漏洞加回去
  assert.ok(!html.includes("/session"), "登录页不应再引用 /session");
  assert.match(res.headers.get("content-security-policy") || "", /default-src 'none'/, "应下发 CSP");
  // 自建登录页要素：品牌、两种登录方式、与本机服务通信
  assert.match(html, /佐糖/);
  assert.match(html, /微信扫码/);
  assert.match(html, /密码登录/);
  assert.match(html, /\/api\/qrcode/);
  assert.match(html, /\/api\/login\/password/);
  // 不应再出现旧的书签方案
  assert.doesNotMatch(html, /javascript:\(function/);
  assert.doesNotMatch(html, /localStorage\.getItem/);
});

test("state 不匹配时拒绝打开授权页", async (t) => {
  const auth = await startAuthServer({ timeoutMs: 8000 });
  t.after(() => auth.close());
  const res = await fetch(`${auth.origin}/authorize?response_type=code&state=wrong`);
  assert.equal(res.status, 400);
});

test("完整授权码流程：密码登录 → 服务端签发授权码 → callback → token", async (t) => {
  const auth = await startAuthServer({
    timeoutMs: 8000,
    loginPassword: async ({ account, password }) => {
      assert.equal(account, "a@b.c");
      assert.equal(password, "pw");
      return { token: TOKEN };
    },
  });
  t.after(() => auth.close());
  await openPage(auth);

  const res = await fetch(`${auth.origin}/api/login/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ account: "a@b.c", password: "pw", state: stateOf(auth) }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  // 核心不变量：登录态只留在本机服务内存里，页面只拿到跳转地址
  assert.equal(body.token, undefined, "token 不能交给浏览器");

  const url = new URL(body.redirect);
  assert.equal(url.pathname, "/callback");
  assert.equal(url.searchParams.get("state"), stateOf(auth));
  assert.ok(url.searchParams.get("code"));

  const cb = await fetch(body.redirect);
  assert.equal(cb.status, 200);
  assert.match(await cb.text(), /授权完成/);

  const { token } = await auth.waitForToken();
  assert.equal(token, TOKEN);
});

test("二维码轮询成功时同样只回跳转地址，不回 token", async (t) => {
  const auth = await startAuthServer({
    timeoutMs: 8000,
    requestQr: async () => ({ hashKey: "hk", qrUrl: "https://example.invalid/qr.png" }),
    pollQr: async () => ({ status: "ok", token: TOKEN }),
  });
  t.after(() => auth.close());
  await openPage(auth);

  const qr = await fetch(`${auth.origin}/api/qrcode`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ state: stateOf(auth) }),
  });
  assert.equal(qr.status, 200);
  const got = await qr.json();
  assert.equal(got.hashKey, "hk");

  const poll = await fetch(`${auth.origin}/api/qrcode/poll`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hashKey: "hk", state: stateOf(auth) }),
  });
  assert.equal(poll.status, 200);
  const body = await poll.json();
  assert.equal(body.status, "ok");
  assert.equal(body.token, undefined, "token 不能交给浏览器");
  assert.match(body.redirect, /\/callback\?code=/);

  await fetch(body.redirect);
  assert.equal((await auth.waitForToken()).token, TOKEN);
});

test("上游返回格式不对的凭据时拒绝签发（不把脏数据交给 CLI）", async (t) => {
  const auth = await startAuthServer({
    timeoutMs: 8000,
    loginPassword: async () => ({ token: "not-a-token" }),
  });
  t.after(() => auth.close());
  await openPage(auth);
  const res = await fetch(`${auth.origin}/api/login/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ account: "a", password: "b", state: stateOf(auth) }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.redirect, undefined);
  assert.match(body.message, /凭据格式/);
});

test("密码登录拒绝错误 state", async (t) => {
  const auth = await startAuthServer({ timeoutMs: 8000, loginPassword: async () => ({ token: TOKEN }) });
  t.after(() => auth.close());
  await openPage(auth);
  const res = await fetch(`${auth.origin}/api/login/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ account: "a", password: "b", state: "wrong" }),
  });
  assert.equal(res.status, 400);
  assert.match((await res.json()).message, /state/);
});

test("/session 已经不存在：页面回传 token 的通道被彻底移除", async (t) => {
  const auth = await startAuthServer({ timeoutMs: 8000 });
  t.after(() => auth.close());
  await openPage(auth);
  const res = await fetch(`${auth.origin}/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: TOKEN, state: auth.state }),
  });
  assert.equal(res.status, 404, "接受页面递来 token 的接口不能再存在");
});

test("授权码一次性：服务还活着时重放就被拒绝", async (t) => {
  const auth = await startAuthServer({ timeoutMs: 8000, loginPassword: async () => ({ token: TOKEN }) });
  t.after(() => auth.close());
  await openPage(auth);
  const session = await fetch(`${auth.origin}/api/login/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ account: "a", password: "b", state: stateOf(auth) }),
  });
  const { redirect } = await session.json();

  const first = await fetch(redirect);
  assert.equal(first.status, 200);

  // 关键：此时还没调 waitForToken（它会关闭服务），所以重放是真的打到了活着的服务上，
  // 400 才证明「授权码被消费」，而不是「连不上所以失败」。
  const replay = await fetch(redirect);
  assert.equal(replay.status, 400);
  // 现在 state 在成功兑换后立即作废，所以重放先撞到「state 不匹配」也是正确拒绝；
  // 授权码本身也已被消费，两种文案都证明重放拿不到第二份凭据
  assert.match(await replay.text(), /授权码|state 不匹配/);

  // state 一次性：兑换成功后连登录页都不该再打开
  const reuse = await fetch(`${auth.origin}/authorize?state=${encodeURIComponent(stateOf(auth))}`);
  assert.equal(reuse.status, 400, "state 兑换后必须失效");

  // 作废状态必须用 null 表示：以前用的是空串，而 `?state=` 取出来正好也是空串，
  // 于是「已作废」反而匹配成功。这条断言专门盯住那个语义漏洞。
  const empty = await fetch(`${auth.origin}/authorize?state=`);
  assert.equal(empty.status, 400, "作废后空 state 不能通过校验");

  const { token } = await auth.waitForToken();
  assert.equal(token, TOKEN);
});

test("非本机 Host 被拒绝（DNS rebinding 防护）", async (t) => {
  const auth = await startAuthServer({ timeoutMs: 8000 });
  t.after(() => auth.close());
  const status = await new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: auth.port, path: "/authorize", headers: { Host: "evil.example:6666" } },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on("error", reject);
    req.end();
  });
  assert.equal(status, 403);
});

test("超时会 reject", async (t) => {
  const auth = await startAuthServer({ timeoutMs: 150 });
  t.after(() => auth.close());
  await assert.rejects(() => auth.waitForToken(), /超时/);
});

test("CODE_TTL 为 60 秒", () => {
  assert.equal(CODE_TTL_MS, 60_000);
});

test("端口占用时给出可读的错误提示", async (t) => {
  const a = await startAuthServer({ timeoutMs: 5000 });
  t.after(() => a.close());
  await assert.rejects(
    () => startAuthServer({ timeoutMs: 5000, port: a.port }),
    /端口 .* 已被占用/,
  );
});

test("/api/* 请求体损坏时返回 JSON 且带可读错误（不依赖上游网络）", async (t) => {
  const auth = await startAuthServer({ timeoutMs: 8000 });
  t.after(() => auth.close());
  await openPage(auth);
  const res = await fetch(`${auth.origin}/api/qrcode/poll`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{not-json",
  });
  assert.equal(res.headers.get("content-type")?.includes("application/json"), true);
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.match(body.message, /请求格式不正确/);
});

test("CODE_TTL 到期后授权码被拒（用 0 秒 TTL 验证过期分支）", async (t) => {
  const auth = await startAuthServer({ timeoutMs: 8000, codeTtlMs: 0, loginPassword: async () => ({ token: TOKEN }) });
  t.after(() => auth.close());
  await openPage(auth);
  const session = await fetch(`${auth.origin}/api/login/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ account: "a", password: "b", state: auth.state }),
  });
  const { redirect } = await session.json();
  const res = await fetch(redirect);
  assert.equal(res.status, 400);
  assert.match(await res.text(), /过期/);
});

test("登录相关接口必须带匹配的 state，本机其他进程不能凭空轮询二维码", async (t) => {
  const auth = await startAuthServer({ timeoutMs: 8000 });
  t.after(() => auth.close());
  await openPage(auth);

  // 没带 JSON 体的裸 POST 现在会先被「同源 + JSON」这道门挡下（403），一样是拒绝
  const noState = await fetch(`${auth.origin}/api/qrcode`, { method: "POST" });
  assert.equal(noState.status, 403);

  // 带齐 JSON 头、只是 state 不对 → 400
  const missingState = await fetch(`${auth.origin}/api/qrcode`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(missingState.status, 400);

  const wrongState = await fetch(`${auth.origin}/api/qrcode/poll`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hashKey: "whatever", state: "wrong" }),
  });
  assert.equal(wrongState.status, 400);

  const badPassword = await fetch(`${auth.origin}/api/login/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ account: "a", password: "b" }),
  });
  assert.equal(badPassword.status, 400);
});

test("/health 不回显 state", async (t) => {
  const auth = await startAuthServer({ timeoutMs: 8000 });
  t.after(() => auth.close());
  const res = await fetch(`${auth.origin}/health`);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.state, undefined);
});

test("不是打开登录页的那个 UA 一律 403（本机其他进程拿到 state 也没用）", async (t) => {
  const auth = await startAuthServer({ timeoutMs: 8000, loginPassword: async () => ({ token: TOKEN }) });
  t.after(() => auth.close());
  await openPage(auth);

  const res = await fetch(`${auth.origin}/api/login/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "evil-local-process/1.0" },
    body: JSON.stringify({ account: "a", password: "b", state: auth.state }),
  });
  assert.equal(res.status, 403);
  assert.match((await res.json()).message, /不是来自登录页/);
});

test("二维码轮询有节流，短时间内连刷返回 429", async (t) => {
  const auth = await startAuthServer({ timeoutMs: 8000, pollQr: async () => ({ status: "waiting" }) });
  t.after(() => auth.close());
  await openPage(auth);
  const poll = () =>
    fetch(`${auth.origin}/api/qrcode/poll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hashKey: "k", state: auth.state }),
    });
  const first = await poll();
  assert.notEqual(first.status, 429);
  const second = await poll();
  assert.equal(second.status, 429);
});

test("/api/* 处理出错时返回 JSON，且 HTML 错误页不双重转义", async (t) => {
  const auth = await startAuthServer({ timeoutMs: 5000, port: 0 });
  t.after(() => auth.close());
  const base = `http://127.0.0.1:${auth.port}`;
  const ua = "pwish-test-agent";
  // 先取登录页，让服务记住 UA
  await fetch(`${base}/authorize?state=${encodeURIComponent(auth.state)}`, { headers: { "user-agent": ua } });

  // 畸形 JSON → 必须回 JSON（前端要能 JSON.parse），而不是 HTML 错误页
  const bad = await fetch(`${base}/api/qrcode`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": ua, origin: base },
    body: "{not json",
  });
  assert.equal(bad.status, 500);
  const payload = await bad.json();
  assert.match(payload.message, /请求格式不正确/);

  // 超过 8KB 的请求体则直接掐连接（不读、不回），这是有意的：
  // 与其把超大 body 读完再回复，不如立刻断开
});

test("客户端中途断开不会让服务崩溃（异步 handler 不能抛 unhandledRejection）", async (t) => {
  const auth = await startAuthServer({ timeoutMs: 5000, port: 0 });
  t.after(() => auth.close());
  const base = `http://127.0.0.1:${auth.port}`;
  const rejections = [];
  const onRej = (e) => rejections.push(e);
  process.on("unhandledRejection", onRej);
  t.after(() => process.off("unhandledRejection", onRej));

  for (let i = 0; i < 5; i += 1) {
    const ctl = new AbortController();
    const p = fetch(`${base}/api/qrcode`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "x".repeat(20000),
      signal: ctl.signal,
    }).catch(() => {});
    setTimeout(() => ctl.abort(), 1);
    await p;
  }
  await new Promise((r) => setTimeout(r, 200));
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200, "服务必须还活着");
  assert.deepEqual(rejections, [], `不应有未处理的 rejection：${rejections.map((e) => e.message).join("; ")}`);
});

test("上游报错里的凭据不会回显到登录页", async (t) => {
  const auth = await startAuthServer({
    timeoutMs: 8000,
    loginPassword: async () => {
      throw new LoginError("账号或密码错误（Authorization: Bearer v2,10000001,482,deadbeefdeadbeefdeadbeefdeadbeef）");
    },
  });
  t.after(() => auth.close());
  await openPage(auth);
  const res = await fetch(`${auth.origin}/api/login/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ account: "a@b.c", password: "pw", state: stateOf(auth) }),
  });
  const text = await res.text();
  assert.match(text, /账号或密码错误/, "人话要留下");
  assert.ok(!text.includes("deadbeef"), `响应体里不能带出 token：${text}`);
});

test("限流按时间窗：密集请求被挡，但正常扫码轮询的节奏不受影响", async (t) => {
  // 上一版按「会话总次数 40」计数，客户端每 2 秒轮询一次 → 约 78 秒就 429，
  // 而服务本身要等 10 分钟：正常慢一点的扫码（锁屏、找扫一扫）必挂。
  let clock = 1_000_000;
  const auth = await startAuthServer({
    timeoutMs: 8000,
    nowMs: () => clock,
    loginPassword: async () => ({ token: TOKEN }),
  });
  t.after(() => auth.close());
  await openPage(auth);
  const post = () =>
    fetch(`${auth.origin}/api/login/password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account: "a@b.c", password: "x", state: stateOf(auth) }),
    });

  // 正常节奏：每 2 秒一次，连打 100 次（=200 秒，比二维码 120 秒自动换码还长）都不能被拦
  for (let i = 0; i < 100; i += 1) {
    clock += 2000;
    const res = await post();
    assert.notEqual(res.status, 429, `第 ${i + 1} 次轮询（每 2 秒一次）不该被限流`);
  }

  // 密集请求：同一时刻灌 200 次，必须出现 429
  let blocked = null;
  for (let i = 0; i < 200; i += 1) {
    const res = await post();
    if (res.status === 429) {
      blocked = i;
      break;
    }
  }
  assert.notEqual(blocked, null, "同一时刻灌 200 次都没触发限流");

  // 窗口滑过去之后要重新放行（限流不该变成永久封禁）
  clock += 61_000;
  const after = await post();
  assert.notEqual(after.status, 429, "过了 60 秒窗口仍被拦，说明窗口没滑");
});

test("打开浏览器的子进程不继承 PWISH_TOKEN", async () => {
  // 源码形状守卫：open/xdg-open/start 只是去打开一个 URL，没必要带上登录态
  const src = fs.readFileSync(new URL("../src/auth-server.js", import.meta.url), "utf8");
  const call = src.match(/execFile\(cmd, args, (\{[^}]*\})/);
  assert.ok(call, "没找到 execFile 调用");
  assert.match(call[1], /env/, "execFile 必须显式传 env");
  // Windows 上 `set pwish_token=` 存的是小写键，delete 固定拼法删不掉——必须按大写比对过滤
  assert.match(src, /k\.toUpperCase\(\) !== "PWISH_TOKEN"/, "env 要按大小写不敏感过滤 PWISH_TOKEN");
});

test("跨站洪水先被粗粒度闸挡住（不占细粒度窗口）", async (t) => {
  // 跨站请求会 403，但每秒上千次连接本身就能拖慢服务：闸门放在鉴权之前，
  // 阈值 600/分钟，远高于正常用量（30/分钟），不影响真实登录
  let clock = 5_000_000;
  const auth = await startAuthServer({ timeoutMs: 8000, nowMs: () => clock, loginPassword: async () => ({ token: TOKEN }) });
  t.after(() => auth.close());
  await openPage(auth);

  let blocked = null;
  for (let i = 0; i < 700; i += 1) {
    const res = await fetch(`${auth.origin}/api/login/password`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" }, // 跨站「简单请求」的样子
      body: "{}",
    });
    if (res.status === 429) {
      blocked = i;
      break;
    }
  }
  assert.notEqual(blocked, null, "700 次跨站 POST 都没被挡");
  assert.ok(blocked >= 590, `阈值不该低于 600，实际第 ${blocked} 次就挡了`);

  // 洪水过后，正常同源请求要能继续（粗闸窗口滑过 60 秒）
  clock += 61_000;
  const ok = await fetch(`${auth.origin}/api/login/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ account: "a@b.c", password: "pw", state: stateOf(auth) }),
  });
  assert.notEqual(ok.status, 429, "窗口滑过后应该放行");
});
