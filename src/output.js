/** 终端输出层：stdout/stderr 与 ANSI 着色统一从这里走。 */

// 颜色策略：NO_COLOR 一律关（de facto 标准）；FORCE_COLOR 强制开（CI 里看日志）；
// 默认看 stdout 是不是终端，管道/重定向时不出转义码。
// FORCE_COLOR=0 是字符串真值：直接当布尔用会「设置 0 反而强制彩色」，必须先解析
const forceColor = process.env.FORCE_COLOR;
const forceOn = forceColor !== undefined && forceColor !== "" && forceColor !== "0" && forceColor.toLowerCase() !== "false";
const colorEnv = process.env.NO_COLOR ? "never" : forceOn ? "always" : "auto";
const tty = colorEnv === "always" || (colorEnv === "auto" && Boolean(process.stdout.isTTY));

/** 着色前缀（非 TTY 时为空字符串，保证管道输出干净）。 */
export const cyan = tty ? "\u001b[36m" : "";
export const green = tty ? "\u001b[32m" : "";
export const red = tty ? "\u001b[31m" : "";
export const yellow = tty ? "\u001b[33m" : "";
export const dim = tty ? "\u001b[2m" : "";
export const reset = tty ? "\u001b[0m" : "";

let quiet = false;

/** 静默模式：只保留结果行，进度/提示全部丢弃（脚本调用时用）。 */
export function setQuiet(value) {
  quiet = Boolean(value);
}

/** 进度/提示 → stderr，不污染可管道化的 stdout。 */
/**
 * 打印用户给的文件名之前先洗一遍控制字符。
 *
 * 文件名里可以有换行和制表符（POSIX 只禁 `/` 和 NUL），原样打出来会把一行进度
 * 拆成两行、或者让 `[3/12]` 后面的名字错位。只影响显示，不影响实际路径。
 */
export function displayName(input) {
  return String(input).replace(/[\r\n\t]+/g, " ");
}

/**
 * 把服务端给的时间格式化成本地可读时间。
 *
 * 站点给的是**秒级时间戳**，但换实现/加字段时可能变成 ISO 字符串或 null。
 * 直接 `n * 1000` 在非数字上得到 NaN，`new Date(NaN)` 会显示成 "Invalid Date"
 * —— 一行历史里出现这种东西比空着更糟。认不出就返回空串。
 */
export function formatWhen(value, locale = "zh-CN") {
  if (value === null || value === undefined || value === "") return "";
  let ms;
  if (typeof value === "number") ms = value > 1e12 ? value : value * 1000;
  else if (/^\d+(\.\d+)?$/.test(String(value).trim())) {
    const n = Number(String(value).trim());
    ms = n > 1e12 ? n : n * 1000;
  } else {
    ms = Date.parse(String(value));
  }
  const d = new Date(ms);
  // NaN / Infinity 到这里都会变成 Invalid Date，一处挡掉就够
  if (Number.isNaN(d.getTime())) return "";
  try {
    return d.toLocaleString(locale);
  } catch {
    // 精简 ICU 的 Node 上指定 locale 可能抛 RangeError：退回默认格式
    return d.toLocaleString();
  }
}

export function log(msg) {
  if (quiet) return;
  // 单行进度条占着同一行，写普通日志前先抹掉它，免得两行糊在一起
  if (progressActive) clearProgress();
  process.stderr.write(`${msg}\n`);
}

/**
 * 单行就地刷新的进度（批量任务用）。
 *
 * 只在 TTY 且非 quiet 时输出：管道/重定向里写 `\r` 会变成一堆垃圾字符，
 * 测试环境也不是 TTY，天然不受影响。
 */
let progressActive = false;

export function progress(msg) {
  if (quiet || !process.stderr.isTTY) return;
  const text = String(msg);
  // `\x1b[K` 清掉本行残留：新内容比上次短时不会留下尾巴
  process.stderr.write(`\r${text}\x1b[K`);
  progressActive = true;
}

/** 收尾：把进度行抹掉，让后续输出从干净的一行开始。 */
export function clearProgress() {
  if (!progressActive) return;
  process.stderr.write("\r\x1b[K");
  progressActive = false;
}

/** 测试注入点：把结果行收集到内存，避免在用例里改 process.stdout 影响测试报告输出。 */
let sink = null;

export function setSink(fn) {
  sink = typeof fn === "function" ? fn : null;
}

function writeResult(text) {
  if (sink) sink(text);
  else process.stdout.write(text);
}

/** 结果 → stdout。 */
export function say(msg) {
  writeResult(`${msg}\n`);
}

/** 机器可读输出。 */
export function json(obj) {
  writeResult(`${JSON.stringify(obj, null, 2)}\n`);
}


/**
 * 「同一个百分比只在变化时打一次」+ 长时间无变化时给心跳。
 *
 * 以前每 3 秒无条件打一行 `40%`，服务端进度卡住时能刷几十行同样的内容；
 * 而 progress 恒为 0 时又整段静默，用户分不清「在跑」和「假死」。
 */
export function createProgressReporter({ everyMs = 15_000 } = {}) {
  const last = new Map();
  const started = Date.now();
  return function report(key, progress) {
    const now = Date.now();
    const pct = Number(progress) || 0;
    const prev = last.get(key) || { pct: -1, at: 0 };
    const changed = pct !== prev.pct;
    const stale = now - prev.at >= everyMs;
    if (!changed && !stale) return;
    last.set(key, { pct, at: now });
    const waited = Math.round((now - started) / 1000);
    const tail = waited >= 10 ? `  ${dim}已等待 ${waited}s${reset}` : "";
    log(`${dim}  ${String(key).slice(0, 8)} ${pct}%${tail}`);
  };
}

/**
 * 当前是否处于 --json 模式。
 *
 * bin/pwish.js 在出错时需要知道这一点才能输出机器可读的错误；
 * 以前它在 bin 里裸扫 `process.argv`，于是 `--json=true` 漏判、
 * `-- --json`（位置参数）误判。真相只有一个：解析后的 flags。
 */
let jsonMode = false;
export function setJsonMode(on) {
  jsonMode = Boolean(on);
}
/** 供「绕过 log() 直接写 stderr」的地方判断要不要闭嘴（例如 bin 里的升级提示）。 */
export function isQuiet() {
  return quiet;
}

export function isJsonMode() {
  return jsonMode;
}
