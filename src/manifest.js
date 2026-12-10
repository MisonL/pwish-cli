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
/** 清单文件本身的清理：超过这个天数没碰过的输出目录，清单作废（省磁盘）。 */
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** 清单文件数量上限：按输出目录分文件，用得多就会堆。 */
const MAX_FILES = 200;
/**
 * 按数量清理时只动「这么久没写」的清单。
 *
 * 光看数量会删掉「上周用过、这周还没重跑」的目录，那类清单删了照样会让重跑
 * 重新提交、重新扣额度。所以数量上限只对老文件生效；新鲜文件再多也留着。
 */
const MIN_PRUNE_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 清单放配置目录，不放进输出目录。
 *
 * 输出目录是用户要拿走的成品：往里塞一个隐藏文件，`readdirSync` 数文件数的脚本会
 * 突然多一个，打包/上传也会带上它。按输出目录做哈希分文件，互不干扰。
 */
/** 清单目录：配置文件旁边，按输出目录分文件。 */
export function manifestsDir() {
  return path.join(configDir(), "manifests");
}

export function manifestPath(outDir) {
  const key = createHash("sha256").update(path.resolve(outDir)).digest("hex").slice(0, 16);
  return path.join(manifestsDir(), `${key}.json`);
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
export function saveManifest(outDir, data, { now = Date.now() } = {}) {
  const file = manifestPath(outDir);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // 先并上磁盘上已有的 done：两个进程同时跑同一个输出目录时，
  // 后写的那个原来会把先写的记录整份覆盖掉，结果两边都以为对方没处理过、重复提交。
  // 合并只能缩小窗口，不能彻底消除竞态（没有文件锁），但足以避免"整份丢失"。
  const merged = { ...data };
  try {
    const disk = JSON.parse(fs.readFileSync(file, "utf8"));
    if (disk && typeof disk === "object" && disk.done && typeof disk.done === "object") {
      merged.done = { ...disk.done, ...data.done };
    } else {
      merged.done = { ...data.done };
    }
  } catch {
    merged.done = { ...data.done };
  }
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  pruneManifests({ now });
}

/**
 * 清理老的清单文件。
 *
 * 单个清单有 5000 条上限，但**文件数**没有：按输出目录分文件，换一个 `-o` 就多一个。
 * 长期使用（脚本每天换目录）会一直堆下去。这里按「30 天没碰」和「最多 200 个」两条
 * 兜底，都从旧的开始删。
 *
 * 代价说清楚：清单被删掉之后，那个输出目录的 `--skip-existing` 会从零开始——
 * 即重跑时已处理过的图会重新提交、重新扣额度。所以只删「很久没动」的，
 * 正在用的目录刚写过，mtime 是新的，不会被删。
 */
export function pruneManifests({ now = Date.now(), dir = manifestsDir() } = {}) {
  let names;
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".json"));
  } catch {
    return { removed: 0 };
  }
  const files = [];
  for (const name of names) {
    const full = path.join(dir, name);
    try {
      files.push({ full, mtime: fs.statSync(full).mtimeMs });
    } catch {
      /* 刚被别人删掉 */
    }
  }
  let removed = 0;
  const drop = (f) => {
    try {
      fs.rmSync(f.full, { force: true });
      removed += 1;
    } catch {
      /* 删不掉就算了，下次再说 */
    }
  };
  const keep = [];
  for (const f of files) {
    if (now - f.mtime > MAX_AGE_MS) drop(f);
    else keep.push(f);
  }
  if (keep.length > MAX_FILES) {
    const prunable = keep.filter((f) => now - f.mtime > MIN_PRUNE_AGE_MS);
    if (prunable.length > 0) {
      prunable.sort((a, b) => a.mtime - b.mtime);
      // 只删老到可以动的那些，删到上限为止
      const need = Math.min(prunable.length, keep.length - MAX_FILES);
      for (const f of prunable.slice(0, need)) drop(f);
    }
  }
  return { removed };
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
