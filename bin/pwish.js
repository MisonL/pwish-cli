#!/usr/bin/env node
import { main } from "../src/cli.js";
import { UserError } from "../src/config.js";
import { ApiError } from "../src/api.js";
import { runUpgradeCheck } from "../src/upgrade.js";

try {
  const code = await main(process.argv.slice(2));
  process.exitCode = code ?? 0;
} catch (err) {
  if (err instanceof UserError) {
    process.stderr.write(`\u001b[31m✗ ${err.message}\u001b[0m\n`);
    if (err.hint) process.stderr.write(`${err.hint}\n`);
    // 未登录 → 3；「没找到」属于任务层面失败 → 1；其余是参数/用法错误 → 2
    const TASK_LEVEL = new Set(["NOT_FOUND", "NO_RESULT"]);
    process.exitCode = err.code === "NO_TOKEN" ? 3 : TASK_LEVEL.has(err.code) ? 1 : 2;
  } else if (err instanceof ApiError) {
    process.stderr.write(`\u001b[31m✗ ${err.message}\u001b[0m\n`);
    if (process.env.PWISH_DEBUG) process.stderr.write(`${JSON.stringify(err.payload, null, 2)}\n`);
    process.exitCode = err.code === "UNAUTHORIZED" || err.code === "NO_TOKEN" ? 3 : 1;
  } else {
    process.stderr.write(`\u001b[31m✗ ${err?.message || err}\u001b[0m\n`);
    if (process.env.PWISH_DEBUG) process.stderr.write(`${err?.stack}\n`);
    process.exitCode = 1;
  }
} finally {
  // 自动升级放在命令跑完之后：不拖慢正常执行，且装完是「下次运行生效」。
  // 纯本地/瞬时命令（--version、help、models 等）跳过，避免为一次版本查询多等一次网络。
  const argv = process.argv.slice(2);
  const first = argv[0] || "help";
  const instant = new Set(["--version", "-v", "--help", "-h", "help", "models", "skill", "logout"]);
  const skip = instant.has(first) || argv.includes("--version");
  if (!skip) {
    try {
      const result = await runUpgradeCheck();
      if (result?.notice) process.stderr.write(`\u001b[2m${result.notice}\u001b[0m\n`);
    } catch {
      /* 升级检查永远不影响命令本身的退出码 */
    }
  }
}
