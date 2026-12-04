#!/usr/bin/env node
/** 零依赖格式检查：缩进、行尾空白、末尾换行、行宽上限。 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// 终端与编辑器里中文占两列，用显示宽度衡量才不会「看着超宽但不报」
const MAX_WIDTH = 140;

/** 全角/宽字符按 2 列计算。 */
function displayWidth(text) {
  let width = 0;
  for (const ch of text) {
    width += /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch)
      ? 2
      : 1;
  }
  return width;
}
const problems = [];

function walk(dir, exts) {
  const out = [];
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(rel, exts));
    else if (exts.some((x) => e.name.endsWith(x))) out.push(rel);
  }
  return out;
}

const files = ["src", "bin", "test", "scripts"].flatMap((d) => {
  const dir = path.join(ROOT, d);
  return fs.existsSync(dir) ? walk(d, [".js"]) : [];
});
// README 拆到 docs/ 之后，这些文档也要跟着同一套格式规则走，别成了没人管的死角
const docsDir = path.join(ROOT, "docs");
const docFiles = fs.existsSync(docsDir)
  ? fs
      .readdirSync(docsDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".md"))
      .map((e) => path.join("docs", e.name))
  : [];
files.push("package.json", "README.md", "CHANGELOG.md", "AGENTS.md", "LICENSE", ...docFiles);

for (const file of files) {
  const abs = path.join(ROOT, file);
  const text = fs.readFileSync(abs, "utf8");
  const lines = text.split("\n");

  if (text.includes("\r\n")) problems.push(`${file}: 含 CRLF 行尾，应为 LF`);
  if (!text.endsWith("\n")) problems.push(`${file}: 缺少末尾换行`);
  // 行宽：prettier 的 printWidth=120 以前只是写在文档里，没有任何门禁执行
  const widthLimited = file.endsWith(".js") || file.endsWith(".json");
  for (let i = 0; i < lines.length; i++) {
    if (/\s+$/.test(lines[i]) && i < lines.length - 1) problems.push(`${file}:${i + 1}: 行尾空白`);
    if (/^\t/.test(lines[i])) problems.push(`${file}:${i + 1}: 缩进应为空格而非 tab`);
    if (widthLimited && !lines[i].includes("http")) {
      const w = displayWidth(lines[i]);
      if (w > MAX_WIDTH) problems.push(`${file}:${i + 1}: 行宽 ${w} > ${MAX_WIDTH}（中文按 2 列算）`);
    }
  }
}

if (problems.length) {
  console.error(`✗ 格式检查失败（${problems.length} 项）`);
  problems.slice(0, 40).forEach((p) => console.error(`  - ${p}`));
  if (problems.length > 40) console.error(`  ... 另有 ${problems.length - 40} 项`);
  process.exit(1);
}
console.log(`✓ 格式检查通过（${files.length} 个文件）`);
