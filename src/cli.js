import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs, readStdin } from "./args.js";
import { scrubText } from "./redact.js";
import { displayName, formatWhen } from "./output.js";
// 工具的 run 函数已随 TOOLS 表迁到 registry.js，这里只留结果解析需要的辅助
import { resultUrls, TARGET_ASPECT, TRANSLATE_LANGS } from "./tools.js";
import {
  log,
  say,
  json,
  cyan,
  green,
  yellow,
  dim,
  reset,
  setQuiet,
  setJsonMode,
  progress,
  clearProgress,
  createProgressReporter,
} from "./output.js";
import { setInterruptHook } from "./interrupt.js";
import {
  loadManifest,
  saveManifest,
  recordDone,
  splitByManifest,
  manifestPath,
  inputFingerprint,
} from "./manifest.js";
import { timestamp, safeName } from "./filename.js";
import { PLANNED, plannedNotice } from "./planned.js";
import { isFreeTool } from "./quota.js";
import { sniffImageExt } from "./imagebytes.js";
import { loadConfig, saveConfig, readCachedUser, writeCachedUser, UserError, CONFIG_PATH, userIdOfToken } from "./config.js";
import { createClient, loginWithToken, ApiError } from "./api.js";
// auth-server 会拉起 node:http（实测 import 就要 400ms+），只有 login 需要它，
// 放在这里懒加载，普通命令的启动时间少一半。
const loadAuth = () => import("./auth-server.js");
import { MODELS, RATIOS, SUITE_SCENES, SUITE_SITES, resolveModel, buildImageMessagePayload } from "./models.js";
import { uploadFiles } from "./upload.js";
import {
  createConversation,
  createImageMessage,
  waitForTasks,
  imagesOf,
  downloadImage,
  listConversations,
  getConversation,
  queueStatus,
  freeCounts,
  verifyToken,
  resolveTask,
  taskImageUrls,
  jitter,
} from "./tasks.js";
import { summarizeQuota, preflight, hasCredits, toolRemainOf, modelRemain } from "./quota.js";

/* -------------------------------- commands -------------------------------- */

async function persistToken(token, { json: asJson = false } = {}) {
  token = loginWithToken(token);
  const client = createClient({ token });
  await verifyToken(client);
  const data = await freeCounts(client);
  const userId = userIdOfToken(token);
  saveConfig({ token });
  writeCachedUser({ userId, vip: Boolean(data.vip), verifiedAt: Date.now() });
  if (asJson) {
    json({ ok: true, tokenSavedTo: CONFIG_PATH, userId, vip: Boolean(data.vip) });
    return 0;
  }
  say(`${green}✓ 登录态已保存 → ${CONFIG_PATH}`);
  say(`  用户 ID: ${userId ?? "未知"}    会员: ${data.vip ? "是" : "否"}`);
  return 0;
}

async function oauthLogin(args) {
  const timeoutMs = timeoutMsOf(args, 600);
  const { startAuthServer, openBrowser } = await loadAuth();
  let auth;
  // 参数错误要在起服务之前就报，别包成「无法启动本机授权服务」（那会让人以为环境有问题）
  const port = numberFlag(args.flags.port, { flag: "--port", min: 1, max: 65535, integer: true, fallback: 0 });
  try {
    auth = await startAuthServer({ timeoutMs, port });
  } catch (err) {
    // 进 stderr、`--json` 下还会进 stdout：消息一律先脱敏（与 bin 的口径一致）
    const why = err?.message ? `：${scrubText(err.message)}` : "";
    throw new UserError(`无法启动本机授权服务${why}`, "AUTH_SERVER_FAILED");
  }
  log(`${cyan}已启动本机授权服务${reset} http://127.0.0.1:${auth.port}`);
  const waitText = timeoutMs >= 60_000 ? `${Math.round(timeoutMs / 60000)} 分钟` : `${Math.round(timeoutMs / 1000)} 秒`;
  log(`${dim}一次性授权码（OAuth 形态）· 仅监听 127.0.0.1 · 等待上限 ${waitText}${reset}`);
  log("");

  const askedNoOpen = Boolean(args.flags["no-open"]);
  const opened = askedNoOpen ? false : await openBrowser(auth.authorizeUrl);
  if (opened) {
    log("已在浏览器打开登录页，请用佐糖账号登录（微信扫码 或 手机号/邮箱 + 密码）。");
    // 浏览器已经打开了，就别再把带 state 的完整链接打到终端：state 等同登录事务标识，
    // 它会留在终端回滚、tmux 日志、CI 日志和屏幕录制里，同机旁路进程读到就能搭车。
    log(`如需重新打开：${cyan}pwish login --no-open${reset} 会打印一次性链接`);
  } else if (askedNoOpen) {
    // 用户主动要求不开浏览器，别说成「打不开」——那是两件事
    log("已按 --no-open 跳过自动打开，请手动访问：");
    log(`  ${auth.authorizeUrl}`);
    log(`${dim}这条链接含一次性登录标识，别贴到公开位置或共享日志里${reset}`);
  } else {
    log("无法自动打开浏览器，请手动访问：");
    log(`  ${auth.authorizeUrl}`);
  }

  try {
    const { token } = await auth.waitForToken();
    return await persistToken(token, { json: args.flags.json });
  } catch (err) {
    // 超时是「等待失败」不是「用错参数」：按文档给 1，其余保持 2
    const timedOut = err?.code === "OAUTH_TIMEOUT" || /超时/.test(String(err?.message || ""));
    if (timedOut) {
      const e = new Error(`登录超时，未完成授权。重新执行 pwish login 即可`);
      e.code = "OAUTH_TIMEOUT";
      throw e;
    }
    throw new UserError(`登录未完成：${scrubText(String(err.message))}`, "OAUTH_FAILED");
  } finally {
    // 成功路径原本靠 waitForToken 自己的 finally 关服务：这里再兜一层，
    // 保证「登录结束就一定释放端口」这件事不依赖那个内部实现（shutdown 可重复调用）
    await auth.close();
  }
}

async function cmdLogin(args) {
  let token = args.flags.token || args._[1] || "";
  if (!token && !process.stdin.isTTY) token = await readStdin();

  // 默认走本机登录页；--token 供 CI 与无浏览器环境使用。
  // 非交互环境（stdin/stdout 都不是 TTY）里起登录页 = 没人能扫码/输密码，
  // 只会干等到 10 分钟超时。以前 agent 里敲一条 `pwish login` 就是卡死 10 分钟。
  if (!token && !process.stdin.isTTY && !process.stdout.isTTY && !args.flags["no-open"]) {
    throw new UserError(
      "当前是非交互环境（没有终端可在浏览器里登录）。\n" +
        "请改用：pwish login --token 'v2,<user_id>,482,<…>'\n" +
        "或从标准输入读：echo \"$PWISH_TOKEN\" | pwish login\n" +
        "（确实想在本机开登录页，可加 --no-open 拿到链接后手动在浏览器打开）",
      "NO_TTY",
    );
  }
  if (!token) return oauthLogin(args);
  return persistToken(token, { json: args.flags.json });
}

function clientFromConfig(flags = {}) {
  const cfg = loadConfig();
  // 注意：这里没有 --base。改接口地址只能靠 PWISH_API_BASE——
  // 以前写过 `flags.base`，但 --base 不在解析器的已知选项里，那个分支永远不可达
  return createClient(cfg);
}

function describeMembership(quota) {
  const { membership, credits } = quota;
  if (!membership.isVip) {
    const credit = credits.free + credits.allFree;
    return credit > 0 ? `免费账号 · 算粒 ${credit}` : "免费账号 · 无算粒";
  }
  const parts = ["会员"];
  if (membership.licenseType && membership.licenseType !== "vip") parts.push(membership.licenseType);
  if (membership.expiredAt) {
    parts.push(`到期 ${new Date(membership.expiredAt * 1000).toLocaleDateString("zh-CN")}`);
  }
  if (credits.vipGeminiRemain) parts.push(`生图额度 ${credits.vipGeminiRemain}`);
  return parts.join(" · ");
}

/**
 * 额度接口（vips/all-free-counts）对无效 token 也回 200，所以它证明不了登录态。
 *
 * 以前 whoami / quota / --dry-run 只看这个接口，于是「格式合法但已失效」的 token
 * 会被报成「账号正常、还有 10 次额度」，而真正干活时每条命令都 401。
 * SKILL 又把 whoami 写成 agent 的健康检查入口——这个判据在最需要它的场景下失效。
 */
/**
 * 同时做「验登录态」和「读额度」，返回已归一的 quota。
 *
 * 这两个请求互相独立，以前串行发 → 白多一个 RTT（实测 100–200ms）。
 * 登录态是权威判断：token 无效时先报它，不能让用户看到一份假额度。
 */
async function loadQuotaVerified(client) {
  const [quotaRes, verifyRes] = await Promise.allSettled([freeCounts(client), verifyToken(client)]);
  if (verifyRes.status === "rejected") throw verifyRes.reason;
  if (quotaRes.status === "rejected") throw quotaRes.reason;
  return summarizeQuota(quotaRes.value);
}

async function cmdWhoami(args) {
  const client = clientFromConfig(args.flags);
  const quota = await loadQuotaVerified(client);
  const cached = readCachedUser();
  const out = {
    userId: userIdOfToken(client.token),
    vip: quota.membership.isVip,
    membership: quota.membership,
    credits: { free: quota.credits.free, allFree: quota.credits.allFree, vipGeminiRemain: quota.credits.vipGeminiRemain },
    apiBase: client.base,
    configPath: CONFIG_PATH,
    cached,
  };
  if (args.flags.json) {
    json(out);
    return 0;
  }
  say(`用户 ID: ${out.userId ?? "未知"}`);
  say(`身份: ${describeMembership(quota)}`);
  say(`接口: ${out.apiBase}`);
  say(`配置: ${out.configPath}`);
  return 0;
}

/** 计数字段不参与放行的工具（实测 0 次仍能出图），展示时加注说明。 */
// 这三个工具的计数字段都不参与放行（0 次也可能是能用/不能用），展示时加注。
// 注意：convert / dewatermark 是「不扣次数」，expand 是「走算粒」——别混为一谈
const NO_BLOCK_TOOLS = new Set(["expand", "convert", "dewatermark"]);

const QUOTA_ROWS = [
  ["Gemini 3（电商模型 3.0）", "gemini-3"],
  ["Nano Banana 2 / Gemini 3.1", "nano-banana-pro"],
  ["Nano Banana 2 Lite", "nano-banana-2-lite"],
  ["GPT Image 2", "gpt-image-2"],
  ["即梦 4.5", "jimeng-4.5"],
  ["即梦 5.0 Flash", "jimeng-5-flash"],
  ["Seedream 5 系列", "seedream-5-pro"],
];

const DESIGN_ROWS = [
  ["文生图（固定提示词）", "text2img"],
  ["套图", "suite"],
  ["详情图", "detail"],
  ["AI 图片编辑", "edit"],
];

const TOOL_ROWS = [
  ["抠图", "cutout"],
  ["变清晰", "upscale"],
  ["高清修复", "restore"],
  ["商品还原", "whitebg"],
  ["图像扩展", "expand"],
  ["图片翻译", "translate"],
  ["换背景", "bg"],
  ["去水印", "dewatermark"],
  ["去杂物", "erase"],
  ["上色", "colorize"],
  ["去褶皱", "wrinkle"],
  ["幽灵模特", "mannequin"],
  ["平铺图", "flatlay"],
  ["格式转换", "convert"],
];

/** 中文字符占两列，按显示宽度补齐。 */
function padDisplay(text, width) {
  let shown = 0;
  for (const ch of text) shown += /[\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF]/.test(ch) ? 2 : 1;
  return text + " ".repeat(Math.max(0, width - shown));
}

function quotaCell(remain) {
  if (remain === undefined) return `${dim}—${reset}`;
  const text = String(remain);
  return remain > 0 ? `${green}${text}${reset}` : `${yellow}${text}${reset}`;
}

/** `-n` 必须是正整数：`-n 1.5` / `-n 0` 直接报错，别让服务端替我们兜底。 */
export function parseImageCount(raw, { max = 10 } = {}) {
  if (raw === undefined) return 1;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new UserError(`-n 必须是大于 0 的整数，收到：${raw}`, "BAD_COUNT");
  if (n > max) throw new UserError(`-n 一次最多 ${max} 张，收到：${n}`, "BAD_COUNT");
  return n;
}

/** 只读额度快照（dry-run 用，不做预检判定、不打印告警）。 */
async function readQuota(client) {
  try {
    // --dry-run 的职责就是「花钱前先验证」，拿着无效 token 报「剩余 10 次」
    // 是它最不该犯的错：先确认 token 还能用。
    await verifyToken(client);
    return summarizeQuota(await freeCounts(client));
  } catch (err) {
    // 登录态问题必须报出来；额度接口抖动才降级成「未知」
    if (err?.code === "UNAUTHORIZED" || err?.status === 401 || err?.status === 403) throw err;
    return null;
  }
}

/** dry-run 时统一打印「打算做什么 + 要花几次额度」，不碰建任务接口。 */
function showPlan({ action, steps, quota, kind, key, json: asJson = false }) {
  const remain = pickRemain(quota, kind, key);
  // 实测不扣次数的工具（格式转换/去水印/扩图）如实报 0，不要吓用户说「预计消耗 N 次」
  const free = kind === "tool" && isFreeTool(key);
  const cost = free ? 0 : steps;
  if (asJson) {
    const payload = { dryRun: true, action, steps, cost, remain: remain ?? null, enough: remain === undefined ? null : cost <= remain };
    if (free) payload.free = true;
    json(payload);
    return 0;
  }
  say(`${cyan}计划${reset} ${action}`);
  say(`  预计消耗：${free ? "0 次（实测该工具不扣次数）" : `${steps} 次`}${remain === undefined ? "" : `（当前剩余 ${remain} 次）`}`);
  if (!free && remain !== undefined && cost > remain) say(`  ${yellow}! 额度不够，实际执行会被预检拦下${reset}`);
  say(`  ${dim}（--dry-run 不上传图片、不建任务；去掉该参数才真正执行）${reset}`);
  return 0;
}

/** 等待若干毫秒（额度接口有传播延迟，回读前用）。 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 生成/处理前查一次额度，给出可读的预检结论。 */
async function checkQuota(client, { kind, key, label, force, needed = 1 }) {
  let quota;
  try {
    quota = summarizeQuota(await freeCounts(client));
  } catch {
    return null; // 额度接口偶发失败不应阻断主流程
  }
  const result = preflight(quota, { kind, modelKey: key, needed });
  if (result.level === "block" && !force) {
    throw new UserError(`${label}${result.message}\n若确认账号仍有权益，可加 --force 跳过预检`, "QUOTA_EXCEEDED");
  }
  if (result.level === "block") log(`${yellow}! ${label}${result.message}（--force 已跳过预检）${reset}`);
  return quota;
}

/**
 * 任务结束后回读额度。
 *
 * 站点计数并不都随调用递减（抠图、格式转换实测始终不变），所以这里做前后对比：
 * 只有在数值变化时才说「本次消耗 N」，否则明确说明计数没动，避免让人以为额度没被扣。
 */
async function quotaAfterRun(client, { kind, key, label, before }) {
  try {
    const readRemain = async () => {
      const quota = summarizeQuota(await freeCounts(client));
      return kind === "tool" ? toolRemainOf(quota, key) : kind === "model" ? modelRemain(quota, key) : quota.designer[key];
    };
    let remain = await readRemain();
    const prev = pickRemain(before, kind, key);
    // 额度接口有传播延迟：刚跑完可能还是旧值，重读一次再下「未变化」的结论。
    // 但**实测不扣次数的工具**（格式转换/去水印/扩图）计数本来就永不变，
    // 再等 1.8s 纯粹是白等——这类直接下结论。
    const knownFree = kind === "tool" && isFreeTool(key);
    if (!knownFree && typeof remain === "number" && typeof prev === "number" && remain === prev) {
      await sleep(1800);
      remain = await readRemain();
    }
    if (remain === undefined) return null;
    const note = describeQuotaChange(prev, remain);
    log(`${dim}额度：${label} 当前计数 ${remain} 次${note}${reset}`);
    return { remain, before: prev };
  } catch {
    return null;
  }
}


