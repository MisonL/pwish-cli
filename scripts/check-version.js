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
const sectionMatch = changelog.match(new RegExp(`^## \\[${version.replace(/\./g, "\\.")}\\][^\\n]*$`, "m"));
if (!sectionMatch) {
  problems.push(`CHANGELOG.md 缺少 ${version} 的段落（发布前必须写清楚改了什么）`);
} else {
  const after = changelog.slice(sectionMatch.index + sectionMatch[0].length);
  const body = after.split(/^## /m)[0].trim();
  if (!body) problems.push(`CHANGELOG.md 的 ${version} 段落是空的`);
}

// 2) README 必须写明测试数量，且不能明显少报（只做下限粗校验：
//    用例里有循环生成的，源码静态计数与运行器计数对不齐，硬比对会一直误报）
const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
const claimed = readme.match(/node --test，(\d+) 个用例/);
const testFiles = fs.readdirSync(path.join(ROOT, "test")).filter((f) => f.endsWith(".test.js"));
if (claimed) {
  const count = Number(claimed[1]);
  if (!Number.isFinite(count) || count < 100) {
    problems.push(`README 里的测试数量看起来不对：${claimed[1]}`);
  }
  if (testFiles.length === 0) problems.push("test/ 下没有测试文件");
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
