/**
 * 会员 / 算粒 / 免费额度。
 *
 * 数据来自 `GET vips/all-free-counts`：一个扁平的大对象，字段名与站点功能一一对应。
 * 这里只映射能确认语义的字段，其余一律不猜（显示为「—」）。
 */

/** 站点布尔位可能是 "0"/"1"/0/1/false，统一按数值/字符串真值判断。 */
export function toFlag(value) {
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") return value !== "" && value !== "0" && value.toLowerCase() !== "false";
  return Boolean(value);
}

/** 电商模型 → 免费次数字段（第一个有值的生效）。 */
const MODEL_FIELDS = {
  "gemini-3": ["llm_chat_num_gm30", "llm_chat_num_gem30"],
  "nano-banana-pro": ["llm_chat_num_banana21", "llm_chat_num_gem31"],
  "nano-banana-2-lite": ["llm_chat_num_gem31lite"],
  "gpt-image-2": ["llm_chat_num_gpt2"],
  "gpt-image-2-flare": ["llm_chat_num_gpt2"],
  "gpt-image-1.5": ["llm_chat_num_gpt2"],
  "gpt-image-1": ["llm_chat_num_gpt2"],
  "gemini-2.5": ["llm_chat_num_gm25"],
  "jimeng-4.5": ["llm_chat_num_jm40"],
  "jimeng-4.0": ["llm_chat_num_jm40"],
  "jimeng-5-flash": ["llm_chat_num_jm50fla"],
  "seedream-5-pro": ["llm_chat_num_general"],
  "seedream-5-flash": ["llm_chat_num_general"],
  "seedream-5.5": ["llm_chat_num_general"],
  flux: ["llm_chat_num_general"],
  google: ["llm_chat_num_general"],
};

/** 设计任务 → 免费次数字段。 */
// 与 models.js 的 MODELS 对齐：额度表里可能有 CLI 尚未接入的模型 key（如 jimeng-5-flash）
import { MODELS as _MODELS } from "./models.js";
const SUPPORTED_MODEL_KEYS = new Set(Object.keys(_MODELS));

const DESIGN_FIELDS = {
  suite: ["llm_chat_suite"],
  detail: ["llm_chat_detail"],
  edit: ["image_edit_free_num"],
  text2img: ["llm_chat_num_general", "text_to_image_free_num"],
};

/**
 * 图片工具 → 剩余次数字段。
 *
 * 站点给两组数字：`*_login_num` 是**登录赠送的总额（常量，跑多少次都不变）**，
 * `*_used_free_num` 是**真实已用次数**（每跑一次 +1）。
 * 实测：连跑两次抠图，`segmentation_login_num` 恒为 10，而 `segmentation_used_free_num` 从 1 变 2。
 * 所以「剩余」必须用 `总额 - 已用` 算，直接把总额当剩余会永远显示满额、永远拦不住。
 *
 * 没有 used 字段的工具（水印、格式转换等）计数字段本身就是递减的剩余值。
 */
const TOOL_FIELDS = {
  cutout: { total: "segmentation_login_num", used: "segmentation_used_free_num" },
  upscale: { total: "scale_login_num", used: "scale_used_free_num" },
  restore: { remain: "scale_pro_gift" },
  whitebg: { remain: "product_restore" },
  // 2026-12-02 复测：图像扩展返回 15546 CREDIT_NOT_ENOUGH「use count exceed」，
  // 也就是说它走**算粒**，`image_expand_num` 这个计数并不放行。
  // 早先「0 次也能扩展」的结论已经失效，不能再标 free（否则 --dry-run 会说「预计消耗 0 次」，
  // 免费账号照着跑必然失败）。这里保留 noBlock 只用于展示，实际由服务端判。
  expand: { remain: "image_expand_num", noBlock: true },
  bg: { remain: "background_free_num" },
  // 实测连跑 3 次，计数完全不动 → 不消耗免费次数
  dewatermark: { remain: "watermark_image_free_num", free: true },
  erase: { remain: "object_refine_num" },
  colorize: { remain: "colorization_general_gift" },
  wrinkle: { remain: "remove_wrinkle_num" },
  mannequin: { remain: "ghost_model" },
  flatlay: { remain: "flat_lay" },
  translate: { remain: "image_translate_num" },
  // 实测连跑 3 次，计数完全不动
  convert: { remain: "document_conversion_num", free: true },
};

