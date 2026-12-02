import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

/**
 * 走真实二进制的帮助/分发路径。
 *
 * 之所以必须是子进程而不是 import main()：拆模块时 `COMMAND_ALIASES` / `COMMAND_CATALOG`
 * 一度没有导回 cli.js，`pwish help gen` 和 `pwish nosuch` 直接抛 ReferenceError，
 * 而 352 个测试**全绿**——因为没人真的从 main() 走到这些分支。
 */

const BIN = path.join(import.meta.dirname, "..", "bin", "pwish.js");

function run(args, { env = {} } = {}) {
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), "pw-help-"));
  try {
    const res = spawnSync(process.execPath, [BIN, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      cwd: cfg,
      env: { ...process.env, PWISH_CONFIG_DIR: cfg, PWISH_TOKEN: "", PWISH_NO_AUTO_UPGRADE: "1", ...env },
    });
    return { code: res.status, out: res.stdout, err: res.stderr };
  } finally {
    fs.rmSync(cfg, { recursive: true, force: true });
  }
}

test("pwish help <命令> 输出该命令的用法（不需要登录）", () => {
  for (const cmd of ["gen", "cutout", "batch", "download"]) {
    const r = run(["help", cmd]);
    assert.equal(r.code, 0, `${cmd}: ${r.err}`);
    assert.match(r.out, new RegExp(`pwish ${cmd}`), `${cmd} 的帮助里应出现用法`);
    assert.doesNotMatch(r.err, /is not defined|ReferenceError/, `${cmd} 不能崩在未定义符号上`);
  }
});

test("pwish <命令> --help 与 help <命令> 等价", () => {
  const a = run(["help", "gen"]).out;
  const b = run(["gen", "--help"]).out;
  assert.equal(a, b, "两种写法应给同一份帮助");
});

test("别名也能查到对应命令的帮助（draw → gen）", () => {
  const alias = run(["help", "draw"]);
  const real = run(["help", "gen"]);
  assert.equal(alias.code, 0, alias.err);
  assert.equal(alias.out, real.out, "别名应解析到真实命令的帮助");
  // 未知命令的「是不是想用」建议里也要含别名，否则 draw 这种常用写法会被判为错
  assert.doesNotMatch(alias.err, /is not defined/);
});

test("未知命令走建议分支，退出码 2", () => {
  const r = run(["cutuot", "x"]);
  assert.equal(r.code, 2);
  assert.match(r.err, /未知命令：cutuot/);
  assert.match(r.err, /是不是想用 cutout/);
  assert.doesNotMatch(r.err, /is not defined/);
});

test("未知工具（batch）建议分支，退出码 2", () => {
  const r = run(["batch", "cutuot", os.tmpdir()]);
  assert.equal(r.code, 2);
  assert.match(r.err, /未知工具：cutuot/);
});

test("未登录时 help 仍然可用（帮助不要求登录）", () => {
  const r = run(["help", "--json"]);
  assert.equal(r.code, 0, r.err);
  const payload = JSON.parse(r.out);
  assert.ok(payload.commands.length > 20);
  assert.ok(payload.errorCodes);
});
