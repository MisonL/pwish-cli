import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { scrubText } from "./redact.js";
import { netFetch } from "./net.js";
import { sanitizeName, fitName } from "./filename.js";
import { assertImageBytes, sniffImageExt } from "./imagebytes.js";

/** 轮询直到任务完成；返回后端最终 data。 */
/**
 * 轮询任务直到完成。
 *
 * 生成任务动辄几分钟，期间偶发的网络抖动不该让整个任务作废：
 * 查询抛错会先重试，只有连续 `maxConsecutiveErrors` 次失败才放弃。
 */
/**
 * 退避抖动：多个 worker 同时失败时，固定间隔会让它们同步重试、一起撞上去。
 * ±20% 就够打散，别引入依赖。
 */
/**
 * 轮询间隔：在基准值上做 ±20% 抖动。
 *
 * 批量并发 4 时，4 个任务如果都按固定 3 秒轮询，会在同一毫秒一起打服务端；
 * 抖动把请求摊开，服务端看到的是错峰的查询，不是一波脉冲。
 */
export function pollDelay(ms) {
  return jitter(ms);
}

export function jitter(ms) {
  const delta = ms * 0.2;
  return Math.max(0, Math.round(ms - delta + Math.random() * delta * 2));
}

export async function pollTask(
  fetcher,
  { timeoutMs = 300_000, intervalMs = 3000, onProgress, maxConsecutiveErrors = 5 } = {},
) {
  const started = Date.now();
  let last = null;
  let missCount = 0;
  let errorCount = 0;
  while (Date.now() - started < timeoutMs) {
    let data;
    try {
      data = await fetcher();
      errorCount = 0;
    } catch (err) {
      // 鉴权失败和参数错误重试也不会变好：401 每次都失败，重试 5 次只是
      // 多打 5 个无效请求、多等 4×interval（默认 12s）。直接抛。
      const fatal = ["UNAUTHORIZED", "INVALID_PARAM", "BAD_ID", "NO_TOKEN"];
      if (fatal.includes(String(err?.code || "")) || Number(err?.status) === 401 || Number(err?.status) === 403) throw err;
      errorCount += 1;
      if (errorCount >= maxConsecutiveErrors) {
        // 和超时路径保持一致：把已经观测到的最后一次状态挂在错误上。
        // 否则「轮询到 99% 网络抖了 5 次」这条路上，用户连任务 id 都拿不到，只能重跑（二次扣额度）。
        if (last && !err.payload) err.payload = last;
        throw err;
      }
      await new Promise((r) => setTimeout(r, pollDelay(intervalMs)));
      continue;
    }
    if (!data) {
      missCount += 1;
      if (missCount > 10) {
        const gone = new Error("任务查询连续失败，已放弃");
        if (last) gone.payload = last;
        throw gone;
      }
    } else {
      missCount = 0;
      last = data;
      const state = Number(data.state ?? data.status ?? 0);
      const progress = Number(data.progress ?? 0);
      onProgress?.({ state, progress, data, elapsedMs: Date.now() - started });
      // 失败优先于完成：有的任务会同时回 state<0 与 progress=100
      if (isFailureState(state)) {
        const err = new Error(failureText(state, data));
        // 服务端常把 code 给成数字（15546），归一化成稳定的字符串码：
        // 否则 isQuotaExhausted 只认 "CREDIT_NOT_ENOUGH"，批量不会提前熔断
        err.code = normalizeFailureCode(state, data);
        err.payload = data;
        // 终态：服务端已判这个任务失败，不会再有结果，可以从 Ctrl-C 清单里摘掉。
        // 超时/网络失败没这个标记——任务可能还在跑，必须留着。
        err.terminal = true;
        throw err;
      }
      // 完成判据必须两边一致：只看 progress=100 会在结果 URL 落库前就返回，
      // 上层拿到空 answers 后报「未返回图片」，其实再等一会儿就好
      if (isDoneState(state, data)) return data;
    }
    await new Promise((r) => setTimeout(r, pollDelay(intervalMs)));
  }
  // 兜底这一拍也要和主循环同口径（state ?? status）：只回 status 的任务
  // 在「刚好超时」时会被判成未完成，把已到的结果丢掉
  if (last && isDoneState(Number(last.state ?? last.status ?? 0), last)) return last;
  const timeoutErr = new Error(
    `等待超时（${Math.round(timeoutMs / 1000)}s）。任务可能仍在服务端排队，稍后用 \`pwish task <task_id>\` 查询。`,
  );
  // 超时那一刻服务端可能已经出了部分结果（套图边出边落）。把它挂到错误上，
  // 上层才有机会先把已有的图下载下来——否则额度扣了、图也生成了，URL 随异常蒸发。
  if (last) timeoutErr.payload = last;
  throw timeoutErr;
}

export async function createConversation(client) {
  const res = await client.request("image/conversations", { method: "POST", body: {} });
  return res.data;
}

