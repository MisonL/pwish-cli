import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compareVersion, runUpgradeCheck } from "../src/upgrade.js";

function tmpCache(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-up-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "update.json");
}

function fetchReturning(version, calls = []) {
  return async (url) => {
    calls.push(url);
    return { ok: true, status: 200, text: async () => JSON.stringify({ version }) };
  };
}

test("compareVersion 处理常见形态", () => {
  assert.ok(compareVersion("0.21.0", "0.20.10") > 0);
  assert.ok(compareVersion("0.20.10", "0.20.9") > 0);
  assert.equal(compareVersion("1.2.3", "1.2.3"), 0);
  assert.ok(compareVersion("v0.9.0", "0.10.0") < 0);
  assert.equal(compareVersion("1.2.3-beta.1", "1.2.3"), 0);
});

test("24 小时内不重复请求 registry", async (t) => {
  const cacheFile = tmpCache(t);
  fs.writeFileSync(cacheFile, JSON.stringify({ checkedAt: Date.now(), latest: "9.9.9" }));
  const calls = [];
  const res = await runUpgradeCheck({
    current: "0.20.10",
    cacheFile,
    env: {},
    fetchImpl: fetchReturning("9.9.9", calls),
    install: () => assert.fail("不该重复安装同一版本"),
  });
  assert.equal(calls.length, 0, "缓存新鲜时不应联网");
  assert.equal(res.latest, "9.9.9");
});

test("发现新版本时后台安装，并提示「下次运行生效」", async (t) => {
  const cacheFile = tmpCache(t);
  const installed = [];
  const res = await runUpgradeCheck({
    current: "0.20.10",
    cacheFile,
    env: {},
    fetchImpl: fetchReturning("0.21.0"),
    install: (v) => installed.push(v),
  });
  assert.deepEqual(installed, ["0.21.0"]);
  assert.equal(res.upgrading, true);
  assert.match(res.notice, /后台升级/);
  assert.match(res.notice, /下次运行生效/);
  assert.equal(JSON.parse(fs.readFileSync(cacheFile, "utf8")).attemptedFor, "0.21.0");
});

test("同一版本试过就不再重复安装，也不再刷提示", async (t) => {
  const cacheFile = tmpCache(t);
  fs.writeFileSync(cacheFile, JSON.stringify({ checkedAt: Date.now(), latest: "0.21.0", attemptedFor: "0.21.0" }));
  const res = await runUpgradeCheck({
    current: "0.20.10",
    cacheFile,
    env: {},
    fetchImpl: fetchReturning("0.21.0"),
    install: () => assert.fail("同一版本不重复安装"),
  });
  assert.equal(res.notice, undefined, "失败提示只给一次，之后静默");
  assert.equal(res.upgrading, undefined);
});

test("npm 不存在（安装起不来）时给出一次性手动升级提示，且不崩", async (t) => {
  const cacheFile = tmpCache(t);
  const res = await runUpgradeCheck({
    current: "0.20.10",
    cacheFile,
    env: {},
    fetchImpl: fetchReturning("0.21.0"),
    install: async () => false,
  });
  assert.match(res.notice, /没能启动/);
  assert.match(res.notice, /手动 npm i -g pwish-cli/);
  const cache = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
  assert.equal(cache.attemptedFor, "0.21.0", "失败也要记录，避免每次运行都重试");
});

test("已是最新版本时什么也不做", async (t) => {
  const cacheFile = tmpCache(t);
  const res = await runUpgradeCheck({
    current: "0.20.10",
    cacheFile,
    env: {},
    fetchImpl: fetchReturning("0.20.10"),
    install: () => assert.fail("不该安装"),
  });
  assert.equal(res.checked, true);
  assert.equal(res.notice, undefined);
});

test("registry 请求失败时静默，并记录 failedAt 供 1 小时后重试", async (t) => {
  const cacheFile = tmpCache(t);
  const res = await runUpgradeCheck({
    current: "0.20.10",
    cacheFile,
    env: {},
    fetchImpl: async () => {
      throw new Error("offline");
    },
    install: () => assert.fail("不该安装"),
  });
  assert.equal(res.checked, false);
  const cache = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
  assert.equal(typeof cache.failedAt, "number");
});

test("PWISH_NO_AUTO_UPGRADE=1 与 CI 环境下完全跳过", async (t) => {
  const cacheFile = tmpCache(t);
  for (const env of [{ PWISH_NO_AUTO_UPGRADE: "1" }, { CI: "true" }]) {
    const res = await runUpgradeCheck({
      current: "0.20.10",
      cacheFile,
      env,
      fetchImpl: () => assert.fail("不该联网"),
      install: () => assert.fail("不该安装"),
    });
    assert.equal(res.checked, false);
  }
});

test("--version 这类瞬时命令不做升级检查（不会写 update.json）", async (t) => {
  const { spawnSync } = await import("node:child_process");
  const path = await import("node:path");
  const bin = path.join(import.meta.dirname, "..", "bin", "pwish.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-up-inst-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const res = spawnSync(process.execPath, [bin, "--version"], {
    encoding: "utf8",
    env: { ...process.env, PWISH_CONFIG_DIR: dir },
  });
  assert.equal(res.status, 0);
  assert.match(res.stdout, /pwish \d+\.\d+\.\d+/);
  assert.equal(fs.existsSync(path.join(dir, "update.json")), false, "瞬时命令不应触发联网检查");
});

test("npm 缺失时 CLI 不抛未捕获异常（无崩溃堆栈）", async (t) => {
  const { spawnSync } = await import("node:child_process");
  const path = await import("node:path");
  const bin = path.join(import.meta.dirname, "..", "bin", "pwish.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-up-npm-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // 缓存直接指向一个更高的版本，强制触发「安装」分支
  fs.writeFileSync(path.join(dir, "update.json"), JSON.stringify({ checkedAt: Date.now(), latest: "9.9.9" }));

  const res = spawnSync(process.execPath, [bin, "quota"], {
    encoding: "utf8",
    env: { ...process.env, PWISH_CONFIG_DIR: dir, PATH: "/nonexistent", CI: "" },
  });

  const all = `${res.stdout}${res.stderr}`;
  assert.doesNotMatch(all, /Node\.js v\d+/, "不应出现 Node 崩溃堆栈");
  assert.doesNotMatch(all, /Unhandled|uncaught/i);
  assert.equal(res.status, 3, "未登录仍然是 3，升级失败不能改退出码");
});