/** 多个候选字段取最大值：任一口径还有次数就不该被判成 0。 */
function maxValue(data, fields) {
  let best = { field: null, value: undefined };
  for (const field of fields) {
    const value = data[field];
    if (typeof value !== "number") continue;
    if (best.value === undefined || value > best.value) best = { field, value };
  }
  return best;
}

/** 该工具的计数字段是否与消耗无关（实测不扣次数）。 */
export function isFreeTool(toolKey) {
  return Boolean(TOOL_FIELDS[toolKey]?.free);
}

/** 单个工具的剩余次数：`总额 - 已用`，或直接取递减的计数字段。 */
function toolRemain(data, spec) {
  if (!spec) return { remain: undefined };
  if (spec.total) {
    const total = data[spec.total];
    if (typeof total !== "number") return { remain: undefined };
    const used = typeof data[spec.used] === "number" ? data[spec.used] : 0;
    return { remain: Math.max(0, total - used), total, used };
  }
  const remain = data[spec.remain];
  if (typeof remain !== "number") return { remain: undefined };
  return { remain };
}

/** 把原始 all-free-counts 响应整理成 CLI 用的结构。 */
export function summarizeQuota(data = {}) {
  // 默认参数只兜 undefined，兜不住 null：`{status:200, data:null}` 会让整条 quota 崩
  // （cmdQuota/cmdWhoami 没有 try/catch，直接 TypeError）
  if (!data || typeof data !== "object") data = {};
  const vipDetail = data.vip_detail || {};
  const vipQuota = data.local_vip_quota || {};
  const models = {};
  for (const [key, fields] of Object.entries(MODEL_FIELDS)) {
    const { value } = maxValue(data, fields);
    if (value !== undefined) models[key] = value;
  }
  const designer = {};
  for (const [key, fields] of Object.entries(DESIGN_FIELDS)) {
    const { value } = maxValue(data, fields);
    if (value !== undefined) designer[key] = value;
  }
  const tools = {};
  for (const [key, spec] of Object.entries(TOOL_FIELDS)) {
    tools[key] = toolRemain(data, spec);
  }
  return {
    membership: {
      // 接口把布尔位当字符串给（"0"/"1"），Boolean("0") 会是 true，必须按数值判断
      isVip: toFlag(data.vip) || toFlag(vipQuota.is_vip),
      // 不能用 data.vip 的真值判断：接口把布尔当字符串给，"0" 是真值，
      // 会得到 isVip:false 却 licenseType:"vip" 的自相矛盾结果
      licenseType: vipDetail.license_type || (toFlag(data.vip) || toFlag(vipQuota.is_vip) ? "vip" : "free"),
      expiredAt: vipDetail.expired_at && vipDetail.expired_at > 1 ? vipDetail.expired_at : null,
      remainedSeconds: vipDetail.remained_seconds || 0,
    },
    credits: {
      // 接口有时给字符串：不归一的话 "5" + "0" 会拼成「算粒 50」
      free: Number(data.free_point) || 0,
      allFree: Number(data.all_free_point) || 0,
      vipGeminiRemain: vipQuota.gemini_remain || 0,
      vipWatermarkRemain: vipQuota.watermark_image_remain || 0,
    },
    models,
    designer,
    tools,
    raw: data,
  };
}

/** 某个模型还能免费出几张（未知返回 undefined）。 */
export function modelRemain(quota, modelKey) {
  return quota.models[modelKey];
}

