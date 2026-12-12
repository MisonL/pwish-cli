import http from "node:http";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { renderLoginPage, renderDonePage, renderErrorPage } from "./login-page.js";
import { scrubText } from "./redact.js";
import { loginWithPassword, requestWechatQr, pollWechatQr, LoginError } from "./passport.js";

/**
 * 本机授权服务：既提供自建登录页，也承担 OAuth 2.0 授权端点的职责。
 *
 * 流程（参考 RFC 6749 授权码 + RFC 8252 loopback 的形态）：
 *   1. CLI 起服务，生成一次性 state，打开 /authorize
 *   2. 用户在页面上用佐糖账号登录（微信扫码 / 手机号或邮箱 + 密码）
 *   3. 页面把凭据交给本机服务 → 服务向官方接口换取 api_token
 *   4. 服务签发一次性授权码，浏览器跳到 /callback?code&state
 *   5. CLI 校验 state 后收下 token
 *
 * 不实现 PKCE：授权码的「客户端」就是同一个进程，持有 verifier 的也是它，
 * 自签自验没有任何防护价值（只会让文档看起来比实际更安全）。真实防线是：
 * 只监听 127.0.0.1、Host 校验防 DNS rebinding、state 一次性、授权码 60 秒单次、
 * POST 同源 + JSON、UA 绑定、token 只经内存与 0600 文件传递且不写日志。
 */

export const CODE_TTL_MS = 60_000;
const TOKEN_PATTERN = /^v2,\d+,\d+,[0-9a-fA-F]{16,}$/;

export function base64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function newState() {
  return base64url(crypto.randomBytes(16));
}

export function isValidToken(token) {
  return typeof token === "string" && TOKEN_PATTERN.test(token.trim());
}

/**
 * 打开浏览器。**必须限时**：headless 机器上 `xdg-open` 可能退化成终端浏览器并一直挂住，
 * 而它是在「等待扫码」之前被 await 的——以前 `--timeout 1` 实测要 9s 才退出。
 * 打不开不算错误：打印链接让用户手动打开即可。
 */
export function openBrowser(url, { timeoutMs = 3000 } = {}) {
  const platform = process.platform;
  // Windows 的 `start` 是 cmd 内置命令；url 走参数位而不是拼命令串。
  // 但 execFile 只在参数含空格/Tab/引号时才加引号，而授权 URL 里全是 `&`：
  // `cmd /c start "" http://…?a=1&b=2` 会被 cmd 当成两条命令，实际打开的是缺 state 的
  // 半截 URL → 登录页 400「state 不匹配」，而且 start 退出码是 0，CLI 还以为打开了。
  // 所以这里显式给 URL 带上引号。
  const [cmd, args] =
    platform === "darwin"
      ? ["open", [url]]
      : platform === "win32"
        ? ["cmd", ["/c", "start", "", `"${url}"`]]
        : ["xdg-open", [url]];
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    // 打开浏览器只是个 exec，没必要把登录态继承过去：token 会出现在子进程及其
    // 派生进程的 env 里（同机用户能读 /proc/<pid>/environ），泄漏面白扩一圈
    // Windows 上键名大小写不固定（`set pwish_token=` 会存成小写），
    // 所以按「大写后等于 PWISH_TOKEN」过滤，而不是 delete 一个固定拼法
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PWISH_TOKEN"),
    );
    const child = execFile(cmd, args, { timeout: timeoutMs, env }, (err) => {
      if (err) child?.kill?.();
      finish(!err);
    });
    const timer = setTimeout(() => {
      child?.kill?.();
      finish(false);
    }, timeoutMs);
    child?.once("error", () => finish(false));
  });
}

function readJsonBody(req, limit = 8192) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("BODY_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("BAD_JSON"));
      }
    });
    req.on("error", reject);
  });
}

/**
 * 启动本机授权服务。
 * @returns {Promise<{port:number, origin:string, authorizeUrl:string, state:string,
 *   waitForToken:()=>Promise<{token:string}>, close:()=>Promise<void>}>}
 */
/** 默认时钟（测试注入 nowMs 时用它判断「有没有被替换」）。 */
const defaultNow = () => Date.now();

