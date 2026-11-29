import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const BIN = path.join(import.meta.dirname, "..", "bin", "pwish.js");

const homes = [];
process.on("exit", () => {
  for (const dir of homes) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 清理失败不影响测试结论 */
    }
  }
});
function runCLI(args, env = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pw-home-"));
  homes.push(home);
  return spawnSync(process.execPath, [BIN, ...args], {
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, "config"), PWISH_NO_AUTO_UPGRADE: "1", ...env },
    encoding: "utf8",
  });
}

test("未登录时退出码是 3（脚本可据此区分未登录与参数错误）", () => {
  const res = runCLI(["quota"]);
  assert.equal(res.status, 3, res.stderr);
  assert.match(res.stderr, /尚未登录/);
});

test("参数错误退出码是 2", () => {
  const res = runCLI(["gen", "x", "-n", "0"]);
  assert.equal(res.status, 2, res.stderr);
  assert.match(res.stderr, /-n 必须是大于 0 的整数/);
});

test("NO_COLOR 关掉颜色，FORCE_COLOR 强制开", () => {
  const noColor = runCLI(["help"], { NO_COLOR: "1" });
  assert.ok(!noColor.stdout.includes("\u001b["), "NO_COLOR=1 时不应有转义码");

  const forced = runCLI(["help"], { FORCE_COLOR: "1", NO_COLOR: "" });
  assert.ok(forced.stdout.includes("\u001b["), "FORCE_COLOR=1 时应有转义码");
});

test("task 查不到 id 时退出码 1，且不会抛 ReferenceError", async () => {
  const { spawnSync } = await import("node:child_process");
  const path = await import("node:path");
  const bin = path.join(import.meta.dirname, "..", "bin", "pwish.js");
  const res = spawnSync(process.execPath, [bin, "task", "definitely-not-an-id"], {
    encoding: "utf8",
    env: { ...process.env, PWISH_TOKEN: "v2,10000001,482,0123456789abcdef0123456789abcdef", PWISH_API_BASE: process.env.PWISH_API_BASE || "http://127.0.0.1:1/api", PWISH_NO_AUTO_UPGRADE: "1" },
  });
  assert.equal(res.status, 1, `退出码应为 1，实际 ${res.status}\n${res.stdout}\n${res.stderr}`);
  assert.match(res.stdout, /未找到/);
  assert.doesNotMatch(res.stdout + res.stderr, /is not defined/, "不应出现未定义变量");
});

test("download 找不到时给出保留期提示，退出码 1", async () => {
  const { spawnSync } = await import("node:child_process");
  const path = await import("node:path");
  const bin = path.join(import.meta.dirname, "..", "bin", "pwish.js");
  const res = spawnSync(process.execPath, [bin, "download", "definitely-not-an-id"], {
    encoding: "utf8",
    env: { ...process.env, PWISH_TOKEN: "v2,10000001,482,0123456789abcdef0123456789abcdef", PWISH_API_BASE: "http://127.0.0.1:1/api", PWISH_NO_AUTO_UPGRADE: "1" },
  });
  assert.equal(res.status, 1, `退出码应为 1，实际 ${res.status}\n${res.stderr}`);
  // UserError 走 stderr（stdout 保持可管道化）
  assert.match(res.stderr, /只保留 1 小时/);
  assert.match(res.stderr, /pwish history/);
});

test("--json 模式下错误也输出机器可读 JSON（stdout），退出码不变", async () => {
  const { spawnSync } = await import("node:child_process");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const bin = path.join(import.meta.dirname, "..", "bin", "pwish.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-jsonerr-"));
  try {
    const res = spawnSync(process.execPath, [bin, "download", "no-such-id", "--json"], {
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: dir,
        PWISH_CONFIG_DIR: path.join(dir, "c"),
        PWISH_NO_AUTO_UPGRADE: "1",
        // 有 token 才会走到「找不到任务」这一步，否则先报未登录（3）
        PWISH_TOKEN: "v2,10000001,482,0123456789abcdef0123456789abcdef",
      },
    });
    assert.equal(res.status, 1, "找不到仍然是 1");
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.error.code, "NOT_FOUND");
    assert.match(payload.error.message, /没有找到/);
    assert.match(res.stderr, /没有找到/, "人看的版本仍在 stderr");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
