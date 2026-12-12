import { UserError, loadConfig, resolveToken } from "./config.js";
import { netFetch } from "./net.js";
import { log } from "./output.js";



/** 响应体上限：正常业务体几十 KB，2MB 已经远超需要。 */
const MAX_BODY_BYTES = 2 * 1024 * 1024;

/**
 * 读文本但不超过 maxBytes。
 *
 * 关键在「边读边数」：先 `await res.text()` 再判断长度是假的门禁——
 * 那样整个响应体已经进了内存，网关回一个几百 MB 的错误页照样能把进程撑爆。
 * 这里按流读数，超限立刻 cancel 并抛错。
 *
 * 拿不到 body 流时（单测的假响应）退回 `.text()`，此时按字节数复核。
 */
async function readTextCapped(res, maxBytes) {
  const tooBig = (bytes) =>
    new ApiError(`响应体过大（${Math.round(bytes / 1024)}KB，上限 ${Math.round(maxBytes / 1024)}KB），已停止读取`, {
      status: res.status,
      code: "BAD_RESPONSE",
    });

  const declared = Number(res.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw tooBig(declared);

  if (res.body?.getReader) {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        // 主动放弃剩余数据，别让连接继续往里灌
        await reader.cancel().catch(() => {});
        throw tooBig(total);
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  const text = await res.text();
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > maxBytes) throw tooBig(bytes);
  return text;
}

/** 读 429 响应里的 Retry-After（秒数或 HTTP 日期）；没有就给 0。 */
/** 单次自动重试最多等这么久；服务端要求更久时直接失败并说明（别在限流窗口里补枪）。 */
const MAX_AUTO_WAIT_MS = 30_000;

function retryAfterMs(err) {
  const raw = err?.retryAfter;
  if (raw === undefined || raw === null) return 0;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) return secs * 1000;
  const at = Date.parse(String(raw));
  if (Number.isFinite(at)) return Math.max(0, at - Date.now());
  return 0;
}

/** Error codes returned by the backend, mapped to stable CLI error names. */
const API_ERRORS = {
  15546: ["CREDIT_NOT_ENOUGH", "算粒不足（用 `pwish quota` 看余额；可换便宜模型或升级会员）"],
  15030: ["DAILY_LIMIT_EXCEEDED", "今日免费额度已用完（可换模型或升级会员；是否回补以站点为准）"],
  15022: ["SENSITIVE_IMAGE", "参考图被判定为敏感图片"],
  "-16": ["IMAGE_POLICY_VIOLATION", "提示词或图片触发了图片安全策略"],
  "-30": ["INVALID_WORDS", "提示词包含违禁词"],
  15502: ["INVALID_PARAM", "参数不合法（常见于 scene / size / model 取值错误）"],
  15550: ["TASK_CREATION_FAIL", "任务创建失败（服务端排队或限流）"],
  15558: ["FREE_PREVIEW_LIMIT_EXCEEDED", "免费预览次数已用完（升级会员后可继续）"],
  15500: ["TASK_NOT_FOUND", "任务不存在"],
  15021: ["TASK_EXPIRED", "任务已过期（超过 1 小时）"],
  15028: ["SERVER_ERROR", "服务端处理失败（站点侧错误，重试通常无效；稍后再试或改用其他工具）"],
  401: ["UNAUTHORIZED", "登录态失效，请重新执行 `pwish login`"],
  // 这两个是实测遇到过的：-7 出现于上传非图片/过小文件，-1 是泛化的 task failed
  "-7": ["INVALID_IMAGE_FILE", "图片文件不可用（太小或不是有效图片），换一张 ≥100KB 的 JPEG/PNG"],
  "-1": ["TASK_FAILED", "任务失败（服务端未给出更具体原因；换参数或稍后重试）"],
};

/** 把接口状态码翻译成「人话 + 错误码」，抽出来便于单测。 */
export function describeApiError(status, json = {}) {
  const mapped = API_ERRORS[String(status)];
  const message = mapped
    ? `${mapped[1]}（${mapped[0]}）${json.message ? ` · ${json.message}` : ""}`
    : `接口返回 ${status}${json.message ? `：${json.message}` : ""}`;
  return { message, code: mapped?.[0] || `API_${status}` };
}