export async function createImageMessage(client, payload) {
  const res = await client.request("tasks/login/image-messages", { method: "POST", body: payload, timeout: 90_000 });
  const data = res.data || {};
  const taskId = data.task_id || data.message_id;
  if (!taskId) throw new Error("创建任务失败：接口未返回 task_id");
  // 登记：Ctrl-C 中断时要提示这些任务仍在服务端跑（额度已扣）
  trackTaskId(taskId);
  return { ...data, task_id: taskId, message_id: data.message_id || taskId };
}

/** 批量查询任务：返回 { [task_id]: data } */
async function batchTasks(client, taskIds) {
  if (!taskIds.length) return {};
  const res = await client.request("tasks/login/image-messages/batch", {
    query: { task_ids: taskIds.join(",") },
    timeout: 60_000,
  });
  const items = res.data?.items;
  // 数组也会满足 typeof === "object"，直接当映射用会让所有 id 查不到、轮询白等到超时
  if (items && typeof items === "object" && !Array.isArray(items)) return items;
  const list = Array.isArray(res.data) ? res.data : [];
  const map = {};
  for (const item of list) {
    const id = item.task_id || item.message_id;
    if (id) map[id] = item;
  }
  return map;
}

/**
 * 终态失败码。
 *
 * 以前只认 4 个，而 api.js 的错误码表里有 9 个失败码（敏感图、违禁词、额度用尽、
 * 建单失败…）。漏掉的那些既不判失败也不判完成，会一直轮询到 300–900s 超时，
 * 最后把「提示词违规」说成「任务可能仍在排队」——真实的失败原因被完全丢弃。
 *
 * 规则改成两条：`state < 0` 一律失败（api.js 里 -16/-30 都是负数码），
 * 正数码用这张表补齐。
 */
const FAILURE_STATES = new Map([
  [-1, "任务失败（state=-1）"],
  [-16, "提示词或图片触发了图片安全策略"],
  [-30, "提示词包含违禁词"],
  [15021, "任务已过期（站点只保留 1 小时）"],
  [15022, "参考图被判定为敏感图片"],
  [15030, "今日免费额度已用完"],
  [15500, "任务不存在（可能已过期）"],
  [15502, "参数不合法"],
  [15546, "算粒/额度不足"],
  [15550, "任务创建失败（服务端排队或限流）"],
  [15558, "免费预览次数已用完"],
]);

export function isFailureState(state) {
  const n = Number(state);
  if (!Number.isFinite(n)) return false;
  // 任意负数都是失败码：api.js 里 -16 / -30 就是负数，没有「负数=进行中」的约定
  if (n < 0) return true;
  return FAILURE_STATES.has(n);
}

export function failureText(state, data = {}) {
  const label = FAILURE_STATES.get(Number(state)) || `任务失败（state=${state}）`;
  return `${label}${data.error ? `：${data.error}` : ""}`;
}


/**
 * 失败码归一化：把服务端可能给的数字/字符串失败码转成稳定的 CLI 错误码。
 *
 * 单条轮询与批量轮询必须共用同一套——以前各写一份，批量那份用原始数字，
 * `isQuotaExhausted()` 比的是 "CREDIT_NOT_ENOUGH"，数字永远不等 → 额度熔断不生效。
 */
function normalizeFailureCode(state, data = {}) {
  const bizCode = data.code !== undefined && data.code !== null ? String(data.code) : null;
  const mapped = (bizCode && FAILURE_CODES[bizCode]) || FAILURE_CODES[String(state)];
  if (mapped) return mapped;
  if (bizCode) return bizCode;
  return "TASK_FAILED";
}

/** 服务端失败码 → 稳定的 CLI 错误码（批量模式靠它判断「额度用尽，别再建任务了」）。 */
const FAILURE_CODES = {
  15546: "CREDIT_NOT_ENOUGH",
  15030: "DAILY_LIMIT_EXCEEDED",
  15022: "SENSITIVE_IMAGE",
  "-16": "IMAGE_POLICY_VIOLATION",
  "-30": "INVALID_WORDS",
  15502: "INVALID_PARAM",
  15550: "TASK_CREATION_FAIL",
  15558: "FREE_PREVIEW_LIMIT_EXCEEDED",
  15500: "TASK_NOT_FOUND",
  15021: "TASK_EXPIRED",
};

/**
 * 完成判据：**必须已经带结果**，否则等下一拍。
 *
 * 以前 `state===1` 直接 return true，与本文件上方的注释自相矛盾
 * （注释说「只看 progress=100 会在结果 URL 落库前就返回」，而 state 分支更激进）。
 * 服务端确实存在「state 先翻 1、结果稍后落库」的时序：实测拿到
 * `{state:1, progress:0, answer:[]}` 立刻返回 → 上层报「未返回图片」，
 * 额度已扣却拿不到图，用户重跑就是二次扣费。
 *
 * 但也不能无限等：`state===1` 且 `progress===100` 说明服务端认为已经结束，
 * 此时仍无结果就交给上层报 NO_RESULT，不要拖到超时。
 */