export function startAuthServer({
  timeoutMs = 600_000,
  port = 0,
  host = "127.0.0.1",
  autoRefreshQr = true,
  codeTtlMs = CODE_TTL_MS, // 仅测试注入用：验证过期分支
  pollQr = pollWechatQr, // 仅测试注入用：避免用例依赖上游网络
  requestQr = requestWechatQr, // 同上
  loginPassword = loginWithPassword, // 同上
  nowMs = defaultNow, // 仅测试注入用：验证限流窗口会随时间放行
} = {}) {
  // 按**时间窗**限流，不按会话总量：登录页每 2 秒轮询一次二维码，
  // 而服务要等 10 分钟（超时设计），总量上限会在约 78 秒就掐断正常扫码（已踩过）
  const POST_WINDOW_MS = 60_000;
  const MAX_POSTS_PER_WINDOW = 120; // 2 秒轮询 = 30 次/分钟，留 4 倍余量
  let state = newState(); // 交接成功后置 null：state 是一次性的
  const codes = new Map(); // code -> { token, expiresAt }
  let qrCache = null; // { hashKey, qrUrl, at }
  const postAt = []; // 通过鉴权的 POST 时间戳（细粒度滑动窗口）
  const floodWindow = []; // 全部 POST 的时间戳（粗粒度洪水闸）
  // 测试注入 nowMs 时用它（假时钟），生产用 performance.now()：单调、不受系统时间调整影响
  const monotonic = () => (nowMs === defaultNow ? performance.now() : nowMs());
  let settled = false;

  let resolveToken;
  let rejectToken;
  const tokenPromise = new Promise((res, rej) => {
    resolveToken = res;
    rejectToken = rej;
  });
  tokenPromise.catch(() => {});

  const settle = (fn, value) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    fn(value);
  };

  const issueCode = (token) => {
    const code = base64url(crypto.randomBytes(32));
    codes.set(code, { token, expiresAt: Date.now() + codeTtlMs });
    return code;
  };

  const redeemCode = (code) => {
    const entry = codes.get(code);
    if (!entry) return { error: "无效的授权码" };
    codes.delete(code);
    // 用 >= ：TTL 为 0 时应立即过期，而不是「同一毫秒内仍可用」
    if (Date.now() >= entry.expiresAt) return { error: "授权码已过期" };
    return { token: entry.token };
  };

  /**
   * 服务端直接签发授权码，返回浏览器该跳去的地址。
   *
   * 页面**再也不经手 api_token**：之前是「服务端把 token 交回页面，页面再 POST 回 /session」，
   * 那两个接口只靠 UA 和 state 认人。同机的旁路进程只要拿到 state（它会出现在 argv 与
   * 终端输出里）和 UA，就能用共享的二维码轮询拿到 token，或者把自己的 token 塞进来
   * 把受害者 CLI 绑到攻击者账号上。现在 token 只存在于本进程内存与一次性授权码里。
   */
  const issueRedirect = (token) => {
    if (!isValidToken(token)) throw new LoginError("登录服务返回的凭据格式不正确");
    const code = issueCode(token);
    return `${origin}/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`;
  };

  let origin = "";
  let pageUA = null; // 打开登录页的浏览器 UA，后续 API 必须来自同一个 UA
  let lastPollAt = 0; // 二维码轮询节流

  const server = http.createServer(async (req, res) => {
    // Host 头是外部输入：`Host: a b` 会让 new URL 抛 TypeError，
    // 而 async handler 里抛错会变成 unhandledRejection，直接把 CLI 进程打死。
    let url;
    try {
      const actualPort = server.address()?.port ?? port;
      url = new URL(req.url, `http://${req.headers.host || host}`);

      const hostHeader = String(req.headers.host || "");
      const esc = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (!new RegExp(`^(${esc(host)}|localhost):${actualPort}$`).test(hostHeader)) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("forbidden host");
        return;
      }
    } catch {
      try {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("bad request");
      } catch {
        /* 连接已断开 */
      }
      return;
    }

    // 安全头一起下发：本页只应被同源脚本访问，且不应把带 state 的 URL 作为 Referer 外泄。
    // CSP 是纵深防御：脚本是内联的（只能 unsafe-inline），但外连、iframe、form 提交都被禁掉，
    // 万一将来出现注入点，登录态没法被外发。
    const securityHeaders = {
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
        "img-src *; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    };
    const sendHtml = (code, body) => {
      res.writeHead(code, { "Content-Type": "text/html; charset=utf-8", ...securityHeaders });
      res.end(body);
    };
    const sendJson = (code, obj) => {
      res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", ...securityHeaders });
      res.end(JSON.stringify(obj));
    };

    /**
     * 只接受与打开登录页相同的 UA。
     * 空 UA 不算凭据（否则首个无 UA 请求会把 pageUA 置空，之后谁都能过）。
     */
    const fromLoginPage = () => {
      const ua = String(req.headers["user-agent"] || "");
      return pageUA !== null && pageUA !== "" && ua !== "" && ua === pageUA;
    };

    /** 跨站请求防护：只接受同源（登录页）发起的 POST，且必须是 JSON。 */
    const fromSameOrigin = () => {
      const originHeader = String(req.headers.origin || "");
      if (originHeader && originHeader !== origin) return false;
      const ct = String(req.headers["content-type"] || "");
      return ct.includes("application/json");
    };

    try {
      // 授权端点：登录页
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/authorize")) {
        if (state === null || url.searchParams.get("state") !== state) {
          sendHtml(400, renderErrorPage("state 不匹配，请重新执行 pwish login"));
          return;
        }
        // 首次设定后不再改写：否则任何拿到 state 的本机进程都能把自己的 UA 绑上去
        if (pageUA === null) pageUA = String(req.headers["user-agent"] || "");
        sendHtml(200, renderLoginPage({ state }));
        return;
      }

      // 所有 POST 都要求同源 + JSON：挡住跨站「简单请求」与 text/plain 走私
      if (req.method === "POST") {
        // 粗粒度洪水闸（600 次/分钟，与是否同源无关）：跨站请求虽然会 403，
        // 但每秒上千次连接本身就能把服务拖慢，这一层先挡掉
        const floodAt = nowMs();
        while (floodWindow.length && floodAt - floodWindow[0] > POST_WINDOW_MS) floodWindow.shift();
        if (floodWindow.length >= MAX_POSTS_PER_WINDOW * 5) {
          sendJson(429, { message: "请求过于频繁，请重新执行 pwish login" });
          return;
        }
        floodWindow.push(floodAt);
        // 先鉴权再计数：跨站请求在这里 403 掉，不占用细粒度窗口——否则同机任意进程
        // 灌满 120 次/分钟就能长期占窗，让真实登录一直吃 429
        if (!fromSameOrigin()) {
          sendJson(403, { message: "跨站请求被拒绝" });
          return;
        }
        // 滑动窗口计数：只挡脚本化的密集请求，正常扫码轮询（0.5 次/秒）远够不着。
        // 用单调时钟：墙钟被回拨时 `stamp - postAt[0]` 会长期为负，窗口永不滑动 → 永久 429
        const stamp = monotonic();
        while (postAt.length && stamp - postAt[0] > POST_WINDOW_MS) postAt.shift();
        if (postAt.length >= MAX_POSTS_PER_WINDOW) {
          sendJson(429, { message: "请求过于频繁，请重新执行 pwish login" });
          return;
        }
        postAt.push(stamp);
      }

      // 微信二维码：state 必须匹配，否则别的本机进程拿不到二维码轮询入口
      if (req.method === "POST" && url.pathname === "/api/qrcode") {
        if (!fromLoginPage()) {
          sendJson(403, { message: "请求不是来自登录页" });
          return;
        }
        const body = await readJsonBody(req);
        if (state === null || body.state !== state) {
          sendJson(400, { message: "state 不匹配" });
          return;
        }
        if (qrCache && autoRefreshQr && Date.now() - qrCache.at < 120_000) {
          sendJson(200, { hashKey: qrCache.hashKey, qrUrl: qrCache.qrUrl });
          return;
        }
        const qr = await requestQr();
        qrCache = { ...qr, at: Date.now(), state };
        sendJson(200, qr);
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/qrcode/poll") {
        if (!fromLoginPage()) {
          sendJson(403, { message: "请求不是来自登录页" });
          return;
        }
        const body = await readJsonBody(req);
        if (state === null || body.state !== state) {
          sendJson(400, { message: "state 不匹配" });
          return;
        }
        if (!body.hashKey) {
          sendJson(400, { message: "缺少 hashKey" });
          return;
        }
        if (qrCache?.state && qrCache.state !== state) {
          sendJson(400, { message: "二维码不属于当前登录会话" });
          return;
        }
        const now = Date.now();
        if (now - lastPollAt < 800) {
          sendJson(429, { message: "轮询过快，请稍候" });
          return;
        }
        lastPollAt = now;
        try {
          const result = await pollQr(String(body.hashKey));
          if (result.status === "waiting") sendJson(200, { status: "waiting" });
          else sendJson(200, { status: "ok", redirect: issueRedirect(result.token) });
        } catch (err) {
          if (err instanceof LoginError) {
            qrCache = null; // 失效后允许重新获取
            sendJson(200, { status: "error", message: scrubText(String(err.message).slice(0, 200)) });
          } else throw err;
        }
        return;
      }

      // 密码登录
      if (req.method === "POST" && url.pathname === "/api/login/password") {
        if (!fromLoginPage()) {
          sendJson(403, { message: "请求不是来自登录页" });
          return;
        }
        const body = await readJsonBody(req);
        if (state === null || body.state !== state) {
          sendJson(400, { message: "state 不匹配" });
          return;
        }
        try {
          const result = await loginPassword({ account: String(body.account || "").trim(), password: String(body.password || "") });
          sendJson(200, { redirect: issueRedirect(result.token) });
        } catch (err) {
          if (err instanceof LoginError) sendJson(200, { message: scrubText(String(err.message).slice(0, 200)) });
          else throw err;
        }
        return;
      }

      // 重定向端点：兑换授权码
      if (req.method === "GET" && url.pathname === "/callback") {
        if (state === null || url.searchParams.get("state") !== state) {
          sendHtml(400, renderErrorPage("state 不匹配"));
          return;
        }
        const result = redeemCode(url.searchParams.get("code") || "");
        if (result.error) {
          sendHtml(400, renderErrorPage(result.error));
          return;
        }
        sendHtml(200, renderDonePage());
        // state 一次性：兑换成功后立即失效，防止同一个 state 被重复使用
        state = null; // 置 null 而不是空串：`?state=` 的返回值也是空串，会被误判为匹配
        settle(resolveToken, { token: result.token });
        return;
      }

      // 健康检查（供测试与调试）
      if (req.method === "GET" && url.pathname === "/health") {
        sendJson(200, { ok: true }); // 不回显 state：本机其他进程不该拿到登录事务标识
        return;
      }

      sendHtml(404, renderErrorPage("未知路径"));
    } catch (err) {
      // /api/* 必须回 JSON，否则前端解析 HTML 失败，用户只会看到「无法连接本机服务」
      const raw = { BODY_TOO_LARGE: "请求体过大", BAD_JSON: "请求格式不正确" }[err.message] || err.message;
      // 这个字符串会进 HTTP 响应体（浏览器能看到）：按全局策略先脱敏再回显
      const friendly = scrubText(String(raw || "").slice(0, 200));
      // 用户中途关掉标签页时连接已断，写响应会抛错；这里必须兜住，
      // 否则 async handler 的 rejection 会变成 unhandledRejection 把 CLI 进程打死
      try {
        if (url.pathname.startsWith("/api/")) {
          sendJson(500, { message: `服务异常：${friendly}` });
        } else {
          // renderErrorPage 内部已做 HTML 转义，这里再 escapeHtml 会变成 &amp;lt; 字面量
          sendHtml(500, renderErrorPage(`服务异常：${friendly}`));
        }
      } catch {
        /* 连接已断开，没人收这个响应了 */
      }
    }
  });

  const timer = setTimeout(() => {
    const err = new Error("登录超时，未完成授权");
    err.code = "OAUTH_TIMEOUT"; // 供上层映射退出码，不靠匹配中文字符串
    settle(rejectToken, err);
  }, timeoutMs);

  const shutdown = () =>
    new Promise((resolve) => {
      clearTimeout(timer);
      try {
        server.closeIdleConnections?.();
        server.closeAllConnections?.();
      } catch {
        /* 老版本 Node 无这两个方法 */
      }
      // 兜底：个别 Node 版本下 close 回调可能迟迟不来，别让 CLI/测试挂死在这里
      const fallback = setTimeout(resolve, 3000);
      fallback.unref?.();
      server.close(() => {
        clearTimeout(fallback);
        resolve();
      });
    });

  // 客户端发来畸形请求（坏 Host、坏 URL）时不能让进程崩：只回 400 并保持服务可用
  server.on("clientError", (err, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    else socket.destroy();
  });

  return new Promise((resolve, reject) => {
    server.once("error", (err) => {
      clearTimeout(timer);
      if (err.code === "EADDRINUSE") {
        reject(
          new Error(
            port === 0
              ? "系统未能分配本地端口，请重试，或用 pwish login --port 指定一个端口"
              : `端口 ${port} 已被占用。换一个端口重试：pwish login --port ${port + 1}，或省略 --port 让系统自动分配`,
          ),
        );
        return;
      }
      reject(err);
    });
    server.listen(port, host, () => {
      const actual = server.address().port;
      origin = `http://${host}:${actual}`;
      const authorizeUrl =
        `${origin}/authorize?response_type=code&client_id=pwish-cli` +
        `&state=${encodeURIComponent(state)}`;
      resolve({
        port: actual,
        origin,
        authorizeUrl,
        state,
        async waitForToken() {
          try {
            return await tokenPromise;
          } finally {
            await shutdown();
          }
        },
        close: shutdown,
      });
    });
  });
}
