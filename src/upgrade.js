/**
 * 自动升级：每次运行检查一次 npm 上的最新版本，有新版就后台安装，**下次运行生效**。
 *
 * 设计取舍：
 *  - 检查结果缓存 24 小时（`~/.config/pwish/update.json`），不会每条命令都打 registry
 *  - 检查失败/超时一律静默（离线、代理、registry 挂掉都不该影响正常使用）
 *  - 安装是 detached 子进程，不阻塞退出，也不改当前进程已加载的代码——所以「下次生效」
 *  - 同一个版本只尝试安装一次，避免权限不足时每次都白试
 *  - `PWISH_NO_AUTO_UPGRADE=1` / CI 环境 / `npx` 临时运行 时不启用
 */
import fs from "node:fs";
import os from "node:os";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const pkg = require("../package.json");

/** 子进程环境：剔除 pwish 自己的变量（尤其是 PWISH_TOKEN）。 */
export function childEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (k.startsWith("PWISH_")) continue;
    out[k] = v;
  }
  return out;
}

/**
 * 是否应该自动升级。
 *
 * npx / 项目内 node_modules 运行、以及被钉住版本安装的情况都不该被静默「升级」——
 * 用户可能只是想临时试一次，或刻意锁定版本。
 */
export function isGlobalInstall(url = import.meta.url, env = process.env) {
  const u = String(url);
  if (!u.includes("node_modules/pwish-cli/") && !u.includes("node_modules\\pwish-cli\\")) return false;
  // 在 node_modules 里还不够：`./node_modules/.bin/pwish`（项目本地依赖）也长这样。
  // 只有落在 npm 全局前缀下才算全局安装，否则一律视为「项目锁定的版本」，不碰。
  // 传进来的是 file:// URL，必须转成真实路径再比较前缀——
  // 以前直接 startsWith 前缀，而 "file:///usr/local/…" 永远不以 "/usr/local" 开头，
  // 所以这个分支从来不会命中
  const asPath = toFsPath(u);
  const globalPrefix = env.npm_config_prefix || env.PREFIX || "";
  if (globalPrefix && asPath.startsWith(globalPrefix)) return true;
  // 拿不到前缀时按常见全局路径判断（nvm / Homebrew / 系统 node 全局 lib / Windows AppData）。
  // 这里**不能**只要求路径里出现 `/npm/` 段：`~/npm/proj/node_modules/pwish-cli` 是项目内安装，
  // 但它前面恰好有个叫 npm 的目录，会被误判成全局、进而静默执行全局安装。
  // 只有「node_modules 前面紧跟着 lib」（/usr/local/lib/node_modules、
  // nvm/versions/node/vX/lib/node_modules、Homebrew 的 libexec/lib/node_modules）
  // 或 Windows 的 npm 全局目录、以及 nvm 的版本目录前缀才算全局。
  const globalMarkers = [
    /[\/\\]lib[\/\\]node_modules[\/\\]pwish-cli[\/\\]/i,
    /[\/\\]\.nvm[\/\\]versions[\/\\]node[\/\\]/i,
    /[\/\\]npm-global[\/\\]/i,
    // pnpm 的全局目录：~/Library/pnpm/global/<ver>/ 与 ~/.pnpm-global/
    /[\/\\]pnpm[\/\\]global[\/\\]/i,
    /[\/\\]\.pnpm-global[\/\\]/i,
    /[\/\\]AppData[\/\\]Roaming[\/\\]npm[\/\\]node_modules[\/\\]pwish-cli[\/\\]/i,
  ];
  return globalMarkers.some((re) => re.test(asPath));
}

/** file:// URL → 本地路径（Windows 下还会去掉 /C: 的前导斜杠）。 */
function toFsPath(u) {
  if (!u.startsWith("file://")) return u;
  try {
    return decodeURIComponent(new URL(u).pathname).replace(/^\/([A-Za-z]:)/, "$1");
  } catch {
    return u;
  }
}

/**
 * 把环境变量当布尔值解析。
 *
 * 原来直接 `if (env.PWISH_NO_AUTO_UPGRADE)`：`=0` / `=false` / `=no` 这些「我并没有关」
 * 的写法反而会关掉升级，与文档里「=1 关闭」的直觉相反；反过来
 * `PWISH_ALLOW_LOCAL_UPGRADE=true` 又不生效。统一白名单，别的值一律当没设。
 */
export function envFlag(value, fallback = false) {
  const raw = String(value ?? "").trim().toLowerCase();
  if (!raw) return fallback;
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  if (["0", "false", "no", "off"].includes(raw)) return false;
  return fallback;
}

