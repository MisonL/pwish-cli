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

/**
 * 清单键：**最长存在前缀做 realpath，剩下原样拼回去**。
 *
 * 只用 `path.resolve` 时，macOS 上 `-o /tmp/x` 与 `-o /private/tmp/x` 会算出两个键、
 * 两份清单，`--skip-existing` 互不相认（重跑就重复提交）。
 * 但直接对整条路径 realpath 也有问题：目录还不存在时失败，键会随「目录何时被创建」变化——
 * 同一个 `-o` 在批量开始前与开始后算出的键不同。这里只解析**存在的最长前缀**：
 * `/tmp/x/out` 里 `/tmp` 解析成 `/private/tmp`，`x/out` 原样保留，目录建不建都不影响键。
 */
/** Windows 上 `realpathSync` 可能返回 8.3 短名（`RUNNER~1`），native 版本才会展开成长名。 */
function realpathOf(p) {
  try {
    return typeof fs.realpathSync.native === "function" ? fs.realpathSync.native(p) : fs.realpathSync(p);
  } catch {
    return null;
  }
}

/**
 * 解析成可比较的规范路径：最长存在前缀用 native realpath，剩余组件原样拼回；
 * Windows 再统一小写（路径大小写不敏感，`C:\A` 与 `c:\a` 必须算同一个键）。
 */
/** Windows 建目录时会静默去掉每段结尾的点和空格：`out.` 和 `out` 是同一个目录。 */
function win32Segment(seg) {
  return seg.replace(/[. ]+$/, "").toLowerCase();
}

/**
 * `\\?\` 前缀是「扩展长度路径」，它绕过 Win32 的所有路径规整——包括去掉结尾的点和空格。
 * 在这种路径里 `out.` 和 `out` 是两个不同目录，归一反而会把它们并成一个清单键。
 */
function isExtendedPath(p) {
  return /^\\\\[?.]\\/.test(p);
}

function canonicalPath(outDir) {
  const resolved = path.resolve(outDir);
  const rest = [];
  let cur = resolved;
  for (;;) {
    const real = realpathOf(cur);
    if (real !== null) {
      const joined = rest.length ? path.join(real, ...rest) : real;
      if (process.platform !== "win32") return joined;
      // 逐段归一：realpath 出来的部分已经存在（不含尾点），剩下的组件可能带
      if (isExtendedPath(joined)) return joined.toLowerCase();
      const r = path.win32.parse(joined).root;
      return [r.toLowerCase(), ...joined.slice(r.length).split(/[\\/]+/)].map((seg, i) => (i === 0 ? seg : win32Segment(seg))).join("\\");
    }
    const parent = path.dirname(cur);
    if (parent === cur) {
      if (process.platform !== "win32") return resolved;
      if (isExtendedPath(resolved)) return resolved.toLowerCase();
      const root = path.win32.parse(resolved).root.toLowerCase();
      return (
        root +
        resolved
          .slice(root.length)
          .split(/[\\/]+/)
          .map(win32Segment)
          .join("\\")
      );
    }
    rest.unshift(path.basename(cur));
    cur = parent;
  }
}

/** 仅测试用：把一段路径按 Windows 规则归一（大小写 + 尾点尾空格）。 */
export function normalizeWin32Path(p) {
  if (isExtendedPath(p)) return p.toLowerCase();
  const root = path.win32.parse(p).root;
  return root.toLowerCase() + p.slice(root.length).split(/[\\/]+/).map(win32Segment).join("\\");
}

function manifestKey(outDir) {
  const resolved = path.resolve(outDir);
  const real = canonicalPath(resolved);
  const legacy = createHash("sha256").update(resolved).digest("hex").slice(0, 16);
  const key = createHash("sha256").update(real).digest("hex").slice(0, 16);
  return { key, legacy, moved: key !== legacy };
}

export function manifestPath(outDir) {
  const { key } = manifestKey(outDir);
  return path.join(manifestsDir(), `${key}.json`);
}

/**
 * 老版本的键（未做 realpath）如果存在就把记录搬过来，避免升级后第一次重跑重复扣额度。
 * 只在两个键不同、且新键还没有文件时搬；搬完删旧的（里面记录已并进去）。
 */
function migrateLegacyManifest(outDir) {
  const { key, legacy, moved } = manifestKey(outDir);
  if (!moved) return;
  const dir = manifestsDir();
  const from = path.join(dir, `${legacy}.json`);
  const to = path.join(dir, `${key}.json`);
  if (!fs.existsSync(from)) return;
  // 先硬链接：同目录同一文件系统，link 是**原子**的，目标已存在直接 EEXIST，
  // 既不会覆盖别人正在用的清单，也不会出现「目标文件写了一半被读到」的窗口
  // （copyFileSync + EXCL 能防覆盖，但不是原子的）。链接成功再删老键。
  try {
    fs.linkSync(from, to);
  } catch (err) {
    if (err?.code === "EEXIST") return;
    // 文件系统不支持硬链接（exFAT 等）时退回带 EXCL 的复制：仍是「不覆盖」，只是不保证原子读
    try {
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    } catch {
      return; // 搬不动就留着老清单：新键从空清单开始，只是这次重跑多处理几张
    }
  }
  try {
    fs.unlinkSync(from);
  } catch {
    /* 删不掉也无害：新键已是同一份内容（硬链接），老键下次还会命中同一个迁移分支 */
  }
}