export function isDoneState(state, data = {}) {
  const hasAnswer = Array.isArray(data.answer) && data.answer.length > 0;
  const hasImages = Array.isArray(data.images) && data.images.length > 0;
  // 工具类接口直接给 image / url，不带 answer 数组
  const hasDirect = ["image", "image_url", "result", "url"].some((k) => typeof data[k] === "string" && data[k]);
  const hasResult = hasAnswer || hasImages || hasDirect;
  const done = Number(state) === 1;
  if (!done) return Number(data.progress) === 100 && hasResult;
  return hasResult || Number(data.progress) === 100;
}

/**
 * 批量轮询。
 *
 * 生成期动辄几分钟，期间一次网关抖动不该让所有已扣费任务作废：
 * 查询失败先重试，连续 `maxConsecutiveErrors` 次才放弃；放弃时把已完成的条目
 * 和 task_id 一起交给调用方，用户还能用 `pwish task <id>` 找回结果。
 */
/** 本轮已建单的任务 id：Ctrl-C 时要靠它告诉用户任务还在服务端跑。 */
const liveTasks = new Set();
export function trackTaskId(id) {
  if (id) liveTasks.add(String(id));
}
/** 任务已经结束（成功或彻底失败）就从 Ctrl-C 清单里摘掉，别把早就下载完的也列出来。 */
export function untrackTaskId(id) {
  if (id) liveTasks.delete(String(id));
}
export function liveTaskIds() {
  return [...liveTasks];
}

/**
 * 带登记的轮询：建单即登记，成功或终态失败后摘掉，任何错误都带上 taskId。
 *
 * 单独在各调用点手写 track/untrack 已经漏过两次（套图与详情图的真正生成步骤），
 * 收敛成一个函数后，新增任务路径只要走它就自动正确。
 */
export async function pollTracked(taskId, fetcher, opts = {}) {
  trackTaskId(taskId);
  try {
    const data = await pollTask(fetcher, opts);
    untrackTaskId(taskId);
    return data;
  } catch (err) {
    // 超时/失败时用户唯一能做的事是 `pwish task <id>`，所以 id 必须挂在错误上
    err.taskId = taskId;
    if (!err.taskIds) err.taskIds = [taskId];
    if (err.terminal) untrackTaskId(taskId);
    throw err;
  }
}

export async function waitForTasks(
  client,
  taskIds,
  { timeoutMs = 300_000, intervalMs = 3000, onProgress, maxConsecutiveErrors = 5 } = {},
) {
  const done = new Map();
  const started = Date.now();
  let errorCount = 0;
  let missCount = 0;
  while (Date.now() - started < timeoutMs) {
    const pending = taskIds.filter((id) => !done.has(id));
    let map;
    try {
      map = await batchTasks(client, pending);
      errorCount = 0;
    } catch (err) {
      // 鉴权/参数错误重试也不会好：与 pollTask 共用同一份 fatal 判定。
      // 以前 token 过期也要白等 5 轮，最后还给出「任务可能已完成」这种把原因带偏的提示。
      const fatal = ["UNAUTHORIZED", "INVALID_PARAM", "BAD_ID", "NO_TOKEN"];
      if (fatal.includes(String(err?.code || "")) || [401, 403].includes(Number(err?.status))) {
        err.taskIds = taskIds;
        err.done = done;
        throw err;
      }
      errorCount += 1;
      if (errorCount >= maxConsecutiveErrors) {
        err.taskIds = taskIds;
        err.done = done;
        err.message = `${err.message}\n（已重试 ${errorCount} 次仍失败；任务可能在服务端完成，用 \`pwish task <task_id>\` 按 id 查询）`;
        throw err;
      }
      await new Promise((r) => setTimeout(r, pollDelay(intervalMs)));
      continue;
    }
    if (map && Object.keys(map).length > 0) {
      // 拿到有效结果就清零：只有**连续**空响应才算异常。
      // 以前永不清零，15 分钟任务里零星几次空响应会累积到 11 次，把正常推进的任务判失败
      missCount = 0;
    } else if (!map || pending.length > 0) {
      // 批量接口偶尔返回空对象；连续多次全空才认为异常
      missCount += 1;
      if (missCount > 10) {
        const err = new Error("任务查询连续返回空结果，已放弃（可用 `pwish task <task_id>` 逐个查询）");
        err.taskIds = taskIds;
        // 已经跑完的那部分不能丢：钱花了、图也好了，调用方要能取回来
        err.done = done;
        throw err;
      }
    }
    for (const id of taskIds) {
      const item = map?.[id];
      if (!item || done.has(id)) continue;
      const state = Number(item.state ?? item.status ?? 0);
      const progress = Number(item.progress ?? 0);
      onProgress?.({ taskId: id, state, progress, item });
      // 失败优先于完成：和 pollTask 保持一致
      if (isFailureState(state)) {
        done.set(id, {
          ...item,
          failed: true,
          error: failureText(state, item),
          // 必须归一化成稳定字符串码：服务端会把失败码给成数字（15546），
          // 而 isQuotaExhausted() 比的是 "CREDIT_NOT_ENOUGH"，数字永远不相等 → 熔断失效
          code: normalizeFailureCode(state, item),
        });
      }
      else if (isDoneState(state, item)) done.set(id, item);
    }
    if (done.size === taskIds.length) break;
    await new Promise((r) => setTimeout(r, pollDelay(intervalMs)));
  }
  for (const id of taskIds) {
    if (!done.has(id)) done.set(id, { task_id: id, failed: true, timeout: true, error: "等待超时" });
  }
  return done;
}

