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
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const pkg = require("../package.json");

/** Windows 上 npm 是 `npm.cmd`，直接 spawn("npm") 会 ENOENT。 */
export function npmCommand(platform = process.platform) {
  return platform === "win32" ? "npm.cmd" : "npm";
}

const CHECK_TTL_MS = 24 * 60 * 60 * 1000;
/** 检查失败（离线/registry 挂）后 1 小时再试，不要一失败就锁 24 小时。 */
const FAIL_RETRY_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 3000; // 首次 TLS 握手实测约 1.1s，留足余量；每天最多一次

/** 语义化版本比较：a<b 返回负数，相等 0，a>b 正数。只处理 x.y.z（忽略预发布后缀）。 */
export function compareVersion(a, b) {
  const parse = (v) => String(v).replace(/^v/, "").split("-")[0].split(".").map((n) => Number(n) || 0);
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
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

function writeCache(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    /* 缓存写不了不影响功能 */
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

/**
 * 后台安装。返回「能不能启动 npm」——安装本身的成败在子进程里，这里不等待。
 * 必须监听 `error`：没有 npm（精简镜像、PATH 被改）时 spawn 会异步抛错，
 * 不接住就是未捕获异常，把命令本身的正常输出和退出码一起搞乱。
 */
function installDetached(version) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    try {
      const child = spawn(npmCommand(), ["install", "-g", `pwish-cli@${version}`], {
        detached: true,
        stdio: "ignore",
        env: process.env,
        windowsHide: true, // Windows 上不要弹出黑色控制台窗口
      });
      child.once("spawn", () => done(true));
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
} = {}) {
  // 显式关闭、CI、或不知道当前是否全局安装时都不折腾
  if (env.PWISH_NO_AUTO_UPGRADE || env.CI) return { checked: false };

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

  if (!latest || compareVersion(latest, current) <= 0) return { checked, latest };

  // 同一版本只尝试一次：失败后静默（提示只在失败那一次给过），避免每次运行都刷一行
  if (cache.attemptedFor === latest) {
    return { checked, latest };
  }

  let started = false;
  try {
    started = await install(latest);
  } catch {
    started = false;
  }
  if (!started) {
    writeCache(cacheFile, { ...readCache(cacheFile), latest, attemptedFor: latest, failedAt: now });
    return {
      checked,
      latest,
      notice: `新版本 ${latest} 可用，但自动升级没能启动（找不到 npm？），可手动 npm i -g pwish-cli`,
    };
  }
  writeCache(cacheFile, { ...readCache(cacheFile), latest, attemptedFor: latest });
  return { checked, latest, upgrading: true, notice: `发现新版本 ${latest}，已在后台升级（本次仍运行 ${current}，下次运行生效）` };
}

export function defaultCacheFile() {
  // 与 config.js 保持同一套目录解析；用 os.homedir() 而不是 HOME，
  // 因为 Windows 上通常只有 USERPROFILE，直接读 HOME 会退到当前目录
  const dir = process.env.PWISH_CONFIG_DIR || path.join(os.homedir(), ".config", "pwish");
  return path.join(dir, "update.json");
}
