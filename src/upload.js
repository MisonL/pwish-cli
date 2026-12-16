import crypto from "node:crypto";
import { UserError } from "./config.js";
import { ApiError } from "./api.js";
import { netFetch } from "./net.js";
import fs from "node:fs";
import path from "node:path";

const MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".heic": "image/heic",
};

export function mimeOf(file) {
  return MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
}

export function ossV1Signature({ verb, contentMd5 = "", mime, date, ossHeaders, bucket, key, secret }) {
  const canonicalHeaders = Object.entries(ossHeaders)
    .map(([k, v]) => [k.toLowerCase(), v])
    .sort(([a], [b]) => (a > b ? 1 : a < b ? -1 : 0))
    .map(([k, v]) => `${k}:${v}\n`)
    .join("");
  const stringToSign = `${verb}\n${contentMd5}\n${mime}\n${date}\n${canonicalHeaders}/${bucket}/${key}`;
  return crypto.createHmac("sha1", secret).update(stringToSign).digest("base64");
}

/**
 * 上传本地文件到 picwish 的 OSS，返回 resource_id（后续作为 source_resource_ids 传给生成接口）。
 * 流程：POST authorizations/oss 拿 STS → PUT 到 OSS（带 x-oss-callback，由服务端回调登记资源）。
 */
/**
 * 同一次命令内重复上传同一文件是浪费（套图/详情图很容易把同一张图传两遍）。
 * 这里按「前缀 + 绝对路径 + 大小 + mtime」做进程内记忆，跨进程不复用——
 * resource_id 的有效期由服务端决定，跨进程复用有拿到已失效资源的风险。
 */
const uploadMemo = new Map();
const UPLOAD_MEMO_LIMIT = 200; // 批量跑上千张图时，避免缓存无限增长


/**
 * 把 OSS object key 变成可放进 URL 的形式。
 *
 * key 里出现 `#` 会被当 fragment、`?` 会被当查询串、空格会让 URL 非法，
 * 于是实际请求路径和签名覆盖的资源不一致 → SignatureDoesNotMatch，重试也没用。
 * 交给 URL 的 pathname 做编码，顺带保住 key 里已有的 %xx（不会二次编码）。
 */
