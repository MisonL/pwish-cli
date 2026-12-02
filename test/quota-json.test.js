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
  // 这三个实测不扣次数：计数恒为 0 但功能可用，只看数字的脚本会误判
  for (const tool of ["convert", "dewatermark", "expand"]) {
    assert.equal(isFreeTool(tool), true, `${tool} 应标为免费工具`);
  }
  for (const tool of ["cutout", "upscale", "bg"]) {
    assert.equal(isFreeTool(tool), false, `${tool} 不是免费工具`);
  }
});