/**
 * 升级安装锁。
 *
 * 读缓存 → 判断「这版没试过」→ spawn → 写缓存 之间没有互斥：两个 pwish 进程同时结束
 * （agent 批量调用、多终端、并行脚本）会各自启动一次全局安装，npm 在同一 prefix 下
 * 并发安装会互相覆盖、抢锁失败。用 wx 独占创建一把锁把整段包起来。
 *
 * 锁内容带两样东西：`token`（谁建的，release 只删自己那把）与 `installPid`
 * （spawn 之后补上的真 npm 进程）。判占用优先看 pid 是否活着：npm 是 detached 的，
 * 父进程 120ms 就返回了，只靠 mtime 的 10 分钟窗口挡不住它真正在装的那段时间。
 */
function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM"; // 进程存在但不属于本用户：一样算活着
  }
}

function readLock(lockFile) {
  try {
    const parsed = JSON.parse(fs.readFileSync(lockFile, "utf8").trim());
    if (parsed && typeof parsed === "object") return parsed;
  } catch {
    /* 老版本写的是纯 pid 文本，或者文件半截：交给 mtime 判断 */
  }
  return null;
}

/** 把真正在跑的 npm 进程记进锁里（只有持锁者会调）。 */
function noteInstallPid(lockFile, pid) {
  try {
    const cur = readLock(lockFile);
    if (!cur) return;
    fs.writeFileSync(lockFile, JSON.stringify({ ...cur, installPid: Number(pid) || null }), { mode: 0o600 });
  } catch {
    /* 记不上就退回 mtime 窗口，不影响本次安装 */
  }
}

/**
 * 抢一把判定为陈旧的锁：把它 rename 到旁边再删。
 *
 * rename 是原子的，同一把锁只有一个进程挪得动；挪走之后**再核对内容**：
 * 如果挪到的不是我刚才判定陈旧的那把（别人在「判活」和「rename」之间刚建了新锁），
 * 就把它放回去并放弃——否则会把人家正在用的锁删掉，两边同时自认持锁。
 *
 * @returns {boolean} 是否成功接管（false = 放弃本轮）
 */
export function takeoverStaleLock(lockFile, seen) {
  const aside = `${lockFile}.stale.${randomBytes(4).toString("hex")}`;
  try {
    fs.renameSync(lockFile, aside);
  } catch {
    return false; // 别人先挪走了
  }
  const moved = readLock(aside);
  if (seen?.token && moved?.token && seen.token !== moved.token) {
    try {
      fs.linkSync(aside, lockFile); // 放回原位（目标已被占则放弃，至少不删别人的）
    } catch {
      /* 放不回去：本轮放弃，锁文件已随 aside 删除 */
    }
    fs.rmSync(aside, { force: true });
    return false;
  }
  fs.rmSync(aside, { force: true });
  return true;
}

/** 锁是否还被活着的进程占着。 */
function lockHeld(lockFile, now, staleMs) {
  const info = readLock(lockFile);
  if (info && (pidAlive(info.installPid) || pidAlive(info.cliPid))) return true;
  let age;
  try {
    // 时钟回拨会让 age 为负：按 0 处理，否则这把锁永远不会被回收
    age = Math.max(0, now - fs.statSync(lockFile).mtimeMs);
  } catch {
    return false; // 文件刚被删：不占用
  }
  return age <= staleMs;
}
function acquireUpgradeLock({ cacheFile = defaultCacheFile(), now = Date.now(), staleMs = 10 * 60_000 } = {}) {
  // 锁和它保护的状态文件放同一目录：cacheFile 可以被参数覆盖（测试、自定义配置目录），
  // 锁跟着 cacheFile 走才对得上同一份 update.json。
  const dir = path.dirname(cacheFile);
  const lockFile = path.join(dir, "upgrade.lock");
  const give = { ok: true, release() {} };
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    return give; // 目录都建不了时不要因为锁而阻断升级
  }
  const token = randomBytes(6).toString("hex");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockFile, "wx", 0o600);
      try {
        fs.writeSync(fd, JSON.stringify({ token, cliPid: process.pid, at: now }));
      } finally {
        fs.closeSync(fd);
      }
      return {
        ok: true,
        lockFile,
        // 只删自己建的那把：无条件 rmSync 会把回收方（或别的进程）正在用的锁删掉
        release() {
          try {
            const cur = readLock(lockFile);
            if (cur && cur.token !== token) return;
            fs.rmSync(lockFile, { force: true });
          } catch {
            /* 释放失败不该影响命令结果 */
          }
        },
      };
    } catch (err) {
      if (err.code !== "EEXIST") return give;
      const seen = readLock(lockFile);
      if (lockHeld(lockFile, now, staleMs)) return { ok: false, release() {} };
      if (!takeoverStaleLock(lockFile, seen)) return { ok: false, release() {} };
    }
  }
  return { ok: false, release() {} };
}

