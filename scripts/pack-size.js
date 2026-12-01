#!/usr/bin/env node
/**
 * 发布包体积守卫：截图等大文件应该留在仓库里，而不是塞进 npm 包。
 * 超过阈值直接失败，避免以后又把二进制资源加回 files。
 */
import { spawnSync } from "node:child_process";
import { npmCommand } from "../src/upgrade.js";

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

/** 结构化结果优先；拿不到再退回解析文案（兼容老 npm）。 */
function sizeKb() {
  const start = (res.stdout || "").indexOf("{");
  if (start >= 0) {
    try {
      const parsed = JSON.parse(res.stdout.slice(start));
      const entry = Object.values(parsed).find((v) => v && typeof v.size === "number");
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
console.log(`✓ 包体积 ${kb} kB（上限 ${LIMIT_KB} kB）`);
