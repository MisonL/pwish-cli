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


/**
 * 起一个「可达但没有这个 id」的假接口。
 * 之前这些用例把 API 指向不可达主机（127.0.0.1:1），本意是「查不到」，
 * 实际测的是「网络失败」——两件事的输出应当不同，不能混着测。
 */

/** 异步跑 CLI：spawnSync 会阻塞事件循环，同进程的假服务就永远回不了包。 */
async function runCLIAsync(args, env) {
  const { spawn } = await import("node:child_process");
  const path = await import("node:path");
  const bin = path.join(import.meta.dirname, "..", "bin", "pwish.js");
  return new Promise((resolve) => {
    // stdin 必须显式断开：否则子进程会继承测试进程的 stdin，
    // 读 stdin 的命令（如 gen 无提示词时）会一直等，测试挂死
    const child = spawn(process.execPath, [bin, ...args], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

async function startEmptyApi() {
  const http = await import("node:http");
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    // 站点对不存在/过期的 id 返回占位对象，不是 HTTP 错误
    res.end(JSON.stringify({ status: 15021, message: "task not found", data: {} }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}/api`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

test("task 查不到合法 id 时退出码 1，且不会抛 ReferenceError", async () => {
  const api = await startEmptyApi();
  const res = await runCLIAsync(["task", "11111111-1111-4111-8111-111111111111"], {
    PWISH_TOKEN: "v2,10000001,482,0123456789abcdef0123456789abcdef",
    PWISH_API_BASE: api.base,
    PWISH_NO_AUTO_UPGRADE: "1",
  });
  await api.close();
  assert.equal(res.status, 1, `退出码应为 1，实际 ${res.status}\n${res.stdout}\n${res.stderr}`);
  assert.match(res.stdout, /未找到/);
  assert.doesNotMatch(res.stdout + res.stderr, /is not defined/, "不应出现未定义变量");
});

test("download 找不到时给出保留期提示，退出码 1", async () => {
  const api = await startEmptyApi();
  const res = await runCLIAsync(["download", "00000000-0000-4000-8000-000000000000"], {
    PWISH_TOKEN: "v2,10000001,482,0123456789abcdef0123456789abcdef",
    PWISH_API_BASE: api.base,
    PWISH_NO_AUTO_UPGRADE: "1",
  });
  await api.close();
  assert.equal(res.status, 1, `退出码应为 1，实际 ${res.status}\n${res.stderr}`);
  // UserError 走 stderr（stdout 保持可管道化）
  assert.match(res.stderr, /只保留 1 小时/);
  assert.match(res.stderr, /pwish history/);
});

test("--json 模式下错误也输出机器可读 JSON（stdout），退出码不变", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-jsonerr-"));
  try {
    const api = await startEmptyApi();
    const res = await runCLIAsync(["download", "00000000-0000-4000-8000-000000000001", "--json"], {
      HOME: dir,
      PWISH_CONFIG_DIR: path.join(dir, "c"),
      PWISH_API_BASE: api.base,
      PWISH_NO_AUTO_UPGRADE: "1",
      // 有 token 才会走到「找不到任务」这一步，否则先报未登录（3）
      PWISH_TOKEN: "v2,10000001,482,0123456789abcdef0123456789abcdef",
    });
    await api.close();
    assert.equal(res.status, 1, `找不到仍然是 1\n${res.stdout}\n${res.stderr}`);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.error.code, "NOT_FOUND");
    assert.match(payload.error.message, /没有找到/);
    assert.match(res.stderr, /没有找到/, "人看的版本仍在 stderr");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("--json=true 与 --json 一样输出错误 JSON；-- 之后的 --json 不算", async () => {
  const repo = await import("node:path");
  const bin = repo.join(import.meta.dirname, "..", "bin", "pwish.js");
  const env = { PWISH_TOKEN: "", PWISH_CONFIG_DIR: "/tmp/pwish-json-none", PWISH_NO_AUTO_UPGRADE: "1" };

  const inline = await runCLIAsync(["gen", "--json=true"], env);
  assert.equal(inline.status, 2);
  assert.ok(inline.stdout.trim().startsWith("{"), `--json=true 也要有 JSON，实际 stdout=${JSON.stringify(inline.stdout)}`);
  assert.equal(JSON.parse(inline.stdout).error.code, "NO_PROMPT", "--json=true 时错误码必须与真实原因一致");

  const off = await runCLIAsync(["gen", "--json=0"], env);
  assert.equal(off.stdout.trim(), "", "--json=0 是关闭，不该输出 JSON");

  // `--` 之后是位置参数：不是 json 开关（用本地就失败的命令，别触网）
  const positional = await runCLIAsync(["gen", "--", "--json"], env);
  assert.doesNotMatch(positional.stdout, /^\s*\{/, "位置参数 --json 不该被当成开关");
  // 它被当成提示词的取值：没登录所以退 3（不是「参数错 2」），关键是 stdout 别出 JSON
  assert.equal(positional.status, 3, "位置参数 --json 当提示词用，没登录退 3");
});

test("额度不足退 5（不是参数错误 2）：改参数重试不会变好", async (t) => {
  // 起因：QUOTA_EXCEEDED 是 UserError，落进了「参数或用法错误 2」——
  // 脚本看到 2 会去改参数，而真正该做的是换模型/等次日。
  const { exitCodeForError } = await import("../src/errors.js");
  const { ApiError } = await import("../src/api.js");
  const mk = (code) => ({ constructor: { name: "UserError" }, code });
  assert.equal(exitCodeForError(mk("QUOTA_EXCEEDED")), 5);
  assert.equal(exitCodeForError(mk("UNKNOWN_FLAG")), 2, "真正的用法错误仍是 2");
  assert.equal(exitCodeForError(new ApiError("算粒不足", { status: 200, code: "CREDIT_NOT_ENOUGH" })), 5);
  assert.equal(exitCodeForError(new ApiError("服务端 500", { status: 500, code: "BAD_RESPONSE" })), 1);
  assert.equal(exitCodeForError(mk("NO_TOKEN")), 3);
  assert.equal(exitCodeForError(new ApiError("找不到", { code: "NOT_FOUND" })), 1);
});

test("参数写错要报 2，不能被「未登录 3」掩盖（校验顺序）", async () => {
  // 起因：--mode / --ratio / --limit 的校验排在 clientFromConfig 之后，没登录时
  // 用户看到的是「未登录」而不是「参数写错」，脚本按 3 去重新登录，白折腾一圈
  const { main } = await import("../src/cli.js");
  const { UserError } = await import("../src/config.js");
  const { exitCodeForError } = await import("../src/errors.js");

  // 没有 token（setup 已清空）：参数错必须仍然是 2
  for (const argv of [
    ["gen", "一只猫", "--ratio", "99:1"],
    ["gen", "一只猫", "--mode", "weird"],
    ["history", "--limit", "abc"],
    ["history", "--limit", "0"],
  ]) {
    let caught = null;
    try {
      await main(argv);
    } catch (err) {
      caught = err;
    }
    assert.ok(caught, `${argv.join(" ")} 应当抛错`);
    const code = exitCodeForError(caught);
    assert.equal(code, 2, `${argv.join(" ")} 应当退 2（用法错），实际 ${code}：${caught.message}`);
    assert.ok(caught instanceof UserError);
    assert.doesNotMatch(caught.message, /未登录|NO_TOKEN/, `不该被登录态掩盖：${caught.message}`);
  }
});

test("--json 的错误信封带 hint（脚本看不到 stderr 也能拿到修复建议）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-hint-"));
  const img = path.join(dir, "a.png");
  fs.writeFileSync(img, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]));
  const env = {
    HOME: dir,
    PWISH_CONFIG_DIR: path.join(dir, "cfg"),
    PWISH_API_BASE: "http://127.0.0.1:1/api",
    PWISH_NO_AUTO_UPGRADE: "1",
    PWISH_TOKEN: "v2,10000001,482,0123456789abcdef0123456789abcdef",
  };
  try {
    // detail 缺 --selling：NO_SELLING 带 hint
    const res = await runCLIAsync(["detail", "-i", img, "--json"], env);
    assert.equal(res.status, 2);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.error.code, "NO_SELLING");
    assert.match(payload.error.hint || "", /--selling/, `hint 要带上修复建议：${res.stdout}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