/**
 * `--json` 模式下给脚本读的额度变化。
 *
 * 与 quotaAfterRun 的区别：不 sleep、不打日志（进度行不该混进 JSON），
 * 只做一次读取。站点计数有传播延迟，所以 spent 可能是 0——用 stale 标出来，
 * 脚本别据此断言「没扣费」。
 */
export async function quotaDelta(client, { kind, key, before }) {
  try {
    const quota = summarizeQuota(await freeCounts(client));
    const remain =
      kind === "tool" ? toolRemainOf(quota, key) : kind === "model" ? modelRemain(quota, key) : quota.designer?.[key];
    const prev = pickRemain(before, kind, key);
    const spent = typeof remain === "number" && typeof prev === "number" ? prev - remain : null;
    return {
      before: prev ?? null,
      remain: remain ?? null,
      // 站点计数常常不随调用递减，此时 spent=0 不代表真没扣
      spent,
      stale: spent === 0,
    };
  } catch {
    return { before: null, remain: null, spent: null, stale: true };
  }
}

/** 额度前后对比的说明文字：只有真的变了才说「消耗 N 次」。 */
export function describeQuotaChange(prev, remain) {
  if (typeof prev !== "number" || typeof remain !== "number") return "";
  // 不能断言「没扣」：额度接口有传播延迟，刚跑完常读到旧值
  if (prev === remain) return "（站点计数暂未更新，接口有延迟；本次是否消耗以站点为准）";
  const diff = prev - remain;
  return `（本次 ${diff > 0 ? "消耗" : "增加"} ${Math.abs(diff)}）`;
}

function pickRemain(quota, kind, key) {
  if (!quota) return undefined;
  if (kind === "tool") return toolRemainOf(quota, key);
  if (kind === "model") return modelRemain(quota, key);
  return quota.designer[key];
}

async function cmdQuota(args) {
  const client = clientFromConfig(args.flags);
  const quota = await loadQuotaVerified(client);

  if (args.flags.json) {
    return (
      json({
        userId: userIdOfToken(client.token),
        membership: quota.membership,
        credits: quota.credits,
        models: quota.models,
        designer: quota.designer,
        // 附带 free 标记：文本表会写「实测不扣次数」，JSON 只有数字的话脚本会
        // 按 `tools.convert === 0` 判「不可用」，与 CLI 实际行为相反
        tools: Object.fromEntries(
          Object.entries(quota.tools).map(([k, v]) => [k, v.remain ?? null]),
        ),
        toolFlags: Object.fromEntries(
          Object.keys(quota.tools).map((k) => [k, { free: isFreeTool(k), noBlock: NO_BLOCK_TOOLS.has(k) }]),
        ),
      }),
      0
    );
  }

  say(`${cyan}账号${reset}  ${describeMembership(quota)}`);
  const credit = quota.credits.free + quota.credits.allFree;
  if (credit > 0 || quota.credits.vipGeminiRemain > 0) {
    say(`${dim}     算粒 ${credit} · 会员生图额度 ${quota.credits.vipGeminiRemain}${reset}`);
  }

  say(`\n${cyan}生图模型（免费次数）`);
  for (const [label, key] of QUOTA_ROWS) {
    if (quota.models[key] === undefined) continue;
    say(`  ${padDisplay(label, 28)} ${quotaCell(quota.models[key])}`);
  }

  say(`\n${cyan}设计任务（免费次数）`);
  for (const [label, key] of DESIGN_ROWS) {
    if (quota.designer[key] === undefined) continue;
    say(`  ${padDisplay(label, 28)} ${quotaCell(quota.designer[key])}`);
  }

  say(`\n${cyan}图片工具（当前剩余次数）`);
  for (const [label, key] of TOOL_ROWS) {
    const { remain } = quota.tools[key] || {};
    // 个别工具的计数不参与放行（实测 0 次也能用），别让「0」误导用户
    const note = NO_BLOCK_TOOLS.has(key) ? `${dim}（实测不扣次数）${reset}` : "";
    say(`  ${padDisplay(label, 28)} ${quotaCell(remain)}${note}`);
  }

  if (!hasCredits(quota) && !quota.membership.isVip) {
    say(`\n${dim}提示：0 表示当前没有可用免费次数，是否回补以站点规则为准。会员用户的算粒/额度不在此表，`);
    say(`      需要时用 pwish quota --json 取原始字段，或直接在站点升级。${reset}`);
  }
  return 0;
}

function cmdModels(args) {
  if (args.flags.json) {
    json(MODELS);
    return 0;
  }
  say(`${cyan}可用模型（-m / --model 取值）`);
  say(`${dim}  ${"名称".padEnd(20)} ${"ID".padEnd(3)} 说明${reset}`);
  for (const [key, m] of Object.entries(MODELS)) {
    say(`  ${key.padEnd(20)} ${String(m.id).padEnd(5)} ${m.label}`);
  }
  say(`\n${cyan}比例: ${RATIOS.join(", ")}`);
  say(`${cyan}清晰度: ${GEN_SIZES.join(", ")}（--size）`);
  say(`${cyan}模式: economy（经济，默认）, stable（稳定）`);
  return 0;
}