export function shouldAutoUpgrade(
  env = process.env,
  { installedGlobally = isGlobalInstall(), isRoot = process.geteuid?.() === 0 } = {},
) {
  if (envFlag(env.CI) || envFlag(env.PWISH_NO_AUTO_UPGRADE)) return false;
  // root 下不要无人值守地装包并执行安装流程：sudo 装的全局包很常见，
  // 一旦来源被污染，代价从「当前用户」变成「整台机器」。
  if (isRoot) return false;
  if (envFlag(env.PWISH_ALLOW_LOCAL_UPGRADE)) return true;
  const agent = String(env.npm_config_user_agent || "");
  if (/\bnpx\b/.test(agent)) return false;
  if (env.npm_execpath && /node_modules\/npm\/bin\/npx/.test(env.npm_execpath)) return false;
  // 只有全局安装才升级：npx、项目内 node_modules、开发仓库都不该被静默改掉
  return installedGlobally;
}

/**
 * 拼出「后台安装」要执行的命令与参数。
 *
 * Windows 上 npm 是 `npm.cmd`（批处理脚本），Node 20+ 直接 spawn 会 EINVAL/ENOENT；
 * 以前用 `shell: true` 解决，但 shell + 参数数组在 Node 24 会打 DEP0190 弃用警告，
 * 而且参数会被拼进命令串（注入面）。这里显式走 cmd.exe：参数各自作为独立实参，
 * `cmd /c` 只负责执行，不做字符串拼接；版本号在上游已用 semver 正则钉死。
 */
