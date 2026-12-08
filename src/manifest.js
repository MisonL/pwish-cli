import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { configDir } from "./config.js";

/**
 * 批量处理过的输入清单。
 *
 * 存在的理由只有一个：中断之后重跑会**再扣一次额度**。批量没有断点续传时，
 * 用户按 Ctrl-C 再跑一遍，前面已经成功、已经下载的那几张会被重新建任务。
 * 这里按「工具 + 真实路径 + 大小 + 修改时间」记住处理成功的输入，
 * 加 --skip-existing 时命中就不再提交。
 *
 * 只记「成功」的：失败、部分成功的输入不写进去，重跑时它们会被重新处理。
 */

const MAX_ENTRIES = 5000;

/**
 * 清单放配置目录，不放进输出目录。
 *
 * 输出目录是用户要拿走的成品：往里塞一个隐藏文件，`readdirSync` 数文件数的脚本会
 * 突然多一个，打包/上传也会带上它。按输出目录做哈希分文件，互不干扰。
 */
export function manifestPath(outDir) {
  const key = createHash("sha256").update(path.resolve(outDir)).digest("hex").slice(0, 16);
  return path.join(configDir(), "manifests", `${key}.json`);
}

/** 输入的指纹。改了内容（大小或 mtime 变）就算新输入，会重新处理。 */
export function inputFingerprint(file, tool) {
  const st = fs.statSync(file);
  // 用真实路径：同一个文件从目录和显式路径各传一次时两条记录要能对上
  return `${tool}|${fs.realpathSync(file)}|${st.size}|${Math.round(st.mtimeMs)}`;
}

/** 读清单；不存在、损坏、结构不对都当成空清单——它只是加速器，不是事实来源。 */
export function loadManifest(outDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(manifestPath(outDir), "utf8"));
    if (raw && typeof raw === "object" && raw.done && typeof raw.done === "object") return raw;
  } catch {
    /* 没有清单是常态 */
  }
  return { version: 1, done: {} };
}

/** 原子写：先写同目录临时文件再 rename，中途崩溃不会留下半截 JSON。 */
export function saveManifest(outDir, data) {
  const file = manifestPath(outDir);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export function recordDone(manifest, key, info) {
  manifest.done[key] = { at: new Date().toISOString(), ...info };
  // 无上限增长会让清单变成几千条的负担：超出就按时间砍掉最旧的
  const keys = Object.keys(manifest.done);
  if (keys.length > MAX_ENTRIES) {
    keys
      .sort((a, b) => String(manifest.done[a].at).localeCompare(String(manifest.done[b].at)))
      .slice(0, keys.length - MAX_ENTRIES)
      .forEach((k) => delete manifest.done[k]);
  }
}

/**
 * 把输入分成「已处理过」和「要处理」两堆。
 * 不看磁盘上有没有输出文件——输出名带时间戳，按名字判断只会误判。
 */
export function splitByManifest(inputs, tool, manifest) {
  const pending = [];
  const already = [];
  for (const file of inputs) {
    let key;
    try {
      key = inputFingerprint(file, tool);
    } catch {
      // stat 失败（刚被删）就交给后面正常的输入校验报错
      pending.push({ file, key: null });
      continue;
    }
    if (manifest.done[key]) already.push(file);
    else pending.push({ file, key });
  }
  return { pending, already };
}
