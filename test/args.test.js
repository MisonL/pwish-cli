import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "../src/args.js";

/** 跑真实 CLI 的测试必须隔离：否则会读写真实 ~/.config/pwish，还可能触发 npm 全局安装。 */
function isolatedEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-cli-"));
  return {
    ...process.env,
    HOME: dir,
    PWISH_CONFIG_DIR: path.join(dir, "config"),
    PWISH_NO_AUTO_UPGRADE: "1",
    CI: "",
  };
}

test("位置参数与长选项", () => {
  const a = parseArgs(["gen", "白底商品图", "--model", "gemini-3", "--ratio=1:1", "--json"]);
  assert.deepEqual(a._, ["gen", "白底商品图"]);
  assert.equal(a.flags.model, "gemini-3");
  assert.equal(a.flags.ratio, "1:1");
  assert.equal(a.flags.json, true);
});

test("短选项：-i 可重复并收集为数组", () => {
  const a = parseArgs(["suite", "-i", "a.jpg", "-i", "b.jpg", "-m", "gpt-image-2", "-n", "2"]);
  assert.deepEqual(a.flags.image, ["a.jpg", "b.jpg"]);
  assert.equal(a.flags.model, "gpt-image-2");
  assert.equal(a.flags.n, "2");
});

test("-- 之后的内容全部作为位置参数", () => {
  const a = parseArgs(["gen", "--", "--not-a-flag", "-x"]);
  assert.deepEqual(a._, ["gen", "--not-a-flag", "-x"]);
});

test("缺少值时抛 UserError", () => {
  assert.throws(() => parseArgs(["gen", "--model"]), /需要一个值/);
  assert.throws(() => parseArgs(["gen", "-i", "--json"]), /需要一个值/);
});

test("负数值按值处理，真正的选项才报缺少值", () => {
  // 负数、以破折号开头的文案都应该能作为值传进来（以前一律当选项，报「需要一个值」）
  assert.equal(parseArgs(["expand", "--left", "-0.2"]).flags.left, "-0.2");
  assert.equal(parseArgs(["gen", "--n=-1"]).flags.n, "-1");
  // 但真正的长选项仍然算「忘了给值」
  assert.throws(() => parseArgs(["gen", "--selling", "--json"]), /需要一个值/);
});

test("CLI --version 输出版本号", () => {
  const bin = fileURLToPath(new URL("../bin/pwish.js", import.meta.url));
  const r = spawnSync(process.execPath, [bin, "--version"], { encoding: "utf8", env: isolatedEnv() });
  assert.equal(r.status, 0);
  assert.match(r.stdout.trim(), /^pwish \d+\.\d+\.\d+$/);
});

test("skill 相关 flag 解析正确", () => {
  const a = parseArgs(["skill", "--install", "--dir", path.join(os.tmpdir(), "skills")]);
  assert.equal(a.flags.install, true);
  assert.equal(a.flags.dir, path.join(os.tmpdir(), "skills"));
});

