import assert from "node:assert/strict";
import test from "node:test";
import { summarizeQuota, preflight, hasCredits, modelRemain, toolRemainOf } from "../src/quota.js";

const sample = {
  vip: 0,
  free_point: 0,
  all_free_point: 0,
  vip_detail: { license_type: "free", expired_at: 1, remained_seconds: 0 },
  local_vip_quota: { is_vip: 0, gemini_remain: 0 },
  llm_chat_num_gm30: 0,
  llm_chat_num_banana21: 2,
  llm_chat_suite: 0,
  llm_chat_detail: 1,
  image_edit_free_num: 3,
  segmentation_login_num: 10,
  segmentation_used_free_num: 2,
  watermark_image_free_num: 3,
};

test("summarizeQuota 归类模型 / 设计任务 / 工具", () => {
  const q = summarizeQuota(sample);
  assert.equal(q.membership.isVip, false);
  assert.equal(q.membership.licenseType, "free");
  assert.equal(modelRemain(q, "gemini-3"), 0);
  assert.equal(modelRemain(q, "nano-banana-pro"), 2);
  assert.equal(q.designer.suite, 0);
  assert.equal(q.designer.detail, 1);
  // 抠图的「剩余」= 总额 10 - 已用 2，总额字段是常量不能直接当剩余
  assert.equal(toolRemainOf(q, "cutout"), 8);
  assert.equal(toolRemainOf(q, "colorize"), undefined);
});

test("会员身份与算粒", () => {
  const vip = summarizeQuota({
    ...sample,
    vip: 1,
    local_vip_quota: { is_vip: 1, gemini_remain: 12 },
    vip_detail: { license_type: "premium", expired_at: 1800000000 },
  });
  assert.equal(vip.membership.isVip, true);
  assert.equal(vip.credits.vipGeminiRemain, 12);
  assert.equal(hasCredits(vip), true);
  assert.equal(hasCredits(summarizeQuota(sample)), false);
});

test("preflight 在额度为 0 时拦截并给出替代模型", () => {
  const q = summarizeQuota(sample);
  const blocked = preflight(q, { kind: "model", modelKey: "gemini-3" });
  assert.equal(blocked.level, "block");
  assert.match(blocked.message, /nano-banana-pro/);
  const ok = preflight(q, { kind: "model", modelKey: "nano-banana-pro" });
  assert.equal(ok.level, "ok");
  assert.equal(ok.remain, 2);
});

test("preflight 对套图 / 工具给出与功能对应的提示", () => {
  const q = summarizeQuota(sample);
  assert.equal(preflight(q, { kind: "design", modelKey: "suite" }).level, "block");
  assert.equal(preflight(q, { kind: "design", modelKey: "detail" }).level, "ok");
  assert.equal(preflight(q, { kind: "tool", modelKey: "cutout" }).level, "ok");
  // 未知字段不误判为 0
  assert.equal(preflight(q, { kind: "tool", modelKey: "colorize" }).level, "ok");
});

test("summarizeQuota 对字段缺失/类型异常保持克制", () => {
  const q = summarizeQuota({});
  assert.equal(q.membership.isVip, false);
  assert.equal(q.membership.licenseType, "free");
  assert.equal(q.credits.free, 0);
  assert.deepEqual(q.models, {});
  assert.equal(toolRemainOf(q, "cutout"), undefined);

  // 字符串数字不应被当成有效额度，避免把 "0" 误判为 0 次
  const weird = summarizeQuota({ segmentation_login_num: "8", llm_chat_num_gm30: null });
  assert.equal(toolRemainOf(weird, "cutout"), undefined);
  assert.equal(modelRemain(weird, "gemini-3"), undefined);
});

test("会员字段为字符串时仍能识别（vip=\"1\"）", () => {
  const q = summarizeQuota({ vip: "1", local_vip_quota: { is_vip: 0 } });
  assert.equal(q.membership.isVip, true);
});

test("preflight 在额度未知时不拦截", () => {
  const q = summarizeQuota({});
  assert.equal(preflight(q, { kind: "model", modelKey: "gemini-3" }).level, "ok");
  assert.equal(preflight(q, { kind: "tool", modelKey: "cutout" }).level, "ok");
  assert.equal(preflight(q, { kind: "design", modelKey: "suite" }).level, "ok");
});

test("hasCredits 统计免费算粒与会员算粒", () => {
  assert.equal(hasCredits(summarizeQuota({ free_point: 3 })), true);
  assert.equal(hasCredits(summarizeQuota({ all_free_point: 1 })), true);
  assert.equal(hasCredits(summarizeQuota({ local_vip_quota: { gemini_remain: 2 } })), true);
  assert.equal(hasCredits(summarizeQuota({ local_vip_quota: { gemini_remain: 0 } })), false);
});

