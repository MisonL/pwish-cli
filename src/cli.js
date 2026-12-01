import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs, readStdin } from "./args.js";
import {
  removeBackground,
  upscale,
  changeBackground,
  removeWatermark,
  removeObject,
  restorePhoto,
  restoreProduct,
  expandImage,
  translateImage,
  colorize,
  removeWrinkle,
  garmentModel,
  convertFormat,
  resultUrls,
  TARGET_ASPECT,
  TRANSLATE_LANGS,
} from "./tools.js";
import { log, say, json, cyan, green, yellow, dim, reset, setQuiet, setJsonMode, progress, clearProgress } from "./output.js";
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
} from "./tasks.js";
import { planSuitePrompts, generateSuite, suiteImagesOf } from "./suite.js";
import { DETAIL_SCENES, planDetailPrompts, generateDetail, detailImagesOf } from "./detail.js";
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
  try {
    const port = numberFlag(args.flags.port, { flag: "--port", min: 0, max: 65535, integer: true, fallback: 0 });
    auth = await startAuthServer({ timeoutMs, port });
  } catch (err) {
    throw new UserError(`无法启动本机授权服务：${err.message}`, "AUTH_SERVER_FAILED");
  }
  log(`${cyan}已启动本机授权服务${reset} http://127.0.0.1:${auth.port}`);
  const waitText = timeoutMs >= 60_000 ? `${Math.round(timeoutMs / 60000)} 分钟` : `${Math.round(timeoutMs / 1000)} 秒`;
  log(`${dim}一次性授权码（OAuth 形态）· 仅监听 127.0.0.1 · 等待上限 ${waitText}${reset}`);
  log("");

  const opened = args.flags["no-open"] ? false : await openBrowser(auth.authorizeUrl);
  if (opened) {
    log("已在浏览器打开登录页，请用佐糖账号登录（微信扫码 或 手机号/邮箱 + 密码）。");
  } else {
    log("无法自动打开浏览器，请手动访问：");
    log(`  ${auth.authorizeUrl}`);
  }

  try {
    const { token } = await auth.waitForToken();
    return await persistToken(token, { json: args.flags.json });
  } catch (err) {
    await auth.close();
    // 超时是「等待失败」不是「用错参数」：按文档给 1，其余保持 2
    const timedOut = err?.code === "OAUTH_TIMEOUT" || /超时/.test(String(err?.message || ""));
    if (timedOut) {
      const e = new Error(`登录超时，未完成授权。重新执行 pwish login 即可`);
      e.code = "OAUTH_TIMEOUT";
      throw e;
    }
    throw new UserError(`登录未完成：${err.message}`, "OAUTH_FAILED");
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
  if (flags.base) cfg.apiBase = flags.base;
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
async function assertLoginUsable(client) {
  await verifyToken(client);
}

async function cmdWhoami(args) {
  const client = clientFromConfig(args.flags);
  await assertLoginUsable(client);
  const quota = summarizeQuota(await freeCounts(client));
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
  if (args.flags.json) return json(out), 0;
  say(`用户 ID: ${out.userId ?? "未知"}`);
  say(`身份: ${describeMembership(quota)}`);
  say(`接口: ${out.apiBase}`);
  say(`配置: ${out.configPath}`);
  return 0;
}

/** 计数字段不参与放行的工具（实测 0 次仍能出图），展示时加注说明。 */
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
  await assertLoginUsable(client);
  const quota = summarizeQuota(await freeCounts(client));

  if (args.flags.json) {
    return (
      json({
        userId: userIdOfToken(client.token),
        membership: quota.membership,
        credits: quota.credits,
        models: quota.models,
        designer: quota.designer,
        tools: Object.fromEntries(Object.entries(quota.tools).map(([k, v]) => [k, v.remain ?? null])),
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
  if (args.flags.json) return json(MODELS), 0;
  say(`${cyan}可用模型（-m / --model 取值）`);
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
    : path.basename(path.resolve(root)) === "pwish"
      ? path.resolve(root)
      : path.join(path.resolve(root), "pwish");
  const target = path.join(targetDir, "SKILL.md");

  if (!fs.existsSync(builtin)) throw new UserError("当前安装中未包含 skill 文件", "NO_SKILL");

  if (args.flags.print) {
    say(fs.readFileSync(builtin, "utf8"));
    return 0;
  }
  if (args.flags.showpath) {
    say(builtin);
    return 0;
  }
  if (args.flags.install) {
    fs.mkdirSync(targetDir, { recursive: true });
    // 目标已存在且内容不同：先备份再覆盖，别把用户自己改过的 skill 静默冲掉
    if (fs.existsSync(target)) {
      const same = fs.readFileSync(target, "utf8") === fs.readFileSync(builtin, "utf8");
      if (!same) {
        if (!args.flags.force) {
          throw new UserError(
            `${target} 已存在且与内置版本不同。\n` +
              `确认要覆盖请加 --force（原文件会备份为 SKILL.md.bak）`,
            "SKILL_EXISTS",
          );
        }
        fs.copyFileSync(target, `${target}.bak`);
        log(`${yellow}! 已备份原文件 → ${target}.bak${reset}`);
      }
    }
    fs.copyFileSync(builtin, target);
    log(`${green}✓${reset} skill 已安装 → ${target}`);
    log(`现在告诉 agent「用 pwish skill 生成一张电商图」即可。`);
    return 0;
  }

  say(`${cyan}agent skill 安装${reset}`);
  say(`  pwish skill --install           安装到 ${target}`);
  say(`  pwish skill --install --dir ROOT 安装到 ROOT/pwish（ROOT 为技能根目录）`);
  say(`  pwish skill --showpath           打印内置 skill 路径`);
  say(`  pwish skill --print             直接输出 SKILL.md 内容`);
  return 0;
}

export const TOOLS = {
  cutout: { label: "抠图去背景", run: removeBackground, ext: ".png" },
  upscale: { label: "变清晰", run: upscale, ext: ".jpg" },
  bg: { label: "AI 换背景", run: changeBackground, ext: ".jpg" },
  dewatermark: { label: "去水印", run: removeWatermark, ext: ".png" },
  erase: { label: "去杂物", run: removeObject, ext: ".png" },
  restore: { label: "高清修复", run: restorePhoto, ext: ".jpg" },
  whitebg: { label: "商品还原/白底", run: restoreProduct, ext: ".png" },
  expand: { label: "图像扩展", run: expandImage, ext: ".png" },
  translate: { label: "图片翻译", run: translateImage, ext: ".jpg" },
  colorize: { label: "黑白上色", run: colorize, ext: ".png" },
  wrinkle: { label: "去褶皱", run: removeWrinkle, ext: ".jpg" },
  mannequin: { label: "幽灵模特", run: (client, opts) => garmentModel(client, { ...opts, mode: "mannequin" }), ext: ".png" },
  flatlay: { label: "平铺图", run: (client, opts) => garmentModel(client, { ...opts, mode: "flatlay" }), ext: ".png" },
  convert: { label: "格式转换", run: convertFormat, ext: "" },
};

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
export function precheckImages(files) {
  const fatal = [];
  const warnings = [];
  for (const file of files) {
    const name = path.basename(file);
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
    for (const [flag, key] of [["from", "source"], ["to", "target"]]) {
      const value = args.flags[flag];
      if (value === undefined || value === "") continue;
      const upper = String(value).trim().toUpperCase();
      // 表里 auto 是小写，比较必须忽略大小写
      if (!TRANSLATE_LANGS.some((lang) => lang.toUpperCase() === upper)) {
        throw new UserError(`不支持的${flag === "from" ? "源" : "目标"}语言：${value}（可用：${TRANSLATE_LANGS.join(" / ")}）`, "BAD_LANG");
      }
      if (upper === "AUTO" && flag === "from") {
        throw new UserError("服务端不支持自动识别源语言，请按图片实际语种传 --from（如 CHS / ENG）", "BAD_LANG");
      }
      opts[key] = upper;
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
    if (!fs.existsSync(mask)) throw new UserError(`蒙版文件不存在：${mask}`, "NO_FILE");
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
async function downloadWithRetry(url, outDir, base, ext, { retries = 2 } = {}) {
  let last;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await downloadImage(url, outDir, base, ext);
    } catch (err) {
      last = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  throw last;
}


/**
 * 输出目录必须在**动手之前**验好：任务一旦建单，额度就扣了。
 * 之前 `-o` 指向不可写目录或普通文件时，要等图生成完下载失败才发现——
 * 用户花了额度，只拿到一句 EACCES。
 */
export function ensureOutDir(dir) {
  const abs = path.resolve(dir);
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
  const dir = args.flags.out || args.flags.o || loadConfig().outDir;
  return willDownload ? ensureOutDir(dir) : dir;
}

async function runToolOnce(client, name, image, args, { quiet = false } = {}) {
  const tool = TOOLS[name];
  const outDir = resolveOutDir(args, { willDownload: !args.flags["no-download"] });
  const opts = toolOptions(name, args, image);

  if (!quiet) log(`${dim}${tool.label}：${path.basename(image)}`);
  // 单图工具以前等待期间**一句话都不打**：几十秒到几分钟的黑屏，
  // 人和 agent 都只能猜是不是卡住了。这里补上和 gen 一致的进度输出。
  // 传 onProgress 而不是闭包进 tools：输出层不该被塞进纯客户端逻辑。
  if (!quiet) {
    opts.onProgress = ({ progress }) => {
      if (progress > 0) log(`${dim}  ${Math.round(progress)}%${reset}`);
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
      const base = `${safeName(path.basename(image, path.extname(image)))}-${name}${urls.length > 1 ? `-${i + 1}` : ""}-${stamp}`;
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
    if (!fs.existsSync(f)) throw new UserError(`文件不存在：${f}`, "NO_FILE");
  }
  // 单图同样体检：0 字节直接拦，魔数不认识只提醒
  precheckImages(imageList.length ? imageList : [image]);

  const opts = toolOptions(name, args, image);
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
    return showPlan({
      action: `${tool.label} ${path.basename(image)}`,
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

const IMAGE_EXT = /\.(jpe?g|png|webp|bmp|gif|heic|avif)$/i;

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
      // 用 inode 做键而不是路径：大小写不敏感的文件系统（macOS APFS / Windows NTFS）
      // 上 `Foo.jpg` 与 `foo.JPG` 是同一个文件，硬链接也是同一个 inode。
      // 以前用 realpath 当键，这两种情况都会被当成两张图 → 上传两次、扣两次额度。
      const st = fs.statSync(abs);
      key = `${st.dev}:${st.ino}`;
    } catch {
      try {
        key = fs.realpathSync(abs);
      } catch {
        /* 已存在性检查在前面，realpath 失败就退回 resolve 结果 */
      }
    }
    if (seen.has(key)) return;
    seen.add(key);
    files.push(abs);
  };
  for (const part of parts) {
    if (!fs.existsSync(part)) throw new UserError(`路径不存在：${part}`, "NO_FILE");
    const stat = fs.statSync(part);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(part).sort()) {
        const abs = path.join(part, name);
        // 断链符号链接 / OneDrive 占位文件 stat 会抛 ENOENT：跳过它，不要让整批失败
        let isFile = false;
        try {
          isFile = fs.statSync(abs).isFile();
        } catch {
          isFile = false;
        }
        if (isFile && IMAGE_EXT.test(name)) push(abs);
      }
    } else {
      push(part);
    }
  }
  return files;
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
    throw new UserError(
      `用法：pwish batch <工具> <目录|文件...>\n可用工具：${Object.keys(TOOLS).join(", ")}`,
      "UNKNOWN_TOOL",
    );
  }
  const parts = args._.slice(2);
  if (!parts.length) throw new UserError("用法：pwish batch cutout ./photos -o out/cut", "NO_INPUT");
  const inputs = precheckImages(collectInputs(parts));
  if (!inputs.length) throw new UserError("没有找到可处理的图片", "NO_INPUT");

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
  const startedAt = Date.now();

  // 单行就地刷新「已处理 N/M」：长批次（几十张、每张几十秒）能看出还剩多少
  const showBatchProgress = () => {
    const finished = results.filter(Boolean);
    const okCount = finished.filter((r) => r.ok).length;
    const elapsed = (Date.now() - startedAt) / 1000;
    const eta = finished.length >= 2 ? (elapsed / finished.length) * (inputs.length - finished.length) : null;
    const tail = eta && eta >= 1 ? ` · 预计还需 ${Math.ceil(eta)}s` : "";
    progress(`${tool.label} ${finished.length}/${inputs.length} · 成功 ${okCount} · 失败 ${finished.length - okCount}${tail}`);
  };

  const worker = async () => {
    while (!stopped && cursor < inputs.length) {
      const index = cursor++;
      const file = inputs[index];
      const label = `[${index + 1}/${inputs.length}] ${path.basename(file)}`;
      try {
        log(`${dim}${label} ${tool.label}…${reset}`);
        const out = await runToolOnce(client, name, file, args, { quiet: true });
        const downloadsFailed = out.downloadFailed || [];
        // 生成成功但一张都没落盘，不能算成功：用户脚本会以为文件拿到了
        const okFlag = downloadsFailed.length === 0 || out.saved.length > 0;
        results[index] = {
          file,
          ok: okFlag,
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
        results[index] = { file, ok: false, error: err.message, code: err.code || null };
        const line = `${yellow}✗${reset} ${label} 失败：${err.message}`;
        args.flags.json ? log(line) : say(line);
        showBatchProgress();
        if (isQuotaExhausted(err)) {
          stopped = true;
          const note = `${yellow}! 额度已用完，剩余任务跳过${reset}`;
          args.flags.json ? log(note) : say(note);
        }
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, inputs.length) }, worker));

  const done = results.filter(Boolean);
  const ok = done.filter((r) => r.ok).length;
  const failed = done.length - ok;
  const skipped = inputs.length - done.length;
  const downloadsFailed = done.flatMap((r) => r.downloadsFailed || []);

  if (args.flags.json) {
    json({
      tool: name,
      total: inputs.length,
      ok,
      failed,
      skipped,
      downloadsFailed,
      results: done,
      quota: await quotaDelta(client, { kind: "tool", key: name, before: quota }),
    });
    if (failed || skipped) return 1;
    return downloadsFailed.length ? 7 : 0;
  }

  clearProgress();
  const totalSec = Math.round((Date.now() - startedAt) / 1000);
  const took = totalSec >= 1 ? `  ${dim}耗时 ${totalSec}s${reset}` : "";
  say(
    `完成 ${ok === inputs.length ? green : yellow}${ok}/${inputs.length}${reset}` +
      `${failed ? `  ${yellow}失败 ${failed}${reset}` : ""}${skipped ? `  ${yellow}跳过 ${skipped}${reset}` : ""}${took}`,
  );
  for (const r of done.filter((x) => !x.ok)) say(`  ${dim}${r.file}${reset}`);
  if (ok) await quotaAfterRun(client, { kind: "tool", key: name, label: tool.label, before: quota });
  if (failed || skipped) return 1;
  if (downloadsFailed.length) {
    say(`${yellow}! ${downloadsFailed.length} 张下载失败（额度已消耗），可用下面的 URL 手动重取：${reset}`);
    for (const f of downloadsFailed.slice(0, 10)) say(`  ${f.url} ${dim}(${f.error})${reset}`);
    return 7;
  }
  return 0;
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
  const done = await waitForTasks(client, taskIds, { timeoutMs });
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
  return { taskIds, urls, saved, errors, downloadFailed };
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
    throw new UserError(`提示词文件不存在：${promptFilePath}`, "NO_FILE");
  }
  const promptFileLines = promptFilePath
    ? fs.readFileSync(promptFilePath, "utf8").split("\n").map((x) => x.trim()).filter(Boolean)
    : null;
  const prompts = resolveBatchPrompts(inputs.length, {
    single: args.flags.prompt || args.flags.p,
    promptFileLines,
  });

  const client = clientFromConfig(args.flags);
  if (args.flags["dry-run"]) {
    return showPlan({
      action: `批量生图，${inputs.length} 张 × ${count} 次（模型 ${model.key}）`,
      steps: inputs.length * count,
      quota: await readQuota(client),
      kind: "model",
      key: model.key,
      json: Boolean(args.flags.json),
    });
  }
  const quota = await checkQuota(client, { kind: "model", key: model.key, label: `模型 ${model.key}：`, force: Boolean(args.flags.force) });
  const remain = quota ? modelRemain(quota, model.key) : undefined;
  if (remain !== undefined && inputs.length * count > remain && !args.flags.force) {
    throw new UserError(
      `需要 ${inputs.length * count} 次额度，但 ${model.key} 只剩 ${remain} 次。` +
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
  const worker = async () => {
    while (!stopped && cursor < inputs.length) {
      const index = cursor++;
      const image = inputs[index];
      const label = `[${index + 1}/${inputs.length}] ${path.basename(image)}`;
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
        const okFlag = wantsDownload ? out.saved.length > 0 : out.saved.length > 0 || out.urls.length > 0;
        results[index] = {
          file: image,
          ok: okFlag,
          urls: out.urls,
          files: out.saved.map((d) => d.file),
          errors: out.errors,
          downloadsFailed,
        };
        const savedNames = out.saved.map((d) => path.basename(d.file)).join(", ");
        const line = `${green}✓${reset} ${label} → ${savedNames || `${out.urls.length} 张（未下载）`}`;
        args.flags.json ? log(line) : say(line);
      } catch (err) {
        results[index] = { file: image, ok: false, error: err.message, code: err.code || null };
        const line = `${yellow}✗${reset} ${label} 失败：${err.message}`;
        args.flags.json ? log(line) : say(line);
        if (isQuotaExhausted(err)) {
          stopped = true;
          const note = `${yellow}! 额度已用完，剩余任务跳过${reset}`;
          args.flags.json ? log(note) : say(note);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, inputs.length) }, worker));

  const done = results.filter(Boolean);
  const ok = done.filter((r) => r.ok).length;
  const failed = done.length - ok;
  const skipped = inputs.length - done.length;
  const downloadsFailed = done.flatMap((r) => r.downloadsFailed || []);
  if (args.flags.json) {
    json({
      tool: "gen",
      conversationId,
      model: model.key,
      total: inputs.length,
      ok,
      failed,
      skipped,
      downloadsFailed,
      results: done,
      quota: await quotaDelta(client, { kind: "model", key: model.key, before: quota }),
    });
    if (failed || skipped) return 1;
    return downloadsFailed.length ? 7 : 0;
  }
  say(
    `\n${ok === inputs.length ? green : yellow}完成 ${ok}/${inputs.length}${reset}` +
      `${failed ? `  ${yellow}失败 ${failed}${reset}` : ""}${skipped ? `  ${yellow}跳过 ${skipped}${reset}` : ""}` +
      `  会话: ${conversationId}`,
  );
  for (const r of done.filter((x) => !x.ok)) say(`  ${dim}${r.file}${reset}`);
  if (ok) await quotaAfterRun(client, { kind: "model", key: model.key, label: model.key, before: quota });
  if (failed || skipped) return 1;
  if (downloadsFailed.length) {
    say(`${yellow}! ${downloadsFailed.length} 张下载失败（额度已消耗），可用下面的 URL 手动重取：${reset}`);
    for (const f of downloadsFailed.slice(0, 10)) say(`  ${f.url} ${dim}(${f.error})${reset}`);
    return 7;
  }
  return 0;
}

async function cmdGen(args) {
  let prompt = args._[1] || args.flags.prompt || "";
  if (args.flags["prompt-file"]) {
    const pf = args.flags["prompt-file"];
    if (!fs.existsSync(pf)) throw new UserError(`提示词文件不存在：${pf}`, "NO_FILE");
    prompt = fs.readFileSync(pf, "utf8").trim();
  }
  else if (!prompt && !process.stdin.isTTY) prompt = await readStdin();
  if (!prompt) throw new UserError('缺少提示词。用法：pwish gen "一张白底商品图，简约风格" -i ./product.jpg');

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
    if (!fs.existsSync(img)) throw new UserError(`参考图不存在：${img}`, "NO_FILE");
  }
  if (images.length) precheckImages(images);
  const outDir = resolveOutDir(args, { willDownload: !args.flags["no-download"] });
  const timeoutMs = timeoutMsOf(args, 300);
  const client = clientFromConfig(args.flags);

  if (!["economy", "stable"].includes(pattern)) throw new UserError("--mode 只能是 economy 或 stable");
  if (!RATIOS.includes(ratio)) throw new UserError(`--ratio 不支持 ${ratio}，可用：${RATIOS.join(", ")}`);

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
  const done = await waitForTasks(client, tasks, {
    timeoutMs,
    onProgress: ({ taskId, state, progress }) => {
      if (progress > 0) log(`${dim}  ${taskId.slice(0, 8)} ${progress}%`);
    },
  });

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
          downloaded.push(await downloadWithRetry(img.url, outDir, base, format === "jpeg" ? ".jpg" : ".png"));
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
      images: results.flatMap((r) => {
        const mine = downloaded.filter((d) => d.file.includes(r.taskId.slice(0, 8)));
        return r.images.map((img, i) => ({ taskId: r.taskId, url: img.url, file: mine[i]?.file || null }));
      }),
      files: downloaded.map((d) => d.file),
      failed: results.filter((r) => !r.ok).map((r) => ({ taskId: r.taskId, error: r.error })),
      downloadsFailed: downloadFailed,
      quota: await quotaDelta(client, { kind: "model", key: model.key, before }),
    });
    return okCount === results.length && !downloadFailed.length ? 0 : 7;
  }

  say(`${green}✓ 完成 ${okCount}/${results.length} 张  会话: ${conversations}`);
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
  return okCount === results.length && !downloadFailed.length ? 0 : 7;
}

async function cmdSuite(args) {
  const images = [].concat(args.flags.image || []);
  if (!images.length) throw new UserError("套图需要至少 1 张商品图：pwish suite -i ./product.jpg --selling \"产品名 + 卖点\"");
  const selling = args.flags.selling || args._[1] || "";
  const site = (args.flags.site || "amazon").toLowerCase();
  if (!SUITE_SITES[site]) throw new UserError(`未知站点 ${site}，可用：${Object.keys(SUITE_SITES).join(", ")}`);

  const sceneList = (args.flags.scenes || "main,core,selling").split(",").map((s) => s.trim()).filter(Boolean);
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
    if (!fs.existsSync(img)) throw new UserError(`商品图不存在：${img}`, "NO_FILE");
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
    });
    prompts = plan.prompts || {};
    if (!sellingPoints && plan.raw?.selling_points) sellingPoints = plan.raw.selling_points;
    log(`${dim}已生成 ${Object.keys(prompts).length} 个场景提示词`);
  }

  log(`${dim}开始出图（${sceneList.join(", ")} · ${model.key} · ${sizeName}）…`);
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
    onProgress: ({ state, progress }) => {
      if (progress > 0) log(`${dim}  ${progress}%`);
    },
  });

  const byScene = suiteImagesOf(out.raw);
  const sceneKeys = Object.keys(byScene);
  const total = sceneKeys.reduce((n, k) => n + byScene[k].length, 0);
  if (!total) {
    throw new ApiError("套图任务完成但没有返回图片", { code: "GENERATION_FAILED", payload: out.raw });
  }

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
      ok: true,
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
    return downloadFailed.length ? 7 : 0;
  }

  say(`${green}✓ 套图完成 ${total} 张  会话: ${out.conversationId}`);
  for (const d of downloaded) say(`  [${d.scene}] ${d.file} ${dim}(${formatBytes(d.bytes)})`);
  await quotaAfterRun(client, { kind: "design", key: "suite", label: "套图", before });
  if (downloadFailed.length) {
    say(`${yellow}! ${downloadFailed.length} 张下载失败（额度已消耗），可用下面的 URL 手动重取：${reset}`);
    for (const f of downloadFailed) say(`  [${f.scene}] ${f.url} ${dim}(${f.error})${reset}`);
    return 7;
  }
  return 0;
}