export function installCommand(platform = process.platform, version = "0.0.0") {
  const spec = `pwish-cli@${version}`;
  // 安装参数必须把「来源」和「行为」都钉死，不能只写一个版本号。
  //
  // 原来的命令是裸的 `npm install -g pwish-cli@X`：npm 会按自己的配置加载顺序
  // （命令行 < 环境变量 < 项目 .npmrc < 用户 .npmrc < 全局）决定从哪下载，
  // 而项目 .npmrc 来自当前工作目录——在不受信任的仓库里跑任何一条 pwish 命令，
  // 就可能被 `.npmrc` 里的 registry 指向恶意源，装到一个「版本号相同、内容不同」的包，
  // 并执行它的安装脚本。版本号是从 npmjs 查的，装却可能来自别处，这个语义是破的。
  //
  // 命令行参数的优先级最高，所以下面四个开关能压过任何配置文件和环境变量：
  //   --registry          与查版本用同一个源，避免「查 A 装 B」
  //   --ignore-scripts    本包零依赖零脚本，禁掉安装脚本没有任何代价
  //   --no-audit/--no-fund  后台安装不需要审计和募捐提示，省掉一次网络往返
  const flags = [
    "-g",
    spec,
    "--registry=https://registry.npmjs.org/",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ];
  if (platform === "win32") {
    // /d 跳过 AutoRun，/s 保留引号原样，/c 后只跟一条命令
    return { cmd: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", "npm.cmd", "install", ...flags] };
  }
  return { cmd: "npm", args: ["install", ...flags] };
}

/** Windows 上 npm 是 `npm.cmd`，直接 spawn("npm") 会 ENOENT。 */
export function npmCommand(platform = process.platform) {
  return platform === "win32" ? "npm.cmd" : "npm";
}

const CHECK_TTL_MS = 24 * 60 * 60 * 1000;
/** 检查失败（离线/registry 挂）后 1 小时再试，不要一失败就锁 24 小时。 */
const FAIL_RETRY_MS = 60 * 60 * 1000;
// 版本查询挂在命令跑完之后，慢一点就是用户白等。实测首次 TLS 握手约 1.1s，
// 这里给 1.5s：够正常往返，卡住时最多多等 1.5s（原来是 3s，用户能感觉到卡顿）
const FETCH_TIMEOUT_MS = 1500;

/** 语义化版本比较：a<b 返回负数，相等 0，a>b 正数。只处理 x.y.z（忽略预发布后缀）。 */
export function compareVersion(a, b) {
  // 缺位补 0：以前 "1.2" 与 "1.2.0" 比出来是 NaN，而 `NaN <= 0` 是 false，
  // 于是被当成「有新版本」去触发安装
  const parse = (v) => {
    const parts = String(v).replace(/^v/, "").split("-")[0].split(".").map((n) => Number(n) || 0);
    return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
  };
  const [x, y, z] = parse(a);
  const [p, q, r] = parse(b);
  for (const [m, n] of [
    [x, p],
    [y, q],
    [z, r],
  ]) {
    if (m !== n) return m - n;
  }
  return 0;
}

function readCache(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    // 合法但不是对象（null / [] / "x"）时后面的 cache.checkedAt 会直接 TypeError：
    // 当成坏缓存处理，别让它把升级检查静默打死
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeCache(file, data) {
  // tmp 必须声明在 try **外面**：上一版写在里面，catch 里那句 rmSync(tmp)
  // 拿到的是 ReferenceError，又被自己的内层 catch 吞掉——临时文件从来没被清过
  let tmp = null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    // 同 config.js：随机名 + wx，避免可预测的临时名被软链利用
    tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(data, null, 2));
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch {
    /* 缓存写不了不影响功能 */
    try {
      if (tmp) fs.rmSync(tmp, { force: true }); // 但别在配置目录里攒一堆 .tmp
    } catch {
      /* 删不掉就算了 */
    }
  }
}

async function fetchLatest(fetchImpl) {
  const res = await fetchImpl("https://registry.npmjs.org/pwish-cli/latest", {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) return null;
  const body = JSON.parse(await res.text());
  return typeof body.version === "string" ? body.version : null;
}


/** 与 config.js 保持同一套目录解析：Windows 上通常只有 USERPROFILE，读 HOME 会落到当前目录。 */
function configDir() {
  return process.env.PWISH_CONFIG_DIR || path.join(os.homedir(), ".config", "pwish");
}

/** 后台升级的日志：每次覆盖写，装失败时用户能查原因。 */
export function upgradeLogPath() {
  return path.join(configDir(), "upgrade.log");
}

function openUpgradeLog() {
  try {
    fs.mkdirSync(configDir(), { recursive: true, mode: 0o700 });
    return fs.openSync(upgradeLogPath(), "w", 0o600);
  } catch {
    // 打不开就退回丢弃输出，别让升级本身因此失败
    return "ignore";
  }
}

/**
 * 后台安装。返回「能不能启动 npm」——安装本身的成败在子进程里，这里不等待。
 * 必须监听 `error`：没有 npm（精简镜像、PATH 被改）时 spawn 会异步抛错，
 * 不接住就是未捕获异常，把命令本身的正常输出和退出码一起搞乱。
 */
function installDetached(version, onSpawned) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    try {
      if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(String(version))) {
        return done(false); // registry 返回的不是版本号：不拼进命令行
      }
      // 不再用 shell:true 拼命令：参数作为独立实参传给 cmd.exe，版本号已过 semver 校验
      const { cmd, args } = installCommand(process.platform, version);
      // 子进程要脱离父进程活着，所以日志用 fd 而不是流：父进程退出后 fd 仍有效
      const logFd = openUpgradeLog();
      const child = spawn(cmd, args, {
        detached: true,
        // 不要继承调用者的工作目录：npm 会读 cwd 下的项目级 .npmrc，
        // 而 pwish 经常在不受信任的仓库里被调用。全局安装与 cwd 无关，隔离没有副作用。
        cwd: os.tmpdir(),
        // npm 的报错要能看到才诊断得了；写日志文件而不是丢弃。
        // 以前 stdio:"ignore" + 只看 spawn 事件：npm 因权限不足（sudo 装的全局包）
        // 或文件占用而退出非 0 时，CLI 仍然报「已在后台升级」，还把这个版本
        // 记进 attemptedFor，之后再也不重试——用户永远等不到新版本。
        // 装到日志里而不是丢进黑洞：后台升级失败时用户至少能查一眼原因
        stdio: ["ignore", logFd, logFd],
        // 不要把 PWISH_TOKEN 之类的凭据交给「从网络拉包并执行安装脚本」的子进程
        env: childEnv(),
        windowsHide: true, // Windows 上不要弹出黑色控制台窗口
      });
      // 把真正在装的进程 pid 交给持锁者记进锁：安装是 detached 的，
      // 父进程 120ms 就返回，只有记 pid 才能让别的进程知道「还在装」
      if (child?.pid) onSpawned?.(child.pid);
      // 等一小会儿看它有没有立刻失败（找不到命令/权限不足通常会秒退）
      let settledFast = false;
      child.once("spawn", () => {
        setTimeout(() => {
          if (settledFast) return;
          settledFast = true;
          // 立刻以非 0 退出说明升级根本没跑起来，别谎报成功
          done(child.exitCode === null || child.exitCode === 0);
        }, 120).unref?.();
      });
      child.once("exit", (code) => {
        if (settledFast) return;
        settledFast = true;
        done(code === 0);
      });
      child.once("error", () => done(false));
      child.unref?.();
    } catch {
      done(false);
    }
  });
}

