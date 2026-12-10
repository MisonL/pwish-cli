#!/usr/bin/env node
import fs from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// --version 的快路径：只读 package.json，不加载 src/cli.js 那张模块图（实测 147ms）。
// 只有「单独一个 --version/-v」走这里；和别的参数混用时仍交给 main，语义不变。
{
  const argv = process.argv.slice(2);
  if (argv.length === 1 && (argv[0] === "--version" || argv[0] === "-v")) {
    process.stdout.write(`pwish ${require("../package.json").version}\n`);
    process.exit(0);
  }
}

// EPIPE 要在任何输出之前挂上：`pwish models | head -1` 会先触发
const { main } = await import("../src/cli.js");
const { UserError } = await import("../src/config.js");
const { ApiError } = await import("../src/api.js");
const { runUpgradeCheck } = await import("../src/upgrade.js");
const { dim, red, yellow, reset, isJsonMode, isQuiet } = await import("../src/output.js");
const { liveTaskIds } = await import("../src/tasks.js");
const { runInterruptHook } = await import("../src/interrupt.js");

/** --json 时错误也要机器可读：stdout 输出 {error:{code,message}}，人看的版本仍走 stderr。 */
function jsonError(err) {
  // 判据来自解析后的 flags：`--json=true` 也算，`-- --json`（位置参数）不算
  if (!isJsonMode()) return;
  const payload = {
    error: {
      code: err?.code || err?.name || "ERROR",
      message: String(err?.message || err),
      ...(err?.taskIds ? { taskIds: err.taskIds } : {}),
    },
  };
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

/**
 * Ctrl-C：中断前把已建单的任务 id 打出来。
 *
 * 以前直接退出，用户手上什么都没有——任务还在服务端跑、额度也扣了，
 * 想取回只能重跑（二次扣费）。这里只打印线索，不做任何网络请求。
 */
let interrupted = false;
// `pwish models | head -1` 这类管道会在读端关闭后触发 EPIPE。
// 没有监听器时按未捕获异常处理，会打出一段带安装路径的堆栈（不是崩溃原因，纯噪音）。
process.stdout.on("error", (e) => {
  // 这里不能 exit(0)：退出码还没算出来（命令可能正在失败），提前按成功退出会让
  // `pwish history --json | head -1` 把 UNAUTHORIZED 报成 0——脚本拿到假绿。
  // 只吞掉 EPIPE，退出码照旧由命令自己的结果决定。
  if (e.code !== "EPIPE") throw e;
});
process.stderr.on("error", (e) => {
  // 同理：`2>&1 | head` 会让 stderr 也撞 EPIPE，别把它变成一段带安装路径的堆栈
  if (e.code !== "EPIPE") throw e;
});

/**
 * 中断/终止：把已建单的任务 id 打出来再退出。
 *
 * SIGTERM 也要接：容器、CI、`timeout` 命令、进程管理器发的都是 TERM，不是 INT。
 * 不接的话进程直接被内核杀掉，用户手上什么都没有，只能重跑（二次扣费）。
 * 退出码按惯例分开：INT = 130、TERM = 143（128 + 信号号）。
 */
/**
 * 信号处理里必须用同步写。
 *
 * 管道上的 `process.stdout.write` 是异步刷的，紧接着 `process.exit()` 会把还没
 * flush 的部分直接丢掉——被中断时最该看到的 task id 恰好可能只剩半截。
 */
function writeSyncAll(fd, text) {
  const buf = Buffer.from(text, "utf8");
  let off = 0;
  while (off < buf.length) {
    try {
      off += fs.writeSync(fd, buf, off, buf.length - off);
    } catch {
      return; // 写不出去（EPIPE/EAGAIN）也不能挡住退出
    }
  }
}

function onSignal(exitCode) {
  if (interrupted) process.exit(exitCode); // 第二次连按就硬退
  interrupted = true;
  // 先把批量的处理清单落盘：中断时已经成功的那些必须记账，否则重跑会重复扣额度
  runInterruptHook();
  const ids = liveTaskIds();
  // --json 下 stdout 必须是它能解析的东西：只退出不输出，脚本会拿到空字符串
  if (isJsonMode()) {
    writeSyncAll(1, `${JSON.stringify({ error: { code: "INTERRUPTED", message: "已中断", taskIds: ids } })}\n`);
  }
  writeSyncAll(2, `\n${yellow}! 已中断${reset}\n`);
  if (ids.length) {
    writeSyncAll(2, `  这些任务已在服务端创建（额度已扣），稍后可用 \`pwish task <id>\` 取回：\n`);
    for (const id of ids) writeSyncAll(2, `    ${id}\n`);
    writeSyncAll(2, `  ${dim}注意：直接重跑会把同样的图再建一遍任务、再扣一次额度${reset}\n`);
  } else {
    writeSyncAll(2, "  没有已创建的任务。\n");
  }
  process.exit(exitCode);
}

process.on("SIGINT", () => onSignal(130));
process.on("SIGTERM", () => onSignal(143));

/**
 * PWISH_DEBUG 会把接口响应体整个打到终端。响应体里可能出现 credential、
 * access_key_secret、security_token 这类字段（授权接口的成功体就带），
 * 一旦被网关包装进错误体就会原样进 CI 日志。按字段名脱敏，不赌服务端形状。
 */
function redact(value, depth = 0) {
  if (depth > 6 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = /secret|token|password|authorization|credential/i.test(k) ? "***" : redact(v, depth + 1);
  }
  return out;
}

try {
  const code = await main(process.argv.slice(2));
  process.exitCode = code ?? 0;
} catch (err) {
  jsonError(err);
  if (err instanceof UserError) {
    process.stderr.write(`${red}✗ ${err.message}${reset}\n`);
    if (err.hint) process.stderr.write(`${err.hint}\n`);
    // 未登录 → 3；「没找到」属于任务层面失败 → 1；其余是参数/用法错误 → 2
    const TASK_LEVEL = new Set(["NOT_FOUND", "NO_RESULT"]);
    process.exitCode = err.code === "NO_TOKEN" ? 3 : TASK_LEVEL.has(err.code) ? 1 : 2;
  } else if (err instanceof ApiError) {
    process.stderr.write(`${red}✗ ${err.message}${reset}\n`);
    if (process.env.PWISH_DEBUG) process.stderr.write(`${JSON.stringify(redact(err.payload), null, 2)}\n`);
    process.exitCode = err.code === "UNAUTHORIZED" || err.code === "NO_TOKEN" ? 3 : 1;
  } else {
    process.stderr.write(`${red}✗ ${err?.message || err}${reset}\n`);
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
      // 走 --quiet 时不要绕过 output 层直接写 stderr：脚本只要结果，提示是噪音
      if (result?.notice && !isQuiet()) process.stderr.write(`${dim}${result.notice}${reset}\n`);
    } catch {
      /* 升级检查永远不影响命令本身的退出码 */
    }
  }
}