function cmdSkill(args) {
  const builtin = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skill", "pwish", "SKILL.md");
  // --dir 指向「技能根目录」（如 ~/.agents/skills），实际落到其下的 pwish/ 子目录
  const root = args.flags.dir;
  const targetDir = !root
    ? path.join(os.homedir(), ".agents", "skills", "pwish")
    : path.basename(path.resolve(root)).toLowerCase() === "pwish"
      ? path.resolve(root)
      : path.join(path.resolve(root), "pwish");
  const target = path.join(targetDir, "SKILL.md");

  if (!fs.existsSync(builtin)) throw new UserError("当前安装中未包含 skill 文件", "NO_SKILL");

  if (args.flags.print) {
    // --json 时把正文塞进字段：直接打印 markdown 会让脚本的 JSON.parse 炸掉
    if (args.flags.json) {
      json({ path: builtin, content: fs.readFileSync(builtin, "utf8") });
      return 0;
    }
    say(fs.readFileSync(builtin, "utf8"));
    return 0;
  }
  if (args.flags.showpath) {
    if (args.flags.json) {
      json({ path: builtin });
      return 0;
    }
    say(builtin);
    return 0;
  }
  if (args.flags.install) {
    // 目录先创建，再解析真实路径：后面的所有判断和写入都必须基于解析后的路径。
    // 不解析的话，`--dir` 指到一个预置了软链的目录就能把 SKILL.md 写到软链目标
    // （~/.bashrc、~/.ssh/authorized_keys 之类），因为 existsSync/readFileSync/copyFileSync
    // 全都跟随软链。--dir 的值可能来自不受信任的上下文（文档里就引导 agent 传它）。
    fs.mkdirSync(targetDir, { recursive: true });
    const realDir = fs.realpathSync(targetDir);
    const realTarget = path.join(realDir, path.basename(target));
    if (fs.existsSync(realTarget) && fs.lstatSync(realTarget).isSymbolicLink()) {
      throw new UserError(`${realTarget} 是符号链接，拒绝写入（避免覆盖链接指向的文件）`, "SKILL_SYMLINK");
    }
    // 目标已存在且内容不同：先备份再覆盖，别把用户自己改过的 skill 静默冲掉
    if (fs.existsSync(realTarget)) {
      const same = fs.readFileSync(realTarget, "utf8") === fs.readFileSync(builtin, "utf8");
      if (!same) {
        if (!args.flags.force) {
          throw new UserError(
            `${realTarget} 已存在且与内置版本不同。\n` +
              `确认要覆盖请加 --force（原文件会备份为 SKILL.md.bak）`,
            "SKILL_EXISTS",
          );
        }
        const bak = `${realTarget}.bak`;
        if (fs.existsSync(bak) && fs.lstatSync(bak).isSymbolicLink()) {
          throw new UserError(`${bak} 是符号链接，拒绝写入备份`, "SKILL_SYMLINK");
        }
        fs.copyFileSync(realTarget, bak);
        log(`${yellow}! 已备份原文件 → ${bak}${reset}`);
      }
    }
    // 写到同目录临时文件再 rename：rename 不会跟随目标软链，
    // 万一目标在校验之后被换成软链，也不会顺着链接写穿
    const staged = `${realTarget}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(staged, fs.readFileSync(builtin), { mode: 0o600 });
      fs.renameSync(staged, realTarget);
    } finally {
      fs.rmSync(staged, { force: true });
    }
    if (args.flags.json) {
      json({ installed: true, path: realTarget });
      return 0;
    }
    log(`${green}✓${reset} skill 已安装 → ${realTarget}`);
    log(`现在告诉 agent「用 pwish skill 生成一张电商图」即可。`);
    return 0;
  }

  if (args.flags.json) {
    // --json 时 stdout 只能是 JSON：这里以前直接打帮助文本，脚本 JSON.parse 会炸
    return (
      json({
        name: "pwish",
        version: require("../package.json").version,
        builtin,
        installTarget: target,
        installed: fs.existsSync(target),
        actions: ["--install", "--install --dir ROOT", "--showpath", "--print"],
      }),
      0
    );
  }
  say(`${cyan}agent skill 安装${reset}`);
  say(`  pwish skill --install           安装到 ${target}`);
  say(`  pwish skill --install --dir ROOT 安装到 ROOT/pwish（ROOT 为技能根目录）`);
  say(`  pwish skill --showpath           打印内置 skill 路径`);
  say(`  pwish skill --print             直接输出 SKILL.md 内容`);
  return 0;
}

export { TOOLS } from "./registry.js";
import { TOOLS } from "./registry.js";


/**
 * 数值型参数的统一校验。
 *
 * 直接 `Number(raw)` 会把 `abc` 变成 NaN，而 NaN 在下游是**静默灾祸**：
 * `Array.from({length: NaN})` 是空数组（批量一个 worker 都不启动，全部「跳过」），
 * `Date.now() - started < NaN` 永远为 false（任务瞬间判定超时）。
 * 所以非法输入必须在解析阶段就报错。
 */
export function numberFlag(raw, { flag, min, max, fallback, integer = false } = {}) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new UserError(`${flag} 需要数字，收到「${raw}」`, "BAD_NUMBER");
  }
  if (integer && !Number.isInteger(n)) {
    throw new UserError(`${flag} 需要整数，收到「${raw}」`, "BAD_NUMBER");
  }
  if (min !== undefined && n < min) throw new UserError(`${flag} 不能小于 ${min}，收到「${raw}」`, "BAD_NUMBER");
  if (max !== undefined && n > max) throw new UserError(`${flag} 不能大于 ${max}，收到「${raw}」`, "BAD_NUMBER");
  return n;
}

/** 生图清晰度（服务端只认这几档，写错会静默降级成 2K）。 */
const GEN_SIZES = ["1K", "2K", "2K+", "4K"];
/** 服装类工具的画幅：站点不接受 auto，只认具体比例。 */
const GARMENT_RATIOS = RATIOS.filter((r) => r !== "auto");

/** 枚举参数校验：比服务端拒绝更早、错误信息更明确。 */
export function enumFlag(raw, { flag, allowed, fallback, caseSensitive = false } = {}) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const value = caseSensitive ? String(raw) : String(raw).toLowerCase();
  const list = caseSensitive ? allowed : allowed.map((x) => String(x).toLowerCase());
  if (!list.includes(value)) {
    throw new UserError(`${flag} 不支持「${raw}」，可用：${allowed.join(" / ")}`, "BAD_ENUM");
  }
  // 返回原始列表中的规范写法（比如 -s 4k → 4K）
  return allowed[list.indexOf(value)];
}

/** 秒 → 毫秒（超时统一走这里，避免 NaN 传到轮询循环）。 */
function timeoutMsOf(args, fallbackSeconds) {
  const seconds = numberFlag(args.flags.timeout, {
    flag: "--timeout",
    min: 1,
    max: 3600,
    fallback: fallbackSeconds,
  });
  return seconds * 1000;
}

/** 批量并发：1-4，非法值直接报错而不是静默变成 0 个 worker。 */
function concurrencyOf(args) {
  return numberFlag(args.flags.concurrency, { flag: "--concurrency", min: 1, max: 4, integer: true, fallback: 1 });
}

/**
 * 上传前的本地体检：能在本地拦下的问题就不要传上去再让服务端拒绝。
 *
 * 实测：伪造内容的 `fake.png` 能**上传成功**（OSS 不校验内容），随后在建任务时才报
 * `-1 could not parse image data`。也就是说坏文件只会白花带宽，不扣额度，但用户等待时间
 * 和错误信息都不友好。这里做两件事：
 *  - 0 字节：直接报错（百分之百无效）
 *  - 魔数不认识：只提醒不拦截（TIFF/HEIC 等站点能收的格式不在我们白名单里）
 */
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export function precheckImages(files) {
  const fatal = [];
  const warnings = [];
  for (const file of files) {
    const name = displayName(path.basename(file));
    let size = 0;
    try {
      const st = fs.statSync(file);
      // 目录/设备文件先说清楚「不是文件」：Windows 上目录的 size 是 0，
      // 不先判类型就会报成「文件是空的（0 字节）」，把人带偏
      if (!st.isFile()) {
        fatal.push(`${name}：不是文件（传目录还是文件？）`);
        continue;
      }
      size = st.size;
    } catch {
      fatal.push(`${name}：无法读取`);
      continue;
    }
    if (size === 0) {
      fatal.push(`${name}：文件是空的（0 字节）`);
      continue;
    }
    // 20MB 上限以前只在上传时才查：--dry-run 报「计划 OK」，真跑才失败。
    // dry-run 的职责就是「花钱前先验证」，这条必须前移。
    if (size > MAX_UPLOAD_BYTES) {
      const mb = (size / 1024 / 1024).toFixed(1);
      fatal.push(`${name}：${mb}MB 超过 20MB 上限（可先压缩或裁剪）`);
      continue;
    }
    let head = Buffer.alloc(0);
    let fd = null;
    try {
      fd = fs.openSync(file, "r");
      const buf = Buffer.alloc(16);
      const bytes = fs.readSync(fd, buf, 0, 16, 0);
      head = buf.subarray(0, bytes);
    } catch {
      /* 读不了开头就交给服务端判断 */
    } finally {
      // 读失败也要关：批量上千张时泄漏 fd 会直接 EMFILE
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          /* ignore */
        }
      }
    }
    if (head.length && !sniffImageExt(head)) {
      warnings.push(`${name}：开头字节不像常见图片格式（png/jpeg/webp/gif/bmp），仍会尝试上传`);
    }
  }
  if (fatal.length) {
    throw new UserError(`有 ${fatal.length} 个文件无法处理：\n  ${fatal.join("\n  ")}`, "BAD_INPUT");
  }
  for (const w of warnings.slice(0, 3)) log(`${yellow}! ${w}${reset}`);
  if (warnings.length > 3) log(`${yellow}! 另有 ${warnings.length - 3} 个文件格式存疑${reset}`);
  return files;
}

/** 由命令行参数拼出某个工具的运行参数（单图与批量共用）。 */
function toolOptions(name, args, image) {
  const opts = { file: image, timeoutMs: timeoutMsOf(args, 600) };
  if (name === "upscale") {
    const t = String(args.flags.type || "").trim().toLowerCase();
    if (t && !["general", "photo", "text"].includes(t)) {
      throw new UserError(`--type 不支持「${t}」，可用：general / photo / text`, "BAD_ENUM");
    }
    opts.type = t === "photo" ? 0 : t === "text" ? 2 : 1;
    opts.scaleFactor = numberFlag(args.flags.scale, { flag: "--scale", min: 1, max: 4, integer: true, fallback: 2 });
  }
  if (name === "restore" && args.flags.type) {
    opts.type = numberFlag(args.flags.type, { flag: "--type", min: 0, max: 2, integer: true });
  }
  if (name === "expand") {
    opts.to = args.flags.to || "";
    if (opts.to && !TARGET_ASPECT[opts.to]) {
      throw new UserError(`不支持的目标画幅：${opts.to}（可用：${Object.keys(TARGET_ASPECT).join(" / ")}）`, "BAD_RATIO");
    }
    // 四边比例必须在本地校验：以前直接透传字符串，`--right abc` 会被服务端当成 0、
    // `--left 1e999` 会变成 Infinity→JSON null，用户以为扩了右边，其实只扩了左边还付了费。
    for (const edge of ["left", "right", "top", "bottom"]) {
      const raw = args.flags[edge];
      if (raw === undefined || raw === "") continue;
      opts[edge] = numberFlag(raw, { flag: `--${edge}`, min: 0, max: 3 });
      if (!Number.isFinite(opts[edge])) throw new UserError(`--${edge} 需要有限数字`, "BAD_NUMBER");
    }
    // --to 与四边比例是两条互斥路线：同时给会让其中一组被静默忽略
    if (opts.to && ["left", "right", "top", "bottom"].some((e) => opts[e] !== undefined)) {
      throw new UserError("--to 与 --left/--right/--top/--bottom 只能二选一", "BAD_RATIO");
    }
  }
  if (name === "translate") {
    // 语言在解析参数时就校验：以前要等上传完、建完任务才由服务端拒绝
    for (const flag of ["from", "to"]) {
      const value = args.flags[flag];
      if (value === undefined || value === "") continue;
      const upper = String(value).trim().toUpperCase();
      // 目标语言不接受 auto：以前列表里带着它，用户填了等上传完才失败
      const usable = TRANSLATE_LANGS.filter((lang) => flag === "from" || lang !== "auto");
      if (!usable.some((lang) => lang.toUpperCase() === upper)) {
        const why = upper === "AUTO" ? "（目标语言不能用 auto）" : "";
        throw new UserError(
          `不支持的${flag === "from" ? "源" : "目标"}语言：${value}${why}（可用：${usable.join(" / ")}）`,
          "BAD_LANG",
        );
      }
      if (upper === "AUTO" && flag === "from") {
        throw new UserError("服务端不支持自动识别源语言，请按图片实际语种传 --from（如 CHS / ENG）", "BAD_LANG");
      }
      // 只做校验：取值在下面 translate 分支赋给 opts.from/opts.to，由 translateImage 统一归一
    }
  }
  if (name === "bg") {
    opts.prompt = String(args.flags.prompt || args.flags.p || "").trim();
    if (!opts.prompt) throw new UserError('缺少背景描述。用法：pwish bg ./product.jpg --prompt "纯白影棚背景"', "NO_PROMPT");
  }
  if (name === "whitebg") {
    opts.images = [].concat(args.flags.image || []).filter(Boolean);
    if (args.flags.size || args.flags.s) opts.size = args.flags.size || args.flags.s;
  }
  if (name === "erase") {
    const mask = args.flags.mask || "";
    if (!mask) throw new UserError("去杂物需要蒙版图。用法：pwish erase ./photo.jpg --mask ./mask.png", "NO_MASK");
    if (!fs.existsSync(mask)) throw new UserError(`蒙版文件不存在：${mask}\n检查路径，或用 ls 确认文件在`, "NO_FILE");
    opts.mask = mask;
    opts.strength = numberFlag(args.flags.strength, { flag: "--strength", min: 1, max: 5, integer: true, fallback: 3 });
  }
  if (name === "translate") {
    opts.from = String(args.flags.from || "CHS");
    opts.to = String(args.flags.to || "ENG");
  }
  if (name === "mannequin" || name === "flatlay") {
    opts.ratio = enumFlag(args.flags.ratio || args.flags.r, {
      flag: "--ratio", allowed: GARMENT_RATIOS, fallback: "1:1",
    });
  }
  if (name === "convert") {
    opts.format = enumFlag(args.flags.format || args.flags.f, {
      flag: "--format", allowed: ["jpg", "png", "webp", "bmp", "gif"], fallback: "png",
    });
  }
  return opts;
}

/** 跑一个工具并下载结果；返回 { taskId, urls, saved }。 */
/**
 * 结果下载：网络抖动重试 2 次。
 *
 * 生成成功但下载失败时，额度已经消耗掉了——这时候把 URL 丢掉、整个命令失败是最糟的体验。
 * 所以下载失败要收集起来，最后连同 URL 一起报给用户，让他们能自己去取。
 */
async function downloadWithRetry(url, outDir, base, ext, { retries = 2, deadlineMs = 240_000 } = {}) {
  // 单次尝试本身没有总时限的来源：每一跳重定向各给 120s，最多 6 跳 → 12 分钟；
  // 再叠 3 次重试就是 36 分钟，套图 20 张能拖上几小时。这里给整张图一个总预算，
  // 超了就按失败上报（URL 会随错误一起给用户，可以自己取）。
  const startedAt = Date.now();
  let last;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const remaining = deadlineMs - (Date.now() - startedAt);
    if (remaining <= 0) break;
    try {
      return await downloadImage(url, outDir, base, ext, { timeoutMs: Math.min(120_000, remaining) });
    } catch (err) {
      last = err;
      // 只重试「可能一会儿就好」的错误：结果地址不合法（白名单/格式）重试三次也不会变，
      // 只会让每张坏图白等 3×120s
      if (!isRetryableDownloadError(err)) break;
      // 加抖动：批量时 4 个 worker 同一秒失败会同一秒重试，把限流再撞一次
      if (attempt < retries) await new Promise((r) => setTimeout(r, jitter(500 * (attempt + 1))));
    }
  }
  if (!last && Date.now() - startedAt >= deadlineMs) {
    const timeoutErr = new Error(`下载总时长超过 ${Math.round(deadlineMs / 1000)}s：${String(url).slice(0, 120)}`);
    timeoutErr.code = "TIMEOUT";
    throw timeoutErr;
  }
  throw last;
}

/** 下载失败里哪些值得重试：网络/超时/5xx 值得，地址不合法、404/403、内容不是图片不值得。 */
export function isRetryableDownloadError(err) {
  const code = String(err?.code || "");
  if (code === "BAD_URL" || code === "NOT_IMAGE" || code === "NO_FILE" || code === "TOO_LARGE") return false;
  const status = Number(err?.status);
  if (!Number.isFinite(status)) return true; // 没状态码 = 网络层问题，值得重试
  if (status === 429) return true; // 限流等一会儿会好
  // 408 Request Timeout / 425 Too Early 虽然是 4xx，但属于「暂时性」，
  // 和 5xx 一样值得重试；按 4xx 一律不重试会把一次网络抖动直接变成失败
  if (status === 408 || status === 425) return true;
  return !(status >= 400 && status < 500);
}


/**
 * 输出目录必须在**动手之前**验好：任务一旦建单，额度就扣了。
 * 之前 `-o` 指向不可写目录或普通文件时，要等图生成完下载失败才发现——
 * 用户花了额度，只拿到一句 EACCES。
 */
/**
 * 展开开头的 `~` / `~/`。
 *
 * shell 只在**不加引号**时展开波浪号，`-o "~/图"` 传进来的就是字面的 `~`，
 * 以前直接 path.resolve 会在当前目录下建出一个名为 `~` 的目录——用户以为写进了家目录。
 */
export function expandHome(input) {
  const raw = String(input);
  if (raw === "~") return os.homedir();
  if (raw.startsWith("~/") || raw.startsWith("~\\")) return path.join(os.homedir(), raw.slice(2));
  return raw; // `~user` 这种不展开：解析它要么猜错、要么去读 /etc/passwd
}

export function ensureOutDir(dir) {
  const abs = path.resolve(expandHome(dir));
  try {
    fs.mkdirSync(abs, { recursive: true });
  } catch (err) {
    if (err.code === "EEXIST") throw new UserError(`输出路径已存在且不是目录：${abs}`, "BAD_OUT_DIR");
    throw new UserError(`无法创建输出目录 ${abs}：${err.message}`, "BAD_OUT_DIR");
  }
  const probe = path.join(abs, `.pwish-write-test-${process.pid}`);
  try {
    fs.writeFileSync(probe, "");
    fs.rmSync(probe, { force: true });
  } catch (err) {
    throw new UserError(`输出目录不可写 ${abs}：${err.message}\n换个目录：pwish ... -o ~/Downloads`, "BAD_OUT_DIR");
  }
  return abs;
}

/** 解析输出目录；需要落盘时顺带验证可写。 */
function resolveOutDir(args, { willDownload = true } = {}) {
  const dir = expandHome(args.flags.out || args.flags.o || loadConfig().outDir);
  return willDownload ? ensureOutDir(dir) : dir;
}

async function runToolOnce(
  client,
  name,
  image,
  args,
  { quiet = false, outDir: presetOutDir, nameHint = "" } = {},
) {
  const tool = TOOLS[name];
  // 批量时由调用方解析一次再传进来：每个 worker 各自 ensureOutDir 会用同一个固定名的
  // 探针文件互相 truncate/rm，虽然不会报错，但是没必要的共享写。
  const outDir = presetOutDir || resolveOutDir(args, { willDownload: !args.flags["no-download"] });
  const opts = toolOptions(name, args, image);

  if (!quiet) log(`${dim}${tool.label}：${displayName(path.basename(image))}`);
  // 单图工具以前等待期间**一句话都不打**：几十秒到几分钟的黑屏，
  // 人和 agent 都只能猜是不是卡住了。这里补上和 gen 一致的进度输出。
  // 传 onProgress 而不是闭包进 tools：输出层不该被塞进纯客户端逻辑。
  if (!quiet) {
    const toolProgress = createProgressReporter();
    opts.onProgress = ({ taskId, progress, created }) => {
      // 建单那一刻打一次完整 id：等待超时后用户要靠它取回已扣额度的任务
      if (created) log(`${dim}  任务 ${taskId}${reset}`);
      else toolProgress(tool.label, Math.round(progress));
    };
  }
  const { taskId, data } = await tool.run(client, opts);
  const urls = resultUrls(data);
  if (!urls.length) throw new ApiError(`${tool.label}未返回图片`, { code: "NO_RESULT", payload: data });

  const saved = [];
  const downloadFailed = [];
  if (!args.flags["no-download"]) {
    const stamp = timestamp();
    for (const [i, url] of urls.entries()) {
      const ext = tool.ext || `.${opts.format || "png"}`;
      const own = safeName(path.basename(image, path.extname(image)));
      const hint = nameHint ? `-${safeName(nameHint)}` : "";
      const base = `${own}${hint}-${name}${urls.length > 1 ? `-${i + 1}` : ""}-${stamp}`;
      try {
        saved.push(await downloadWithRetry(url, outDir, base, ext));
      } catch (err) {
        downloadFailed.push({ url, error: err.message });
      }
    }
  }
  return { taskId, urls, saved, downloadFailed };
}

async function cmdTool(name, args) {
  const tool = TOOLS[name];
  if (!tool) throw new UserError(`未知工具：${name}`, "UNKNOWN_TOOL");

  const imageList = [].concat(args.flags.image || []).filter(Boolean);
  // 除 whitebg（要正好 2 张）外都是一图一任务：多给的输入以前会被静默忽略，
  // 用户以为批量跑完了，实际只处理了第一张
  if (name !== "whitebg") {
    // args._[0] 是命令名，args._[1] 才是位置形式的图片；其余都算「多给的」
    const positional = Math.max(0, args._.length - 1);
    const total = imageList.length + positional;
    if (total > 1) {
      throw new UserError(
        `${tool.label} 一次只处理一张图，但收到了 ${total} 张。\n` +
          `批量请用：pwish batch ${name} <目录|文件...>`,
        "BAD_INPUT_COUNT",
      );
    }
  }
  const image = name === "whitebg" ? imageList[0] : imageList[0] || args._[1] || "";
  if (!image) {
    throw new UserError(
      name === "whitebg"
        ? '缺少输入图片。用法：pwish whitebg -i ./product.jpg -i ./reference.jpg'
        : `缺少输入图片。用法：pwish ${name} ./photo.jpg`,
      "NO_INPUT",
    );
  }
  for (const f of imageList.length ? imageList : [image]) {
    if (!fs.existsSync(f)) throw new UserError(`文件不存在：${f}\n检查路径，或用 ls 确认文件在`, "NO_FILE");
  }
  // 单图同样体检：0 字节直接拦，魔数不认识只提醒
  precheckImages(imageList.length ? imageList : [image]);

  // 提前跑一遍参数校验（返回值这里用不上）：--dry-run 也要在展示计划前拦下非法参数
  toolOptions(name, args, image);
  assertToolFlags(name, args);
  if (name === "whitebg") {
    if (imageList.length !== 2) {
      throw new UserError(
        "商品还原需要正好 2 张图（服务端限制）。用法：pwish whitebg -i ./product.jpg -i ./reference.jpg",
        "BAD_INPUT_COUNT",
      );
    }
  }
  const client = clientFromConfig(args.flags);

  if (args.flags["dry-run"]) {
    // 输出目录可写性也要在这一步验：以前只有真跑才 ensureOutDir，
    // dry-run 对着不可写的 -o 照样说「计划 OK」
    if (!args.flags["no-download"]) resolveOutDir(args);
    return showPlan({
      action: `${tool.label} ${displayName(path.basename(image))}`,
      steps: 1,
      quota: await readQuota(client),
      kind: "tool",
      key: name,
      json: Boolean(args.flags.json),
    });
  }

  const before = await checkQuota(client, {
    kind: "tool",
    key: name,
    label: `${tool.label}：`,
    force: Boolean(args.flags.force),
  });

  const { taskId, urls, saved, downloadFailed } = await runToolOnce(client, name, image, args);

  if (args.flags.json) {
    json({
      tool: name,
      taskId,
      images: urls,
      files: saved.map((d) => d.file),
      downloadsFailed: downloadFailed,
      quota: await quotaDelta(client, { kind: "tool", key: name, before }),
    });
    return downloadFailed.length ? 7 : 0;
  }
  say(`${green}✓ ${tool.label}完成${taskId ? `  任务: ${taskId}` : ""}`);
  for (const d of saved) say(`  ${d.file} ${dim}(${formatBytes(d.bytes)})`);
  if (args.flags["no-download"]) for (const u of urls) say(`  ${u}`);
  await quotaAfterRun(client, { kind: "tool", key: name, label: tool.label, before });
  if (downloadFailed.length) {
    say(`${yellow}! ${downloadFailed.length} 张下载失败（额度已消耗），可用下面的 URL 手动重取：${reset}`);
    for (const f of downloadFailed) say(`  ${f.url} ${dim}(${f.error})${reset}`);
    return 7;
  }
  return 0;
}


/** 人类可读的文件大小：<1KB 显示字节数，避免出现「0 KB」这种看起来像坏了的输出。 */
export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** 目录批量时认的扩展名；IMAGE_EXT 由它派生，报错提示也用它，避免两处各写一份。 */
const IMAGE_EXTS = ["jpg", "jpeg", "png", "webp", "bmp", "gif", "heic", "avif"];
const IMAGE_EXT = new RegExp(`\\.(${IMAGE_EXTS.join("|")})$`, "i");

/** 这些错误意味着额度已耗尽，批量任务应立刻停下，而不是把剩下的都撞一遍。 */
const QUOTA_ERROR_CODES = new Set([
  "QUOTA_EXCEEDED",
  "CREDIT_NOT_ENOUGH",
  "DAILY_LIMIT_EXCEEDED",
  "FREE_PREVIEW_LIMIT_EXCEEDED",
]);

export function isQuotaExhausted(err) {
  return QUOTA_ERROR_CODES.has(err?.code);
}

/** 把位置参数展开成图片列表：目录取一层图片，文件原样保留。 */
/**
 * 收集待处理图片：目录展开 + 单文件，按真实路径去重。
 *
 * 去重是必须的：`pwish batch cutout ./photos ./photos/a.png` 这种写法（目录里已经包含 a.png）
 * 不去重就会把同一张图跑两遍，白白多扣一次额度。符号链接也会被 realpath 归一。
 */
export function collectInputs(parts) {
  const files = [];
  const seen = new Set();
  const push = (file) => {
    const abs = path.resolve(file);
    let key = abs;
    try {
      // 只认「真实路径」，不要用 inode 当键：
      //  - 部分 FAT/exFAT、网络盘 ino 恒为 0 → 所有文件同键，目录里只处理第一张
      //  - Windows NTFS 的 FileID 是 64 位，Node 用 double 承载会丢精度，
      //    不同文件可能算出同一个 ino → 真实发生过「12 张只建了 11 个任务」
      // realpath 在大小写不敏感的文件系统上会归一到磁盘上的实际大小写，
      // 所以 `Foo.jpg` 与 `foo.JPG` 仍判为同一个文件；代价是硬链接会被算两次
      // （少见，且用户显式写两个路径时按两次处理也说得过去）。
      key = fs.realpathSync(abs);
    } catch {
      /* 已存在性检查在前面；realpath 失败就退回 resolve 结果 */
    }
    if (seen.has(key)) return;
    seen.add(key);
    files.push(abs);
  };
  for (const part of parts) {
    if (!fs.existsSync(part)) throw new UserError(`路径不存在：${part}\n检查路径，或用 ls 确认目录在`, "NO_FILE");
    const stat = fs.statSync(part);
    if (stat.isDirectory()) {
      const skippedLinks = [];
      for (const name of fs.readdirSync(part).sort()) {
        const abs = path.join(part, name);
        // 断链符号链接 / OneDrive 占位文件 stat 会抛 ENOENT：跳过它，不要让整批失败
        let isFile = false;
        try {
          isFile = fs.statSync(abs).isFile();
        } catch {
          isFile = false;
        }
        if (isFile && IMAGE_EXT.test(name)) {
          push(abs);
          continue;
        }
        // 指向目录的软链：只扫一层的话，链接进去的图会被静默跳过——用户以为全处理了。
        // 不自动跟进去（可能成环，也可能扫到 / 上去），但要明说跳过了哪些
        try {
          if (fs.lstatSync(abs).isSymbolicLink()) skippedLinks.push(name);
        } catch {
          /* 拿不到 lstat 就算了 */
        }
      }
      if (skippedLinks.length) {
        const shown = skippedLinks.slice(0, 3).join("、");
        const more = skippedLinks.length > 3 ? ` 等 ${skippedLinks.length} 个` : "";
        log(`${yellow}! 跳过软链目录（里面的图片不会处理）：${shown}${more}${reset}`);
      }
    } else {
      push(part);
    }
  }
  return files;
}

/**
 * 批内 basename 撞名时，给输出名准备一个「来源提示」。
 *
 * 原来只靠 placeUnique 的 `-1`/`-2` 区分，回看目录时分不出哪张来自哪个子目录。
 * 规则：撞名 → 用父目录名；父目录名也撞 → 再补 4 位路径哈希。
 *
 * @returns {Map<string,string>} 输入路径 → 提示（未撞名的不在表里）
 */
export function batchNameHints(inputs) {
  const hints = new Map();
  const byBase = new Map();
  for (const f of inputs) {
    const base = path.basename(f);
    if (!byBase.has(base)) byBase.set(base, []);
    byBase.get(base).push(f);
  }
  for (const group of byBase.values()) {
    if (group.length < 2) continue;
    const parents = group.map((f) => path.basename(path.dirname(f)));
    const dupParent = parents.some((p, i) => parents.indexOf(p) !== i);
    group.forEach((f, i) => {
      // 提示段加长度预算：目录名可能有 255 字节，超长会把原文件名挤掉（fitName 是前裁）
      const hint = parents[i].slice(0, 24);
      hints.set(f, dupParent ? `${hint}-${createHash("sha256").update(f).digest("hex").slice(0, 4)}` : hint);
    });
  }
  return hints;
}

async function cmdBatch(args) {
  const name = args._[1];
  if (name === "gen") return cmdGenBatch(args);
  if (name === "whitebg") {
    throw new UserError(
      "whitebg 需要为每张图各配一张参考图（服务端要求正好 2 张），不支持目录批量；请用 for 循环逐张调用",
      "BATCH_UNSUPPORTED",
    );
  }
  if (name === "suite" || name === "detail") {
    // 两个命令都走「官方批量套图」这一条预留：文案里说明是针对哪个命令，
    // 否则 batch detail 会让人以为得到的是详情图的卡点
    return cmdPlanned("batch-suite", args, { command: name });
  }
  const tool = TOOLS[name];
  if (!tool) {
    // 以前只打用法，把「工具名拼错」报成「用法不对」，用户还得自己猜是哪儿错
    const hint = closestName(name, Object.keys(TOOLS));
    throw new UserError(
      `未知工具：${name}${hint ? `（是不是想用 ${hint}？）` : ""}\n` +
        `用法：pwish batch <工具> <目录|文件...>\n可用工具：${Object.keys(TOOLS).join(", ")}`,
      "UNKNOWN_TOOL",
    );
  }
  const parts = args._.slice(2);
  if (!parts.length) throw new UserError("用法：pwish batch cutout ./photos -o out/cut", "NO_INPUT");
  let inputs = precheckImages(collectInputs(parts));
  if (!inputs.length) {
    // 说清楚「查了哪儿、认哪些扩展名」，否则用户不知道是路径错还是格式不支持
    const where = parts.map((p) => path.resolve(p)).join(", ");
    throw new UserError(
      `没有找到可处理的图片\n` +
        `已查找：${where}\n` +
        `支持的扩展名：${IMAGE_EXTS.join(" / ")}（目录会递归一层）`,
      "NO_INPUT",
    );
  }

  // --skip-existing：按清单跳过已经成功处理过的输入，避免中断后重跑重复扣额度。
  // 必须在额度预检之前过滤，否则「跳过 8 张、只剩 2 张」会被当成 10 张去检查额度。
  // 清单总是读、成功后总是记账：只在带 --skip-existing 时才「跳过」。
  // 反过来（只有带 flag 才记账）会让功能在最需要的场景失效——用户没加 flag 就跑、
  // 中途中断，重跑时清单是空的，什么都跳过不了。
  // 必须和落盘用的 outDir 用同一套解析（含 ~ 展开）：只用原始串的话，
  // `-o "~/图"` 的清单键落在 <cwd>/~/图 的哈希上、图片落在 $HOME/图，
  // 之后换个写法重跑 --skip-existing 就认不出旧记录，重复提交、重复扣额度
  const manifestDir = expandHome(args.flags.out || args.flags.o || loadConfig().outDir);
  const manifest = loadManifest(manifestDir);
  let recorded = 0;
  // 边跑边记：Ctrl-C / SIGTERM 时最多丢「正在处理的那几张」，而不是整批都不记账
  // （不记账的后果是重跑时重复提交、重复扣额度）。按 2 秒节流，避免每张图都写一次盘。
  let lastPersist = 0;
  let persistFailed = false;
  const persist = (force = false) => {
    if (recorded === 0) return; // 一条都没记时别凭空建空清单
    const t = Date.now();
    if (!force && t - lastPersist < 2000) return;
    lastPersist = t;
    try {
      saveManifest(manifestDir, manifest);
      persistFailed = false;
    } catch (err) {
      if (!persistFailed) {
        persistFailed = true;
        log(`${yellow}! 处理清单写入失败（本批结果不受影响）：${err.message}${reset}`);
      }
    }
  };

  let alreadyDone = [];
  const batchKeys = new Map();
  for (const f of inputs) {
    try {
      batchKeys.set(f, inputFingerprint(f, name));
    } catch {
      /* stat 失败的文件后面会被正常校验拦下 */
    }
  }

  if (args.flags["skip-existing"]) {
    const split = splitByManifest(inputs, name, manifest);
    alreadyDone = split.already;
    inputs = split.pending.map((x) => x.file);
    if (!inputs.length) {
      const msg = `${alreadyDone.length} 张都已处理过（清单：${manifestPath(manifestDir)}），本次不提交任何任务`;
      if (args.flags.json) {
        // 形状与正常路径对齐（多 skipped/downloadsFailed 两个恒为空数组/0 的字段），
        // 脚本不必为「本轮全跳过」这一个分支写特例；quota 这次没有建任务，不附
        json({
          tool: name,
          total: alreadyDone.length,
          ok: 0,
          partial: 0,
          failed: 0,
          skipped: 0,
          skippedExisting: alreadyDone.length,
          downloadsFailed: [],
          results: [],
          message: msg,
        });
        return 0;
      }
      say(`${green}✓${reset} ${msg}`);
      return 0;
    }
    log(`${dim}清单里已有 ${alreadyDone.length} 张，本次只处理 ${inputs.length} 张${reset}`);
  }

  // 参数校验先于联网：非法 --concurrency 不该等到额度检查之后才报
  const concurrency = concurrencyOf(args);
  const client = clientFromConfig(args.flags);
  if (args.flags["dry-run"]) {
    return showPlan({
      action: `批量${tool.label}，共 ${inputs.length} 张`,
      steps: inputs.length,
      quota: await readQuota(client),
      kind: "tool",
      key: name,
      json: Boolean(args.flags.json),
    });
  }
  const quota = await checkQuota(client, {
    kind: "tool",
    key: name,
    label: `${tool.label}：`,
    force: Boolean(args.flags.force),
  });
  const remain = quota ? toolRemainOf(quota, name) : undefined;
  // 实测不扣次数的工具（格式转换/去水印/扩图）不能被批量的额度闸门拦住
  if (!isFreeTool(name) && remain !== undefined && inputs.length > remain && !args.flags.force) {
    throw new UserError(
      `${tool.label} 待处理 ${inputs.length} 张，但只剩 ${remain} 次免费额度。\n` +
        `可以先跑前 ${remain} 张，或加 --force 继续（超出部分可能失败）`,
      "QUOTA_EXCEEDED",
    );
  }

  const results = [];
  let cursor = 0;
  let stopped = false;
  let quotaStopped = false; // 因额度耗尽中止：退出码要像单图那样给 5，而不是笼统的 1
  const startedAt = Date.now();
  // 输出目录只解析一次：每个 worker 都调会共用同一个探针文件互相 truncate/rm
  const batchOutDir = resolveOutDir(args, { willDownload: !args.flags["no-download"] });

  // 单行就地刷新「已处理 N/M」：长批次（几十张、每张几十秒）能看出还剩多少
  const showBatchProgress = () => {
    const finished = results.filter(Boolean);
    const okCount = finished.filter((r) => r.ok).length;
    const elapsed = (Date.now() - startedAt) / 1000;
    const eta = finished.length >= 2 ? (elapsed / finished.length) * (inputs.length - finished.length) : null;
    const tail = eta && eta >= 1 ? ` · 预计还需 ${Math.ceil(eta)}s` : "";
    progress(`${tool.label} ${finished.length}/${inputs.length} · 成功 ${okCount} · 失败 ${finished.length - okCount}${tail}`);
  };

  // 提示要按**本轮真正要处理**的集合算：撞名的另一个文件被 --skip-existing 跳过时，
  // 这个文件就不该再带父目录段（否则同一张图两次运行的输出名不一样）
  const batchHints = batchNameHints(inputs);
  const worker = async () => {
    while (!stopped && cursor < inputs.length) {
      const index = cursor++;
      const file = inputs[index];
      const label = `[${index + 1}/${inputs.length}] ${displayName(path.basename(file))}`;
      try {
        log(`${dim}${label} ${tool.label}…${reset}`);
        const out = await runToolOnce(client, name, file, args, {
          quiet: true,
          outDir: batchOutDir,
          nameHint: batchHints.get(file) || "",
        });
        const downloadsFailed = out.downloadFailed || [];
        // 生成成功但一张都没落盘，不能算成功：用户脚本会以为文件拿到了
        // 生成成功但一张都没落盘不算成功；部分落盘标 partial，别在汇总里算成整条完成
        const okFlag = downloadsFailed.length === 0 || out.saved.length > 0;
        const partial = okFlag && downloadsFailed.length > 0;
        // 成功且完整才记账：失败/部分成功的输入要能在重跑时被重新处理
        if (okFlag && !partial) {
          const key = batchKeys.get(file);
          if (key) {
            recordDone(manifest, key, { tool: name, file });
            recorded += 1;
            persist();
          }
        }
        results[index] = {
          file,
          ok: okFlag,
          partial,
          taskId: out.taskId,
          files: out.saved.map((d) => d.file),
          images: out.urls,
          downloadsFailed,
        };
        const savedNames = out.saved.map((d) => path.basename(d.file)).join(", ");
        const line = `${okFlag ? green + "✓" : yellow + "!"}${reset} ${label} → ${savedNames || out.urls.length + " 张（未下载）"}`;
        args.flags.json ? log(line) : say(line);
        showBatchProgress();
      } catch (err) {
        results[index] = {
          file,
          ok: false,
          error: err.message,
          code: err.code || null,
          ...(err.taskIds?.length ? { taskIds: err.taskIds } : {}),
        };
        const idsHint = err.taskIds?.length ? `（已建任务 ${err.taskIds.join(", ")}，可用 pwish task 取回）` : "";
        const line = `${yellow}✗${reset} ${label} 失败：${err.message}${idsHint}`;
        args.flags.json ? log(line) : say(line);
        showBatchProgress();
        if (isQuotaExhausted(err)) {
          stopped = true;
          quotaStopped = true;
          const note = `${yellow}! 额度已用完，剩余任务跳过${reset}`;
          args.flags.json ? log(note) : say(note);
        }
      }
    }
  };

  // 中断时同步落盘：信号处理里没有机会再走 await。
  // 必须放在所有早退之后注册：全跳过、--dry-run、额度预检抛错这些路径直接 return，
  // 提前注册会留下一个没人摘的钩子（同进程多次调用时会把上一条命令的清单再刷一遍）。
  setInterruptHook(() => persist(true));
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, inputs.length) }, worker));
    // 收尾强制落盘一次，把最后 2 秒窗口里的记录补上。
    // 放进 try 里：persist 内部 catch 里的 log 也可能抛（sink 异常），
    // 那时也必须走 finally 把钩子摘掉。
    persist(true);
  } finally {
    // 钩子是单槽的：异常路径不摘，同进程的下一次执行会刷上一条命令的清单
    setInterruptHook(null);
  }

  const done = results.filter(Boolean);
  const { ok, partial, failed, skipped } = summarizeBatch(done, inputs.length);
  const downloadsFailed = done.flatMap((r) => r.downloadsFailed || []);
  // 记账没落成：本次结果不受影响，但下次 `--skip-existing` 认不出这些文件，
  // 会把它们重新提交一遍——额度白扣。用户必须知道，退出码也不能是干净的 0。
  const ledgerLost = persistFailed;

  if (args.flags.json) {
    json({
      tool: name,
      total: inputs.length,
      ok,
      partial,
      failed,
      skipped,
      skippedExisting: alreadyDone.length,
      downloadsFailed,
      results: done,
      quota: await quotaDelta(client, { kind: "tool", key: name, before: quota }),
      ...(ledgerLost ? { ledgerWriteFailed: true } : {}),
    });
    if (quotaStopped) return 5;
    if (failed || skipped) return 1;
    return partial || downloadsFailed.length || ledgerLost ? 7 : 0;
  }

  clearProgress();
  const totalSec = Math.round((Date.now() - startedAt) / 1000);
  const took = totalSec >= 1 ? `  ${dim}耗时 ${totalSec}s${reset}` : "";
  say(
    `完成 ${ok === inputs.length ? green : yellow}${ok}/${inputs.length}${reset}` +
      `${partial ? `  ${yellow}部分 ${partial}${reset}` : ""}` +
      `${failed ? `  ${yellow}失败 ${failed}${reset}` : ""}` +
      `${skipped ? `  ${yellow}跳过 ${skipped}${reset}` : ""}` +
      `${alreadyDone.length ? `  ${dim}已完成 ${alreadyDone.length}${reset}` : ""}${took}`,
  );
  for (const r of done.filter((x) => !x.ok || x.partial)) say(`  ${dim}${r.file}${reset}`);
  if (ok) await quotaAfterRun(client, { kind: "tool", key: name, label: tool.label, before: quota });
  // 下载失败清单必须在 return 1 之前打印：混合批次（有的生成失败、有的生成了但下载失败）
  // 时，那批签名 URL 约 2 小时就失效，是用户唯一的补救线索，不能被退出码提前吞掉。
  if (downloadsFailed.length) {
    say(`${yellow}! ${downloadsFailed.length} 张下载失败（额度已消耗），可用下面的 URL 手动重取：${reset}`);
    for (const f of downloadsFailed.slice(0, 10)) say(`  ${f.url} ${dim}(${f.error})${reset}`);
  }
  // 这句必须在退出判断之前：有失败或部分成功时也要能看见「重跑会重复扣额度」
  if (ledgerLost) {
    say(`${yellow}! 处理清单没写进去（本批结果不受影响）——下次 --skip-existing 认不出这些文件，会重复提交、重复扣额度${reset}`);
  }
  // 额度耗尽要给 5（和单图一致）：脚本看到 5 知道该充值/换模型，看到 1 会以为是任务本身坏了
  if (quotaStopped) return 5;
  if (failed || skipped) return 1;
  if (partial || downloadsFailed.length) return 7;
  if (ledgerLost) return 7;
  return 0;
}


/**
 * 汇总一批结果：成功 / 部分成功 / 失败 / 跳过。
 *
 * 「部分成功」必须单列——以前并进 ok，导致「完成 N/M」把缺图的算成好的，
 * 退出码还是 0，脚本会拿着不完整结果继续跑。
 */
export function summarizeBatch(done, total) {
  const ok = done.filter((r) => r.ok && !r.partial).length;
  const partial = done.filter((r) => r.partial).length;
  return {
    ok,
    partial,
    failed: done.length - ok - partial,
    skipped: total - done.length,
  };
}

/**
 * 批量生图的提示词分配：一条共用，或按行一一对应。
 * 返回长度为 inputs 的数组；数量对不上直接报错，不猜。
 */
export function resolveBatchPrompts(inputs, { single, promptFileLines } = {}) {
  if (Array.isArray(promptFileLines) && promptFileLines.length) {
    if (promptFileLines.length === 1) return Array.from({ length: inputs }, () => promptFileLines[0]);
    if (promptFileLines.length !== inputs) {
      throw new UserError(`提示词 ${promptFileLines.length} 条，图片 ${inputs} 张，数量必须一致（或只给 1 条共用）`, "PROMPT_MISMATCH");
    }
    return promptFileLines;
  }
  const text = String(single || "").trim();
  if (!text) throw new UserError('缺少提示词。用法：pwish batch gen ./photos --prompt "白底商品图"', "NO_PROMPT");
  return Array.from({ length: inputs }, () => text);
}

/** 批量生图：一张参考图 + 一条提示词生成一张（或多张）。 */
async function runGenOnce(
  client,
  { prompt, image, conversationId, model, ratio, sizeName, pattern, format, outDir, count, timeoutMs, download = true },
) {
  const files = [];
  if (image) {
    const up = await uploadFiles(client, [image]);
    files.push(up[0].resourceId);
  }
  const payload = buildImageMessagePayload({
    prompt,
    conversationId,
    modelId: model.id,
    family: model.family,
    files,
    ratio,
    sizeName,
    pattern,
    format,
  });
  // 逐个建任务：中途失败绝不能丢掉前面已经扣过额度的 task_id——
  // 那些任务在服务端已经存在，丢掉就等于「钱花了、图没了」。
  const taskIds = [];
  const createErrors = [];
  for (let i = 0; i < count; i += 1) {
    try {
      const created = await createImageMessage(client, payload);
      taskIds.push(created.task_id);
    } catch (err) {
      createErrors.push(err);
      break; // 额度/限流类错误继续建只会更糟
    }
  }
  if (!taskIds.length) throw createErrors[0];
  if (createErrors.length) {
    log(
      `${yellow}! 第 ${taskIds.length + 1} 张创建失败：${createErrors[0].message}\n` +
        `  已创建的 ${taskIds.length} 个任务会继续等待并下载（task_id 见下）${reset}`,
    );
    for (const id of taskIds) log(`${dim}  ${id}${reset}`);
  }
  let done;
  try {
    done = await waitForTasks(client, taskIds, { timeoutMs });
  } catch (err) {
    // 网关连续抖动时 waitForTasks 会抛错，但已完成的任务在 err.done 里。
    // 钱花了、图也好了，不能连下载机会都不给——单图 gen 一直是这么做的，批量也要一致。
    if (err?.done instanceof Map && err.done.size) {
      done = err.done;
      log(`${yellow}! 轮询中断，先把已完成的 ${done.size} 个任务下载下来${reset}`);
    } else {
      throw err;
    }
  }
  const saved = [];
  const urls = [];
  const errors = [];
  const downloadFailed = [];
  for (const taskId of taskIds) {
    const item = done.get(taskId);
    const imgs = imagesOf(item);
    if (!imgs.length || item?.failed) {
      errors.push(item?.error || "无图片返回");
      continue;
    }
    for (const [i, img] of imgs.entries()) {
      urls.push(img.url);
      if (!download) continue;
      const stamp = timestamp();
      const base = `${stamp}-${taskId.slice(0, 8)}${imgs.length > 1 ? `-${i + 1}` : ""}`;
      try {
        saved.push(await downloadWithRetry(img.url, outDir, base, format === "jpeg" ? ".jpg" : ".png"));
      } catch (err) {
        downloadFailed.push({ url: img.url, taskId, error: err.message });
      }
    }
  }
  // 建单缺口必须带出去：-n 3 只建出 2 个是「部分成功」，不能让汇总记成全好
  return { taskIds, urls, saved, errors, downloadFailed, createFailed: createErrors.length };
}

async function cmdGenBatch(args) {
  const model = resolveModel(args.flags.model || args.flags.m);
  const ratio = args.flags.ratio || args.flags.r || "auto";
  const sizeName = enumFlag(args.flags.size || args.flags.s, {
    flag: "--size", allowed: GEN_SIZES, fallback: "2K",
  });
  const pattern = (args.flags.mode || "economy").toLowerCase();
  const format = enumFlag(args.flags.format || args.flags.f, {
    flag: "--format", allowed: ["png", "jpeg"], fallback: "png",
  });
  const count = parseImageCount(args.flags.n);
  const timeoutMs = timeoutMsOf(args, 300);
  const outDir = resolveOutDir(args, { willDownload: !args.flags["no-download"] });
  if (!["economy", "stable"].includes(pattern)) throw new UserError("--mode 只能是 economy 或 stable");
  if (!RATIOS.includes(ratio)) throw new UserError(`--ratio 不支持 ${ratio}，可用：${RATIOS.join(", ")}`);

  const parts = args._.slice(2);
  if (!parts.length) throw new UserError("用法：pwish batch gen ./photos --prompt \"白底商品图\"", "NO_INPUT");
  const inputs = precheckImages(collectInputs(parts));
  if (!inputs.length) throw new UserError("没有找到可处理的图片", "NO_INPUT");

  const promptFilePath = args.flags["prompt-file"];
  if (promptFilePath && !fs.existsSync(promptFilePath)) {
    throw new UserError(`提示词文件不存在：${promptFilePath}\n检查路径，或用 ls 确认文件在`, "NO_FILE");
  }
  const promptFileLines = promptFilePath
    ? fs.readFileSync(promptFilePath, "utf8").split("\n").map((x) => x.trim()).filter(Boolean)
    : null;
  const allPrompts = resolveBatchPrompts(inputs.length, {
    single: args.flags.prompt || args.flags.p,
    promptFileLines,
  });

  // --skip-existing：过滤时 inputs 与 prompts 必须同步剪，否则 --prompt-file 的行会错位
  let workInputs = inputs;
  let prompts = allPrompts;
  // 同 batch：总是读、成功后总是记账，只有带 --skip-existing 才真的跳过
  const genManifest = loadManifest(outDir);
  let genRecorded = 0;
  let genPersistFailed = false;
  let genLastPersist = 0;
  // 与 cmdBatch 同款：每成功一张就记账（2 秒节流），Ctrl-C 时强制落盘。
  // 少这一步，中断后已下载的图没有记录，重跑 --skip-existing 会重新提交、二次扣额度。
  const persistGen = (force = false) => {
    if (genRecorded === 0) return;
    const t = Date.now();
    if (!force && t - genLastPersist < 2000) return;
    genLastPersist = t;
    try {
      saveManifest(outDir, genManifest);
      genPersistFailed = false;
    } catch (err) {
      if (!genPersistFailed) {
        genPersistFailed = true;
        log(`${yellow}! 处理清单写入失败（本批结果不受影响）：${err.message}${reset}`);
      }
    }
  };

  let genAlready = [];
  const genKeys = new Map();
  for (const f of inputs) {
    try {
      genKeys.set(f, inputFingerprint(f, `gen:${model.key}`));
    } catch {
      /* stat 失败的文件后面会被正常校验拦下 */
    }
  }
  if (args.flags["skip-existing"]) {
    const split = splitByManifest(inputs, `gen:${model.key}`, genManifest);
    genAlready = split.already;
    const keep = [];
    const keepPrompts = [];
    for (let i = 0; i < inputs.length; i += 1) {
      const item = split.pending.find((x) => x.file === inputs[i]);
      if (!item) {
        // 索引剪枝用 find 是 O(n^2)，但输入上限是几十张，可读性优先
        continue;
      }
      keep.push(inputs[i]);
      keepPrompts.push(allPrompts[i]);
      if (item.key) genKeys.set(inputs[i], item.key);
    }
    workInputs = keep;
    prompts = keepPrompts;
    if (!workInputs.length) {
      const msg = `${genAlready.length} 张都已处理过（清单：${manifestPath(outDir)}），本次不提交任何任务`;
      if (args.flags.json) {
        json({
          tool: "gen",
          model: model.key,
          total: genAlready.length,
          ok: 0,
          partial: 0,
          failed: 0,
          skipped: 0,
          skippedExisting: genAlready.length,
          downloadsFailed: [],
          results: [],
          message: msg,
        });
        return 0;
      }
      say(`${green}✓${reset} ${msg}`);
      return 0;
    }
    log(`${dim}清单里已有 ${genAlready.length} 张，本次只处理 ${workInputs.length} 张${reset}`);
  }

  const client = clientFromConfig(args.flags);
  if (args.flags["dry-run"]) {
    return showPlan({
      action: `批量生图，${workInputs.length} 张 × ${count} 次（模型 ${model.key}）`,
      steps: workInputs.length * count,
      quota: await readQuota(client),
      kind: "model",
      key: model.key,
      json: Boolean(args.flags.json),
    });
  }
  const quota = await checkQuota(client, { kind: "model", key: model.key, label: `模型 ${model.key}：`, force: Boolean(args.flags.force) });
  const remain = quota ? modelRemain(quota, model.key) : undefined;
  if (remain !== undefined && workInputs.length * count > remain && !args.flags.force) {
    throw new UserError(
      `需要 ${workInputs.length * count} 次额度，但 ${model.key} 只剩 ${remain} 次。` +
        `\n可以先跑前 ${Math.floor(remain / count)} 张，或加 --force 继续`,
      "QUOTA_EXCEEDED",
    );
  }

  const concurrency = concurrencyOf(args);

  let conversationId = args.flags.conv || args.flags.conversation;
  if (!conversationId) conversationId = (await createConversation(client)).conversation_id;

  const results = [];
  let cursor = 0;
  let stopped = false;
  let quotaStopped = false; // 因额度耗尽中止：退出码要像单图那样给 5，而不是笼统的 1
  const worker = async () => {
    while (!stopped && cursor < workInputs.length) {
      const index = cursor++;
      const image = workInputs[index];
      const label = `[${index + 1}/${workInputs.length}] ${displayName(path.basename(image))}`;
      try {
        log(`${dim}${label} 生成中…${reset}`);
        const out = await runGenOnce(client, {
          prompt: prompts[index],
          image,
          conversationId,
          model,
          ratio,
          sizeName,
          pattern,
          format,
          outDir,
          count,
          timeoutMs,
          download: !args.flags["no-download"],
        });
        const downloadsFailed = out.downloadFailed || [];
        // 只在「未要求下载」时允许没有文件；要求下载却一张都没落盘，就是失败
        const wantsDownload = !args.flags["no-download"];
        const produced = wantsDownload ? out.saved.length > 0 : out.saved.length > 0 || out.urls.length > 0;
        // 部分成功要如实标出来：-n 3 出 1 张、坏 2 张，不能整条记成 ✓，
        // 否则批量汇总「完成 N/M」会把有缺失的那张算成好的
        const partial =
          produced && (out.errors?.length > 0 || downloadsFailed.length > 0 || (out.createFailed || 0) > 0);
        // 只记「成功且完整」的输入：失败/部分成功故意不记，重跑时它们要重新处理
        if (produced && !partial) {
          const key = genKeys.get(image);
          if (key) {
            recordDone(genManifest, key, { tool: `gen:${model.key}`, file: image });
            genRecorded += 1;
            persistGen();
          }
        }
        results[index] = {
          file: image,
          ok: produced,
          partial,
          urls: out.urls,
          files: out.saved.map((d) => d.file),
          errors: out.errors,
          downloadsFailed,
        };
        const savedNames = out.saved.map((d) => path.basename(d.file)).join(", ");
        const mark = partial ? `${yellow}!${reset}` : `${green}✓${reset}`;
        const partialNote = partial
          ? `${yellow}（部分成功：${out.createFailed || 0} 张没建成、${out.errors?.length || 0} 张失败、` +
            `${downloadsFailed.length} 张未落盘）${reset}`
          : "";
        const line = `${mark} ${label} → ${savedNames || `${out.urls.length} 张（未下载）`}${partialNote}`;
        args.flags.json ? log(line) : say(line);
      } catch (err) {
        results[index] = {
          file: image,
          ok: false,
          error: err.message,
          code: err.code || null,
          // 已建任务可能已经扣了额度：id 必须留在结果里，用户才能用 pwish task 取回
          ...(err.taskIds?.length ? { taskIds: err.taskIds } : {}),
        };
        const idsHint = err.taskIds?.length ? `（已建任务 ${err.taskIds.join(", ")}，可用 pwish task 取回）` : "";
        const line = `${yellow}✗${reset} ${label} 失败：${err.message}${idsHint}`;
        args.flags.json ? log(line) : say(line);
        if (isQuotaExhausted(err)) {
          stopped = true;
          quotaStopped = true;
          const note = `${yellow}! 额度已用完，剩余任务跳过${reset}`;
          args.flags.json ? log(note) : say(note);
        }
      }
    }
  };
  // 同 cmdBatch：放在早退之后注册，避免留下没人摘的钩子
  setInterruptHook(() => persistGen(true));
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, workInputs.length) }, worker));
    // 收尾强制落盘（同 cmdBatch）：放在 try 里，persistGen 内部的 log 抛错也能走 finally
    persistGen(true);
  } finally {
    // 同 cmdBatch：单槽钩子，异常路径也必须摘
    setInterruptHook(null);
  }

  const done = results.filter(Boolean);
  const { ok, partial, failed, skipped } = summarizeBatch(done, workInputs.length);
  const downloadsFailed = done.flatMap((r) => r.downloadsFailed || []);
  // 记账没落成：下次 --skip-existing 认不出这些图，会重新提交、重复扣额度
  const genLedgerLost = genPersistFailed;
  if (args.flags.json) {
    json({
      tool: "gen",
      conversationId,
      model: model.key,
      total: workInputs.length,
      ok,
      partial,
      failed,
      skipped,
      skippedExisting: genAlready.length,
      downloadsFailed,
      results: done,
      quota: await quotaDelta(client, { kind: "model", key: model.key, before: quota }),
      ...(genLedgerLost ? { ledgerWriteFailed: true } : {}),
    });
    if (quotaStopped) return 5;
    if (failed || skipped) return 1;
    return partial || downloadsFailed.length || genLedgerLost ? 7 : 0;
  }
  say(
    `\n${ok === workInputs.length ? green : yellow}完成 ${ok}/${workInputs.length}${reset}` +
      `${partial ? `  ${yellow}部分 ${partial}${reset}` : ""}` +
      `${failed ? `  ${yellow}失败 ${failed}${reset}` : ""}${skipped ? `  ${yellow}跳过 ${skipped}${reset}` : ""}` +
      `${genAlready.length ? `  ${dim}已完成 ${genAlready.length}${reset}` : ""}` +
      `  会话: ${conversationId}`,
  );
  for (const r of done.filter((x) => !x.ok || x.partial)) say(`  ${dim}${r.file}${reset}`);
  if (ok) await quotaAfterRun(client, { kind: "model", key: model.key, label: model.key, before: quota });
  // 同 batch：先把签名 URL 打出来，再决定退出码
  if (downloadsFailed.length) {
    say(`${yellow}! ${downloadsFailed.length} 张下载失败（额度已消耗），可用下面的 URL 手动重取：${reset}`);
    for (const f of downloadsFailed.slice(0, 10)) say(`  ${f.url} ${dim}(${f.error})${reset}`);
  }
  // 这句必须在所有退出判断之前：有失败或部分成功时也要能看见「重跑会重复扣额度」
  if (genLedgerLost) {
    say(`${yellow}! 处理清单没写进去（本批结果不受影响）——下次 --skip-existing 认不出这些图，会重复提交、重复扣额度${reset}`);
  }
  // 额度耗尽要给 5（和单图一致）：脚本看到 5 知道该充值/换模型
  if (quotaStopped) return 5;
  if (failed || skipped) return 1;
  // partial（部分张失败）与整批下载失败一样，都是「部分成功」→ 7
  if (partial || downloadsFailed.length) return 7;
  if (genLedgerLost) return 7;
  return 0;
}

async function cmdGen(args) {
  let prompt = args._[1] || args.flags.prompt || "";
  if (args.flags["prompt-file"]) {
    const pf = args.flags["prompt-file"];
    if (!fs.existsSync(pf)) throw new UserError(`提示词文件不存在：${pf}\n检查路径，或用 ls 确认文件在`, "NO_FILE");
    prompt = fs.readFileSync(pf, "utf8").trim();
  }
  else if (!prompt && !process.stdin.isTTY) prompt = await readStdin();
  if (!prompt) {
    // 码要和 bg / batch gen 一致：脚本按 NO_PROMPT 分支时不该只有 gen 落到 USER_ERROR
    throw new UserError('缺少提示词。用法：pwish gen "一张白底商品图，简约风格" -i ./product.jpg', "NO_PROMPT");
  }

  const model = resolveModel(args.flags.model || args.flags.m);
  const ratio = args.flags.ratio || args.flags.r || "auto";
  const sizeName = enumFlag(args.flags.size || args.flags.s, {
    flag: "--size", allowed: GEN_SIZES, fallback: "2K",
  });
  const pattern = (args.flags.mode || "economy").toLowerCase();
  const format = enumFlag(args.flags.format || args.flags.f, {
    flag: "--format", allowed: ["png", "jpeg"], fallback: "png",
  });
  const count = parseImageCount(args.flags.n);
  const images = [].concat(args.flags.image || []);
  for (const img of images) {
    if (!fs.existsSync(img)) throw new UserError(`参考图不存在：${img}\n检查路径，或用 ls 确认文件在`, "NO_FILE");
  }
  if (images.length) precheckImages(images);
  const outDir = resolveOutDir(args, { willDownload: !args.flags["no-download"] });
  const timeoutMs = timeoutMsOf(args, 300);
  // 本地参数校验一律排在 clientFromConfig 之前：否则没登录时「--ratio 写错」会报成
  // 「未登录（退出码 3）」，脚本按 3 去重新登录，白折腾一圈——真正的问题在参数上
  if (!["economy", "stable"].includes(pattern)) throw new UserError("--mode 只能是 economy 或 stable");
  if (!RATIOS.includes(ratio)) throw new UserError(`--ratio 不支持 ${ratio}，可用：${RATIOS.join(", ")}`);
  const client = clientFromConfig(args.flags);

  if (args.flags["dry-run"]) {
    return showPlan({
      action: `调用模型 ${model.key} 生成 ${count} 张（比例 ${ratio}，${sizeName}，${pattern}）`,
      steps: count,
      quota: await readQuota(client),
      kind: "model",
      key: model.key,
      json: Boolean(args.flags.json),
    });
  }

  const before = await checkQuota(client, {
    kind: "model",
    key: model.key,
    label: `模型 ${model.key}：`,
    force: Boolean(args.flags.force),
    needed: count,
  });

  let conversations = args.flags.conv || args.flags.conversation || null;

  let files = [];
  if (images.length) {
    log(`${dim}上传 ${images.length} 张参考图…`);
    files = (await uploadFiles(client, images)).map((f) => f.resourceId);
  }

  if (!conversations) {
    const conv = await createConversation(client);
    conversations = conv.conversation_id;
  }

  const payload = buildImageMessagePayload({
    prompt,
    conversationId: conversations,
    modelId: model.id,
    family: model.family,
    files,
    ratio,
    sizeName,
    pattern,
    format,
  });

  const tasks = [];
  const createErrors = [];
  for (let i = 0; i < count; i += 1) {
    try {
      const created = await createImageMessage(client, payload);
      tasks.push(created.task_id);
      log(`${dim}已提交 ${i + 1}/${count} · task ${created.task_id}`);
    } catch (err) {
      // 已提交的任务继续跑：丢掉 task_id 等于丢掉已扣的额度
      createErrors.push(err);
      break;
    }
  }
  if (!tasks.length) throw createErrors[0];
  if (createErrors.length) {
    log(
      `${yellow}! 第 ${tasks.length + 1} 张创建失败：${createErrors[0].message}；` +
        `已提交的 ${tasks.length} 个任务继续等待${reset}`,
    );
  }

  log(`${dim}等待生成（模型 ${model.key}，比例 ${ratio}，${sizeName}，${pattern}）…`);
  const genProgress = createProgressReporter();
  let done;
  try {
    done = await waitForTasks(client, tasks, {
      timeoutMs,
      onProgress: ({ taskId, progress }) => {
        genProgress(taskId, progress);
      },
    });
  } catch (err) {
    // 查询中途放弃时，已经跑完的任务不能一起丢掉（额度已扣、图也有了）
    if (err?.done instanceof Map && err.done.size) {
      log(`${yellow}! 查询中断，已完成的 ${err.done.size}/${tasks.length} 个会继续取回${reset}`);
      done = err.done;
    } else {
      throw err;
    }
  }

  const results = [];
  for (const taskId of tasks) {
    const item = done.get(taskId);
    const imgs = imagesOf(item);
    results.push({ taskId, ok: imgs.length > 0 && !item?.failed, images: imgs, error: item?.error || "", raw: item });
  }

  const okCount = results.filter((r) => r.ok).length;
  if (!okCount) {
    const first = results.find((r) => !r.ok);
    const ids = results.map((r) => r.taskId);
    // 建单即扣额度：失败/超时时必须把 id 交出去，否则用户只能重跑（二次扣费）。
    // --quiet 下进度行被吞掉，这里再打一行到 stderr（stdout 仍只有结果）。
    const err = new ApiError(
      `全部生成失败${first?.error ? `：${first.error}` : ""}` +
        (ids.length ? `\n已提交的任务 id（额度可能已扣，稍后可用 \`pwish task <id>\` 取回）：\n  ${ids.join("\n  ")}` : ""),
      { code: "GENERATION_FAILED", payload: first?.raw, taskIds: ids },
    );
    err.taskIds = ids;
    throw err;
  }

  const downloaded = [];
  const downloadFailed = [];
  if (!args.flags["no-download"]) {
    const stamp = timestamp();
    for (const r of results) {
      for (const [i, img] of r.images.entries()) {
        const base = `${stamp}-${r.taskId.slice(0, 8)}${r.images.length > 1 ? `-${i + 1}` : ""}`;
        try {
          const got = await downloadWithRetry(img.url, outDir, base, format === "jpeg" ? ".jpg" : ".png");
          // 带上 taskId：下面 --json 要按完整 id 把文件对回任务
          downloaded.push({ ...got, taskId: r.taskId });
        } catch (err) {
          downloadFailed.push({ url: img.url, taskId: r.taskId, error: err.message });
        }
      }
    }
  }

  if (args.flags.json) {
    json({
      conversationId: conversations,
      model: model.key,
      // 建任务中途失败时，已创建的任务也要能被用户拿回去重取
      taskIds: results.map((r) => r.taskId),
      prompt,
      // 一个任务可能回多张图：按 taskId 前缀筛出的文件列表要按顺序一一对应，
      // 以前每个 img 都取 find() 的第一个 → 两张图指向同一个文件
      // 按完整 taskId 归组：以前用前 8 位前缀匹配文件名，两个任务前缀相同就会互相串
      images: results.flatMap((r) => {
        const mine = downloaded.filter((d) => d.taskId === r.taskId);
        return r.images.map((img, i) => ({ taskId: r.taskId, url: img.url, file: mine[i]?.file || null }));
      }),
      files: downloaded.map((d) => d.file),
      failed: results.filter((r) => !r.ok).map((r) => ({ taskId: r.taskId, error: r.error })),
      downloadsFailed: downloadFailed,
      quota: await quotaDelta(client, { kind: "model", key: model.key, before }),
    });
    // 分母必须是「用户要的张数」，不是「成功建出来的张数」：-n 3 只建出 2 个时
    // 用 results.length 当分母会退 0，脚本把少图当成功（文本路径早就是这个判据）
    return okCount === count && !downloadFailed.length && tasks.length === count ? 0 : 7;
  }

  // 分母必须是「用户要的张数」，不是「成功建出来的张数」：
  // -n 3 只建出 2 个时，用 results.length 当分母会打出 2/2、退出码 0，用户以为拿齐了
  say(`${green}✓ 完成 ${okCount}/${count} 张  会话: ${conversations}`);
  for (const d of downloaded) say(`  ${d.file} ${dim}(${formatBytes(d.bytes)})`);
  await quotaAfterRun(client, { kind: "model", key: model.key, label: model.key, before });
  for (const r of results.filter((x) => !x.ok)) say(`  ${yellow}! ${r.taskId} 失败: ${r.error || "无图片返回"}`);
  if (downloadFailed.length) {
    say(`${yellow}! ${downloadFailed.length} 张下载失败（额度已消耗），可用下面的 URL 手动重取：${reset}`);
    for (const f of downloadFailed) say(`  ${f.url} ${dim}(${f.error})${reset}`);
  }
  if (args.flags["no-download"]) {
    for (const r of results) for (const img of r.images) say(`  ${img.url}`);
  }
  // 建单不足也算部分成功：要 3 张只出 2 张不能报 0
  return okCount === count && !downloadFailed.length && tasks.length === count ? 0 : 7;
}