export function imagesOf(item) {
  const answers = item?.answer;
  if (!Array.isArray(answers)) return [];
  return answers
    .flatMap((a) => (Array.isArray(a) ? a : [a]))
    .map((a) => ({
      url: a?.file || a?.url,
      thumb: a?.thumbnail,
      fileId: a?.file_id,
      isVideo: Boolean(a?.video || a?.is_video),
    }))
    .filter((a) => a.url);
}

function extFromUrl(url, fallback) {
  try {
    const p = new URL(url).pathname;
    const ext = path.extname(p).toLowerCase();
    if (ext && ext.length <= 6) return ext;
  } catch {
    /* ignore */
  }
  return fallback;
}

/** 只允许从这些域名下载/拉取结果，避免任务响应里的地址把请求带到任意主机。 */
const ALLOWED_HOSTS = [/(^|\.)aliyuncs\.com$/i, /(^|\.)aoscdn\.com$/i, /(^|\.)picwish\.cn$/i];

/**
 * 原子落盘：先写同目录临时文件再 rename。
 * 中途崩溃/磁盘满时不会留下半截文件被后续误当成完整图片。
 */
export function assertSafeUrl(raw) {
  let parsed;
  try {
    parsed = new URL(String(raw));
  } catch {
    const bad = new Error(`结果地址不合法：${String(raw).slice(0, 120)}`);
      bad.code = "BAD_URL";
      throw bad;
  }
  if (parsed.protocol !== "https:") {
    const e = new Error(`只允许 https 结果地址：${parsed.protocol}`);
    e.code = "BAD_URL"; // 带 code 才会被判成「不该重试」
    throw e;
  }
  // 只允许默认端口。白名单是「可注册域后缀」，不放宽端口的话
  // https://picwish.cn:6379/ 这类地址会被放行——它仍然是 https，但打的是别的服务。
  if (parsed.port) {
    const e = new Error(`结果地址不允许指定端口：${parsed.port}`);
    e.code = "BAD_URL";
    throw e;
  }
  if (!ALLOWED_HOSTS.some((re) => re.test(parsed.hostname))) {
    const e = new Error(`结果地址域名不在白名单：${parsed.hostname}`);
    e.code = "BAD_URL";
    throw e;
  }
  return parsed.toString();
}

/**
 * 原子地写入一个「不被占用」的文件名：既要不覆盖别人，也不能留下半截文件。
 *
 * 只有 `O_EXCL` 能保证不覆盖（`existsSync` 之后到写入之间是 TOCTOU 窗口，
 * `--concurrency 4` 实测会覆盖）。但直接往最终名字里写，进程被 Ctrl-C / 磁盘满时
 * 会留下一个**名字正常、内容是半截**的图——比报错更糟，因为它看起来是成功的。
 *
 * 所以：先写 `.part`，再 `link` 到最终名字。`link` 是原子的，目标已存在会 EEXIST，
 * 既拿到「不覆盖」的语义，又保证「要么完整、要么不存在」。
 */
/**
 * 把已写好的临时文件放到一个「不被占用」的最终名字。
 *
 * 优先硬链接（原子、不覆盖、目标已存在则 EEXIST）；文件系统不支持时退回
 * `copyFileSync(..., COPYFILE_EXCL)`——同样保证不覆盖，代价是拷贝期间崩溃会留下半截文件，
 * 这是 SMB/exFAT 这类环境的已知折衷（buf 版走的是「独占创建再写」）。
 */
export function placeUnique(tmp, file) {
  const dir = path.dirname(file);
  const ext = path.extname(file);
  const stem = path.basename(file, ext);
  for (let i = 0; i < 1000; i += 1) {
    const candidate = i === 0 ? file : path.join(dir, `${stem}-${i}${ext}`);
    try {
      fs.linkSync(tmp, candidate);
      return candidate;
    } catch (err) {
      if (err.code === "EEXIST") continue;
      if (["EPERM", "ENOSYS", "EXDEV", "EACCES", "ENOTSUP", "EOPNOTSUPP", "EMLINK"].includes(err.code)) {
        try {
          fs.copyFileSync(tmp, candidate, fs.constants.COPYFILE_EXCL);
          return candidate;
        } catch (copyErr) {
          if (copyErr.code === "EEXIST") continue;
          throw copyErr;
        }
      }
      throw err;
    }
  }
  throw new Error(`同名文件过多，无法落盘：${file}`);
}

