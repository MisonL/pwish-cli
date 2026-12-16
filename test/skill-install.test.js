import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * skill 安装的 CLI 行为（复制 / 拒绝软链 / 备份再覆盖）。
 *
 * 放在单独文件里：这些用例跑的是真实 bin，和 parseArgs 的纯函数用例不是一类，
 * 混在 args.test.js 里排查时会找不到。
 */

const BIN = fileURLToPath(new URL("../bin/pwish.js", import.meta.url));

/** 跑真实 CLI 必须隔离：否则会读写真实 ~/.config/pwish，还可能触发 npm 全局安装。 */
function isolatedEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-skill-"));
  return {
    ...process.env,
    HOME: dir,
    PWISH_CONFIG_DIR: path.join(dir, "config"),
    PWISH_NO_AUTO_UPGRADE: "1",
    CI: "",
  };
}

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