async function cmdSuite(args) {
  // 只在真正出套图时加载：纯本地命令（--version/help/models）不必付这份解析成本
  const { planSuitePrompts, generateSuite, suiteImagesOf } = await import("./suite.js");
  const images = [].concat(args.flags.image || []);
  if (!images.length) throw new UserError("套图需要至少 1 张商品图：pwish suite -i ./product.jpg --selling \"产品名 + 卖点\"");
  const selling = args.flags.selling || args._[1] || "";
  // --no-plan 跳过 AI 写提示词，卖点就成了唯一的信息来源；这时两者都空，
  // 上传和建单之后才会被服务端以「缺卖点」拒绝——额度已经扣了。本地先拦。
  if (args.flags["no-plan"] && !selling) {
    throw new UserError(
      "--no-plan 跳过了 AI 写提示词，必须自己给卖点或提示词：--selling \"产品名 + 卖点\"",
      "NO_SELLING",
      // 第三个参数是给 --json 消费者的修复建议（脚本/agent 看不到 stderr）
      '加上 --selling "产品名 + 关键卖点" 重跑；或去掉 --no-plan 让 AI 自己写',
    );
  }
  const site = (args.flags.site || "amazon").toLowerCase();
  if (!SUITE_SITES[site]) throw new UserError(`未知站点 ${site}，可用：${Object.keys(SUITE_SITES).join(", ")}`);

  const sceneList = (args.flags.scenes || "main,core,selling").split(",").map((s) => s.trim()).filter(Boolean);
  if (!sceneList.length) {
    throw new UserError(
      `--scenes 没有解析出任何场景。可用：${Object.keys(SUITE_SCENES).join(" / ")}`,
      "BAD_ENUM",
    );
  }
  const unknown = sceneList.filter((s) => !SUITE_SCENES[s]);
  if (unknown.length) {
    const available = Object.keys(SUITE_SCENES).map((k) => `${k}(${SUITE_SCENES[k]})`).join(", ");
    throw new UserError(`未知场景 ${unknown.join(", ")}。可用：${available}`);
  }

  const model = resolveModel(args.flags.model || args.flags.m || "gemini-3");
  const sizeName = enumFlag(args.flags.size || args.flags.s, {
    flag: "--size", allowed: GEN_SIZES, fallback: "2K",
  });
  const ratio = args.flags.ratio || args.flags.r || "1:1";
  const pattern = (args.flags.mode || "economy").toLowerCase();
  // 以前不校验：非法值直送服务端，等到扣完额度才失败
  if (!["economy", "stable"].includes(pattern)) throw new UserError("--mode 只能是 economy 或 stable");
  if (!RATIOS.includes(ratio)) throw new UserError(`--ratio 不支持 ${ratio}，可用：${RATIOS.join(", ")}`);
  for (const img of images) {
    if (!fs.existsSync(img)) throw new UserError(`商品图不存在：${img}\n检查路径，或用 ls 确认文件在`, "NO_FILE");
  }
  precheckImages(images);
  const outDir = resolveOutDir(args, { willDownload: !args.flags["no-download"] });
  const timeoutMs = timeoutMsOf(args, 900);
  const client = clientFromConfig(args.flags);

  if (args.flags["dry-run"]) {
    return showPlan({
      action: `套图 ${sceneList.length} 个场景（站点 ${site}）`,
      steps: sceneList.length,
      quota: await readQuota(client),
      kind: "design",
      key: "suite",
      json: Boolean(args.flags.json),
    });
  }

  const before = await checkQuota(client, {
    kind: "design",
    key: "suite",
    label: "套图：",
    force: Boolean(args.flags.force),
    needed: sceneList.length,
  });

  log(`${dim}上传 ${images.length} 张商品图…`);
  const uploaded = await uploadFiles(client, images);
  const resourceIds = uploaded.map((u) => u.resourceId);

  let sellingPoints = selling;
  let prompts = {};
  if (!args.flags["no-plan"]) {
    log(`${dim}AI 正在根据商品图写各场景提示词…`);
    const plan = await planSuitePrompts(client, {
      resourceIds,
      sellingPoints: selling || "（未提供卖点，请根据图片合理推断产品名称与核心卖点）",
      site,
      country: args.flags.country,
      lang: args.flags.lang,
      scenes: sceneList,
      size: ratio,
      timeoutMs,
    });
    prompts = plan.prompts || {};
    if (!sellingPoints && plan.raw?.selling_points) sellingPoints = plan.raw.selling_points;
    log(`${dim}已生成 ${Object.keys(prompts).length} 个场景提示词`);
  }

  log(`${dim}开始出图（${sceneList.join(", ")} · ${model.key} · ${sizeName}）…`);
  const suiteProgress = createProgressReporter();
  const out = await generateSuite(client, {
    resourceIds,
    sellingPoints,
    prompts,
    scenes: sceneList,
    site,
    country: args.flags.country,
    lang: args.flags.lang,
    model: model.key,
    sizeName,
    ratio,
    pattern,
    conversationId: args.flags.conv || args.flags.conversation,
    timeoutMs,
    onProgress: ({ progress }) => {
      suiteProgress("套图", progress);
    },
  });

  const byScene = suiteImagesOf(out.raw);
  const sceneKeys = Object.keys(byScene);
  const total = sceneKeys.reduce((n, k) => n + byScene[k].length, 0);
  if (!total) {
    throw new ApiError("套图任务完成但没有返回图片", { code: "GENERATION_FAILED", payload: out.raw });
  }
  // 服务端少回场景时不能当全成：额度按请求场景扣了，脚本拿 0 退出码会以为整套齐了。
  // 与 README「部分成功 → 7」的契约对齐。
  const missingScenes = sceneList.filter((sc) => !byScene[sc] || !byScene[sc].length);

  const downloaded = [];
  const downloadFailed = [];
  if (!args.flags["no-download"]) {
    const stamp = timestamp();
    for (const [scene, imgs] of Object.entries(byScene)) {
      for (const [i, img] of imgs.entries()) {
        const base = `${stamp}-suite-${safeName(scene)}${imgs.length > 1 ? `-${i + 1}` : ""}`;
        try {
          downloaded.push({ scene, ...(await downloadWithRetry(img.url, outDir, base, ".png")) });
        } catch (err) {
          downloadFailed.push({ scene, url: img.url, error: err.message });
        }
      }
    }
  }

  if (args.flags.json) {
    json({
      // 有图没落盘就不能说 ok：脚本按 ok 判断会拿着不完整结果继续跑
      ok: downloadFailed.length === 0 && missingScenes.length === 0,
      partial: downloadFailed.length > 0 || missingScenes.length > 0,
      missingScenes,
      taskId: out.taskId,
      conversationId: out.conversationId,
      model: model.key,
      site,
      scenes: byScene,
      files: downloaded.map((d) => ({ scene: d.scene, file: d.file })),
      downloadsFailed: downloadFailed,
      prompts,
      sellingPoints,
      quota: await quotaDelta(client, { kind: "design", key: "suite", before }),
    });
    return downloadFailed.length || missingScenes.length ? 7 : 0;
  }

  say(`${green}✓ 套图完成 ${total} 张  会话: ${out.conversationId}`);
  // 任务 id 先给出来：超时/中断时它是唯一能「取回已扣额度」的线索
  if (out.taskId) say(`  ${dim}任务 id: ${out.taskId}${reset}`);
  if (missingScenes.length) {
    say(`${yellow}! ${missingScenes.length} 个场景没有出图（额度已按请求扣除）：${missingScenes.join(", ")}${reset}`);
  }
  for (const d of downloaded) say(`  [${d.scene}] ${d.file} ${dim}(${formatBytes(d.bytes)})`);
  await quotaAfterRun(client, { kind: "design", key: "suite", label: "套图", before });
  if (downloadFailed.length) {
    say(`${yellow}! ${downloadFailed.length} 张下载失败（额度已消耗），可用下面的 URL 手动重取：${reset}`);
    for (const f of downloadFailed) say(`  [${f.scene}] ${f.url} ${dim}(${f.error})${reset}`);
    return 7;
  }
  return missingScenes.length ? 7 : 0;
}