export function writeFileUnique(file, buf) {
  const dir = path.dirname(file);
  const ext = path.extname(file);
  const stem = path.basename(file, ext);
  // 临时名用固定短前缀 + 随机后缀，不带 stem：
  //  1) 不可预测，且 O_EXCL 打开 → 不会被同名符号链接骗去覆盖别的文件；
  //  2) 不占文件名字节预算。之前拼 `.${stem}.${pid}.${rand}.part`，而 fitName
  //     已经把 stem 裁到 240 字节，临时名再长出 20 多字节就会 ENAMETOOLONG
  //     （CI 的 Node 24 上直接挂在这个用例上）
  const tmp = path.join(dir, `.pwish-${process.pid}-${randomBytes(6).toString("hex")}.part`);
  // open + write 必须在下面那个带 finally 的 try 里：写盘中途失败（磁盘满、配额超限）
  // 时异常会直接从 writeFileSync 抛出，之前的清理 finally 根本执行不到，
  // 目录里会留下一个和整张图同样大的 .part。反复失败会一直吃磁盘。
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, buf);
    } finally {
      fs.closeSync(fd);
    }
    for (let i = 0; i < 1000; i += 1) {
      const candidate = i === 0 ? file : path.join(dir, `${stem}-${i}${ext}`);
      try {
        fs.linkSync(tmp, candidate);
        return candidate;
      } catch (err) {
        if (err.code === "EEXIST") continue;
        // 个别文件系统（部分网络盘 / exFAT）不支持硬链接：退回「独占创建再写」
        // SMB/FUSE/exFAT 对 link() 常返回 ENOTSUP/EOPNOTSUPP；漏掉它们，
        // 「为不支持硬链接的文件系统准备的退路」在最需要时恰好不生效
        if (["EPERM", "ENOSYS", "EXDEV", "EACCES", "ENOTSUP", "EOPNOTSUPP", "EMLINK"].includes(err.code)) {
          return writeExclusive(candidate, stem, ext, dir, buf, i);
        }
        throw err;
      }
    }
    throw new Error(`同名文件过多，无法落盘：${file}`);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function writeExclusive(candidate, stem, ext, dir, buf, start) {
  for (let i = start; i < 1000; i += 1) {
    const target = i === start ? candidate : path.join(dir, `${stem}-${i}${ext}`);
    let fd;
    try {
      fd = fs.openSync(target, "wx");
    } catch (err) {
      if (err.code === "EEXIST") continue;
      throw err;
    }
    try {
      fs.writeFileSync(fd, buf);
      fs.closeSync(fd);
      fd = undefined;
      return target;
    } catch (err) {
      if (fd !== undefined) fs.closeSync(fd);
      fs.rmSync(target, { force: true });
      throw err;
    }
  }
  throw new Error(`同名文件过多，无法落盘：${candidate}`);
}

/** 单个结果文件的下载上限。图片工具不会产出这么大的文件，超过就是异常而不是正常结果。 */
const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;