/** 某个工具还能免费用几次（未知返回 undefined）。 */
export function toolRemainOf(quota, toolKey) {
  return quota.tools[toolKey]?.remain;
}

/** 是否有可用于生成的算粒（免费算粒或会员算粒）。 */
export function hasCredits(quota) {
  return quota.credits.free > 0 || quota.credits.allFree > 0 || quota.credits.vipGeminiRemain > 0;
}

/**
 * 生成前的额度预检。
 * @returns {{level:"ok"|"warn"|"block", message:string, remain?:number}}
 */
export function preflight(quota, { kind, modelKey, needed = 1 }) {
  // 组合工具：先抠图再换背景，任一环节没额度都会失败，必须一起看
  if (modelKey === "bg") {
    const cutRemain = toolRemainOf(quota, "cutout");
    if (typeof cutRemain === "number" && cutRemain < needed) {
      return {
        level: "block",
        message: `换背景内部要先抠图，当前抠图只剩 ${cutRemain} 次（本次要 ${needed} 次）`,
        remain: cutRemain,
      };
    }
  }
  const remain =
    kind === "model" ? modelRemain(quota, modelKey) : kind === "tool" ? toolRemainOf(quota, modelKey) : quota.designer[modelKey];

  if (remain === undefined) return { level: "ok", message: "额度未知，以接口返回为准" };
  // 有些工具的计数字段并不参与放行（实测 expand 计 0 次仍能出图），不能用它拦
  if (kind === "tool" && (TOOL_FIELDS[modelKey]?.noBlock || TOOL_FIELDS[modelKey]?.free)) {
    return { level: "ok", message: "", remain };
  }
  // 需要多次时必须够：以前只判 remain > 0，`gen -n 2` 在只剩 1 次时照样提交两次，
  // 第二张注定失败（额度已扣、图没有）
  if (remain > 0 && remain >= needed) return { level: "ok", message: "", remain };
  if (remain > 0 && remain < needed) {
    return {
      level: "block",
      message: `本次需要 ${needed} 次，但只剩 ${remain} 次；减少张数（-n）或等额度恢复`,
      remain,
    };
  }

  if (kind === "model") {
    // 只推荐 CLI 真正支持的模型：否则「可换用 jimeng-5-flash」传进去又被拒，用户白折腾
    const alternatives = Object.entries(quota.models).filter(([key]) => SUPPORTED_MODEL_KEYS.has(key))
      .filter(([key, value]) => key !== modelKey && value > 0)
      .sort((a, b) => b[1] - a[1]);
    const hint = alternatives.length
      ? `可换用还有额度的模型：${alternatives.map(([key, value]) => `${key}(${value})`).join("、")}`
      : "所有生图模型的免费次数都用完了";
    const creditHint = hasCredits(quota) ? "；账号还有算粒，可直接付费生成" : "；账号算粒为 0，需升级会员或充值";
    return { level: "block", message: `免费次数已用完，${hint}${creditHint}`, remain: 0 };
  }

  if (kind === "design") {
    // 实测：套图/详情图按算粒计费，免费次数（llm_chat_suite/detail）只决定是否放行；
    // 算粒为 0 时即使 --force 也会在服务端报 CREDIT_NOT_ENOUGH（而且提示词那步已经白跑了）
    const paid = hasCredits(quota) || quota.membership.isVip;
    return {
      level: "block",
      message: paid
        ? "免费次数为 0；账号有算粒，加 --force 可按算粒计费生成"
        : "套图/详情图按算粒计费，当前算粒为 0（免费次数不参与放行）；可 pwish quota 查看或升级会员",
      remain: 0,
    };
  }

  const extra = hasCredits(quota) || quota.membership.isVip ? "；账号还有会员权益" : "";
  return { level: "block", message: `免费次数已用完（是否回补以站点为准）${extra}`, remain: 0 };
}
