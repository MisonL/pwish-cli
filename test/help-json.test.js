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
  const codes = Object.keys(helpPayload().exitCodes).map(Number).sort();
  assert.deepEqual(codes, [0, 1, 2, 3, 4, 7]);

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