export async function downloadImage(url, outDir, basename, fallbackExt = ".png", { timeoutMs = 120_000 } = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  const safeUrl = assertSafeUrl(url);
  const ext = extFromUrl(safeUrl, fallbackExt);
  // basename 可能含服务端给的 scene/task 片段，落盘前统一消毒，避免路径穿越。
  // 这里**不能**再用 safeName 的 80 字截断：basename 已含「工具名-时间戳」后缀，
  // 长文件名会把时间戳截掉，两次运行就写同一个文件（静默覆盖）。
  const file = path.join(outDir, `${fitName(sanitizeName(basename))}${ext}`);
  let res;
  // timeoutMs 是**这一次下载**的总预算，不是每一跳的预算：以前每跳各给一份完整的
  // timeoutMs，6 跳重定向就是 6 倍，外层算好的 240s 总预算完全失效
  const deadline = Date.now() + timeoutMs;
  const leftMs = () => deadline - Date.now();
  // 余量不足时直接按超时上报（外层已用满预算）
  const nextTimeout = () => {
    const left = leftMs();
    if (left <= 0) {
      const t = new Error(`下载超时（${Math.round(timeoutMs / 1000)}s）`);
      t.name = "TimeoutError";
      throw t;
    }
    return left;
  };
  try {
    // 不自动跟随重定向：白名单只校验了首跳，302 可以把请求带到任意主机（含内网）。
    // 每一跳都重新走 assertSafeUrl 再决定是否继续。
    res = await netFetch(safeUrl, { signal: AbortSignal.timeout(nextTimeout()), redirect: "manual" });
    let hops = 0;
    // 基准必须是「上一跳的地址」：用初始 safeUrl 解析相对 Location 会请求到错误路径
    // （CDN 常见 `Location: /new/path`），有效图片直接下载失败
    let current = safeUrl;
    while (res.status >= 300 && res.status < 400 && res.headers?.get?.("location") && hops < 5) {
      hops += 1;
      current = assertSafeUrl(new URL(res.headers.get("location"), current).toString());
      res = await netFetch(current, { signal: AbortSignal.timeout(nextTimeout()), redirect: "manual" });
    }
    if (res.status >= 300 && res.status < 400) {
      const loop = new Error(`结果地址重定向次数过多：${scrubText(safeUrl.slice(0, 120))}`);
        loop.code = "BAD_URL";
        throw loop;
    }
  } catch (err) {
    // 包装时要把 code/status 带过去：重试判定只认这两个字段，
    // 丢了就会把「地址不合法」「404」当成网络抖动重试三次。
    const wrapped = new Error(
      err.name === "TimeoutError" ? `下载超时（${Math.round(timeoutMs / 1000)}s）` : `下载失败：${scrubText(err.message)}`,
    );
    if (err.code) wrapped.code = err.code;
    if (err.status) wrapped.status = err.status;
    throw wrapped;
  }
  if (!res.ok) {
    const httpErr = new Error(`下载失败 HTTP ${res.status}：${scrubText(safeUrl.slice(0, 120))}`);
    // 必须有状态码：上面的重试判定靠它区分「该重试的网络问题」和「403/404 别白等三次」
    httpErr.status = res.status;
    throw httpErr;
  }
  const declared = Number(res.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > MAX_DOWNLOAD_BYTES) {
    const tooBig = new Error(
      `结果文件过大（${Math.round(declared / 1048576)} MB，上限 ${MAX_DOWNLOAD_BYTES / 1048576} MB）：${scrubText(safeUrl.slice(0, 120))}`,
    );
    tooBig.code = "TOO_LARGE";
    throw tooBig;
  }
  // 边下边写盘：整包进内存时，--concurrency 4 的批量峰值能到 4x50MB。
  // 只保留开头 64 字节做魔数校验（足够覆盖 png/jpg/webp/gif/bmp）。
  const dir = path.dirname(file);
  // 硬杀（SIGKILL、断电、容器被回收）时 finally 跑不到，会留下 .pwish-*.part。
  // 每张图几个 MB，攒久了就是垃圾。顺手清掉「一小时前的」——留出时间窗，
  // 免得把别的进程正在写的那份删了。
  sweepStaleParts(dir);
  const tmp = path.join(dir, `.pwish-${process.pid}-${randomBytes(6).toString("hex")}.part`);
  try {
    const { head, total } = await streamBodyToTemp(res, tmp, MAX_DOWNLOAD_BYTES, safeUrl);
    // HTTP 200 + XML/JSON 错误体（签名过期等）不能当图片落盘
    assertImageBytes(head, safeUrl);
    // URL 的扩展名并不可靠（第三方 CDN 常返回 image/jpeg 却挂着 .png）。
    // 扩展名跟着真实字节走，别让 .png 里装着 JPEG。
    const sniffed = sniffImageExt(head);
    const sniffedFile =
      sniffed && path.extname(file).toLowerCase() !== sniffed
        ? `${file.slice(0, -path.extname(file).length)}${sniffed}`
        : file;
    return { file: placeUnique(tmp, sniffedFile), bytes: total };
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * 写满整个缓冲区。
 *
 * `fs.writeSync` 返回实际写入字节数，可能小于缓冲区长度（信号中断、磁盘边界等）。
 * 直接调用并忽略返回值会**静默丢字节**：文件比预期短，但 total 按读到的字节算，
 * 落盘大小对不上、图片还会坏。循环到写完为止。
 */
export function writeAllSync(fd, buf, write = fs.writeSync) {
  let written = 0;
  while (written < buf.length) {
    // write 可注入：node:fs 的属性不可重定义，测试没法 mock，只能从这里下手
    const n = write(fd, buf, written, buf.length - written);
    // write 返回 0 不会推进 offset，循环会永远转下去。普通文件不该发生，
    // 但真发生了要报错（EIO），而不是把进程卡在这里等用户 Ctrl-C。
    if (n === 0) throw new Error(`写入 ${buf.length} 字节时底层返回 0，放弃以免死循环`);
    written += n;
  }
  return written;
}

const PART_RE = /^\.pwish-\d+-[0-9a-f]+\.part$/;
const sweptDirs = new Set();
const PART_STALE_MS = 60 * 60 * 1000;

/**
 * 清掉目录里残留的下载临时文件。
 *
 * 只认自己的命名（`.pwish-<pid>-<hex>.part`），且只删一小时以前的：
 * 同一台机器上并发的另一个 pwish 进程可能正在写它，时间窗用来避开。
 * 任何失败都吞掉——清理是顺手做的事，不该让下载失败。
 */
export function sweepStaleParts(dir, { now = Date.now() } = {}) {
  // 每个进程每个目录只扫一次：目录里有几千张图时，readdir + stat 一次就是 33ms，
  // 批量 500 张图等于白扫 17 秒（实测）。清理是收尾动作，扫一次足够。
  if (sweptDirs.has(dir)) return 0;
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    // 目录还不存在（调用方稍后自己建）或没权限：**不要**记进 sweptDirs，
    // 否则这次失败会让该目录在本次进程里永远不被清理
    return 0;
  }
  sweptDirs.add(dir);
  let removed = 0;
  for (const name of names) {
    if (!PART_RE.test(name)) continue;
    const full = path.join(dir, name);
    try {
      if (now - fs.statSync(full).mtimeMs < PART_STALE_MS) continue;
      fs.rmSync(full, { force: true });
      removed += 1;
    } catch {
      /* 别人删了/没权限：忽略 */
    }
  }
  return removed;
}

/** 把响应体写到临时文件，返回总字节数和开头一段（供魔数校验）。 */
async function streamBodyToTemp(res, tmp, limit, urlForMsg) {
  const tooLarge = (size) => {
    const shown = size ? `${Math.round(size / 1048576)} MB，` : "";
    const err = new Error(`结果文件过大（${shown}上限 ${limit / 1048576} MB）：${urlForMsg.slice(0, 120)}`);
    err.code = "TOO_LARGE";
    return err;
  };
  const fd = fs.openSync(tmp, "wx", 0o600);
  let total = 0;
  const head = [];
  let headLen = 0;
  const keepHead = (chunk) => {
    if (headLen >= 64) return;
    const take = chunk.subarray(0, 64 - headLen);
    head.push(Buffer.from(take));
    headLen += take.length;
  };
  try {
    const reader = res.body?.getReader?.();
    if (!reader) {
      // 没有可读流（部分运行时 / 假响应）：退回整包读，上限照样卡住
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > limit) throw tooLarge(buf.length);
      writeAllSync(fd, buf);
      return { head: buf.subarray(0, 64), total: buf.length };
    }
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw tooLarge(total);
      }
      keepHead(value);
      writeAllSync(fd, value);
    }
  } finally {
    fs.closeSync(fd);
  }
  return { head: Buffer.concat(head), total };
}

