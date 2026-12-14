#!/usr/bin/env node
/**
 * 发布包守卫：体积、README 数字、以及**产物本身能不能跑**。
 *
 * 为什么把三件事放一起：`npm pack --dry-run --json` 一次就给出体积和 `files` 白名单，
 * 分开跑等于让 npm 启动两遍（本机约 8 秒）。更要紧的是 —— 测试跑的是**工作区**源码，
 * 产物是白名单挑出来的那些文件：少打一个模块、路径写错、依赖了仓库里才有的东西，
 * 工作区测试全绿也照样发不出去能用。所以这里按 npm 给的文件清单拼出一个包再跑一遍。
 *
 * 不写 tarball、不解 tar：跨平台一致（Windows 上 `tar` 与 `npm` 都是坑），也快。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { npmCommand } from "../src/upgrade.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIMIT_KB = Number(process.env.PWISH_PACK_LIMIT_KB || 300);
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

// npm 把体积信息写到 stderr（npm notice ...），所以两路都要收。
// Windows 上 npm 是 npm.cmd：直接 spawn("npm") 会 ENOENT（和自动升级同一个坑）
const res = spawnSync(npmCommand(), ["pack", "--dry-run", "--json"], {
  cwd: ROOT,
  encoding: "utf8",
  shell: process.platform === "win32",
  timeout: 120_000,
});
if (res.error) {
  console.error(`✗ 无法执行 npm：${res.error.message}`);
  process.exit(1);
}
if (res.status !== 0) {
  console.error(`✗ npm pack 失败：${res.stderr || res.error?.message || res.status}`);
  process.exit(1);
}

/**
 * 从 npm 的两种输出形态里取结构化结果：npm 12 给对象 `{"pkg": {...}}`，
 * npm 10 给数组 `[{...}]`。从「第一个 `{`」开始切在数组形态下会切出残缺 JSON。
 */
function parseFrom(raw) {
  const starts = [raw.indexOf("["), raw.indexOf("{")].filter((i) => i >= 0);
  if (!starts.length) return null;
  try {
    const parsed = JSON.parse(raw.slice(Math.min(...starts)));
    const list = Array.isArray(parsed) ? parsed : Object.values(parsed);
    return list.find((v) => v && typeof v.size === "number") || null;
  } catch {
    return null;
  }
}

function packInfo() {
  // 先只看 stdout：默认 JSON 走 stdout，而把 stderr 拼上去会把 JSON 尾巴搞脏
  return parseFrom(res.stdout || "") || parseFrom(res.stderr || "");
}

const info = packInfo();
if (!info) {
  console.error("✗ 无法从 npm pack 输出解析包信息");
  process.exit(1);
}

// 1) 体积
const kb = Math.round(info.size / 1024);
if (kb > LIMIT_KB) {
  console.error(`✗ 包体积 ${kb} kB 超过上限 ${LIMIT_KB} kB，检查 files 是否混入了大文件`);
  process.exit(1);
}

// 2) README 里那句「包约 N kB」必须和实测一致。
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

// 3) 产物冒烟：按 npm 给的清单拼一个包，直接用里面的文件跑
const listed = Array.isArray(info.files) ? info.files : [];
if (!listed.length) {
  console.error("✗ npm 没给出文件清单，无法验证产物");
  process.exit(1);
}
let tmp = null;
// 失败必须走异常：在 try 里 process.exit 会跳过 finally，每失败一次就往临时目录里
// 留一个 576 KB 的包副本（变异验证时踩到）
const fail = (msg) => {
  throw new Error(String(msg).replace(/^✗\s*/, ""));
};
const run = (args, opts = {}) =>
  spawnSync(process.execPath, args, {
    cwd: tmp,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      // 不碰真实登录态与真实配置目录，也不触发自动升级
      PWISH_CONFIG_DIR: path.join(tmp, "cfg"),
      PWISH_TOKEN: "",
      PWISH_NO_AUTO_UPGRADE: "1",
      HOME: tmp,
      USERPROFILE: tmp,
    },
    ...opts,
  });

tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pw-pack-check-"));
try {
  for (const f of listed) {
    const to = path.join(tmp, "package", f.path);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(ROOT, f.path), to);
    if (typeof f.mode === "number") fs.chmodSync(to, f.mode);
  }
  const entry = path.join(tmp, "package", "bin", "pwish.js");
  if (!fs.existsSync(entry)) {
    fail("✗ 产物里没有 bin/pwish.js（files 白名单漏了？）");
  }
  const version = run([entry, "--version"]);
  if (version.status !== 0 || version.stdout.trim() !== `pwish ${pkg.version}`) {
    fail(`✗ 产物跑不起来或版本不对：${(version.stderr || version.stdout || "").trim().slice(0, 200)}`);
  }
  // help --json 真的解析一次：能拿到命令目录与退出码表，说明模块没少
  const help = run([entry, "help", "--json"]);
  let parsed = null;
  try {
    parsed = JSON.parse(help.stdout);
  } catch {
    fail(`✗ 产物的 help --json 不是纯 JSON：${(help.stdout || "").slice(0, 120)}`);
  }
  if (!Array.isArray(parsed.commands) || parsed.commands.length < 20 || parsed.exitCodes?.["5"] === undefined) {
    fail("✗ 产物里的命令目录或退出码表不对");
  }
  // skill 文件必须真的在包里：以前 files 漏掉 skill/ 会静默发出坏包，
  // 而 skill 文档测试读的是仓库副本，照样绿
  const show = run([entry, "skill", "--showpath"]);
  const skillPath = (show.stdout || "").trim();
  if (show.status !== 0 || !skillPath.endsWith("SKILL.md") || !fs.existsSync(skillPath)) {
    fail(`✗ 产物里找不到内置 skill：${skillPath || "(空)"}`);
  }
  const installDir = path.join(tmp, "skills");
  const installed = run([entry, "skill", "--install", "--dir", installDir]);
  const target = path.join(installDir, "pwish", "SKILL.md");
  if (installed.status !== 0 || !fs.existsSync(target) || fs.statSync(target).size < 1000) {
    fail(`✗ 产物里的 skill 装不出来：${(installed.stderr || "").trim().slice(0, 200)}`);
  }

  // 失败路径也要是纯 JSON：无 token 时 whoami 必须退 3 且 stdout 可解析
  const denied = run([entry, "whoami", "--json"], { stdio: ["ignore", "pipe", "pipe"] });
  let err = null;
  try {
    err = JSON.parse(denied.stdout);
  } catch {
    fail(`✗ 产物的失败路径不是纯 JSON：${(denied.stdout || "").slice(0, 120)}`);
  }
  if (denied.status !== 3 || err?.error?.code !== "NO_TOKEN") {
    fail(`✗ 无 token 时 whoami 表现不对：退出码 ${denied.status}，code ${err?.error?.code}`);
  }
  console.log(
    `✓ 包体积 ${kb} kB（上限 ${LIMIT_KB} kB，README 数字一致）｜产物冒烟通过（${listed.length} 个文件：version / help / skill / 失败路径）`,
  );
} catch (err) {
  console.error(`✗ ${err.message}`);
  process.exitCode = 1;
} finally {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
}