async function cmdDetail(args) {
  // 同上：详情图模块按需加载
  const { DETAIL_SCENES, planDetailPrompts, generateDetail, detailImagesOf } = await import("./detail.js");
  const images = [].concat(args.flags.image || []);
  if (!images.length) throw new UserError('详情图需要至少 1 张商品图：pwish detail -i ./product.jpg --selling "产品名 + 卖点"');
  const selling = args.flags.selling || args._[1] || "";
  if (!selling) {
    throw new UserError(
      '详情图需要卖点（AI 要据此写每个模块的文案）：--selling "简约保温杯 500ml，24h 保温"',
      "NO_SELLING",
      '用 --selling "产品名 + 具体卖点" 重跑',
    );
  }
  const site = (args.flags.site || "amazon").toLowerCase();
  if (!SUITE_SITES[site]) throw new UserError(`未知站点 ${site}，可用：${Object.keys(SUITE_SITES).join(", ")}`);

  const requested = (args.flags.scenes || "poster,highlights,feature,detail")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  const unknown = requested.filter((x) => !DETAIL_SCENES[x]);
  if (unknown.length) {
    throw new UserError(
      `未知详情图场景 ${unknown.join(", ")}。可用：${Object.entries(DETAIL_SCENES).map(([k, v]) => `${k}(${v})`).join(", ")}`,
    );
  }

  const model = resolveModel(args.flags.model || args.flags.m || "gemini-3");
  const sizeName = enumFlag(args.flags.size || args.flags.s, {
    flag: "--size", allowed: GEN_SIZES, fallback: "2K",
  });
  const ratio = args.flags.ratio || args.flags.r || "1:1";
  const pattern = (args.flags.mode || "economy").toLowerCase();
  if (!["economy", "stable"].includes(pattern)) throw new UserError("--mode 只能是 economy 或 stable");
  if (!RATIOS.includes(ratio)) throw new UserError(`--ratio 不支持 ${ratio}，可用：${RATIOS.join(", ")}`);
  for (const img of images) {
    if (!fs.existsSync(img)) throw new UserError(`商品图不存在：${img}\n检查路径，或用 ls 确认文件在`, "NO_FILE");
  }
  precheckImages(images);
  const outDir = resolveOutDir(args, { willDownload: !args.flags["no-download"] });
  const timeoutMs = timeoutMsOf(args, 900);
  const client = clientFromConfig(args.flags);


  if (args.flags["dry-run"]) {
    return showPlan({
      action: `详情图 ${requested.length} 个场景`,
      steps: requested.length,
      quota: await readQuota(client),
      kind: "design",
      key: "detail",
      json: Boolean(args.flags.json),
    });
  }

  const before = await checkQuota(client, {
    kind: "design",
    key: "detail",
    label: "详情图：",
    force: Boolean(args.flags.force),
    needed: requested.length,
  });

  log(`${dim}上传 ${images.length} 张商品图…`);
  const uploaded = await uploadFiles(client, images);
  const resourceIds = uploaded.map((u) => u.resourceId);

  log(`${dim}AI 正在按场景写详情图文案与提示词…`);
  const plan = await planDetailPrompts(client, {
    resourceIds,
    sellingPoints: selling,
    scenes: requested,
    site,
    country: args.flags.country,
    lang: args.flags.lang,
    size: ratio,
    timeoutMs,
  });
  const prompts = plan.prompts || {};
  const plannedScenes = requested.filter((x) => prompts[x]);
  if (!plannedScenes.length) {
    throw new ApiError("AI 未返回任何场景提示词，无法出图", { code: "NO_PROMPT", payload: plan.raw });
  }
  log(`${dim}已生成 ${plannedScenes.length} 个场景的提示词`);

  log(`${dim}开始出图（${plannedScenes.join(", ")} · ${model.key} · ${sizeName}）…`);
  const detailProgress = createProgressReporter();
  const out = await generateDetail(client, {
    resourceIds,
    sellingPoints: selling,
    prompts,
    scenes: plannedScenes,
    site,
    country: args.flags.country,
    lang: args.flags.lang,
    model: model.key,
    sizeName,
    ratio,
    pattern,
    conversationId: args.flags.conv || args.flags.conversation,
    timeoutMs,
    onProgress: ({ progress }) => {
      detailProgress("详情图", progress);
    },
  });

  const byScene = detailImagesOf(out.raw);
  const total = Object.values(byScene).reduce((n, list) => n + list.length, 0);
  if (!total) throw new ApiError("详情图任务完成但没有返回图片", { code: "GENERATION_FAILED", payload: out.raw });
  // 同套图：缺模块要如实报，不能 0 退出码让脚本以为长图齐了
  const missingScenes = plannedScenes.filter((sc) => !byScene[sc] || !byScene[sc].length);

  const downloaded = [];
  const downloadFailed = [];
  if (!args.flags["no-download"]) {
    const stamp = timestamp();
    for (const [scene, imgs] of Object.entries(byScene)) {
      for (const [i, img] of imgs.entries()) {
        const base = `${stamp}-detail-${safeName(scene)}${imgs.length > 1 ? `-${i + 1}` : ""}`;
        try {
          downloaded.push({ scene, ...(await downloadWithRetry(img.url, outDir, base, ".png")) });
        } catch (err) {
          downloadFailed.push({ scene, url: img.url, error: err.message });
        }
      }
    }
  }

  if (args.flags.json) {
    json({
      // 详情图同理：有模块没落盘时 ok 必须是 false
      ok: downloadFailed.length === 0 && missingScenes.length === 0,
      partial: downloadFailed.length > 0 || missingScenes.length > 0,
      missingScenes,
      taskId: out.taskId,
      conversationId: out.conversationId,
      model: model.key,
      site,
      scenes: byScene,
      files: downloaded.map((d) => ({ scene: d.scene, file: d.file })),
      downloadsFailed: downloadFailed,
      prompts,
      sellingPoints: selling,
      quota: await quotaDelta(client, { kind: "design", key: "detail", before }),
    });
    return downloadFailed.length || missingScenes.length ? 7 : 0;
  }

  say(`${green}✓ 详情图完成 ${total} 张  会话: ${out.conversationId}`);
  if (out.taskId) say(`  ${dim}任务 id: ${out.taskId}${reset}`);
  if (missingScenes.length) {
    say(`${yellow}! ${missingScenes.length} 个模块没有出图（额度已按请求扣除）：${missingScenes.join(", ")}${reset}`);
  }
  for (const d of downloaded) say(`  [${d.scene}] ${d.file} ${dim}(${formatBytes(d.bytes)})`);
  await quotaAfterRun(client, { kind: "design", key: "detail", label: "详情图", before });
  if (downloadFailed.length) {
    say(`${yellow}! ${downloadFailed.length} 张下载失败（额度已消耗），可用下面的 URL 手动重取：${reset}`);
    for (const f of downloadFailed) say(`  [${f.scene}] ${f.url} ${dim}(${f.error})${reset}`);
    return 7;
  }
  return missingScenes.length ? 7 : 0;
}

