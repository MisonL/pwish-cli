import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { helpPayload, TOOLS } from "../src/cli.js";

/**
 * `help --json` 的价值全在「它和真实注册表一致」。
 * 手抄一份命令清单一定会烂掉，所以这里从源码把 switch 的 case 抓出来逐条比对。
 */

const ROOT = path.join(import.meta.dirname, "..");
const cli = fs.readFileSync(path.join(ROOT, "src", "cli.js"), "utf8");

/** main() 里 switch 注册的全部命令名（含别名）。 */
function registeredCommands() {
  const start = cli.indexOf("export async function main(");
  const body = cli.slice(start);
  const switchAt = body.indexOf("switch (cmd)");
  const end = body.indexOf("default:", switchAt);
  const block = body.slice(switchAt, end);
  return [...block.matchAll(/case "([a-z0-9-]+)":/g)].map((m) => m[1]);
}

test("help --json 覆盖 switch 里注册的每一个命令", () => {
  const payload = helpPayload();
  const names = new Set(payload.commands.map((c) => c.name));
  const aliases = payload.aliases;
  const missing = registeredCommands().filter((cmd) => !names.has(cmd) && !aliases[cmd]);
  assert.deepEqual(missing, [], `这些命令已注册但没进 help --json：${missing.join(", ")}`);
});

test("别名都指向真实命令，且没有自我循环", () => {
  const payload = helpPayload();
  const names = new Set(payload.commands.map((c) => c.name));
  for (const [alias, target] of Object.entries(payload.aliases)) {
    assert.ok(names.has(target), `别名 ${alias} 指向了不存在的命令 ${target}`);
    assert.notEqual(alias, target, `别名 ${alias} 指向自己`);
    // 别名不能同时是一个「正式命令」的键（否则 JSON 里同一名字有两种身份）
    assert.ok(!names.has(alias) || aliases[alias] !== alias, `${alias} 既是命令又是别名`);
  }
});

test("14 个图片工具都在，且输出扩展名与 TOOLS 一致", () => {
  const payload = helpPayload();
  const tools = payload.commands.filter((c) => c.group === "tool");
  assert.equal(tools.length, Object.keys(TOOLS).length);
  for (const t of tools) {
    const declared = TOOLS[t.name].ext || null;
    assert.equal(t.outputExt, declared, `${t.name} 的 outputExt 与 TOOLS 不一致`);
  }
});

test("载荷里的版本号与 package.json 一致", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(helpPayload().version, pkg.version);
});

test("退出码表覆盖文档里承诺的每一个码", () => {
  // 必须给比较器：默认 sort() 按字符串排，130 会排到 2 前面
  const codes = Object.keys(helpPayload().exitCodes).map(Number).sort((a, b) => a - b);
  // 130 = Ctrl-C 中断，143 = SIGTERM。下面的新用例做了双向比对，
  // 这里保留是为了让「码集合变了」立刻可见
  assert.deepEqual(codes, [0, 1, 2, 3, 4, 5, 7, 130, 143]);

  // README 的退出码表也是同一套，别一处改了一处忘
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  const table = readme.slice(readme.indexOf("## 退出码"), readme.indexOf("**命令抛出错误时"));
  for (const code of codes) {
    assert.ok(new RegExp(`\\| ${code} \\|`).test(table), `README 退出码表缺少 ${code}`);
  }
});

test("预留功能在 JSON 里明确标成未实现，不让脚本误以为能用", () => {
  const payload = helpPayload();
  const planned = payload.commands.filter((c) => c.implemented === false).map((c) => c.name);
  assert.deepEqual(planned.sort(), ["collage", "shadow", "video"]);
  for (const name of planned) {
    assert.match(payload.commands.find((c) => c.name === name).summary, /未实现/);
  }
});

test("每个命令都有可用的 usage，且 help <cmd> 能给出它", async () => {
  const { helpPayload, commandHelp, help } = await import("../src/cli.js");
  const payload = helpPayload();
  const missing = payload.commands.filter((c) => !c.usage);
  assert.deepEqual(missing.map((c) => c.name), [], "每个命令都必须有 usage（agent 靠它拼命令）");

  for (const name of ["gen", "cutout", "batch", "download", "suite"]) {
    const d = commandHelp(name);
    assert.ok(d, `${name} 应有单命令帮助`);
    assert.ok(d.usage.startsWith(`pwish ${name}`), `${name} 的 usage 应以 pwish ${name} 开头：${d.usage}`);
  }
  assert.equal(commandHelp("nosuchcmd"), null, "未知命令返回 null 而不是编一个");
  void help;
});

test("单命令帮助的 flags 与参数解析器认识的一致（不能写了解析不了的选项）", async () => {
  const { helpPayload } = await import("../src/cli.js");
  const { parseArgs } = await import("../src/args.js");
  for (const cmd of helpPayload().commands) {
    for (const flag of cmd.flags || []) {
      if (!flag.startsWith("--") && !flag.startsWith("-")) continue;
      const name = flag.split(/[\s/=]/)[0];
      // 带值的长选项要能被解析（给个值），纯开关也能
      assert.doesNotThrow(
        () => parseArgs([cmd.name, name, "x"]),
        `${cmd.name} 的选项 ${name} 在帮助里出现，但解析器不认识`,
      );
    }
  }
});