test("CLI skill --install 复制内置 skill 到指定目录", async () => {
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const os = await import("node:os");
  const path = await import("node:path");
  const fs = await import("node:fs");

  const bin = fileURLToPath(new URL("../bin/pwish.js", import.meta.url));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwish-skill-"));
  const r = spawnSync(process.execPath, [bin, "skill", "--install", "--dir", dir], {
    encoding: "utf8",
    env: isolatedEnv(),
  });
  assert.equal(r.status, 0);
  const installed = fs.readFileSync(path.join(dir, "pwish", "SKILL.md"), "utf8");
  assert.match(installed, /^---\nname: pwish/m);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("skill --install 拒绝写入符号链接目标（防止顺着链接覆盖任意文件）", async () => {
  // 改前：existsSync/readFileSync/copyFileSync 全部跟随软链，--dir 指到不受信任的目录
  // （里面预置了指向 ~/.bashrc 的 SKILL.md 软链）就会把内容写穿到链接目标。
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const os = await import("node:os");
  const path = await import("node:path");
  const fs = await import("node:fs");

  const bin = fileURLToPath(new URL("../bin/pwish.js", import.meta.url));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwish-skill-link-"));
  const victim = path.join(dir, "victim.txt");
  fs.writeFileSync(victim, "原始内容");
  const skillDir = path.join(dir, "pwish");
  fs.mkdirSync(skillDir);
  fs.symlinkSync(victim, path.join(skillDir, "SKILL.md"));

  try {
    const r = spawnSync(process.execPath, [bin, "skill", "--install", "--dir", dir, "--force"], {
      encoding: "utf8",
      env: isolatedEnv(),
    });
    assert.notEqual(r.status, 0, "软链目标必须被拒绝");
    assert.match(r.stderr, /符号链接/);
    assert.equal(fs.readFileSync(victim, "utf8"), "原始内容", "链接指向的文件不能被改写");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("图片工具相关 flag 解析正确", () => {
  const a = parseArgs(["bg", "./p.jpg", "--prompt", "白色台面"]);
  assert.equal(a.flags.prompt, "白色台面");
  const b = parseArgs(["bg", "./p.jpg", "-p", "纯色背景"]);
  assert.equal(b.flags.prompt, "纯色背景");
  const c = parseArgs(["erase", "./p.jpg", "--mask", "./m.png", "--strength", "5"]);
  assert.equal(c.flags.mask, "./m.png");
  assert.equal(c.flags.strength, "5");
  const d = parseArgs(["upscale", "./p.jpg", "--type", "text", "--scale", "4"]);
  assert.equal(d.flags.type, "text");
  assert.equal(d.flags.scale, "4");
});

test("扩图参数解析正确", () => {
  const a = parseArgs(["expand", "./p.jpg", "--to", "16:9"]);
  assert.equal(a.flags.to, "16:9");
  const b = parseArgs(["expand", "./p.jpg", "--left", "0.3", "--top", "0.1"]);
  assert.equal(b.flags.left, "0.3");
  assert.equal(b.flags.top, "0.1");
});

test("CLI 图片工具缺少必填参数时给出明确提示", async () => {
  const os = await import("node:os");
  const path = await import("node:path");
  const fs = await import("node:fs");
  const bin = fileURLToPath(new URL("../bin/pwish.js", import.meta.url));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwish-tool-"));
  const img = path.join(dir, "dummy.png");
  fs.writeFileSync(img, "dummy");

  const bg = spawnSync(process.execPath, [bin, "bg", img], { encoding: "utf8", env: isolatedEnv() });
  assert.notEqual(bg.status, 0);
  assert.match(bg.stdout + bg.stderr, /--prompt/);

  const erase = spawnSync(process.execPath, [bin, "erase", img], { encoding: "utf8", env: isolatedEnv() });
  assert.notEqual(erase.status, 0);
  assert.match(erase.stdout + erase.stderr, /--mask/);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("未知选项直接报错，避免拼错 --dry-run 变成真跑", () => {
  assert.throws(() => parseArgs(["--dryrun"]), /未知选项 --dryrun/);
  assert.throws(() => parseArgs(["-Z"]), /未知选项 -Z/);
});

test("布尔开关支持 =false/0 且不会被当成真", () => {
  assert.equal(parseArgs(["--force=false"]).flags.force, false);
  assert.equal(parseArgs(["--force=0"]).flags.force, false);
  assert.equal(parseArgs(["--force=true"]).flags.force, true);
  assert.equal(parseArgs(["--dry-run=no"]).flags["dry-run"], false);
  assert.throws(() => parseArgs(["--force=maybe"]), /只接受 true\/false/);
});

test("值里含等号不会被截断", () => {
  assert.equal(parseArgs(["--prompt=a=b=c"]).flags.prompt, "a=b=c");
});

test("--image= 与 -i 混用不会把字符串拆成字符", () => {
  const parsed = parseArgs(["--image=a.png", "-i", "b.png"]);
  assert.deepEqual(parsed.flags.image, ["a.png", "b.png"]);
});

test("重复的取值选项会被记下来（语义仍是后者生效，命令行层负责提示）", () => {
  const a = parseArgs(["upscale", "-i", "a.png", "-i", "b.png", "-n", "2", "-n", "3"]);
  assert.deepEqual(a.repeated, ["n"], "-i 是列表选项不算重复");
  assert.equal(a.flags.n, "3", "取值语义不变：最后一次生效");
  assert.deepEqual(parseArgs(["gen", "一只猫", "-n", "2"]).repeated, []);
  assert.deepEqual(parseArgs(["--concurrency=2", "--concurrency=3"]).repeated, ["concurrency"]);
});

test("布尔开关重复也给提示；--json=0 --json 这种覆盖要能被发现", () => {
  assert.deepEqual(parseArgs(["--json=0", "--json"]).repeated, ["json"]);
  assert.deepEqual(parseArgs(["gen", "x", "--force", "--force"]).repeated, ["force"]);
  assert.deepEqual(parseArgs(["gen", "x", "--dry-run"]).repeated, []);
});

test("短选项带 = 的布尔分支也记重复（-v=0 -v）", () => {
  assert.deepEqual(parseArgs(["-v=0", "-v"]).repeated, ["v"]);
  assert.deepEqual(parseArgs(["-v"]).repeated, []);
});

test("skill --install 遇到本地改动过的不覆盖：先拒绝，--force 才备份再写", async () => {
  // 覆盖目标前必须让用户知情：本地改过的 SKILL.md 被静默冲掉等于丢工作
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const os = await import("node:os");
  const path = await import("node:path");
  const fs = await import("node:fs");

  const bin = fileURLToPath(new URL("../bin/pwish.js", import.meta.url));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwish-skill-exists-"));
  const target = path.join(dir, "pwish", "SKILL.md");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, "我自己改过的一行\n");
  try {
    const plain = spawnSync(process.execPath, [bin, "skill", "--install", "--dir", dir], {
      encoding: "utf8",
      env: isolatedEnv(),
    });
    assert.notEqual(plain.status, 0, "内容不同时不该直接覆盖");
    assert.match(plain.stderr, /--force/, "要提示加 --force");
    assert.equal(fs.readFileSync(target, "utf8"), "我自己改过的一行\n", "拒绝时原文件不动");

    const forced = spawnSync(process.execPath, [bin, "skill", "--install", "--dir", dir, "--force"], {
      encoding: "utf8",
      env: isolatedEnv(),
    });
    assert.equal(forced.status, 0, forced.stderr);
    assert.equal(fs.readFileSync(`${target}.bak`, "utf8"), "我自己改过的一行\n", "原内容要备份到 .bak");
    assert.match(fs.readFileSync(target, "utf8"), /^---\nname: pwish/m, "新内容写进去了");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