/**
 * 站点上有两种 id 形态：任务/会话是 36 位 UUID，格式转换是纯数字（如 `785218`）。
 * 传了截断 id（比如只复制了前 8 位）时，逐个接口试探要 2s 多、还会回「已过期」，
 * 完全误导——这里先做一次格式检查，把「复制少了」和「真过期」分开。
 */
const ID_SHAPE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+)$/i;

export function looksLikeTaskId(id) {
  return ID_SHAPE.test(String(id || "").trim());
}

async function cmdTask(args) {
  const ids = args._.slice(1);
  if (!ids.length) throw new UserError("用法：pwish task <task_id> [...]");
  const empty = ids.filter((id) => !String(id || "").trim());
  if (empty.length) throw new UserError("缺少任务 id。用法：pwish task <task_id>", "BAD_ID");
  const badShape = ids.filter((id) => !looksLikeTaskId(id));
  if (badShape.length) {
    throw new UserError(
      `id 格式不像任务 id：${badShape.join(", ")}\n任务/会话 id 是 36 位 UUID，格式转换是纯数字；` +
        "常见原因是复制时少了字符或把8位短码当成了完整 id",
      "BAD_ID",
    );
  }
  const client = clientFromConfig(args.flags);
  const out = [];
  for (const id of ids) {
    const resolved = await resolveTask(client, id);
    if (!resolved) {
      out.push({ taskId: id, found: false });
      continue;
    }
    const item = resolved.item;
    out.push({
      taskId: id,
      kind: resolved.kind,
      found: true,
      state: item.state ?? item.status,
      progress: item.progress,
      model: item.model_type,
      error: item.error || "",
      images: taskImageUrls(resolved),
      conversationId: item.conversation_id,
    });
  }
  const missing = out.filter((r) => !r.found).length; // 查不到的 id 要计入退出码，不能当成功
  if (args.flags.json) {
    json(out);
    return missing ? 1 : 0;
  }
  for (const r of out) {
    if (!r.found) {
      // 站点只保留 1 小时，过期是最常见的「查不到」原因
      say(`${yellow}${r.taskId} 未找到${dim}（任务可能已过期：站点只保留 1 小时）${reset}`);
      continue;
    }
    if (r.kind === "conversation") {
      say(`${r.taskId}  会话 · ${r.images.length} 张图`);
    } else {
      say(`${r.taskId}  state=${r.state} progress=${r.progress}%  ${r.error || ""}`);
    }
    for (const u of r.images) say(`  ${u}`);
  }
  return missing ? 1 : 0;
}

