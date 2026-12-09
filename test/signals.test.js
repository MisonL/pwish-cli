import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import test from "node:test";

const BIN = fileURLToPath(new URL("../bin/pwish.js", import.meta.url));

/**
 * 起一个永不应答的 HTTP 服务：让命令卡在请求上，才有机会给它发信号。
 *
 * 返回的 `firstRequest` 用来等「子进程已经开始干活」——不能按固定毫秒数发信号：
 * 机器慢的时候 node 启动要 500ms+，信号会先于处理器注册到达，进程直接被内核杀掉，
 * 测试就变成在测操作系统而不是在测我们的处理逻辑（实测踩过）。
 */
async function hangingServer(t) {
  const sockets = new Set();
  let mark;
  const firstRequest = new Promise((r) => (mark = r));
  const server = createServer(() => mark());
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => {
    for (const s of sockets) s.destroy();
    server.close();
  });
  return { base: `http://127.0.0.1:${server.address().port}`, firstRequest };
}

async function runAndSignal(bin, args, env, signal, firstRequest) {
  const child = spawn(process.execPath, [bin, ...args], { env: { ...process.env, ...env } });
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  const done = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code, sig) => resolve({ code, sig, out, err }));
  });
  await firstRequest;
  child.kill(signal);
  return done;
}

const TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";

/**
 * Windows 上 `child.kill("SIGTERM")` 走的是 TerminateProcess：进程被直接终止，
 * JS 里的信号处理函数根本不会执行，退出码是 null 而不是 143。这不是代码缺陷，
 * 是平台不可测——真实场景里 Windows 的 Ctrl-C 产生 SIGINT，处理逻辑照样生效。
 * 所以这两个用例在 Windows 上跳过，并在 skip 原因里写清楚，别让它装成通过。
 */
const WIN_SKIP = process.platform === "win32" ? "Windows 的 child.kill 直接终止进程，信号处理函数不会执行" : false;

test("SIGTERM 也走中断处理：退出 143，并提示已建单任务", { skip: WIN_SKIP }, async (t) => {
  // 容器、CI、timeout 命令发的都是 TERM。不接的话进程被内核直接杀掉，
  // 用户拿不到任何线索，只能重跑——那会二次扣费。
  const { base, firstRequest } = await hangingServer(t);
  const res = await runAndSignal(
    BIN,
    ["whoami"],
    { PWISH_API_BASE: base, PWISH_TOKEN: TOKEN, PWISH_NO_AUTO_UPGRADE: "1" },
    "SIGTERM",
    firstRequest,
  );
  assert.equal(res.code, 143, `SIGTERM 退出码应为 143，实际 ${res.code}\n${res.err}`);
  assert.match(res.err, /已中断/, "应当有中断提示");
});

test("SIGINT 仍是 130，两种信号不混", { skip: WIN_SKIP }, async (t) => {
  const { base, firstRequest } = await hangingServer(t);
  const res = await runAndSignal(
    BIN,
    ["whoami"],
    { PWISH_API_BASE: base, PWISH_TOKEN: TOKEN, PWISH_NO_AUTO_UPGRADE: "1" },
    "SIGINT",
    firstRequest,
  );
  assert.equal(res.code, 130, `SIGINT 退出码应为 130，实际 ${res.code}\n${res.err}`);
});

test("--version 快路径：不进 main，也不受 --json 影响", async () => {
  const run = (args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, PWISH_NO_AUTO_UPGRADE: "1" } });
      let out = "";
      child.stdout.on("data", (d) => (out += d));
      child.on("exit", (code) => resolve({ code, out }));
    });
  // 快路径绕过 main，版本号直接从 package.json 读：必须和 package.json 完全一致，
  // 不能只断言「像版本号」——那样写成硬编码的 0.0.0 也能过
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  for (const flag of ["--version", "-v"]) {
    const r = await run([flag]);
    assert.equal(r.code, 0, `${flag} 退出码应为 0`);
    assert.equal(r.out, `pwish ${pkg.version}\n`, `${flag} 必须输出 package.json 里的版本`);
  }
});
