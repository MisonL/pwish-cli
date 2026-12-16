import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { ERROR_CODES, describeErrorCode } from "../src/errors.js";

const ROOT = path.join(import.meta.dirname, "..");

/**
 * 扫描源码里所有「会被抛给用户」的错误码。
 *
 * 覆盖三种写法：`code: "X"`（ApiError）、`UserError(…, "X")`（第二参数）、
 * `err.code = "X"`。动态的 `API_<数字>` 单独排除——它按 HTTP 状态生成，不可能穷举。
 */
function collectCodes() {
  const files = [
    ...fs.readdirSync(path.join(ROOT, "src")).map((f) => `src/${f}`),
    "bin/pwish.js",
  ].filter((f) => f.endsWith(".js"));
  const codes = new Set();
  for (const rel of files) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    // 一行里可能有三元：code: timedOut ? "TIMEOUT" : "NETWORK_ERROR"
    for (const line of src.split("\n")) {
      if (!/\bcode\b\s*[:=]/.test(line)) continue;
      for (const m of line.matchAll(/"([A-Z][A-Z0-9_]{2,})"/g)) codes.add(m[1]);
    }
    // UserError 的第二个参数就是 code，可能是多行调用
    for (const m of src.matchAll(/UserError\((?:[^;]{0,600}?),\s*"([A-Z][A-Z0-9_]{2,})"\s*[,)]/gs)) codes.add(m[1]);
    for (const m of src.matchAll(/err\.code = "([A-Z][A-Z0-9_]{2,})"/g)) codes.add(m[1]);
    // API_ERRORS 形如 ["CODE", "说明"]
    for (const m of src.matchAll(/\["([A-Z][A-Z0-9_]{2,})",\s*"/g)) codes.add(m[1]);
  }
  // 系统 errno（err.code === "EPERM" 这类）不是 CLI 对外错误码
  const ERRNO = new Set([
    "EPERM", "ENOENT", "EACCES", "EEXIST", "ENOTDIR", "EISDIR", "ENOSPC", "EMFILE",
    "ENFILE", "ENOTSUP", "EOPNOTSUPP", "EMLINK", "ENOSYS", "EXDEV", "EPIPE", "EAGAIN",
    "EADDRINUSE", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EROFS", "ENAMETOOLONG",
  ]);
  return [...codes].filter((c) => !/^API_\d+$/.test(c) && !ERRNO.has(c)).sort();
}

test("源码里抛出的每个错误码都在 ERROR_CODES 里登记（新增码必须同时写说明）", () => {
  const missing = collectCodes().filter((c) => !ERROR_CODES[c]);
  assert.deepEqual(missing, [], `这些码没有登记：${missing.join(", ")}`);
});

test("ERROR_CODES 里没有僵尸条目（登记了但源码根本不抛）", () => {
  const emitted = new Set(collectCodes());
  const zombies = Object.keys(ERROR_CODES).filter((c) => !emitted.has(c) && !/^API_\d+$/.test(c));
  // API_400/429/500 是动态码的示例，保留
  assert.deepEqual(zombies, [], `这些码已经不再抛出，删掉或补回抛点：${zombies.join(", ")}`);
});

test("每个错误码都要有非空的「含义」和「该怎么做」", () => {
  for (const [code, v] of Object.entries(ERROR_CODES)) {
    assert.ok(v.text && v.text.length >= 4, `${code} 缺 text`);
    assert.ok(v.fix && v.fix.length >= 4, `${code} 缺 fix（agent 靠它决定重试还是改参数）`);
  }
});

test("describeErrorCode 对未知码返回 null（不编造说明）", () => {
  assert.equal(describeErrorCode("NO_SUCH_CODE"), null);
  assert.equal(describeErrorCode("NO_TOKEN").text.length > 0, true);
});

test("help --json 里能查到错误码总表", async () => {
  const { helpPayload } = await import("../src/cli.js");
  const payload = helpPayload();
  assert.ok(payload.errorCodes, "help --json 必须带 errorCodes");
  // 逐一对齐：少了任意一个码都要红（以前只卡 >= 40，少 28 个也发现不了）
  const { ERROR_CODES } = await import("../src/errors.js");
  assert.deepEqual(
    Object.keys(payload.errorCodes).sort(),
    Object.keys(ERROR_CODES).sort(),
    "help --json 的错误码总表必须与源码一致",
  );
  assert.equal(payload.errorCodes.NO_SELLING.fix.includes("--selling"), true);
});
