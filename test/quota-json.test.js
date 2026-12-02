import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

/**
 * `--json` 的 quota 字段。
 *
 * 契约：每个「会消耗额度/生成结果」的命令，JSON 载荷里都要带
 * `{before, remain, spent, stale}`，让脚本不必再解析 stderr 的额度行。
 */

const ROOT = path.join(import.meta.dirname, "..");
const cli = fs.readFileSync(path.join(ROOT, "src/cli.js"), "utf8");

test("所有生成类命令的 JSON 分支都带 quota 字段", () => {
  // 6 个入口：单工具、batch 工具、batch gen、gen、suite、detail
  const calls = [...cli.matchAll(/quota: await quotaDelta\(client, \{([^}]+)\}\)/g)].map((m) => m[1]);
  assert.equal(calls.length, 6, `应有 6 处 quota 字段，实际 ${calls.length}`);

  for (const required of ['kind: "tool"', 'kind: "model"', 'kind: "design"']) {
    assert.ok(calls.some((c) => c.includes(required)), `缺少 ${required}`);
  }
  assert.ok(calls.some((c) => c.includes('key: "suite"')), "套图应按 design/suite 读额度");
  assert.ok(calls.some((c) => c.includes('key: "detail"')), "详情图应按 design/detail 读额度");
});

test("quotaDelta 的 stale 标记能在计数不更新时提醒脚本", async () => {
  const { quotaDelta } = await import("../src/cli.js");
  const client = {
    request: async () => ({
      status: 200,
      data: { document_conversion_num: 5 },
    }),
  };
  const q = await quotaDelta(client, {
    kind: "tool",
    key: "convert",
    before: { tools: { convert: { remain: 5 } } },
  });
  assert.equal(q.before, 5);
  assert.equal(q.remain, 5);
  assert.equal(q.spent, 0);
  assert.equal(q.stale, true, "计数没变要标 stale，别让脚本误判没扣费");
});

test("quota --json 的 toolFlags 标出免扣费工具（脚本别拿 0 判不可用）", async () => {
  const { isFreeTool } = await import("../src/quota.js");
  // convert / dewatermark 实测不扣次数：计数恒为 0 但功能可用，只看数字的脚本会误判
  for (const tool of ["convert", "dewatermark"]) {
    assert.equal(isFreeTool(tool), true, `${tool} 应标为免费工具`);
  }
  // expand 曾经也在这里，但 2026-12-02 复测它走算粒（15546 use count exceed）：
  // 标成 free 会让 --dry-run 说「预计消耗 0 次」，免费账号照着跑必然失败
  for (const tool of ["cutout", "upscale", "bg", "expand"]) {
    assert.equal(isFreeTool(tool), false, `${tool} 不是免费工具`);
  }
});

test("skill / logout 在 --json 下也输出 JSON（不能让 stdout 混进裸文本）", async () => {
  const { spawnSync } = await import("node:child_process");
  const os = await import("node:os");
  const fs = await import("node:fs");
  const path = await import("node:path");
  const bin = path.join(import.meta.dirname, "..", "bin", "pwish.js");
  // 必须用临时配置目录：上一次这条用例直接跑了真实的 logout，把用户的登录态清了
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), "pw-json-"));
  const run = (args, extraEnv = {}) =>
    spawnSync(process.execPath, [bin, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PWISH_CONFIG_DIR: cfg, PWISH_NO_AUTO_UPGRADE: "1", ...extraEnv },
    });

  try {
    for (const args of [["skill", "--showpath", "--json"], ["skill", "--print", "--json"], ["logout", "--json"]]) {
      const res = run(args);
      assert.equal(res.status, 0, `${args.join(" ")} 退出码 ${res.status}`);
      assert.doesNotThrow(() => JSON.parse(res.stdout), `${args.join(" ")} 的 stdout 不是 JSON：${res.stdout.slice(0, 80)}`);
    }
  } finally {
    fs.rmSync(cfg, { recursive: true, force: true });
  }
});