async function cmdHistory(args) {
  // --limit 写错要报用法错（2），不能等到建 client 之后才报成「未登录（3）」
  const perPage = numberFlag(args.flags.limit, { flag: "--limit", min: 1, max: 100, integer: true, fallback: 20 });
  const client = clientFromConfig(args.flags);
  let items = [];
  let truncated = false;
  let serverTotal = null; // 服务端给的总数，没有就是 null（不编造）
  let pageError = null; // 翻页中途失败：已取到的数据要保住，不能整批丢弃
  const seenIds = new Set(); // 翻页去重：防服务端忽略 page 参数时同一批被反复追加
  if (args.flags.all) {
    // --all：翻页拉全量（最多 20 页，避免无限循环）
    for (let page = 1; page <= 20; page += 1) {
      let data;
      try {
        data = await listConversations(client, { page, perPage });
      } catch (err) {
        // 登录失效/网络不通不是「翻页失败」，原样抛出（否则用户会以为只是历史上限）
        // 登录失效要看 HTTP 状态：网关回 401 时 code 可能是 BAD_RESPONSE 之类
        if (err?.code === "UNAUTHORIZED" || err?.code === "NO_TOKEN" || err?.status === 401 || err?.status === 403) {
          throw err;
        }
        pageError = { page, code: err?.code || "ERROR", message: String(err?.message || err) };
        truncated = true;
        break;
      }
      const batch = data?.items || [];
      // 服务端忽略 page 参数时会一直回同一批：按 id 去重，且「这一页没有新条目」
      // 直接当结束，否则 20 页上限会把同一批数据重复 20 次
      const fresh = batch.filter((it) => {
        const key = it.conversation_id || it.task_id || it.id;
        if (!key) return true;
        if (seenIds.has(key)) return false;
        seenIds.add(key);
        return true;
      });
      if (batch.length && !fresh.length) {
        if (serverTotal !== null && items.length < serverTotal) truncated = true;
        break;
      }
      items = items.concat(fresh);
      if (typeof data?.total === "number") serverTotal = data.total;
      // 服务端可能把 per_page 压到比请求值小（常见保护），此时只看 batch.length < perPage
      // 会在第一页就误判「没有更多」。优先用 total 判定，再退回「不满一页」。
      if (serverTotal !== null) {
        if (items.length >= serverTotal) break;
      }
      // 不再用「不满一页就收工」判定结束：服务端限流时会把 per_page 压到比请求值小，
      // 那一页看着不满，其实后面还有——一次静默丢几十条还报成功。
      // 改为只有拿到空页才算真正结束（多花一个请求，换数据完整）。
      if (!batch.length) {
        // 服务端说还有 total 条、却回空页（分页参数失效/越界）：这不能当「拉完了」，
        // 否则一次丢几十条还报成功。标记截断，让调用方知道数据不完整。
        if (serverTotal !== null && items.length < serverTotal) truncated = true;
        break;
      }
      if (page === 20 && (serverTotal === null || items.length < serverTotal)) truncated = true;
    }
  } else {
    const page = numberFlag(args.flags.page, { flag: "--page", min: 1, integer: true, fallback: 1 });
    const data = await listConversations(client, { page, perPage });
    items = data?.items || [];
    if (typeof data?.total === "number") serverTotal = data.total;
  }
  // 第 N 页失败但有部分结果 = 部分成功（7）；一条都没取到才按失败（1）报
  const exitCode = pageError ? (items.length ? 7 : 1) : 0;
  if (args.flags.json) {
    // total 是「站点会话总数」，不是本次返回条数；拿不到就 null，别用 items.length 冒充
    json({ items, truncated, total: serverTotal, returned: items.length, ...(pageError ? { error: pageError } : {}) });
    return exitCode;
  }
  if (!items.length && pageError) {
    throw new ApiError(`拉取历史会话失败（第 ${pageError.page} 页）：${pageError.message}`, {
      code: pageError.code,
    });
  }
  if (!items.length) {
    // 服务端报了总数却一条没给：说清楚是「取不到」而不是「你没有历史」
    if (serverTotal) {
      say(`${yellow}! 站点记录 ${serverTotal} 个会话，但本次一页都没取到（分页参数可能被拒）${reset}`);
      return 7;
    }
    return say("暂无历史会话"), 0;
  }
  for (const it of items) {
    const when = formatWhen(it.created_at);
    say(`${it.conversation_id}  ${dim}${when}  ${it.title || "(无标题)"}`);
  }
  // 默认只取一页：不提示的话用户会以为这就是全部
  if (!args.flags.all && serverTotal !== null && items.length < serverTotal) {
    say(`${dim}共 ${serverTotal} 个，还有 ${serverTotal - items.length} 个未显示；用 --all 或 --page 2 继续${reset}`);
  }
  if (pageError) {
    say(`${yellow}! 第 ${pageError.page} 页拉取失败（${pageError.message}），上面的 ${items.length} 条已保留${reset}`);
    say(`${dim}  稍后可用 --page ${pageError.page} 从该页继续${reset}`);
  } else if (truncated) {
    say(`${yellow}! 已到翻页上限（20 页 × ${perPage} 条），更早的会话没有列出${reset}`);
    say(`${dim}  可用 --page N 继续往前翻，或减小 --limit 换取更多页${reset}`);
  }
  return exitCode;
}