async function cmdDetail(args) {
  const images = [].concat(args.flags.image || []);
  if (!images.length) throw new UserError('详情图需要至少 1 张商品图：pwish detail -i ./product.jpg --selling "产品名 + 卖点"');
  const selling = args.flags.selling || args._[1] || "";
  if (!selling) throw new UserError('详情图需要卖点（AI 要据此写每个模块的文案）：--selling "简约保温杯 500ml，24h 保温"', "NO_SELLING");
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
    if (!fs.existsSync(img)) throw new UserError(`商品图不存在：${img}`, "NO_FILE");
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
      if (progress > 0) log(`${dim}  ${progress}%`);
    },
  });

  const byScene = detailImagesOf(out.raw);
  const total = Object.values(byScene).reduce((n, list) => n + list.length, 0);
  if (!total) throw new ApiError("详情图任务完成但没有返回图片", { code: "GENERATION_FAILED", payload: out.raw });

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
      ok: true,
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
    return downloadFailed.length ? 7 : 0;
  }

  say(`${green}✓ 详情图完成 ${total} 张  会话: ${out.conversationId}`);
  for (const d of downloaded) say(`  [${d.scene}] ${d.file} ${dim}(${formatBytes(d.bytes)})`);
  await quotaAfterRun(client, { kind: "design", key: "detail", label: "详情图", before });
  if (downloadFailed.length) {
    say(`${yellow}! ${downloadFailed.length} 张下载失败（额度已消耗），可用下面的 URL 手动重取：${reset}`);
    for (const f of downloadFailed) say(`  [${f.scene}] ${f.url} ${dim}(${f.error})${reset}`);
    return 7;
  }
  return 0;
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
  const client = clientFromConfig(args.flags);
  const perPage = numberFlag(args.flags.limit, { flag: "--limit", min: 1, max: 100, integer: true, fallback: 20 });
  let items = [];
  let truncated = false;
  let serverTotal = null; // 服务端给的总数，没有就是 null（不编造）
  let pageError = null; // 翻页中途失败：已取到的数据要保住，不能整批丢弃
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
      items = items.concat(batch);
      if (typeof data?.total === "number") serverTotal = data.total;
      // 服务端可能把 per_page 压到比请求值小（常见保护），此时只看 batch.length < perPage
      // 会在第一页就误判「没有更多」。优先用 total 判定，再退回「不满一页」。
      if (serverTotal !== null) {
        if (items.length >= serverTotal) break;
      } else if (batch.length < perPage) {
        break;
      }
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
    const when = it.created_at ? new Date(it.created_at * 1000).toLocaleString("zh-CN") : "";
    say(`${it.conversation_id}  ${dim}${when}  ${it.title || "(无标题)"}`);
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
  const client = clientFromConfig(args.flags);
  const data = await getConversation(client, convId);
  const items = (data?.items || []).map((item) => ({
    taskId: item.task_id || item.message_id,
    prompt: item.prompt,
    model: item.model_type,
    state: item.state ?? item.status,
    images: imagesOf(item).map((i) => i.url),
  }));
  if (args.flags.json) return json({ conversationId: convId, title: data?.title, items }), 0;
  say(`${cyan}${data?.title || "(无标题)"}  ${convId}`);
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
  const client = clientFromConfig(args.flags);
  const outDir = resolveOutDir(args, { willDownload: !args.flags["no-download"] });
  const resolved = await resolveTask(client, id);
  const urls = taskImageUrls(resolved);
  if (!urls.length) {
    // 任务详情只保留 1 小时，是最常见的「刚跑完却找不到」
    throw new UserError(
      `没有找到任务或会话 ${id} 的图片\n` +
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
  if (args.flags.json) return json(data), 0;
  const running = data?.running_list || [];
  const queued = data?.queued_list || [];
  say(`状态: ${data?.task_queue_status || "unknown"}  运行中: ${data?.running_count ?? 0}  排队: ${data?.queued_count ?? 0}`);
  const describe = (job) => {
    const id = job.message_id || job.task_id || job.id || "?";
    const flags = [job.queue_status, job.dispatch_status].filter(Boolean).join("/");
    return `  ${id}${flags ? `  ${flags}` : ""}  ${(job.prompt || "").slice(0, 40)}`;
  };
  if (running.length) {
    say("运行中：");
    for (const job of running) say(describe(job));
  }
  // 排队列表是用户跑 queue 的主要原因——只给个数字等于没说
  if (queued.length) {
    say("排队中（按顺序）：");
    for (const [i, job] of queued.entries()) say(`  ${i + 1}.${describe(job).trimStart()}`);
  }
  if (!running.length && !queued.length) say(`${dim}（当前没有运行中或排队的任务）${reset}`);
  return 0;
}

function cmdLogout() {
  saveConfig({ token: "" });
  say("已清除本地登录态");
  return 0;
}


/**
 * 命令目录：`pwish help --json` 的数据源。
 *
 * 为什么不解析 help 的大段模板：那份模板是给人看的，格式随时会调，
 * 解析它等于把展示层当接口。这里单独维护结构化目录，再用测试钉住
 * 「switch 里的每个命令都必须在这里出现」——加命令忘了写说明会直接红。
 */
const COMMAND_CATALOG = {
  login: { group: "auth", summary: "打开本机登录页（微信扫码 / 账号密码）", needsLogin: false },
  logout: { group: "auth", summary: "清除本机登录态", needsLogin: false },
  whoami: { group: "auth", summary: "查看当前账号（会员身份 / 算粒）", needsLogin: true },
  quota: { group: "auth", summary: "额度总览：生图模型 / 设计任务 / 图片工具", needsLogin: true },
  models: { group: "auth", summary: "列出模型 / 比例 / 清晰度", needsLogin: false },
  skill: { group: "auth", summary: "安装或查看内置 agent skill", needsLogin: false },
  gen: { group: "generate", summary: "一句话生图（对话式）", needsLogin: true, cost: "按模型计费" },
  suite: { group: "generate", summary: "电商套图（商品图 → 多场景成套图）", needsLogin: true, cost: "按算粒计费" },
  detail: { group: "generate", summary: "电商详情图（商品图 → 详情页模块图）", needsLogin: true, cost: "按算粒计费" },
  batch: { group: "generate", summary: "对一个目录批量跑同一个工具", needsLogin: true },
  task: { group: "query", summary: "按 id 查询任务/会话状态", needsLogin: true },
  history: { group: "query", summary: "历史会话（--all 翻页拉全量）", needsLogin: true },
  show: { group: "query", summary: "查看某个会话里的任务与图片", needsLogin: true },
  download: { group: "query", summary: "按任务/会话 id 重新下载图片", needsLogin: true },
  queue: { group: "query", summary: "查看服务端任务队列", needsLogin: true },
  video: { group: "planned", summary: "视频生成（未实现，账号无额度）", needsLogin: true, implemented: false },
  shadow: { group: "planned", summary: "AI 阴影（未实现，算粒管线未验证）", needsLogin: true, implemented: false },
  collage: { group: "planned", summary: "拼图（未实现，站点在浏览器 canvas 合成）", needsLogin: true, implemented: false },
};

const COMMAND_ALIASES = {
  me: "whoami",
  credits: "quota",
  draw: "gen",
  create: "gen",
  taotu: "suite",
  xiangqing: "detail",
  ls: "history",
  dl: "download",
};

const EXIT_CODES = {
  0: "成功",
  1: "任务/接口失败、等待超时、找不到 id、批量有项失败",
  2: "参数或用法错误",
  3: "未登录 / 登录态失效",
  4: "功能预留未实现",
  7: "部分成功（gen 部分张失败 / 下载失败 / history 翻页中断；batch 有项失败是 1）",
};

/** `pwish help --json` 的载荷；除版本号外全部由真实注册表推导。 */
export function helpPayload() {
  const tools = Object.entries(TOOLS).map(([name, t]) => ({
    name,
    group: "tool",
    summary: t.label,
    needsLogin: true,
    outputExt: t.ext || null,
  }));
  return {
    name: "pwish",
    version: require("../package.json").version,
    description: "佐糖（picwish.cn）AI 设计师命令行工具",
    commands: [...Object.entries(COMMAND_CATALOG).map(([name, c]) => ({ name, ...c })), ...tools],
    aliases: COMMAND_ALIASES,
    globalFlags: {
      json: "机器可读输出（出错也输出 {error:{code,message}}）",
      out: "输出目录（默认 out/，可用 PWISH_OUT 覆盖）",
      force: "跳过额度预检",
      quiet: "只输出结果行",
      dryRun: "只预估消耗，不上传不建任务",
    },
    exitCodes: EXIT_CODES,
    env: [
      "PWISH_TOKEN",
      "PWISH_API_BASE",
      "PWISH_OUT",
      "PWISH_CONFIG_DIR",
      "PWISH_PASSPORT_BASE",
      "PWISH_DEBUG",
      "PWISH_QUIET",
      "PWISH_NO_AUTO_UPGRADE",
      "PWISH_ALLOW_LOCAL_UPGRADE",
    ],
  };
}

export function help({ stream = "stdout" } = {}) {
  // 未知命令时 help 走 stderr：stdout 要保持可管道化（--json 时更是只能有一份 JSON）
  const write = stream === "stderr" ? log : say;
  write(`pwish — 佐糖 AI 设计师命令行工具（picwish.cn/ai-design-create）

${cyan}登录
  pwish login                    打开本机登录页（微信扫码 / 账号密码）
  pwish login --no-open          不自动开浏览器，手动访问打印的链接
  pwish login --token 'v2,...'   CI/无浏览器环境直接给 token
  pwish whoami                   查看当前账号（会员身份 / 算粒）
  pwish quota                    额度总览：模型、设计任务、图片工具
  pwish logout

${cyan}一句话出图（AI 设计师对话式生图）
  pwish gen "<提示词>" [-i 参考图 ...] [-m 模型] [-r 比例] [-s 2K] [--mode economy|stable] [-n 张数] [-o 输出目录]
  例：pwish gen "白底商品图，柔和影棚光" -i ./mug.jpg -m gemini-3 -r 1:1 -s 2K

${cyan}电商套图（商品图 → 多场景成套图）
  pwish suite -i ./product.jpg [--selling "产品名+卖点"] [--site amazon] [--scenes main,core,selling,material,person]
  可选：-m 模型 --size 2K --ratio 1:1 -o 输出目录

${cyan}电商详情图（商品图 → 详情页模块图）
  pwish detail -i ./product.jpg --selling "产品名+卖点" [--scenes poster,highlights,feature,detail]
  场景：poster(海报) highlights(亮点) feature(卖点) detail(细节) lifestyle(生活) scenes(多场景) dimensions(尺寸)
  可选：-m 模型 --size 2K --ratio 1:1 --mode economy -o 输出目录

${cyan}图片工具（一图一任务，直接出图）
  pwish cutout ./photo.jpg                        抠图去背景 → 透明底 PNG
  pwish upscale ./photo.jpg [--type photo|general|text] [--scale 2]   变清晰/放大
  pwish restore ./photo.jpg                       高清修复（模糊、低清、老照片）
  pwish whitebg -i ./product.jpg -i ./ref.jpg    商品还原/白底（服务端要求正好 2 张图）
  pwish expand ./photo.jpg --to 16:9              图像扩展/扩图（也可 --left 0.2 --top 0.1）
  pwish translate ./poster.jpg --to ENG           图片翻译（默认中→英，--from 指定源语言）
  pwish bg ./product.jpg --prompt "白色大理石台面"  AI 换背景（自动先抠图）
  pwish dewatermark ./photo.jpg                   自动去水印
  pwish erase ./photo.jpg --mask ./mask.png [--strength 3]  去杂物/擦除
  pwish colorize ./bw-photo.jpg                   黑白照片上色
  pwish wrinkle ./shirt.jpg                       去衣服褶皱
  pwish mannequin ./shirt.jpg                     幽灵模特（服装 3D 图 / 隐形人台）
  pwish flatlay ./shirt.jpg                       平铺图（俯拍铺平）
  pwish convert ./photo.png --format jpg          格式转换（jpg/png/webp/bmp/gif）

${cyan}批量处理（对目录里的图片跑同一个工具）
  pwish batch cutout ./photos -o out/cut          批量抠图
  pwish batch translate ./photos --from CHS --to ENG
  pwish batch gen ./photos --prompt "白底商品图"   批量生图（一张参考图配一条提示词）
  可选：--concurrency 2 并发（默认 1，最多 4） --prompt-file prompts.txt 按行对应

${cyan}查询与下载
  pwish task <task_id> [...]    查询任务状态
  pwish history [--limit 20] [--all]  历史会话（--all 翻页拉全量）
  pwish show <conversation_id>  会话详情
  pwish download <id> [-o dir]  重新下载图片
  pwish queue                   查看任务队列

${cyan}预留（尚未实现/未验证，调用会说明卡点与替代方案）
  pwish video <图片>            视频生成（账号无视频额度，未能实测）
  pwish shadow <图片> --color   AI 阴影（会员算粒管线，未能实测）
  pwish collage <图片...>       拼图（站点是前端 canvas，无服务端接口）
  pwish batch suite <目录>      官方批量套图（只走算粒，免费额度不放行）

${cyan}其他
  pwish models                  列出模型/比例/清晰度
  pwish skill --install         安装 agent skill
  --timeout <秒> 只影响「等待生成/处理」的上限（默认 300s，套图/详情图 900s），
                不含上传与下载耗时
  --no-download  只生成不落盘：单图与 gen 打印 URL，download 也只给 URL
  全局：--json 机器可读输出   --out/-o 输出目录（默认 out/，可用 PWISH_OUT 覆盖）
        --force 跳过额度预检（账号还有会员权益但 CLI 判为 0 时用）
        --quiet 只输出结果行，不打印进度（脚本用；也可用 PWISH_QUIET=1）
        --dry-run 只预估消耗与计划，不上传、不建任务
  别名：me=whoami  credits=quota  draw/create=gen  taotu=suite  xiangqing=detail  ls=history  dl=download

${dim}接口来自 picwish 网页版同源 API，生成图片带水印（免费额度），商用请按站点规则升级。
`);
  return 0;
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
    default:
      if (args.flags.json) {
        json({ error: { code: "UNKNOWN_COMMAND", message: `未知命令：${cmd}`, hint: "pwish help" } });
        return 2;
      }
      log(`未知命令：${cmd}（用 pwish help 查看支持的命令）`);
      // help 是给人看的，走 stderr，避免污染可管道化的 stdout
      help({ stream: "stderr" });
      return 2;
  }
}