/** 输入的指纹。改了内容（大小或 mtime 变）就算新输入，会重新处理。 */
export function inputFingerprint(file, tool) {
  return inputFingerprints(file, tool)[0];
}

/**
 * 同一个输入可能算出的所有指纹：主键用 native realpath（Windows 上才不会退化成 8.3 短名），
 * 另一个用普通 realpath（老版本写进清单的就是这个）。
 *
 * 查找时两个都认：换实现不会让已存的记录失效，用户不会因为升级就重跑一遍重复扣额度。
 */
/**
 * 由真实路径变体拼出指纹键（纯函数，便于直接测 null/重复这两种边界）。
 *
 * `realpathOf` 失败会给出 null，绝不能拼进键：那会让所有失败的文件共用一个
 * `tool|null|size|mtime`，同大小的文件互相冒认「已处理」，--skip-existing 下静默不出图。
 */
export function fingerprintKeys(tool, st, paths) {
  const real = (paths || []).filter((p) => typeof p === "string" && p !== "");
  if (!real.length) throw new Error("无法解析真实路径");
  const tail = `|${st.size}|${Math.round(st.mtimeMs)}`;
  return [...new Set(real)].map((p) => `${tool}|${p}${tail}`);
}

export function inputFingerprints(file, tool) {
  const st = fs.statSync(file);
  // realpath 失败（权限、不支持的挂载）时 realpathOf 返回 null：绝不能把它拼进键，
  // 否则所有失败的文件都退化成同一个 `tool|null|size|mtime`，同大小的文件互相冒认
  // 「已处理」，--skip-existing 下会静默不出图
  const paths = [realpathOf(file)];
  try {
    paths.push(fs.realpathSync(file));
  } catch {
    /* 老 realpath 失败就只用主键 */
  }
  return fingerprintKeys(tool, st, paths);
}

/** 读清单；不存在、损坏、结构不对都当成空清单——它只是加速器，不是事实来源。 */
export function loadManifest(outDir) {
  migrateLegacyManifest(outDir);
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
  let raw = null;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    // 只有「文件不存在」才是安全覆盖。EBUSY/EPERM/EMFILE 说明对方的清单就在那儿但读不到，
    // 这时候整份覆盖会把对方 2 秒内的记录抹掉——那正是合并要防的事。宁可抛错让上层
    // 报「记账失败」（退出码 7、提示重跑会重复扣额度），也不静默丢记录。
    if (err?.code !== "ENOENT") throw err;
  }
  if (raw !== null) {
    let disk = null;
    try {
      disk = JSON.parse(raw);
    } catch {
      /* 内容坏了：当成空清单（加速器坏了不该挡住主流程） */
    }
    if (disk && typeof disk === "object" && disk.done && typeof disk.done === "object") {
      merged.done = capEntries({ ...disk.done, ...data.done });
    }
  }
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 });
    // Windows 上另一个进程正开着目标文件时 rename 会失败，重试几次再放弃
    for (let attempt = 0; ; attempt += 1) {
      try {
        fs.renameSync(tmp, file);
        break;
      } catch (err) {
        if (attempt >= 3) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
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

/** 超出上限就按时间砍掉最旧的。合并之后也要裁：两个进程各带 5000 条，并起来就是 1 万。 */
function capEntries(done) {
  const keys = Object.keys(done);
  if (keys.length <= MAX_ENTRIES) return done;
  keys
    .sort((a, b) => String(done[a].at).localeCompare(String(done[b].at)))
    .slice(0, keys.length - MAX_ENTRIES)
    .forEach((k) => delete done[k]);
  return done;
}

export function recordDone(manifest, key, info) {
  manifest.done[key] = { at: new Date().toISOString(), ...info };
  capEntries(manifest.done);
}

/**
 * 把输入分成「已处理过」和「要处理」两堆。
 * 不看磁盘上有没有输出文件——输出名带时间戳，按名字判断只会误判。
 */
/**
 * 清单里是否已经有这条输入。
 *
 * 传进来的是同一个输入的所有指纹变体（native realpath / 普通 realpath），任一命中就算处理过。
 * 抽成单独函数是为了能直接测「老键命中」这条分支——在 POSIX 上两个变体恰好相同，
 * 拿真实文件测不到，只有 Windows 的 8.3 短名会让它们不同。
 */
export function fingerprintHit(done, fingerprints) {
  return fingerprints.some((k) => Boolean(done[k]));
}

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
    let hit = false;
    try {
      hit = fingerprintHit(manifest.done, inputFingerprints(file, tool));
    } catch {
      // 第二次解析真实路径失败（文件刚被删）：按「没处理过」放行，交给后面的输入校验报错
      hit = false;
    }
    if (hit) already.push(file);
    else pending.push({ file, key });
  }
  return { pending, already };
}