/**
 * @returns {{checked:boolean, latest?:string, upgrading?:boolean, notice?:string}}
 */
export async function runUpgradeCheck({
  current = pkg.version,
  cacheFile = defaultCacheFile(),
  now = Date.now(),
  env = process.env,
  fetchImpl = globalThis.fetch,
  install = installDetached,
  installedGlobally,
} = {}) {
  // 显式关闭、CI、npx/本地运行、钉版本安装时都不折腾
  if (!shouldAutoUpgrade(env, { installedGlobally })) return { checked: false };

  const cache = readCache(cacheFile);
  const okFresh = typeof cache.checkedAt === "number" && now - cache.checkedAt < CHECK_TTL_MS;
  const failFresh = typeof cache.failedAt === "number" && now - cache.failedAt < FAIL_RETRY_MS;
  const fresh = okFresh || failFresh;

  let latest = cache.latest;
  let checked = false;
  if (!fresh) {
    try {
      const found = await fetchLatest(fetchImpl);
      if (found) {
        latest = found;
        checked = true;
        writeCache(cacheFile, { checkedAt: now, latest: found, failedAt: null, attemptedFor: cache.attemptedFor || null });
      } else {
        writeCache(cacheFile, { ...cache, failedAt: now });
      }
    } catch {
      // 离线/超时：静默，1 小时后再试
      writeCache(cacheFile, { ...cache, failedAt: now });
    }
  }

  // registry（或被改过的本地缓存）给的不一定是版本号：控制字符会原样进终端，
  // 所以在这里一次校验干净，后面「展示」和「拼安装命令」用的都是这个值
  if (typeof latest === "string" && !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(latest)) latest = null;
  if (!latest || compareVersion(latest, current) <= 0) return { checked, latest };

  // 同一版本只尝试一次：失败后静默（提示只在失败那一次给过），避免每次运行都刷一行
  if (cache.attemptedFor === latest) {
    return { checked, latest };
  }

  // 并发保护：另一个进程正在装时直接跳过，不重复 spawn
  const lock = acquireUpgradeLock({ cacheFile, now });
  if (!lock.ok) return { checked, latest };

  let started = false;
  try {
    started = await install(latest, (pid) => noteInstallPid(lock.lockFile, pid));
  } catch {
    started = false;
  }
  // 安装真跑起来了就**不**释放：锁留给那个 detached 的 npm，别的进程靠 pid 判活。
  // 没跑起来（或注入的假 install 没有子进程）才释放，否则一把死锁会挡住后续所有升级。
  // started=true 说明 npm 真在 detached 跑：即使没记下 pid（child.pid 缺失等），
  // 也不能释放锁，否则另一个进程会再起一个并发的 npm i -g。死锁由 stale（按 mtime）
  // 的接管机制兜底，不会永久卡住。
  const installPid = started ? readLock(lock.lockFile)?.installPid : null;
  if (!started || (installPid && !pidAlive(installPid))) lock.release();
  if (!started) {
    writeCache(cacheFile, { ...readCache(cacheFile), latest, attemptedFor: latest, failedAt: now });
    return {
      checked,
      latest,
      notice: `新版本 ${latest} 可用，但自动升级没能启动（找不到 npm？），可手动 npm i -g pwish-cli`,
    };
  }
  writeCache(cacheFile, { ...readCache(cacheFile), latest, attemptedFor: latest });
  // 只说「已开始」不说「已升级」：父进程 120ms 就返回了，npm 之后仍可能因权限、
  // 网络或前缀锁失败。说成「已升级」会让用户以为成功，而失败的证据只在日志里。
  return {
    checked,
    latest,
    upgrading: true,
    notice: `发现新版本 ${latest}，已在后台开始升级（结果见 ${upgradeLogPath()}；本次仍运行 ${current}，下次运行生效）`,
  };
}

export function defaultCacheFile() {
  return path.join(configDir(), "update.json");
}