/** 套图 / 详情图任务（tasks/login/suite/{id}），返回含 items 的原始 data。 */
/** 任务详情解析：先试对话式任务，再试套图/详情图，最后试会话。 */
export async function resolveTask(client, id) {
  // 登录态失效与网络故障不是「这个 id 不存在」，必须原样抛出：
  // 否则 `pwish task <id>` 会把「token 过期」报成「任务不存在，可能已过期」，把人带偏。
  // 「查询本身失败」和「这个 id 不存在」必须分开：
  // 网关 5xx / 限流 429 时若返回 null，上层会报「任务不存在/已过期」，
  // 用户据此重跑 → 二次扣费。这类错误一律原样抛出。
  const rethrowFatal = (err) => {
    const code = err?.code;
    if (code === "UNAUTHORIZED" || code === "NETWORK_ERROR" || code === "TIMEOUT") throw err;
    const status = Number(err?.status);
    if (status === 401 || status === 403 || status === 429 || status >= 500) throw err;
  };
  try {
    const map = await batchTasks(client, [id]);
    const item = map[id];
    // 批量接口对未知 id 会返回 state=15021 的占位对象，用 message_id 判断是否真实存在
    if (item && (item.message_id || item.task_id)) return { kind: "image", item };
  } catch (err) {
    rethrowFatal(err); // 不是对话式任务 id，继续尝试
  }
  try {
    // 单条消息接口：`pwish show` 给出的是 message_id，用这个才能查到
    const res = await client.request(`tasks/login/image-messages/${id}`, { timeout: 15_000, retries: 0 });
    const item = res.data;
    if (item && (item.message_id || item.task_id || item.answer)) return { kind: "image", item };
  } catch (err) {
    rethrowFatal(err); // 过期或不是消息 id
  }
  // 「套图/详情图任务」与「会话 id」两类入口代价低，并行探一次；
  // 全都没命中再去探工具接口（串行的话最坏 14 次请求，实测要 1.6–2s）。
  // 注意：套图这一段不要写成串行 try——它就在下面这组并行里。
  const [suiteRes, convRes] = await Promise.allSettled([
    client.request(`tasks/login/suite/${id}`, { timeout: 15_000, retries: 0 }).then((r) => r.data),
    client.request(`image/conversations/${id}`, { timeout: 15_000, retries: 0 }).then((r) => r.data),
  ]);
  if (suiteRes.status === "fulfilled" && suiteRes.value) return { kind: "suite", item: suiteRes.value };
  if (suiteRes.status === "rejected") rethrowFatal(suiteRes.reason);
  if (convRes.status === "fulfilled" && convRes.value) return { kind: "conversation", item: convRes.value };
  if (convRes.status === "rejected") rethrowFatal(convRes.reason);

  // 工具任务（抠图/放大/换背景…）不在对话消息表里，必须用各自的轮询接口反查；
  // 否则 `pwish task <id>` 会把刚跑完的任务报成「已过期」。
  // 多个工具共用一个接口（gem-image-edit 三个、scale 两个），先按接口去重。
  const endpoints = [...new Set(Object.values(TOOL_TASK_ENDPOINTS))];
  return findToolTask(client, id, endpoints);
}

/**
 * 并发探工具接口，拿到第一个命中就返回。
 *
 * 串行试探最坏要 14 次请求（实测过期 id 耗时 1.6–2s、17 次 HTTP）；
 * 并发后只受最慢那一个限制。请求都是只读 GET，并发安全。
 */