test("用法与示例里出现的每个选项，都必须在 flags 里列出", async () => {
  const { COMMAND_CATALOG } = await import("../src/help.js");
  // 全局选项任何命令都能用，不必逐个重复
  const GLOBAL = new Set(["--json", "--out", "-o", "--force", "--quiet", "--dry-run", "--timeout", "--no-download"]);
  const gaps = [];
  for (const [name, c] of Object.entries(COMMAND_CATALOG)) {
    const declared = new Set(GLOBAL);
    for (const f of c.flags || []) for (const x of f.match(/--?[a-z][a-z-]*/g) || []) declared.add(x);
    const mentioned = new Set();
    for (const src of [c.usage || "", ...(c.examples || [])]) {
      for (const m of src.matchAll(/--?[a-z][a-z-]*/g)) mentioned.add(m[0]);
    }
    for (const f of mentioned) if (!declared.has(f)) gaps.push(`${name} 的 ${f}`);
  }
  // 文档让人「用 pwish help <cmd> 看该命令支持的选项」，少列一个就等于藏起来
  assert.deepEqual(gaps, [], `这些选项只出现在用法里、没进选项表：${gaps.join("、")}`);
});

/**
 * 用花括号配对切出每个顶层函数的完整函数体。
 *
 * 不能用「从函数头切到下一个 function」那种近似切法：中间夹着的箭头函数、
 * 嵌套回调会让切片跨过多个命令，把别人的选项算到你头上。
 */
function functionBodies(src) {
  const out = new Map();
  const re = /^(?:export )?(?:async )?function (\w+)\(/gm;
  let m;
  while ((m = re.exec(src))) {
    const open = src.indexOf("{", m.index);
    let depth = 0;
    let end = open;
    for (let i = open; i < src.length; i += 1) {
      if (src[i] === "{") depth += 1;
      else if (src[i] === "}") {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    out.set(m[1], src.slice(m.index, end + 1));
  }
  return out;
}

function flagsUsedIn(body) {
  const flags = new Set();
  for (const m of body.matchAll(/args\.flags\["([a-z-]+)"\]/g)) flags.add(`--${m[1]}`);
  for (const m of body.matchAll(/args\.flags\.([a-zA-Z]+)/g)) {
    flags.add(`--${m[1].replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
  }
  return flags;
}

test("代码里认的每个选项，都要在 help <命令> 的选项表里出现", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { COMMAND_CATALOG } = await import("../src/help.js");
  const src = fs.readFileSync(path.join(import.meta.dirname, "../src/cli.js"), "utf8");
  const bodies = functionBodies(src);
  // 命令函数 → 目录键。新增命令时这里要跟着加，否则新命令的选项无人看守
  const MAP = {
    cmdLogin: "login",
    cmdWhoami: "whoami",
    cmdQuota: "quota",
    cmdModels: "models",
    cmdSkill: "skill",
    cmdBatch: "batch",
    cmdGen: "gen",
    cmdSuite: "suite",
    cmdDetail: "detail",
    cmdTask: "task",
    cmdHistory: "history",
    cmdShow: "show",
    cmdDownload: "download",
    cmdQueue: "queue",
  };
  const GLOBAL = new Set(["--json", "--out", "-o", "--force", "--quiet", "--dry-run", "--timeout", "--no-download"]);
  const gaps = [];
  for (const [fn, cmd] of Object.entries(MAP)) {
    const body = bodies.get(fn);
    assert.ok(body, `找不到 ${fn}（函数改名了？同步更新 MAP）`);
    assert.ok(COMMAND_CATALOG[cmd], `目录里没有 ${cmd}`);
    const declared = new Set(GLOBAL);
    for (const f of COMMAND_CATALOG[cmd].flags || []) {
      for (const x of f.match(/--?[a-z][a-z-]*/g) || []) declared.add(x);
    }
    for (const f of flagsUsedIn(body)) {
      if (GLOBAL.has(f) || declared.has(f)) continue;
      // 单字母写法与长短写法视为同一开关：--s ≈ -s
      if (f.length === 3 && declared.has(`-${f.slice(2)}`)) continue;
      if (!f.startsWith("--") && declared.has(`--${f.slice(1)}`)) continue;
      gaps.push(`${cmd} 的 ${f}`);
    }
  }
  assert.deepEqual(gaps, [], `这些选项代码认、帮助不认：${gaps.join("、")}`);
});

test("README 的退出码表与 help --json 的 exitCodes 一致（本次就是这么漂的）", async () => {
  // 加了退出码 130 只改了 README、忘了 help --json，脚本按 help 判断就会漏掉中断。
  // 两边必须在同一份契约上。
  const fs = await import("node:fs");
  const path = await import("node:path");
  const readme = fs.readFileSync(path.join(import.meta.dirname, "..", "README.md"), "utf8");
  const section = readme.split("| 码 | 含义 |")[1];
  assert.ok(section, "README 里应当有退出码表");
  const table = section.split("\n").slice(0, 14);
  const fromReadme = table
    .map((line) => /^\|\s*(\d+)\s*\|/.exec(line))
    .filter(Boolean)
    .map((m) => Number(m[1]))
    .sort((a, b) => a - b);

  const { main } = await import("../src/cli.js");
  let out = "";
  const { setSink } = await import("../src/output.js");
  setSink((c) => {
    out += c;
  });
  try {
    await main(["help", "--json"]);
  } finally {
    setSink(null);
  }
  const fromHelp = Object.keys(JSON.parse(out).exitCodes)
    .map(Number)
    .sort((a, b) => a - b);

  assert.deepEqual(fromReadme, fromHelp, "README 与 help --json 的退出码必须一致");
});