test("套图/详情图预检说明按算粒计费（实测：--force 也只会报 CREDIT_NOT_ENOUGH）", async () => {
  const { preflight } = await import("../src/quota.js");
  const base = {
    membership: { isVip: false },
    models: {},
    designer: { suite: 0, detail: 0, edit: 0 },
    tools: {},
    credits: { free: 0, allFree: 0, vipGeminiRemain: 0 },
  };

  const blocked = preflight(base, { kind: "design", modelKey: "suite" });
  assert.equal(blocked.level, "block");
  assert.match(blocked.message, /按算粒计费/);
  assert.match(blocked.message, /算粒为 0/);

  const withCredits = preflight(
    { ...base, credits: { free: 50, allFree: 50, vipGeminiRemain: 0 } },
    { kind: "design", modelKey: "suite" },
  );
  assert.equal(withCredits.level, "block", "仍然拦默认，避免意外花钱");
  assert.match(withCredits.message, /有算粒/);
  assert.match(withCredits.message, /--force/);
});

test("算粒充裕时免费次数为 0 的套图仍会提示付费路径而不是「额度未知」", async () => {
  const { preflight } = await import("../src/quota.js");
  const q = {
    membership: { isVip: true },
    models: {},
    designer: { suite: 0 },
    tools: {},
    credits: { free: 0, allFree: 0, vipGeminiRemain: 10 },
  };
  const res = preflight(q, { kind: "design", modelKey: "suite" });
  assert.equal(res.level, "block");
  assert.match(res.message, /算粒/);
});

test("计数不参与放行的工具（expand）不会被预检拦下", async () => {
  const { preflight } = await import("../src/quota.js");
  const quota = {
    membership: { isVip: false },
    models: {},
    designer: {},
    tools: { expand: { remain: 0 } },
    credits: { free: 0, allFree: 0, vipGeminiRemain: 0 },
  };
  const res = preflight(quota, { kind: "tool", modelKey: "expand" });
  assert.equal(res.level, "ok", "实测 image_expand_num 为 0 时扩展仍能成功，不能拦");
});

test("普通工具额度为 0 时仍然拦下（对照：幽灵模特真的会 CREDIT_NOT_ENOUGH）", async () => {
  const { preflight } = await import("../src/quota.js");
  const quota = {
    membership: { isVip: false },
    models: {},
    designer: {},
    tools: { mannequin: { remain: 0 } },
    credits: { free: 0, allFree: 0, vipGeminiRemain: 0 },
  };
  assert.equal(preflight(quota, { kind: "tool", modelKey: "mannequin" }).level, "block");
});

test("实测不扣次数的工具（convert / dewatermark）永远不拦", async () => {
  // expand 2026-12-02 复测改为走算粒（服务端回 15546 use count exceed），
  // 它不再属于「计数不参与放行」这一类，单独在下面断言
  const { preflight, isFreeTool } = await import("../src/quota.js");
  for (const tool of ["convert", "dewatermark"]) {
    assert.equal(isFreeTool(tool), true, `${tool} 应标记为不扣次数`);
    void 0;
    const quota = {
      membership: { isVip: false },
      models: {},
      designer: {},
      tools: { [tool]: { remain: 0 } },
      credits: { free: 0, allFree: 0, vipGeminiRemain: 0 },
    };
    assert.equal(preflight(quota, { kind: "tool", modelKey: tool }).level, "ok", `${tool} 不该被拦`);
  }
  assert.equal(isFreeTool("cutout"), false);
});

test("抠图/变清晰的剩余用「总额 - 已用」算（总额字段是常量）", async () => {
  const { summarizeQuota, toolRemainOf } = await import("../src/quota.js");
  const quota = summarizeQuota({
    segmentation_login_num: 10,
    segmentation_used_free_num: 4,
    scale_login_num: 100,
    scale_used_free_num: 4,
  });
  assert.equal(toolRemainOf(quota, "cutout"), 6, "抠图 10-4=6");
  assert.equal(toolRemainOf(quota, "upscale"), 96, "变清晰 100-4=96");
});

test("需要多次时按本次张数判断：只剩 1 次不能放行 -n 2", async () => {
  const { summarizeQuota, preflight } = await import("../src/quota.js");
  // 模型计数字段只认数字：字符串被视为「语义未确认」，不参与放行判断
  const q = summarizeQuota({ llm_chat_num_gm30: 1, free_point: 0, all_free_point: 0 });
  assert.equal(preflight(q, { kind: "model", modelKey: "gemini-3", needed: 1 }).level, "ok");
  const two = preflight(q, { kind: "model", modelKey: "gemini-3", needed: 2 });
  assert.equal(two.level, "block", "只剩 1 次却要 2 张，必须提前拦下");
  assert.match(two.message, /需要 2 次|只剩 1 次/);
});