export class ApiError extends Error {
  constructor(message, { status, code, payload } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

/** 幂等 GET 可重试的错误：网络抖动、网关 5xx、限流 429。 */
export function isRetryable(err) {
  if (!err) return false;
  // 业务码优先于 HTTP 码判定：站点对「服务端处理失败」「算粒不足」回的是 HTTP 5xx 包着 body.status，
  // 只看状态码就会把已经确定的业务失败重试三次（15546 重试不会变多，白等）。
  const mappedCodes = new Set(Object.values(API_ERRORS).map(([code]) => code));
  if (err.code && mappedCodes.has(err.code)) return false;
  // 超时也值得重试一次（服务端偶发慢），但单独打码，脚本能区分「慢」与「断」
  if (err.code === "NETWORK_ERROR" || err.code === "TIMEOUT") return true;
  // 关键：网关错误页通常是 HTML，此时 err.payload 为空，HTTP 码在 err.status 上
  const status = Number(err.status ?? 0);
  if ([429, 500, 502, 503, 504].includes(status)) return true;
  return err.code === "BAD_RESPONSE" && Number(err.status ?? 0) >= 500;
}

/**
 * 接口根地址校验。
 *
 * `PWISH_API_BASE` 是公开的覆盖入口，这个地址上会带 `Authorization: Bearer <token>`。
 * 原来什么值都收：`http://...` 会让 token 明文上路，任意主机都会收到 token。
 * 这里要求 https；仅对本机回环放开 http，方便本地假服务与调试。
 */
export function assertApiBase(raw) {
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    throw new UserError(`接口地址不合法：${String(raw).slice(0, 120)}`, "BAD_API_BASE");
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]", "::1"].includes(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) {
    throw new UserError(`接口地址必须是 https（本机回环可用 http）：${u.origin}`, "BAD_API_BASE");
  }
  return `${u.toString().replace(/\/$/, "")}`;
}

