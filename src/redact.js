/**
 * 脱敏：把凭据从「要给用户看的东西」里摘掉。
 *
 * 起因：下载失败的消息里带了完整的结果地址，而 OSS 的签名地址是
 * `?OSSAccessKeyId=…&Signature=…&security-token=…`——它不进 `PWISH_DEBUG` 也会
 * 直接进 stderr 和 `--json` 的 stdout。用户把报错贴进 issue、CI 把日志传给第三方，
 * 这个短期凭据就跟着走了。签名地址有效期通常 2 小时，够用。
 *
 * 两条规则分开：
 * - `scrubText`：处理字符串。按**值**的形状匹配（不管字段叫什么），
 *   覆盖 Bearer、Signature=、OSSAccessKeyId=、常见 token 查询参数。
 * - `redactValue`：处理对象。按**字段名**匹配，配合 JSON 调试输出用。
 */

const SECRET_KEY =
  /secret|token|password|authorization|credential|signature|api[_-]?key|cookie|session|hashkey|passport_sid|ttwid|msToken/i;

/** URL 查询串里这些参数名一律打码（大小写不敏感，兼容 OSS/AWS 各种写法）。 */
const SECRET_QUERY_NAMES =
  "signature|ossaccesskeyid|security-token|x-oss-security-token|accesskeyid|access_key_id";
const SECRET_QUERY_NAMES2 = "token|api[_-]?key|secret|cookie|sessionid|session_key|passport_sid|sid_tt|ttwid|mstoken|hashkey|hash_key";
/** 查询串里这些参数名一律打码（大小写不敏感，兼容 OSS/AWS 各种写法）。 */
const SECRET_QUERY = new RegExp(`^(${SECRET_QUERY_NAMES}|${SECRET_QUERY_NAMES2})$`, "i");

/** 文本里出现 `名字=值` 时，替换值。名字部分原样保留，方便定位是哪个参数。 */
const SECRET_NAMES =
  "signature|ossaccesskeyid|security-token|x-oss-security-token|access_key_id|accesskeyid|hashkey|hash_key";
const SECRET_NAMES2 =
  "access_key_secret|security_token|session_key|sessionkey|sessionid|connect\\.sid|token|api[_-]?key|secret";
/** 文本里出现 `名字=值` 时替换值；名字保留，方便定位是哪个参数。 */
const SECRET_ASSIGN = new RegExp(
  `(\\b(?:${SECRET_NAMES}|${SECRET_NAMES2})\\b\\s*[=:]\\s*)("[^"]*"|'[^']*'|[^\\s&,;"'}]+)`,
  "gi",
);

/**
 * 整段替换的凭据形状。
 * - `Bearer xxx` / `Basic xxx`：后面跟的就是令牌
 * - `OSS <accessKeyId>:<signature>`：**必须带冒号**才算，否则「OSS AccessKeyId 无效」
 *   这类正常文案会被打码（复评指出）
 */
const SECRET_SCHEME =
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=:,-]{8,}|\bOSS\s+[A-Za-z0-9._~+/=-]{4,}:[A-Za-z0-9._~+/=:-]{4,}/g;

/**
 * passport token 自己的形状：`v2,<user_id>,482,<32 位十六进制>`。
 *
 * 上面 Bearer 那条的字符类里**没有逗号**，所以 `Bearer v2,10000001,482,abcd…`
 * 一个字符都匹配不上（`v2` 只有 2 位就撞上逗号）。这是本项目最常见的 token 形态，
 * 必须单独按形状兜住——不能只指望 scheme 那条。
 */
const PASSPORT_TOKEN = /\bv[12],\d+,\d+,[0-9a-zA-Z-]{16,}/g;

/**
 * 不依赖字段名的**值形状**：字段名可能来自上游、大小写和拼法都不受我们控制，
 * 只按名字打码一定会有漏口（passport token 那次就是）。
 * - `eyJ…`：JWT 三段（头部固定是 eyJ，因为 `{"alg"` 的 base64url 就这么开头）
 * - `STS.xxxxx`：阿里云 STS 临时 AccessKeyId
 * - `Cookie:` / `Set-Cookie:` 整行值
 */
const SHAPE_JWT = "\\beyJ[A-Za-z0-9_-]{6,}\\.[A-Za-z0-9_-]{4,}\\.[A-Za-z0-9_-]{4,}";
const SHAPE_STS = "\\bSTS\\.[A-Za-z0-9]{12,}";
const SHAPE_LTAI = "\\bLTAI[A-Za-z0-9]{12,22}";
const SHAPE_COOKIE = "\\b(Set?-?Cookie)\\s*[=:]\\s*[^;\\r\\n]+";
/**
 * 阿里云 AccessKeySecret 就是 30 位大小写字母加数字，没有前缀可认。
 * 要求「同时有大写、小写、数字」才动手：纯小写十六进制（git sha、md5）、
 * 纯数字 id、UUID（带连字符）都不会被误伤。
 */
const SHAPE_AK_SECRET = "\\b(?=[A-Za-z0-9]{30}\\b)(?=[A-Za-z0-9]*[A-Z])(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*\\d)[A-Za-z0-9]{30}\\b";
const SECRET_SHAPE = new RegExp(
  `${SHAPE_JWT}|${SHAPE_STS}|${SHAPE_LTAI}|${SHAPE_AK_SECRET}|${SHAPE_COOKIE}`,
  "gi",
);

const MASK = "***";

/** 把一段文本里的凭据形状打码；非字符串原样返回。 */
export function scrubText(input) {
  if (typeof input !== "string" || input === "") return input;
  let out = input
    .replace(SECRET_SCHEME, (m, scheme) => (scheme ? `${scheme} ${MASK}` : `OSS ${MASK}`))
    .replace(PASSPORT_TOKEN, MASK)
    .replace(SECRET_SHAPE, (m, cookie) => (cookie ? `${cookie}=${MASK}` : MASK))
    .replace(SECRET_ASSIGN, (_m, prefix) => `${prefix}${MASK}`);
  // 查询串里的签名参数：`?a=1&Signature=xxx&b=2` —— 上面的 SECRET_ASSIGN 已经把值吃了，
  // 这里再兜一层 base64/百分号编码的情况（值里可能带 & 以外的转义字符）
  out = out.replace(/([?&])([^=&\s]+)=([^&\s]*)/g, (m, sep, name, value) =>
    SECRET_QUERY.test(name) ? `${sep}${name}=${MASK}` : m,
  );
  return out;
}

/** 递归按字段名脱敏；用于把接口响应体整段打出来之前的处理。 */
export function redactValue(value, depth = 0) {
  if (depth > 6 || value === null) return value;
  if (typeof value === "string") return scrubText(value);
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SECRET_KEY.test(k) ? MASK : redactValue(v, depth + 1);
  }
  return out;
}
