#!/usr/bin/env node
/**
 * 版本一致性守卫。
 *
 * 这个项目一天能发十几个版本，靠人工对齐 package.json / CHANGELOG / tag 迟早出事：
 * 之前就出现过「CHANGELOG 写了 0.21.3、README 的测试数量还是旧的」这种漏改。
 * 发布前必须能自动发现，而不是靠发完之后再补一个 0.21.3 的 docs 版本。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];

const version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

// 1) CHANGELOG 必须有当前版本的段落，且不能只有空行
const changelog = fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8");
// 不把版本号插进正则：拼正则就要处理转义，漏一个字符就是静默失配。逐行比对更直白
const lines = changelog.split("\n");
const heading = `## [${version}]`;
const at = lines.findIndex((l) => l.startsWith(heading));
if (at === -1) {
  problems.push(`CHANGELOG.md 缺少 ${version} 的段落（发布前必须写清楚改了什么）`);
} else {
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => l.startsWith("## "));
  const body = (end === -1 ? rest : rest.slice(0, end)).join("\n").trim();
  if (!body) problems.push(`CHANGELOG.md 的 ${version} 段落是空的`);
}

// 2) 文档必须写明测试数量，且不能明显少报（只做下限粗校验：
//    用例里有循环生成的，源码静态计数与运行器计数对不齐，硬比对会一直误报）
//
//    这段声明 0.34.5 从 README 搬到了 docs/development.md。当时守卫还在读 README，
//    正则匹配不到、claimed 为 null，于是整个 if 被静默跳过——守卫自己成了摆设，
//    谁也没发现。所以现在「找不到这段声明」也算失败，不能再靠搬家把它悄悄废掉。
const DEV_DOC = path.join(ROOT, "docs", "development.md");
const declared = fs.existsSync(DEV_DOC) ? fs.readFileSync(DEV_DOC, "utf8") : null;
const claimed = declared && declared.match(/node --test，(\d+) 个用例/);
const testFiles = fs.readdirSync(path.join(ROOT, "test")).filter((f) => f.endsWith(".test.js"));
if (testFiles.length === 0) problems.push("test/ 下没有测试文件");
if (!claimed) {
  problems.push(
    "docs/development.md 里找不到「npm test  # node --test，N 个用例」：测试数量守卫失去了作用点",
  );
} else {
  const count = Number(claimed[1]);
  if (!Number.isFinite(count) || count < 100) {
    problems.push(`docs/development.md 里的测试数量看起来不对：${claimed[1]}`);
  }
}

// 2.5) 文档里提到的 `npm run X` 必须真的存在于 package.json：
//  README 曾经写着 `npm run pack:size`，而脚本在 0.34.50 已改名为 pack:check——
//  用户照抄会得到 "Missing script"。改名时漏掉文档引用，只有这种反查能拦住。
{
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const scripts = new Set(Object.keys(pkg.scripts || {}));
  const docFiles = [
    "README.md",
    "AGENTS.md",
    "VERSIONING.md",
    path.join("docs", "development.md"),
    path.join("skill", "pwish", "SKILL.md"),
  ].filter((f) => fs.existsSync(path.join(ROOT, f)));
  for (const rel of docFiles) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    for (const m of text.matchAll(/npm run ([a-z][a-z:-]*)/g)) {
      if (!scripts.has(m[1])) {
        problems.push(`${rel} 提到 npm run ${m[1]}，但 package.json 里没有这个脚本`);
      }
    }
  }
}

// 3) engines 下界必须真的能跑（测试用了 import.meta.dirname 与 --test-timeout，都要 20.11+）
//    以前只比 minor，于是 >=8.11 放行、合法的 >=22.0 反而被拒
const engines = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).engines || {};
const m = String(engines.node || "").match(/(\d+)(?:\.(\d+))?/);
const major = m ? Number(m[1]) : 0;
const minor = m ? Number(m[2] || 0) : 0;
const MIN = { major: 20, minor: 11 };
if (major < MIN.major || (major === MIN.major && minor < MIN.minor)) {
  problems.push(
    `package.json engines.node=${engines.node} 太低：测试用到 import.meta.dirname / --test-timeout（需 >=${MIN.major}.${MIN.minor}）`,
  );
}

if (problems.length) {
  console.error(`✗ 版本一致性检查失败（${problems.length} 项）`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`✓ 版本一致性通过（${version}）`);