export function encodeOssKey(key) {
  const raw = String(key);
  // `.` / `..` 段会被 URL 规范化掉（`/../../x` 变成 `/x`），实际请求路径就和签名用的
  // key 不一致 → SignatureDoesNotMatch，重试也没用。点段在这里没有合法用途（OSS key
  // 由服务端下发），直接拒绝，别让「路径被悄悄改写」变成一个难查的上传失败。
  //
  // 必须查**原始 key**：赋值给 u.pathname 之后规范化就已经发生了，查结果是白查。
  if (raw.split("/").some((seg) => seg === "." || seg === "..")) {
    throw new Error(`上传 key 含非法路径段：${raw.slice(0, 100)}`);
  }
  const u = new URL("https://placeholder/");
  u.pathname = `/${raw}`;
  return u.pathname.replace(/^\//, "");
}

export async function uploadFile(client, file, prefix = "pub/tasks/input/llm_chats") {
  const abs = path.resolve(file);
  const stat = fs.statSync(abs);
  // 传了目录/设备文件是「输入不可用」，属于参数错误（退出码 2），不是任务失败（1）
  if (!stat.isFile()) throw new UserError(`不是文件：${abs}`, "NO_FILE");
  // 本地上限：文件的边界问题属于「输入不可用」，退出码按 2 报，不要混成任务失败
  if (stat.size > 20 * 1024 * 1024) {
    const mb = (stat.size / 1024 / 1024).toFixed(1);
    throw new UserError(`文件 ${mb}MB 超过 20MB 上限：${abs}\n可以先压缩/裁剪再上传`, "FILE_TOO_LARGE");
  }

  const memoKey = `${prefix}|${abs}|${stat.size}|${stat.mtimeMs}`;
  const cached = uploadMemo.get(memoKey);
  if (cached) return cached;

  const pending = performUpload(client, abs, prefix);
  if (uploadMemo.size >= UPLOAD_MEMO_LIMIT) {
    // 简单 FIFO 淘汰：最老的键先出队（Map 保持插入顺序）
    const oldest = uploadMemo.keys().next().value;
    if (oldest !== undefined) uploadMemo.delete(oldest);
  }
  uploadMemo.set(memoKey, pending);
  try {
    return await pending;
  } catch (err) {
    uploadMemo.delete(memoKey); // 失败不缓存，下一次重试仍会真的上传
    throw err;
  }
}

/**
 * 按 fd 读，并在读的过程中数字节。
 *
 * 原来先 statSync 判 20MB 再 readFileSync：两步之间文件被追加/替换时上限会被绕过，
 * 而且真要读过一个大文件才有机会发现。改成打开后按块读，超限立刻停。
 */
function readFileCapped(abs, limit) {
  const fd = fs.openSync(abs, "r");
  try {
    const chunks = [];
    let total = 0;
    const buf = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      total += n;
      if (total > limit) {
        const err = new UserError(`文件超过 20MB 上限：${abs}\n可以先压缩/裁剪再上传`, "FILE_TOO_LARGE");
        throw err;
      }
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    return Buffer.concat(chunks);
  } finally {
    fs.closeSync(fd);
  }
}

async function performUpload(client, abs, prefix) {
  const name = path.basename(abs);
  const body = readFileCapped(abs, 20 * 1024 * 1024);
  const mime = mimeOf(abs);

  const auth = await client.request("authorizations/oss", {
    method: "POST",
    body: { filenames: [name], object_prefix: prefix },
  });
  const data = auth.data;
  // 授权接口少回 data 时不能直接解引用：TypeError 是「服务端回了怪东西」，
  // 不是参数错，别让它落到退出码 2
  if (!data || typeof data !== "object") {
    throw new ApiError("上传授权响应缺少 data 字段", { code: "BAD_RESPONSE" });
  }
  const key = data.objects?.[name];
  // 这里绝不能把整个响应体打进错误信息：data 里带 credential（access_key_secret /
  // security_token），一旦进 stderr/CI 日志/工单截图就是真实凭据外泄。只给字段名。
  if (!key) {
    const keys = data && typeof data === "object" ? Object.keys(data).join(", ") : typeof data;
    throw new Error(`上传授权未返回 object key（响应字段：${keys || "无"}）`);
  }

  // bucket 与 endpoint 分别校验：只对整个拼接串做后缀匹配时，
  // 含 `/`、`@` 等分隔符的异常字段能让「白名单后缀」落在路径里，实际请求打到别的主机。
  const bucket = String(data.bucket || "");
  const endpoint = String(data.endpoint || "");
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/i.test(bucket)) {
    throw new Error(`上传授权返回了非法的 bucket：${bucket.slice(0, 80)}`);
  }
  if (!/^oss-[a-z0-9-]+\.aliyuncs\.com$/i.test(endpoint)) {
    throw new Error(`上传授权返回了意外的 OSS endpoint：${endpoint.slice(0, 80)}`);
  }
  // 服务端不回 credential 时，后面会在 data.credential.security_token 上抛 TypeError，
  // 错误信息里只有内部字段名，用户完全不知道发生了什么。先显式检查。
  const cred = data.credential;
  if (!cred || typeof cred !== "object") {
    const keys = Object.keys(data || {}).join(", ");
    throw new Error(`上传授权未返回临时候选凭据（响应字段：${keys || "无"}）`);
  }
  for (const f of ["access_key_id", "access_key_secret", "security_token"]) {
    if (!cred[f]) throw new Error(`上传授权缺少字段：credential.${f}`);
  }

  const host = `${bucket}.${endpoint}`;
  // key 直接拼进 URL 会出事：`#` 之后被当成 fragment、`?` 之后被当成查询串，
  // 实际请求路径就和签名用的 key 不一致 → SignatureDoesNotMatch，且重试无效。
  // 用 pathname 赋值让 URL 自己编码（同时保留 key 里已有的 %xx，不会二次编码）。
  let parsedUrl;
  try {
    parsedUrl = new URL(`https://${host}/${encodeOssKey(key)}`);
  } catch {
    throw new Error(`上传地址不合法：${host}/${key.slice(0, 100)}`);
  }
  if (parsedUrl.origin !== `https://${host}`) {
    throw new Error(`上传地址被改写到意外的主机：${parsedUrl.origin}`);
  }
  const date = new Date().toUTCString();
  const callback = data.callback
    ? Buffer.from(
        JSON.stringify({
          callbackUrl: encodeURI(data.callback.url),
          callbackBody: data.callback.body,
          callbackHost: host,
          callbackBodyType: data.callback.type,
        }),
      ).toString("base64")
    : "";

  const ossHeaders = {
    "x-oss-date": date,
    ...(callback ? { "x-oss-callback": callback } : {}),
    "x-oss-security-token": data.credential.security_token,
  };

  const signature = ossV1Signature({
    verb: "PUT",
    mime,
    date,
    ossHeaders,
    bucket: data.bucket,
    key,
    secret: data.credential.access_key_secret,
  });

  // 同 key、同签名、同 x-oss-date → PUT 天然幂等，网络抖动重试是安全的。
  // 之前一次 ECONNRESET 就让整批上传（已经拿到 STS 的那批）报废。
  const putOnce = async () => {
    const res = await netFetch(parsedUrl.toString(), {
      signal: AbortSignal.timeout(180_000), // 大图上传可能慢，但必须有上限
      // OSS 的 PUT 不需要重定向，出现 3xx 就是异常。而默认的 follow 会让请求跨源重放：
      // 实测跨源 307 只剥 Authorization，x-oss-security-token 和整个请求体（图片字节）
      // 会被原样送到新主机；同源重定向则连 Authorization 一起保留。
      redirect: "error",
      method: "PUT",
      headers: {
        "Content-Type": mime,
        Authorization: `OSS ${data.credential.access_key_id}:${signature}`,
        ...ossHeaders,
      },
      body,
    });
    const text = await res.text();
    if (!res.ok) {
      const err = new Error(`OSS 上传失败 HTTP ${res.status}：${text.slice(0, 300)}`);
      err.status = res.status;
      throw err;
    }
    return text;
  };

  let text;
  for (let attempt = 0; ; attempt += 1) {
    try {
      text = await putOnce();
      break;
    } catch (err) {
      const status = Number(err.status ?? 0);
      // 4xx 是签名/权限问题，重试没有意义；网络错误与 5xx 才重试
      const retryable = status === 0 || status >= 500;
      if (!retryable || attempt >= 2) throw err;
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`OSS 回调返回非 JSON：${text.slice(0, 200)}`);
  }
  const info = parsed.data || {};
  if (!info.resource_id) throw new Error(`OSS 回调未返回 resource_id：${text.slice(0, 200)}`);
  return { resourceId: info.resource_id, key, url: info.url, width: info.width, height: info.height, name };
}

/** 批量上传：默认 3 路并发，保持返回顺序与入参一致。 */
export async function uploadFiles(client, files, prefix, { concurrency = 3 } = {}) {
  const out = new Array(files.length);
  let cursor = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && cursor < files.length) {
      const index = cursor++;
      try {
        out[index] = await uploadFile(client, files[index], prefix);
      } catch (err) {
        failed = true; // 一张传不上去就别继续烧带宽，让调用方尽早报错
        throw err;
      }
    }
  };
  const lanes = Math.max(1, Math.min(concurrency, files.length));
  await Promise.all(Array.from({ length: lanes }, worker));
  return out;
}
