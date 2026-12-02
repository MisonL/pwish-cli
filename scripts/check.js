#!/usr/bin/env node
/**
 * 零依赖自检：语法、未使用 import、硬编码凭证、stdout/stderr 卫生。
 * 用法：node scripts/check.js
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_DIRS = ["src", "bin", "scripts"];
const problems = [];

/** 不限扩展名的递归列举（skill/ 下是 .md，和 walk 的 .js 过滤不兼容）。 */
function walkAll(dir) {
  const out = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walkAll(rel));
    else out.push(rel);
  }
  return out;
}

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    // 统一用 `/`：Windows 上 path.join 给的是反斜杠，会让后面 startsWith("src/") 之类的判断失效
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walk(rel));
    else if (entry.name.endsWith(".js")) out.push(rel);
  }
  return out;
}

const files = SRC_DIRS.flatMap((d) => (fs.existsSync(path.join(ROOT, d)) ? walk(d) : []));

for (const file of files) {
  const abs = path.join(ROOT, file);
  const source = fs.readFileSync(abs, "utf8");

  // 1. 语法
  try {
    execFileSync(process.execPath, ["--check", abs], { stdio: "pipe" });
  } catch (err) {
    problems.push(`${file}: 语法错误\n${err.stderr?.toString().split("\n")[0] ?? err.message}`);
    continue;
  }

  // 2. 未使用的 import
  const importRe = /import\s+(?:\{([^}]*)\}|(\w+))\s+from\s+["'][^"']+["']/g;
  for (const m of source.matchAll(importRe)) {
    const names = m[1]
      ? m[1].split(",").map((n) => n.trim().split(/\s+as\s+/).pop()).filter(Boolean)
      : [m[2]];
    const rest = source.slice(m.index + m[0].length);
    for (const name of names) {
      if (!new RegExp(`\\b${name}\\b`).test(rest)) problems.push(`${file}: 未使用的 import 「${name}」`);
    }
  }

  // 3. 硬编码凭证（v2,<uid>,<pid>,<hex>）
  const secret = source.match(/v2,\d{5,},\d+,[0-9a-f]{16,}/);
  if (secret) problems.push(`${file}: 疑似硬编码 token「${secret[0].slice(0, 12)}…」`);

  // 4. 直接用 console.* 而非 output 层（脚本与 bin 除外）
  if (file.startsWith("src/") && file !== "src/output.js") {
    if (/\bconsole\.(log|info)\b/.test(source)) problems.push(`${file}: 请用 output.js 而非 console.log`);
  }

  // 5. src 里不该直接 process.exit（退出码统一由 bin/pwish.js 决定）
  if (file.startsWith("src/") && /process\.exit\(/.test(source)) {
    problems.push(`${file}: src 里不要 process.exit，交给 bin/pwish.js 统一处理`);
  }

  // 6. 网络请求必须带超时（不带 signal 会无限挂起）
  // 项目统一走 netFetch：以前只匹配裸 fetch，等于这条规则半失效
  // login-page.js 里的 fetch 是渲染到浏览器里的页面脚本（同源 loopback 请求），不是 Node 侧调用
  if (file.startsWith("src/") && file !== "src/net.js" && file !== "src/login-page.js") {
    const calls = [...source.matchAll(/(?:netFetch|fetch)\(/g)];
    if (calls.length) {
      const hasSignal = /signal:\s*(AbortSignal\.timeout|controller\.signal|opts\.signal|init\.signal)/.test(source);
      if (!hasSignal) problems.push(`${file}: 网络请求需要 AbortSignal 超时（signal: …）`);
    }
  }

  // 7. FIXME/XXX 遗留（跳过自检脚本自身，它包含这些字面量）
  if (file !== "scripts/check.js") {
    const marker = source.match(/\b(FIXME|XXX)\b/);
    if (marker) problems.push(`${file}: 遗留 ${marker[1]}`);
  }
}

// 8. 打包进 npm 的文件不能是 owner-only：`sudo npm i -g` 后普通用户会读不到、直接跑不起来
// skill/ 也要查：SKILL.md 变成 0600 后 `sudo npm i -g` 装给别人，`pwish skill --print` 会 EACCES
const skillFiles = fs.existsSync(path.join(ROOT, "skill")) ? walkAll("skill") : [];
for (const file of [...files, ...skillFiles, "LICENSE", "README.md", "CHANGELOG.md", "VERSIONING.md"]) {
  const abs = path.join(ROOT, file);
  if (!fs.existsSync(abs)) continue;
  const mode = fs.statSync(abs).mode & 0o777;
  const ownerOnly = (mode & 0o044) === 0;
  const isBin = file.startsWith("bin/");
  if (ownerOnly) problems.push(`${file}: 权限 ${mode.toString(8)} 只有属主能读，打包后装给别人会读不到`);
  // Windows 没有 POSIX 执行位（mode 恒为 0666），这条只在类 Unix 上有意义
  if (isBin && process.platform !== "win32" && (mode & 0o111) === 0) {
    problems.push(`${file}: 可执行入口缺少执行位`);
  }
}

if (problems.length) {
  console.error(`✗ 自检失败（${problems.length} 项）`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`✓ 自检通过（${files.length} 个文件）`);
