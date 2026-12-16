import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compareVersion, isGlobalInstall, runUpgradeCheck } from "../src/upgrade.js";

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
    installedGlobally: true,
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
    installedGlobally: true,
    fetchImpl: fetchReturning("0.21.0"),
    install: async (v, onSpawn) => {
      installed.push(v);
      onSpawn?.(process.pid); // 真实 install 会在这里把 npm 的 pid 记进锁
      return true;
    },
  });
  assert.deepEqual(installed, ["0.21.0"]);
  assert.equal(res.upgrading, true);
  assert.match(res.notice, /后台开始升级/);
  assert.match(res.notice, /下次运行生效/);
  // 父进程 120ms 就返回，此时 npm 还没跑完：提示只能说「已开始」，不能说「已升级」，
  // 而且要把日志位置给出来，否则失败时用户没有任何线索
  assert.match(res.notice, /结果见/);
  assert.equal(JSON.parse(fs.readFileSync(cacheFile, "utf8")).attemptedFor, "0.21.0");
});

test("同一版本试过就不再重复安装，也不再刷提示", async (t) => {
  const cacheFile = tmpCache(t);
  fs.writeFileSync(cacheFile, JSON.stringify({ checkedAt: Date.now(), latest: "0.21.0", attemptedFor: "0.21.0" }));
  const res = await runUpgradeCheck({
    current: "0.20.10",
    cacheFile,
    env: {},
    installedGlobally: true,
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
    installedGlobally: true,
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
    installedGlobally: true,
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
    installedGlobally: true,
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

test("Windows 上 npm 用 npm.cmd（否则 spawn 会 ENOENT）", async () => {
  const { npmCommand } = await import("../src/upgrade.js");
  assert.equal(npmCommand("win32"), "npm.cmd");
  assert.equal(npmCommand("darwin"), "npm");
  assert.equal(npmCommand("linux"), "npm");
});

test("Windows 安装命令走 cmd.exe 独立实参，不拼命令串", async () => {
  const { installCommand } = await import("../src/upgrade.js");
  const win = installCommand("win32", "1.2.3");
  assert.match(win.cmd, /cmd(\.exe)?$|ComSpec/i);
  assert.deepEqual(win.args, [
    "/d",
    "/s",
    "/c",
    "npm.cmd",
    "install",
    "-g",
    "pwish-cli@1.2.3",
    "--registry=https://registry.npmjs.org/",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ]);
  assert.ok(!win.args.join(" ").includes("&&"), "参数里不该出现 shell 连接符");

  const posix = installCommand("darwin", "1.2.3");
  assert.equal(posix.cmd, "npm");
  assert.deepEqual(posix.args, [
    "install",
    "-g",
    "pwish-cli@1.2.3",
    "--registry=https://registry.npmjs.org/",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
  ]);
});

test("默认缓存路径用 os.homedir()，不依赖 HOME 环境变量（Windows 只有 USERPROFILE）", async () => {
  const { defaultCacheFile } = await import("../src/upgrade.js");
  const os = await import("node:os");
  const path = await import("node:path");
  const savedHome = process.env.HOME;
  const savedDir = process.env.PWISH_CONFIG_DIR;
  delete process.env.PWISH_CONFIG_DIR;
  delete process.env.HOME;
  try {
    assert.equal(
      defaultCacheFile(),
      path.join(os.homedir(), ".config", "pwish", "update.json"),
      "没有 HOME 时不能退化成当前目录",
    );
    const cfgDir = path.join(os.tmpdir(), "pw-cfg-test");
    process.env.PWISH_CONFIG_DIR = cfgDir;
    assert.equal(defaultCacheFile(), path.join(cfgDir, "update.json"));
  } finally {
    if (savedHome !== undefined) process.env.HOME = savedHome;
    if (savedDir !== undefined) process.env.PWISH_CONFIG_DIR = savedDir;
    else delete process.env.PWISH_CONFIG_DIR;
  }
});

test("npx 临时运行不触发全局升级", async () => {
  const { shouldAutoUpgrade } = await import("../src/upgrade.js");
  assert.equal(shouldAutoUpgrade({ npm_config_user_agent: "npm/10 npx/10 node/v22" }, { installedGlobally: true }), false);
  assert.equal(shouldAutoUpgrade({}, { installedGlobally: true }), true);
  assert.equal(shouldAutoUpgrade({}, { installedGlobally: false }), false, "非全局安装不该被静默升级");
});

test("升级子进程拿不到 PWISH_TOKEN", async () => {
  const { childEnv } = await import("../src/upgrade.js");
  const env = childEnv({ PATH: "/bin", PWISH_TOKEN: "v2,1,482,secret", PWISH_API_BASE: "http://x" });
  assert.equal(env.PWISH_TOKEN, undefined, "凭据不能交给从网络装包并执行安装脚本的子进程");
  assert.equal(env.PWISH_API_BASE, undefined);
  assert.equal(env.PATH, "/bin");
});

test("项目本地依赖（./node_modules/.bin/pwish）不被当成全局安装", () => {
  const local = "file:///Users/x/proj/node_modules/pwish-cli/bin/pwish.js";
  assert.equal(isGlobalInstall(local, {}), false, "项目内依赖不该触发全局升级");
  assert.equal(isGlobalInstall(local, { npm_config_prefix: "/usr/local" }), false, "不在全局前缀下就不是全局");

  const global = "file:///usr/local/lib/node_modules/pwish-cli/bin/pwish.js";
  assert.equal(isGlobalInstall(global, {}), true, "系统全局 lib 目录应识别为全局");

  const nvm = "file:///Users/x/.nvm/versions/node/v24.22.1/lib/node_modules/pwish-cli/bin/pwish.js";
  assert.equal(isGlobalInstall(nvm, {}), true, "nvm 全局应识别为全局");
  assert.equal(isGlobalInstall(nvm, { npm_config_prefix: "/Users/x/.nvm/versions/node/v24.22.1" }), true);
});

test("registry 给的版本号不是 semver 时不触发安装", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-up-badver-"));
  const cache = path.join(dir, "cache.json");
  try {
    const out = await runUpgradeCheck({
      current: "0.0.1",
      cacheFile: cache,
      now: Date.now(),
      env: {},
      installedGlobally: true,
      // 恶意/异常响应：不是版本号
      fetchImpl: async () => ({ ok: true, text: async () => JSON.stringify({ version: "1.2.3; rm -rf /" }) }),
      install: async () => {
        throw new Error("不该安装");
      },
    });
    assert.ok(!out.upgrading, "不该把非版本号拼进命令去安装");
    // 以前这里断言「仍可展示给用户看」：registry 或被改过的缓存给什么就原样打到终端，
    // 控制字符能借此进终端。现在校验不过就当没有新版本，既不装也不显示。
    assert.equal(out.latest, null, "没通过校验的版本号既不装也不展示");
    assert.equal(out.notice, undefined, "不该为用户拼一句含原始字符串的提示");

    // 带终端控制字符的版本号：一个字节都不能进 notice
    const esc = await runUpgradeCheck({
      current: "0.0.1",
      cacheFile: cache,
      now: Date.now(),
      env: {},
      installedGlobally: true,
      fetchImpl: async () => ({ ok: true, text: async () => JSON.stringify({ version: "9.9.9\u001b[31mEVIL" }) }),
      install: async () => true,
    });
    assert.equal(esc.notice, undefined, `控制字符不能进终端：${esc.notice}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("后台升级的日志落在配置目录里（stdio 不能丢进黑洞）", async () => {
  const { upgradeLogPath } = await import("../src/upgrade.js");
  const path = await import("node:path");
  const os = await import("node:os");
  const saved = process.env.PWISH_CONFIG_DIR;
  // 不能用写死的 /tmp 路径断言：Windows 上 path.join 出来是反斜杠，CI 会红
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-up-log-"));
  process.env.PWISH_CONFIG_DIR = dir;
  try {
    assert.equal(upgradeLogPath(), path.join(dir, "upgrade.log"));
  } finally {
    if (saved === undefined) delete process.env.PWISH_CONFIG_DIR;
    else process.env.PWISH_CONFIG_DIR = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("源码里没有未定义的 CONFIG_DIR 引用（check.js 只查语法，查不出作用域）", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const src = fs.readFileSync(path.join(import.meta.dirname, "../src/upgrade.js"), "utf8");
  // 只认「裸的」CONFIG_DIR：PWISH_CONFIG_DIR 是环境变量，不算
  const bare = [...src.matchAll(/(?<![A-Z_])CONFIG_DIR(?![A-Z_])/g)];
  if (!bare.length) return;
  const defined = /(?:const|let|var|function)\s+CONFIG_DIR\b/.test(src);
  assert.ok(defined, "CONFIG_DIR 被引用了但本文件没有定义（运行到那行才会 ReferenceError）");
});

test("布尔开关按白名单解析：=0 / =false 不再误关，=true 能开", async () => {
  // 改前：`if (env.PWISH_NO_AUTO_UPGRADE)` 让 =0/=false 反而关掉升级；
  // 而 PWISH_ALLOW_LOCAL_UPGRADE=true 又不被识别（只认 ===\"1\"）。
  const { shouldAutoUpgrade } = await import("../src/upgrade.js");
  const base = { npm_config_user_agent: "npm/10", npm_execpath: "/x/npm-cli.js" };
  const on = (env, opts) => shouldAutoUpgrade(env, { installedGlobally: true, isRoot: false, ...opts });

  assert.equal(on({ ...base, PWISH_NO_AUTO_UPGRADE: "0" }), true);
  assert.equal(on({ ...base, PWISH_NO_AUTO_UPGRADE: "false" }), true);
  assert.equal(on({ ...base, PWISH_NO_AUTO_UPGRADE: "1" }), false);
  assert.equal(on({ ...base, PWISH_NO_AUTO_UPGRADE: "yes" }), false);
  assert.equal(on({ ...base, CI: "false" }), true);
  assert.equal(on({ ...base, CI: "true" }), false);
  assert.equal(
    shouldAutoUpgrade({ ...base, PWISH_ALLOW_LOCAL_UPGRADE: "true" }, { installedGlobally: false, isRoot: false }),
    true,
  );
});

test("并发升级有锁：另一个进程刚建了锁时不再启动第二次安装", async (t) => {
  // 改前：读缓存→判断→spawn→写缓存 之间没有互斥，两个 pwish 进程同时结束会各装一遍，
  // npm 在同一 prefix 下并发安装会互相覆盖、抢锁失败。
  const cacheFile = tmpCache(t);
  const lockFile = path.join(path.dirname(cacheFile), "upgrade.lock");
  fs.writeFileSync(lockFile, String(process.pid));

  const installed = [];
  const res = await runUpgradeCheck({
    current: "0.20.10",
    cacheFile,
    env: {},
    installedGlobally: true,
    fetchImpl: fetchReturning("0.21.0"),
    install: async (v, onSpawn) => {
      installed.push(v);
      onSpawn?.(process.pid); // 真实 install 会在这里把 npm 的 pid 记进锁
      return true;
    },
  });
  assert.deepEqual(installed, [], "锁在时不该启动安装");
  assert.equal(res.upgrading, undefined);

  // 陈旧锁（10 分钟以上）要被清掉并照常升级
  const old = Date.now() - 11 * 60_000;
  fs.utimesSync(lockFile, new Date(old), new Date(old));
  const res2 = await runUpgradeCheck({
    current: "0.20.10",
    cacheFile,
    env: {},
    installedGlobally: true,
    fetchImpl: fetchReturning("0.21.0"),
    install: async (v, onSpawn) => {
      installed.push(v);
      onSpawn?.(process.pid); // 真实 install 会在这里把 npm 的 pid 记进锁
      return true;
    },
  });
  assert.deepEqual(installed, ["0.21.0"], "陈旧锁应被清理后继续升级");
  assert.equal(res2.upgrading, true);
  // 安装真跑起来了（started + 记了活着的 npm pid）：锁必须留着，
  // 否则错开几百毫秒的第二个进程会再起一次并发的全局安装
  const kept = JSON.parse(fs.readFileSync(lockFile, "utf8"));
  assert.equal(typeof kept.installPid, "number", "锁里要记下正在跑的 npm pid");
});

test("安装启动了但没记下 pid：锁也不释放（否则并发安装互相覆盖）", async (t) => {
  const cacheFile = tmpCache(t);
  const lockFile = path.join(path.dirname(cacheFile), "upgrade.lock");
  const res = await runUpgradeCheck({
    current: "0.20.10",
    cacheFile,
    env: {},
    installedGlobally: true,
    fetchImpl: fetchReturning("0.21.0"),
    // 模拟「spawn 成功但 child.pid 缺失」：没有回调
    install: async () => true,
  });
  assert.equal(res.upgrading, true);
  assert.ok(fs.existsSync(lockFile), "started 却没有 pid 时不能释放锁");
  assert.equal(JSON.parse(fs.readFileSync(lockFile, "utf8")).installPid ?? null, null);
});

test("安装没跑起来时释放锁（否则一把死锁挡住后续所有升级）", async (t) => {
  const cacheFile = tmpCache(t);
  const lockFile = path.join(path.dirname(cacheFile), "upgrade.lock");
  await runUpgradeCheck({
    current: "0.20.10",
    cacheFile,
    env: {},
    installedGlobally: true,
    fetchImpl: fetchReturning("0.21.0"),
    install: async () => false,
  });
  assert.equal(fs.existsSync(lockFile), false, "没启动就该释放");
});

test("锁在 npm 还在跑时不释放：mtime 过期也不算空闲", async (t) => {
  // 上一版锁只管「发起」：spawn 后 120ms 就 release，而 npm 是 detached 长任务，
  // 错开几百毫秒的第二个进程照样会并发装同一个 prefix。现在锁里记 npm 的 pid。
  const cacheFile = tmpCache(t);
  const lockFile = path.join(path.dirname(cacheFile), "upgrade.lock");
  // 用本测试进程的 pid 当「还在装的 npm」：它还活着
  fs.writeFileSync(lockFile, JSON.stringify({ token: "aaaaaa", cliPid: 999999, installPid: process.pid, at: Date.now() }));
  const old = Date.now() - 11 * 60_000;
  fs.utimesSync(lockFile, new Date(old), new Date(old)); // mtime 已「过期」

  const installed = [];
  await runUpgradeCheck({
    current: "0.20.10",
    cacheFile,
    env: {},
    installedGlobally: true,
    fetchImpl: fetchReturning("0.21.0"),
    install: async (v, onSpawn) => {
      installed.push(v);
      onSpawn?.(process.pid); // 真实 install 会在这里把 npm 的 pid 记进锁
      return true;
    },
  });
  assert.deepEqual(installed, [], "子进程还活着就不能启动第二次安装");
});

test("release 只删自己那把锁", async (t) => {
  // 场景：我们持锁 → 安装没跑起来 → 释放。中间另一进程把锁抢走（我们的锁过期被回收），
  // 无条件 rmSync 会把对方正在用的锁删掉，互斥形同虚设。
  const cacheFile = tmpCache(t);
  const lockFile = path.join(path.dirname(cacheFile), "upgrade.lock");
  let stolen = false;
  await runUpgradeCheck({
    current: "0.20.10",
    cacheFile,
    env: {},
    installedGlobally: true,
    fetchImpl: fetchReturning("0.21.0"),
    install: () => {
      // 模拟另一个进程在我们安装失败后立刻建了自己的锁
      fs.rmSync(lockFile, { force: true });
      fs.writeFileSync(lockFile, JSON.stringify({ token: "deadbeef", cliPid: process.pid, at: Date.now() }));
      stolen = true;
      return false; // 安装没起来 → 走 release()
    },
  });
  assert.ok(stolen);
  assert.equal(JSON.parse(fs.readFileSync(lockFile, "utf8")).token, "deadbeef", "不能删别人的锁");
});

test("缓存是合法但非对象的 JSON 时不抛错，照常判断升级", async (t) => {
  // null / [] / "x" 都是合法 JSON；旧实现直接读 cache.checkedAt → TypeError，
  // 被 bin 的兜底 catch 吞掉，结果是升级检查静默停摆
  const cacheFile = tmpCache(t);
  fs.writeFileSync(cacheFile, "null");
  const installed = [];
  const res = await runUpgradeCheck({
    current: "0.20.10",
    cacheFile,
    env: {},
    installedGlobally: true,
    fetchImpl: fetchReturning("0.21.0"),
    install: async (v, onSpawn) => {
      installed.push(v);
      onSpawn?.(process.pid); // 真实 install 会在这里把 npm 的 pid 记进锁
      return true;
    },
  });
  assert.deepEqual(installed, ["0.21.0"], "坏缓存要当成没有缓存");
  assert.equal(res.latest, "0.21.0");
});

test("接管陈旧锁时按内容核对：挪到的不是判定过的那把就放回去", async (t) => {
  const { takeoverStaleLock } = await import("../src/upgrade.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-takeover-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lockFile = path.join(dir, "upgrade.lock");

  // 场景：我以为那是「oldone」这把陈旧锁，但别人刚换上自己的「newone」
  fs.writeFileSync(lockFile, JSON.stringify({ token: "newone", cliPid: process.pid, at: Date.now() }));
  const took = takeoverStaleLock(lockFile, { token: "oldone" });
  assert.equal(took, false, "内容对不上要放弃");
  const left = JSON.parse(fs.readFileSync(lockFile, "utf8"));
  assert.equal(left.token, "newone", "人家的活锁必须原样在原位");
  assert.deepEqual(
    fs.readdirSync(dir).filter((n) => n.includes(".stale.")),
    [],
    "不该留下搬运用的一半文件",
  );

  // 正常路径：内容一致就接管（锁文件被挪走，随后由调用方 wx 重建）
  fs.writeFileSync(lockFile, JSON.stringify({ token: "oldone", cliPid: 999999, at: 1 }));
  assert.equal(takeoverStaleLock(lockFile, { token: "oldone" }), true, "内容一致要能接管");
  assert.equal(fs.existsSync(lockFile), false, "接管后原路径应是空的，等 wx 重建");
});
