/**
 * 文件名与时间戳工具。
 *
 * 结果文件名里会拼进「服务端返回的 scene key」「任务 id」「原始文件名」，
 * 这些内容都不是本地可控的：必须清掉路径分隔符与控制字符，避免写出到目标目录之外。
 */

/**
 * 时间戳片段：`2026-11-27T10-30-00-123`（含毫秒，本地时区）。
 *
 * 之前只到秒：同一秒内跑两次（批量里同名文件、脚本连跑）会得到同一个文件名，
 * 后一次直接把前一次的结果覆盖掉。加毫秒把碰撞概率降到可以忽略。
 * 用本地时间而不是 UTC：文件名是给人看、给人排序的，跟 `ls -l` 对得上才有用。
 */
export function timestamp(now = new Date()) {
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  return `${date}T${time}-${pad(now.getMilliseconds(), 3)}`;
}

/**
 * 把任意字符串变成安全的文件名片段：
 * 去掉路径分隔符与 Windows 保留字符、压缩连续点、去掉首尾点和空白、限长。
 */
/**
 * 只做字符消毒，不截断。用于「已经拼好的完整基名」（含工具名与时间戳）：
 * 再截一次会把末尾的时间戳挤掉，导致同名文件互相覆盖。
 */
export function sanitizeName(part, fallback = "image") {
  const cleaned = String(part ?? "")
    .normalize("NFKC")
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/-{2,}/g, "-")
    .replace(/^[-.\s]+|[-.\s]+$/g, "");
  return cleaned || fallback;
}

/**
 * 按字节裁剪文件名，**保留结尾**（时间戳在结尾，是唯一性来源）。
 * 中文一字 3 字节，文件系统单段通常 255 字节上限，这里留出扩展名余量。
 */
export function fitName(name, maxBytes = 240) {
  const chars = Array.from(String(name));
  let out = chars.join("");
  while (out && Buffer.byteLength(out, "utf8") > maxBytes) {
    chars.shift();
    out = chars.join("");
  }
  return out || "image";
}

export function safeName(part, fallback = "image") {
  const cleaned = String(part ?? "")
    .normalize("NFKC")
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/-{2,}/g, "-")
    .replace(/^[-.\s]+|[-.\s]+$/g, "");

  // 按 UTF-16 码元 slice 会把 emoji 切成半个代理对（落盘变 U+FFFD）。
  // 先按码元截断，再检查末尾是否是孤立代理项，是就多退一位。
  let out = cleaned.slice(0, 80);
  const lastCode = out.charCodeAt(out.length - 1);
  if (out.length && lastCode >= 0xd800 && lastCode <= 0xdbff) out = out.slice(0, -1);
  return out || fallback;
}
