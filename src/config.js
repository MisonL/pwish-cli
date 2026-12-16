import fs from "node:fs";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";

const HOME = os.homedir();
const CONFIG_DIR = process.env.PWISH_CONFIG_DIR || path.join(HOME, ".config", "pwish");
export const CONFIG_PATH = path.join(CONFIG_DIR, "config.json");
/** 配置目录：批量处理清单放这里，不往用户的输出目录里塞文件。 */
export function configDir() {
  return CONFIG_DIR;
}

/**
 * 收紧一个已存在路径的权限（best effort）。
 *
 * `mkdirSync(mode)` / `writeFileSync(mode)` 的 mode **只在创建时生效**：目录要是
 * 历史上被别的工具建成 0777，或者用户从备份里恢复出来，我们写的 token 就躺在一个
 * 别人可读的目录里。每次运行时纠正一次，代价是一次无用的 chmod。
 */
export function tightenPerms(target, mode) {
  try {
    fs.chmodSync(target, mode);
  } catch {
    /* 只读挂载、exFAT、Windows 上拿不到 POSIX 权限：不因为收紧失败就报错 */
  }
}

const DEFAULTS = {
  apiBase: "https://aw.aoscdn.com/app/picwish",
  productId: 482,
  language: "zh",
  token: "",
  outDir: "out",
};

export function loadConfig() {
  let file = {};
  if (fs.existsSync(CONFIG_PATH)) {
    // 读的时候就收紧一次：历史遗留的 0644（或别的工具建的）配置里含 token，
    // 光靠 saveConfig 纠正的话，只读命令永远等不到那次纠正
    tightenPerms(CONFIG_PATH, 0o600);
    tightenPerms(CONFIG_DIR, 0o700);
    try {
      file = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
      if (!file || typeof file !== "object" || Array.isArray(file)) throw new Error("格式不正确");
    } catch (err) {
      throw new UserError(
        `配置文件损坏：${CONFIG_PATH}（${err.message}）。请删除该文件后重新执行 pwish login。`,
        "BAD_CONFIG",
      );
    }
  }
  const cfg = { ...DEFAULTS, ...file };
  if (process.env.PWISH_TOKEN) cfg.token = process.env.PWISH_TOKEN;
  if (process.env.PWISH_API_BASE) cfg.apiBase = process.env.PWISH_API_BASE;
  if (process.env.PWISH_OUT) cfg.outDir = process.env.PWISH_OUT;
  return cfg;
}

export function saveConfig(patch) {
  // 只合并磁盘上的内容 + 本次 patch：环境变量（PWISH_TOKEN 等）属于临时覆盖，
  // 不能被写进配置文件，否则一次 CI 运行就会把临时 token 固化下来。
  let file = {};
  if (fs.existsSync(CONFIG_PATH)) {
    let raw;
    try {
      raw = fs.readFileSync(CONFIG_PATH, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) file = parsed;
      else throw new Error("不是对象");
    } catch {
      // 损坏时不能静默按空配置重写：走 login --token 这类不经过 loadConfig 的路径时，
      // 用户会以为登录成功，实际把原有配置整体冲掉了，而且看不到任何提示。
      // 先把坏文件改名留证，再继续写——数据不丢，后续也能人工翻回去。
      const backup = `${CONFIG_PATH}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(CONFIG_PATH, backup);
        // 直接写到 stderr：这里在 saveConfig 里，不能依赖调用方一定已配置输出层
        process.stderr.write(`! 配置文件损坏，已备份为 ${backup}，将重新生成\n`);
      } catch {
        throw new UserError(
          `配置文件损坏且无法备份：${CONFIG_PATH}。请手动备份后删除它，再重新执行 pwish login。`,
          "BAD_CONFIG",
        );
      }
    }
  }
  const next = { ...DEFAULTS, ...file, ...patch };
  delete next.tokenFix;
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  tightenPerms(CONFIG_DIR, 0o700);
  // 先在内存里限制权限，避免 0644 的窗口期
  // 文件名带随机后缀，并用 wx（O_EXCL）独占创建：固定 `${pid}.tmp` 是可预测的，
  // 配置目录一旦被别人可写（历史上被别的工具建成 0777、或 HOME 在共享盘），
  // 就能预置同名软链，让写入顺着链接截断任意文件——而且写进去的内容含 token。
  const tmp = `${CONFIG_PATH}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const fd = fs.openSync(tmp, "wx", 0o600);
  try {
    fs.writeFileSync(fd, `${JSON.stringify(next, null, 2)}\n`);
    fs.closeSync(fd);
  } catch (err) {
    // 磁盘满/中断：临时文件里是含 token 的明文，绝不能留在配置目录
    try {
      fs.closeSync(fd);
    } catch {
      /* 已经关了 */
    }
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  fs.renameSync(tmp, CONFIG_PATH);
  try {
    fs.chmodSync(CONFIG_PATH, 0o600);
  } catch {
    /* best effort on exotic filesystems */
  }
  return next;
}

/** passport token 形如 `v2,<user_id>,482,<secret>`；第二段是 user_id。 */
export function userIdOfToken(token) {
  const parts = String(token || "").split(",");
  const id = Number(parts[1]);
  return Number.isFinite(id) && id > 0 ? id : null;
}

export function resolveToken(cfg) {
  const token = (cfg?.token || "").trim();
  if (!token) {
    throw new UserError(
      "尚未登录。先执行 `pwish login`，或设置环境变量 PWISH_TOKEN。",
      "NO_TOKEN",
    );
  }
  return token;
}

export class UserError extends Error {
  constructor(message, code = "USER_ERROR", hint = "") {
    super(message);
    this.name = "UserError";
    this.code = code;
    this.hint = hint;
  }
}

/** Parse `passport_user_info` JSON (optional, only for display). */
export function readCachedUser() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, "user.json"), "utf8"));
    return raw;
  } catch {
    return null;
  }
}

export function writeCachedUser(user) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  tightenPerms(CONFIG_DIR, 0o700);
  // 和 saveConfig 一样走「临时文件 + rename」：直接覆盖写时，进程被 Ctrl-C
  // 或磁盘满会留下半截 JSON。读侧虽然会兜住（返回 null），但缓存就白丢了
  const file = path.join(CONFIG_DIR, "user.json");
  // 随机名 + wx：固定 `${pid}.tmp` 是可预测的，目录一旦可写就能预置软链把写入引到别处
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const fd = fs.openSync(tmp, "wx", 0o600);
  try {
    fs.writeFileSync(fd, `${JSON.stringify(user, null, 2)}\n`);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  tightenPerms(file, 0o600);
}
