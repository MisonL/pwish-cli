import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const ROOT = path.join(import.meta.dirname, "..");

/**
 * 读 npm pack --json 的清单（兼容数组与对象两种形态）。
 *
 * 结果缓存：`npm pack` 一次要 ~2s，两个用例各跑一次就吃掉半个测试套件的时间。
 * CI 上四个平台各跑一遍，这份缓存是实打实的节省。
 */
let packCache = null;
function packFiles() {
  if (!packCache) packCache = readPackFiles();
  return packCache;
}

function readPackFiles() {
  const res = spawnSync("npm", ["pack", "--dry-run", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  const raw = res.stdout || "";
  assert.ok(raw.trim(), `npm pack 没有输出（Windows 上经 shell 执行时常见）：${res.stderr || ""}`);
  const starts = [raw.indexOf("["), raw.indexOf("{")].filter((i) => i >= 0);
  const parsed = JSON.parse(raw.slice(Math.min(...starts)));
  const entry = (Array.isArray(parsed) ? parsed : Object.values(parsed)).find((v) => v && v.files);
  return entry.files.map((f) => f.path);
}

test("npm 包里含运行时必需文件，且不含开发期文件", () => {
  const files = packFiles();
  const need = [
    "bin/pwish.js",
    "src/cli.js",
    "src/help.js",
    "src/registry.js",
    "src/errors.js",
    "skill/pwish/SKILL.md",
    "README.md",
    "CHANGELOG.md",
  ];
  for (const f of need) {
    assert.ok(files.includes(f), `包里缺少 ${f}`);
  }
  // 历史归档只用于仓库内查阅：进了包等于白瘦身
  for (const unwanted of ["CHANGELOG-archive.md", "test/cli-help-e2e.test.js"]) {
    assert.ok(!files.includes(unwanted), `${unwanted} 不该进 npm 包`);
  }
  assert.ok(!files.some((f) => f.startsWith("test/")), "test/ 不该进包");
});

test("包里的 .js 都能被解析（没有语法错误混进去）", async () => {
  const files = packFiles().filter((f) => f.endsWith(".js"));
  assert.ok(files.length > 10, `包内 js 文件过少：${files.length}`);
  for (const f of files) {
    // Windows 的绝对路径（C:\\…）不能直接给 import()，必须转成 file URL
    await assert.doesNotReject(() => import(pathToFileURL(path.join(ROOT, f)).href), `${f} 无法作为模块加载`);
  }
});