async function cmdShow(args) {
  const convId = args._[1] || args.flags.conv;
  if (!convId) throw new UserError("用法：pwish show <conversation_id>");
  // id 会被拼进 URL path。不校验形状时 `../../vips/all-free-counts` 会被 URL 规范化，
  // 打到同一 host 下的另一个接口（带 Bearer）。不用换主机就够糟了，先按已知形状卡住。
  if (!looksLikeTaskId(convId)) throw new UserError(`id 格式不像任务 / 会话 id：${convId}`, "BAD_ID");
  const client = clientFromConfig(args.flags);
  const data = await getConversation(client, convId);
  const items = (data?.items || []).map((item) => ({
    taskId: item.task_id || item.message_id,
    prompt: item.prompt,
    model: item.model_type,
    state: item.state ?? item.status,
    images: imagesOf(item).map((i) => i.url),
  }));
  if (args.flags.json) {
    json({ conversationId: convId, title: data?.title, items });
    return 0;
  }
  say(`${cyan}${data?.title || "(无标题)"}  ${convId}`);
  // 空会话以前只打一行标题，让人以为命令没跑完
  if (!items.length) {
    say(`${dim}该会话没有条目（纯对话、生成失败，或图片已被站点清理）${reset}`);
    return 0;
  }
  for (const it of items) {
    say(`- ${it.taskId}  model=${it.model} state=${it.state}`);
    say(`  ${dim}${(it.prompt || "").slice(0, 100).replace(/\n/g, " ")}`);
    for (const u of it.images) say(`  ${u}`);
  }
  return 0;
}

async function cmdDownload(args) {
  const id = args._[1];
  if (!id) throw new UserError("用法：pwish download <task_id|conversation_id> [-o dir]");
  // 同上：id 直接进 URL path，形状必须先卡住
  if (!looksLikeTaskId(id)) throw new UserError(`id 格式不像任务 / 会话 id：${id}`, "BAD_ID");
  const client = clientFromConfig(args.flags);
  const outDir = resolveOutDir(args, { willDownload: !args.flags["no-download"] });
  const resolved = await resolveTask(client, id);
  const urls = taskImageUrls(resolved);
  if (!urls.length) {
    // 分两种情况说：会话确实存在但没有图 ≠ 任务过期消失。
    // 以前一律说「用 pwish history 找会话」——而用户可能正是从 history 抄来的 id，
    // 照着提示再查一遍还是空，白折腾。
    if (resolved) {
      throw new UserError(
        `会话/任务 ${id} 存在，但它没有可下载的图片\n` +
          `（可能是纯对话、生成失败，或图片已被站点清理）\n` +
          `想看它有哪些请求：pwish show ${id}`,
        "NO_IMAGES",
      );
    }
    // 任务详情只保留 1 小时，是最常见的「刚跑完却找不到」
    throw new UserError(
      `没有找到任务或会话 ${id}\n` +
        `任务详情站点只保留 1 小时（会话记录更久）；过期后请用 pwish history 找会话重新取图`,
      "NOT_FOUND",
    );
  }

  // --no-download 在这个命令上以前被完全忽略（只用于 outDir 校验），照样落盘
  if (args.flags["no-download"]) {
    if (args.flags.json) {
      json({ files: [], urls });
      return 0;
    }
    for (const u of urls) say(u);
    return 0;
  }

  const stamp = timestamp();
  const files = [];
  const failed = [];
  for (const [i, url] of urls.entries()) {
    try {
      const saved = await downloadWithRetry(url, outDir, `${stamp}-${i + 1}`, ".png");
      files.push(saved.file);
      // --json 时路径已经在 files 字段里，再打印会污染 stdout
      if (!args.flags.json) say(saved.file);
    } catch (err) {
      failed.push({ url, error: err.message });
    }
  }
  if (args.flags.json) {
    json({ files, downloadsFailed: failed });
    return failed.length ? 7 : 0;
  }
  if (failed.length) {
    say(`${yellow}! ${failed.length} 张下载失败，可用下面的 URL 手动重取：${reset}`);
    for (const f of failed) say(`  ${f.url} ${dim}(${f.error})${reset}`);
    return 7;
  }
  return 0;
}

/** 预留功能的统一出口：打印卡点与替代方案，退出码 4（未实现，不是参数错误）。 */
function cmdPlanned(key, args, { command } = {}) {
  const item = PLANNED[key];
  if (args.flags.json) {
    json({
      planned: true,
      feature: key,
      label: item?.label,
      usage: item?.usage,
      blocker: item?.blocker,
      need: item?.need,
      alternative: item?.alternative,
      endpoint: item?.endpoint ?? null,
      ...(command ? { command } : {}),
    });
  } else {
    say(`${cyan}◆ ${item?.label || key}${reset}`);
    // 说清是哪个子命令命中的：batch detail 会走到同一条官方批量管线，
    // 不点明的话用户拿到的是套图的替代方案，容易被带偏
    if (command) say(`${dim}（命令：pwish batch ${command}；与 batch suite 共用同一条官方批量管线）${reset}`);
    say(plannedNotice(key));
  }
  return 4;
}

async function cmdQueue(args) {
  const client = clientFromConfig(args.flags);
  const data = await queueStatus(client);
  if (args.flags.json) {
    json(data);
    return 0;
  }
  const runningList = data?.running_list || [];
  const queuedList = data?.queued_list || [];
  // 原始值是 running/idle 这类状态机词，和「运行中: 0」并列会让人以为自相矛盾
  const running = Number(data?.running_count ?? 0);
  const queued = Number(data?.queued_count ?? 0);
  const rawStatus = String(data?.task_queue_status || "unknown");
  const label = { running: running + queued > 0 ? "繁忙" : "空闲", idle: "空闲", unknown: "未知" }[rawStatus] || rawStatus;
  say(`队列状态: ${label}  运行中: ${running}  排队: ${queued}`);
  const describe = (job) => {
    const id = job.message_id || job.task_id || job.id || "?";
    const flags = [job.queue_status, job.dispatch_status].filter(Boolean).join("/");
    return `  ${id}${flags ? `  ${flags}` : ""}  ${(job.prompt || "").slice(0, 40)}`;
  };
  if (runningList.length) {
    say("运行中：");
    for (const job of runningList) say(describe(job));
  }
  // 排队列表是用户跑 queue 的主要原因——只给个数字等于没说
  if (queuedList.length) {
    say("排队中（按顺序）：");
    for (const [i, job] of queuedList.entries()) say(`  ${i + 1}.${describe(job).trimStart()}`);
  }
  // running/queued 是数字，取 .length 永远是 undefined → 这句以前恒为真，
  // 明明排着队也会说「当前没有运行中或排队的任务」
  if (!running && !queued) say(`${dim}（当前没有运行中或排队的任务）${reset}`);
  return 0;
}

function cmdLogout(args = {}) {
  const had = Boolean(loadConfig().token);
  saveConfig({ token: "" });
  // --json 下 stdout 只能有 JSON，否则脚本解析会炸
  if (args.flags?.json) {
    json({ ok: true, loggedOut: true, hadToken: had });
    return 0;
  }
  say(had ? "已清除本地登录态" : "本来就没有登录态，已确认清除");
  return 0;
}


/**
 * 命令目录：`pwish help --json` 的数据源。
 *
 * 为什么不解析 help 的大段模板：那份模板是给人看的，格式随时会调，
 * 解析它等于把展示层当接口。这里单独维护结构化目录，再用测试钉住
 * 「switch 里的每个命令都必须在这里出现」——加命令忘了写说明会直接红。
 */

// 帮助体系（命令目录 / 按命令帮助 / help --json 载荷）已拆到 help.js：
// 它只依赖 registry.js 与 errors.js，和调度逻辑无关，单独成模块便于维护
export {
  help,
  helpPayload,
  commandHelp,
  commandHelpText,
  toolUsage,
  toolFlags,
  closestName,
  COMMAND_ALIASES,
  COMMAND_CATALOG,
} from "./help.js";
import {
  help,
  helpPayload,
  commandHelp,
  commandHelpText,
  closestName,
  COMMAND_ALIASES,
  COMMAND_CATALOG,
  toolFlagKeys,
} from "./help.js";

// 注意：这条路要能查到 toolFlagKeys，所以必须写在 import 之后（本文件的 import 在尾部；
// check.js 的「未使用 import」只看 import 之后的用法）
/**
 * 「选项用错命令」的校验。
 *
 * `--mask` 只对 `erase` 有意义。以前把它传给 `cutout` 会被静默忽略：用户以为加了蒙版，
 * 拿到的是没加蒙版的图，额度已经扣了。拼错的选项本来就会报错（UNKNOWN_FLAG），
 * 这类「选项是对的、只是不属于这个工具」同样不该沉默。
 *
 * 只查「在别处确实存在」的选项——真拼错的交给解析层，这里不重复拦。
 */
const KNOWN_COMMAND_FLAGS = [
  "lang", "site", "scenes", "selling", "model", "mode", "n",
  "concurrency", "timeout", "skip-existing", "prompt-file", "page", "all", "limit", "id", "message",
];
export function assertToolFlags(name, args) {
  if (!TOOLS[name]) return;
  const allowed = new Set(toolFlagKeys(name));
  const elsewhere = new Set([...KNOWN_COMMAND_FLAGS, ...Object.keys(TOOLS).flatMap((t) => toolFlagKeys(t))]);
  const wrong = Object.keys(args.flags || {}).filter((k) => elsewhere.has(k) && !allowed.has(k));
  if (!wrong.length) return;
  const shown = wrong.map((k) => `--${k}`).join("、");
  throw new UserError(
    `${TOOLS[name].label}不支持 ${shown}（这些选项属于别的命令）\n` +
      `该工具可用：${[...allowed].filter((k) => k !== "o").map((k) => `--${k}`).join("、")}\n` +
      `用 pwish ${name} --help 看完整用法`,
    "UNSUPPORTED_FLAG",
  );
}


const require = createRequire(import.meta.url);

/**
 * 参数解析失败时的 `--json` 兜底判定。
 *
 * 解析成功后一律以解析结果为准；但 `--json --bogus` 这种在 parseArgs 里就抛的输入
 * 走不到那一步，于是 stdout 一个字节都没有——而文档承诺「出错也输出 JSON」。
 * 这里只做**最保守**的识别：`--` 之后的不算，`--json=false/0` 不算。
 */
export function wantsJsonFromArgv(argv = []) {
  const cut = argv.indexOf("--");
  const head = cut >= 0 ? argv.slice(0, cut) : argv;
  return head.some((a) => {
    if (a === "--json") return true;
    if (!a.startsWith("--json=")) return false;
    const v = a.slice("--json=".length).toLowerCase();
    return !["", "0", "false", "no"].includes(v);
  });
}

export async function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    // 解析都没过，只能退回裸扫 argv，否则 --json 时 stdout 是空的
    setJsonMode(wantsJsonFromArgv(argv));
    throw err;
  }
  setQuiet(args.flags.quiet || Boolean(process.env.PWISH_QUIET));
  // 同一个选项给了多次只有最后一次生效：这是既定语义，但静默覆盖容易让人以为都传进去了
  if (args.repeated?.length && !args.flags.quiet) {
    const names = args.repeated.map((k) => `--${k}`).join("、");
    log(`${yellow}! 选项 ${names} 给了多次，只有最后一次生效${reset}`);
  }
  // 让 bin 在出错时知道要不要输出 JSON：用解析结果，不再裸扫 argv
  setJsonMode(args.flags.json);
  const cmd = args._[0] || "help";
  if (args.flags.version || args.flags.v || cmd === "--version" || cmd === "-v") {
    // --json 时给对象，别让脚本为了拿版本号去切字符串
    if (args.flags.json) {
      json({ name: "pwish", version: require("../package.json").version });
      return 0;
    }
    say(`pwish ${require("../package.json").version}`);
    return 0;
  }
  if (args.flags.help || args.flags.h || cmd === "help" || cmd === "--help" || cmd === "-h") {
    // `pwish help gen` / `pwish gen --help` 都给该命令的用法，而不是整份 68 行总帮助
    const target = cmd === "help" ? args._[1] : cmd;
    const detail = target && target !== "--help" && target !== "-h" ? commandHelp(COMMAND_ALIASES[target] || target) : null;
    if (detail) {
      if (args.flags.json) {
        json(detail);
        return 0;
      }
      return commandHelpText(detail);
    }
    if (target && !detail && cmd !== "help") {
      // `pwish <未知命令> --help` 仍然给总帮助，但先说明没这个命令
      log(`${yellow}! 没有命令 ${target}${reset}`);
    }
    if (args.flags.json) {
      json(helpPayload());
      return 0;
    }
    return help();
  }

  switch (cmd) {
    case "login":
      return cmdLogin(args);
    case "logout":
      return cmdLogout(args);
    case "whoami":
    case "me":
      return cmdWhoami(args);
    case "quota":
    case "credits":
      return cmdQuota(args);
    case "models":
      return cmdModels(args);
    case "skill":
      return cmdSkill(args);
    case "cutout":
    case "upscale":
    case "bg":
    case "dewatermark":
    case "erase":
    case "restore":
    case "whitebg":
    case "expand":
    case "translate":
    case "colorize":
    case "wrinkle":
    case "mannequin":
    case "flatlay":
    case "convert":
      return cmdTool(cmd, args);
    case "batch":
      return cmdBatch(args);
    case "gen":
    case "draw":
    case "create":
      return cmdGen(args);
    case "suite":
    case "taotu":
      return cmdSuite(args);
    case "detail":
    case "xiangqing":
      return cmdDetail(args);
    case "task":
      return cmdTask(args);
    case "history":
    case "ls":
      return cmdHistory(args);
    case "show":
      return cmdShow(args);
    case "download":
    case "dl":
      return cmdDownload(args);
    case "queue":
      return cmdQueue(args);
    case "video":
    case "shadow":
    case "collage":
      return cmdPlanned(cmd, args);
    default: {
      const known = [...Object.keys(COMMAND_CATALOG), ...Object.keys(TOOLS), ...Object.keys(COMMAND_ALIASES), "help"];
      const near = closestName(cmd, known);
      const msg = `未知命令：${cmd}${near ? `（是不是想用 ${near}？）` : ""}`;
      if (args.flags.json) {
        json({ error: { code: "UNKNOWN_COMMAND", message: msg, hint: "pwish help" } });
        return 2;
      }
      log(`${msg}（用 pwish help 查看支持的命令）`);
      // help 是给人看的，走 stderr，避免污染可管道化的 stdout
      help({ stream: "stderr" });
      return 2;
    }
  }
}