async function findToolTask(client, id, endpoints) {
  const toolOf = new Map();
  for (const [tool, ep] of Object.entries(TOOL_TASK_ENDPOINTS)) {
    if (!toolOf.has(ep)) toolOf.set(ep, tool);
  }
  const attempts = endpoints.map((endpoint) =>
    client
      .request(`${endpoint}/${id}`, { timeout: 15_000, retries: 0 })
      .then((res) => {
        const item = res.data;
        const state = Number(item?.state ?? item?.status ?? 0);
        const isOurs = item && String(item.task_id || item.id || "") === String(id);
        // 服务端对未知 id 会回 state=15021 / 负数，别把占位对象当成真实任务
        if (isOurs && !(state < 0 || state === 15021)) return { kind: "tool", tool: toolOf.get(endpoint), item };
        return null;
      })
      .catch((err) => {
        // 登录失效 / 网络故障 / 限流 / 网关错误都不能被当成「这个接口不认识这个 id」
        const code = err?.code;
        if (code === "UNAUTHORIZED" || code === "NETWORK_ERROR" || code === "TIMEOUT") return { fatal: err };
        const status = Number(err?.status);
        if (status === 401 || status === 403 || status === 429 || status >= 500) return { fatal: err };
        return null;
      }),
  );
  const results = await Promise.all(attempts);
  const fatal = results.find((r) => r && r.fatal);
  if (fatal) throw fatal.fatal;
  return results.find((r) => r && r.kind) || null;
}


/**
 * 各工具的轮询接口。
 *
 * `pwish task <id>` 必须能查到**工具刚建的任务**：这些任务不在对话消息表里，
 * `/image-messages` 会直接回「task request exceed time」，但各自的轮询接口知道。
 * 实测：刚跑完的抠图任务用 `/image-messages/batch` 查会报过期，
 * 用 `/segmentation/<id>` 能正常拿到 state=1 与结果 URL。
 */
export const TOOL_TASK_ENDPOINTS = {
  cutout: "tasks/login/segmentation",
  upscale: "tasks/login/scale",
  restore: "tasks/login/scale-pro",
  dewatermark: "tasks/login/auto-watermark-image",
  wrinkle: "tasks/login/external/remove-wrinkle",
  colorize: "tasks/login/colorization",
  erase: "tasks/login/object-refine",
  expand: "tasks/login/self-image-expand",
  translate: "tasks/login/external/image-translate",
  whitebg: "tasks/login/external/gem-image-edit",
  mannequin: "tasks/login/external/gem-image-edit",
  flatlay: "tasks/login/external/gem-image-edit",
  bg: "tasks/login/background",
  convert: "tasks/image-conversion",
};

/** 从任意一种任务结果里取出图片 URL（套图/详情图按场景平铺）。 */
export function taskImageUrls(resolved) {
  if (!resolved) return [];
  const { kind, item } = resolved;
  if (kind === "conversation") {
    return (item.items || []).flatMap((it) => imagesOf(it).map((i) => i.url));
  }
  if (kind === "suite") {
    // 套图/详情图：items 按场景分组，answer 是兜底的平铺结果
    const items = item.items;
    if (items && typeof items === "object" && !Array.isArray(items)) {
      const urls = Object.values(items).flatMap((it) => imagesOf(it).map((i) => i.url));
      if (urls.length) return urls;
    }
    return imagesOf(item).map((i) => i.url);
  }
  if (kind === "tool") {
    // 工具任务的轮询接口直接给 `image`（或 image_1/image_2…），没有 answer 数组
    const direct = [item.image, item.image_url, item.result, item.url, ...(item.images || [])].filter(Boolean);
    const fromAnswer = imagesOf(item).map((i) => i.url);
    return [...new Set([...fromAnswer, ...direct])];
  }
  return imagesOf(item).map((i) => i.url);
}

export async function listConversations(client, { page = 1, perPage = 20 } = {}) {
  const res = await client.request("image/conversations", { query: { page, per_page: perPage } });
  return res.data;
}

export async function getConversation(client, conversationId, { page = 1, perPage = 50 } = {}) {
  const res = await client.request(`image/conversations/${conversationId}`, { query: { page, per_page: perPage } });
  return res.data;
}

export async function queueStatus(client) {
  const res = await client.request("image/conversations/task-queue");
  return res.data;
}

/**
 * 校验 token 是否真实有效。
 * 注意：vips/all-free-counts 对无效 token 也会返回 200，不能用来判断登录态，
 * 因此这里用会返回 401 的会话列表接口做探针。
 */
export async function verifyToken(client) {
  // 非 2xx 在 api.js 里已经抛成 ApiError（401/403 → UNAUTHORIZED），走得到这里的
  // 一定是 2xx。以前那句 `res.status !== 200` 是死代码——真出现 201 还会被误判成未授权。
  await client.request("image/conversations", { query: { page: 1, per_page: 1 } });
  return true;
}

export async function freeCounts(client, cfg = client?.cfg) {
  // 站点按 website 返回不同的计数字段；默认 zh（product_id 482 就是中文站），
  // 不能因为调用方没传 cfg 就退化成 en。
  const website = cfg?.language === "en" ? "en" : "zh";
  const res = await client.request("vips/all-free-counts", { query: { website } });
  return res.data;
}
