#!/usr/bin/env node
/**
 * 发布包体积守卫：截图等大文件应该留在仓库里，而不是塞进 npm 包。
 * 超过阈值直接失败，避免以后又把二进制资源加回 files。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { npmCommand } from "../src/upgrade.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const LIMIT_KB = Number(process.env.PWISH_PACK_LIMIT_KB || 300);

// npm 把体积信息写到 stderr（npm notice ...），所以两路都要收
// Windows 上 npm 是 npm.cmd：直接 spawn("npm") 会 ENOENT（和自动升级同一个坑）
// 用 --json 拿结构化结果：解析 `npm notice` 英文文案太脆（npm 改词或
// 用户 npmrc 里设了 loglevel=warn，体积那行就不打印，门禁直接失效）
const res = spawnSync(npmCommand(), ["pack", "--dry-run", "--json"], {
  encoding: "utf8",
  shell: process.platform === "win32",
});
if (res.error) {
  console.error(`✗ 无法执行 npm：${res.error.message}`);
  process.exit(1);
}
if (res.status !== 0) {
  console.error(`✗ npm pack 失败：${res.stderr || res.error?.message || res.status}`);
  process.exit(1);
}
const out = `${res.stdout || ""}\n${res.stderr || ""}`;

/**
 * 结构化结果优先；拿不到再退回解析文案（兼容老 npm）。
 *
 * npm 12 输出对象 `{"pkg": {...}}`，npm 10 输出数组 `[{...}]` ——
 * 从「第一个 `{`」开始切在数组形态下会切出残缺 JSON，CI（npm 10）就是这么挂的。
 * 所以开括号 `[` 与 `{` 都试，取最早出现的那个。
 */
function sizeKb() {
  const raw = res.stdout || "";
  const starts = [raw.indexOf("["), raw.indexOf("{")].filter((i) => i >= 0);
  if (starts.length) {
    const from = raw.slice(Math.min(...starts));
    try {
      const parsed = JSON.parse(from);
      const list = Array.isArray(parsed) ? parsed : Object.values(parsed);
      const entry = list.find((v) => v && typeof v.size === "number");
      if (entry) return Math.round(entry.size / 1024);
    } catch {
      /* 落到下面 */
    }
  }
  const match = out.match(/package size:\s*([\d.]+)\s*(kB|MB)/);
  if (!match) return null;
  return Math.round(Number(match[1]) * (match[2] === "MB" ? 1024 : 1));
}

const kb = sizeKb();
if (kb === null) {
  console.error("✗ 无法从 npm pack 输出解析包体积");
  process.exit(1);
}

if (kb > LIMIT_KB) {
  console.error(`✗ 包体积 ${kb} kB 超过上限 ${LIMIT_KB} kB，检查 files 是否混入了大文件`);
  process.exit(1);
}
// README 里那句「包约 N kB」必须和实测一致。
// 以前只能靠发完之后再补一个 docs 版本追这个数字（0.34.35/36 就这么绕了一圈），
// 现在让门禁自己盯住：数字对不上，verify 直接红。
const README = path.join(ROOT, "README.md");
const readme = fs.existsSync(README) ? fs.readFileSync(README, "utf8") : null;
const claim = readme && readme.match(/包约\s*(\d+)\s*kB/);
if (!claim) {
  console.error("✗ README 里找不到「包约 N kB」：包体积守卫失去了作用点");
  process.exit(1);
}
if (Number(claim[1]) !== kb) {
  console.error(`✗ README 写「包约 ${claim[1]} kB」，实测 ${kb} kB：改 README 再发布`);
  process.exit(1);
}
console.log(`✓ 包体积 ${kb} kB（上限 ${LIMIT_KB} kB，README 数字一致）`);