export function createClient(overrides = {}) {
  const cfg = { ...loadConfig(), ...overrides };
  const token = resolveToken(cfg);
  const base = assertApiBase(cfg.apiBase);
  const common = new URLSearchParams({
    product_id: String(cfg.productId),
    language: cfg.language || "zh",
  });

  /**
   * 发一个请求。
   *
   * 轮询类 GET 会被网络抖动打断（连接重置、DNS 抽风），这类错误重试是安全的；
   * POST 会建任务/扣额度，绝不重试，避免重复扣费。
   */
  async function request(path, { method = "GET", body, query, timeout = 60_000, baseOverride, retries } = {}) {
    // 重试次数：GET 默认 1 次重试（共 2 次尝试）。之前默认 2 意味着 3 次 × 60s，
    // 服务端「连上但不回包」时只读命令会静默挂 180s。
    const maxRetries = retries ?? (method === "GET" ? 1 : 0);
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await send(path, { method, body, query, timeout, baseOverride });
      } catch (err) {
        const retryable =
          method === "GET" && isRetryable(err) && attempt < maxRetries;
        if (!retryable) throw err;
        // 重试前给一行提示，避免用户以为命令卡死。
        // 429 优先按服务端给的 Retry-After 等：固定 400ms 等于在限流窗口里再补一枪
        const wait = Math.max(400 * (attempt + 1), retryAfterMs(err));
        // 服务端要求的等待超过自动重试上限时，等在窗口里再补一枪没有意义：
        // 与其白跑一次（还多占一次请求配额），不如把「多久后再来」直接告诉用户
        if (wait > MAX_AUTO_WAIT_MS) {
          err.message = `${err.message}（服务端要求约 ${Math.ceil(wait / 1000)} 秒后再试，超过自动重试上限，稍后重跑）`;
          throw err;
        }
        // 走 log()：--quiet 时不该再刷重试提示（原来裸写 stderr 绕过了开关）
        log(`…重试（${err.code === "TIMEOUT" || err.code === "NETWORK_ERROR" ? err.message.slice(0, 40) : `HTTP ${err.status}`}）`);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }

  async function send(path, { method = "GET", body, query, timeout = 60_000, baseOverride }) {
    const root = baseOverride || base;
    const params = new URLSearchParams(common);
    if (query) for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === "") continue;
      params.set(k, Array.isArray(v) ? v.join(",") : String(v));
    }
    const url = `${root}/${path.replace(/^\//, "")}?${params}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let res;
    let text;
    try {
      res = await netFetch(url, {
        method,
        // 接口不需要重定向。默认 follow 会让 aw.aoscdn.com 的 302 把请求带到任意地址
        // （含 127.0.0.1 与内网，307/308 还会重放 POST body），构成盲 SSRF。
        // 这里自己判，不跟随：真出现跳转就是接口行为变了，应当报出来而不是悄悄跟过去。
        redirect: "manual",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      // 响应体读取也在超时保护内：只限制首字节会让卡住的 body 无限期挂起。
      // 同时加大小上限：网关/代理偶发回超大 HTML 错误页，整包进内存会顶爆内存
      text = await readTextCapped(res, MAX_BODY_BYTES);
    } catch (err) {
      // 自己抛的 ApiError 不能被当成网络故障重新包装：
      // 「响应体过大」被改写成 NETWORK_ERROR 之后，上层就分不清该不该重试了
      if (err instanceof ApiError) throw err;
      const timedOut = err.name === "AbortError";
      // POST 不重试（会重复建单/重复扣额度），但超时/连接重置时无法区分
      // 「服务端没收到」和「建了但回包丢了」。不提示的话，用户按报错直接重跑就是二次扣费。
      const ambiguous =
        method === "GET"
          ? ""
          : "\n（这是建单请求，失败也可能已经在服务端建好并扣了额度：先 `pwish history` 确认，再决定要不要重跑）";
      throw new ApiError(
        (timedOut ? `请求超时：${path}` : `网络请求失败：${err.message}`) + ambiguous,
        { code: timedOut ? "TIMEOUT" : "NETWORK_ERROR", payload: { url, cause: String(err) } },
      );
    } finally {
      clearTimeout(timer);
    }
    // 不跟随重定向，所以 3xx 会原样落到这里：给一条能看懂的错误，别让它伪装成普通 HTTP 失败
    if (res.status >= 300 && res.status < 400) {
      const loc = String(res.headers?.get?.("location") || "").slice(0, 120);
      throw new ApiError(`接口返回了重定向（HTTP ${res.status}${loc ? ` → ${loc}` : ""}），已拒绝跟随`, {
        code: "UNEXPECTED_REDIRECT",
        payload: { url, status: res.status },
      });
    }

    // 429 的 Retry-After 必须跟着错误一起出去：网关限流时回的常是 HTML/纯文本，
    // 一旦在这里提前抛错就丢了响应头，重试只能在限流窗口里按默认 400ms 再补一枪
    const withRetryHint = (err) => {
      const after = res.headers?.get?.("retry-after");
      if (after) err.retryAfter = after;
      return err;
    };
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw withRetryHint(
        new ApiError(`响应不是 JSON（HTTP ${res.status}）：${text.slice(0, 200)}`, {
          status: res.status,
          code: "BAD_RESPONSE",
        }),
      );
    }
    // 字面量 null / 数组 / 标量都不是合法业务体，提前拦下，避免后续 json.status 抛 TypeError
    if (!json || typeof json !== "object" || Array.isArray(json)) {
      throw withRetryHint(
        new ApiError(`响应格式异常（HTTP ${res.status}）：${String(text).slice(0, 120)}`, {
          status: res.status,
          code: "BAD_RESPONSE",
        }),
      );
    }

    // HTTP 层失败不能被 body 里的 status:200 掩盖（例如网关回 401 带业务体）。
    // 但业务码要能被认出来：站点对「服务端处理失败」回的是 HTTP 400 + body.status=15028，
    // 只看 HTTP 码就会丢掉 15028 的专属提示，退化成「接口返回 400：server is error」。
    const bizStatus = Number(json.status);
    const knownBiz = Number.isFinite(bizStatus) && API_ERRORS[String(bizStatus)];
    const status = res.status >= 400 ? (knownBiz ? bizStatus : res.status) : bizStatus || res.status;
    const okStatus = Number.isFinite(status) && status >= 200 && status < 300;
    if (!okStatus) {
      const { message, code } = describeApiError(status, json);
      const err = new ApiError(message, { status: res.status, code, payload: json });
      // 429 的 Retry-After 要带到重试逻辑里，否则会在限流窗口内再补一枪
      throw withRetryHint(err);
    }
    return json;
  }

  return {
    cfg,
    token,
    base,
    request,
  };
}

export function loginWithToken(token) {
  if (!token || !/^v2,/.test(token.trim())) {
    throw new UserError(
      "token 格式看起来不对。`pwish login` 拿到的 token 形如 `v2,<user_id>,482,<secret>`。",
      "BAD_TOKEN",
    );
  }
  return token.trim();
}
