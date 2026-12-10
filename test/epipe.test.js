import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const BIN = fileURLToPath(new URL("../bin/pwish.js", import.meta.url));

/** 跑一次 pwish；closeStdout 时立刻销毁读端，模拟 `pwish ... | head -1` 提前退出。 */
function run(args, { closeStdout = false, configDir }) {
  return new Promise((resolve) => {
    const env = { ...process.env, PWISH_CONFIG_DIR: configDir, PWISH_NO_AUTO_UPGRADE: "1" };
    delete env.PWISH_TOKEN; // 未登录：稳定拿到 UNAUTHORIZED / NO_TOKEN 的失败路径
    const child = spawn(process.execPath, [BIN, ...args], { stdio: ["ignore", "pipe", "pipe"], env });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    if (closeStdout) child.stdout.destroy();
    child.on("exit", (code) => resolve({ code, err }));
  });
}

test("输出被管道截断时，退出码仍然是命令真实结果", async (t) => {
  // 起因：bin/pwish.js 的 EPIPE 处理器原来直接 process.exit(0)。
  // 于是 `pwish history --json | head -1` 在未登录时退出 0——脚本会以为成功了。
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), "pw-epipe-"));
  t.after(() => fs.rmSync(cfg, { recursive: true, force: true }));

  const normal = await run(["history", "--json"], { configDir: cfg });
  assert.equal(normal.code, 3, `未登录应退出 3，实际 ${normal.code}\n${normal.err}`);

  const truncated = await run(["history", "--json"], { closeStdout: true, configDir: cfg });
  assert.equal(truncated.code, 3, `读端关闭时也必须退出 3，实际 ${truncated.code}\n${truncated.err}`);

  // 成功的命令被截断仍然是 0，不能反过来把成功变成失败
  const ok = await run(["--version"], { closeStdout: true, configDir: cfg });
  assert.equal(ok.code, 0, `--version 被截断应仍是 0，实际 ${ok.code}`);

  // 非 --json 路径（只写 stderr）本来就是对的，加一条防回归
  const plain = await run(["whoami"], { closeStdout: true, configDir: cfg });
  assert.equal(plain.code, 3, `whoami 被截断应退出 3，实际 ${plain.code}`);
});
