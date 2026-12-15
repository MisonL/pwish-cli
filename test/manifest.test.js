import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadManifest, saveManifest, recordDone, splitByManifest, inputFingerprint, manifestPath } from "../src/manifest.js";

function tmp(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "pw-mf-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

test("清单：写入后可读回，缺文件/坏 JSON 都当空清单", (t) => {
  const dir = tmp(t);
  assert.deepEqual(loadManifest(dir), { version: 1, done: {} }, "没有清单时是空的");
  const m = { version: 1, done: {} };
  recordDone(m, "k1", { tool: "cutout", file: "/x/a.png" });
  saveManifest(dir, m);
  const back = loadManifest(dir);
  assert.ok(back.done.k1, "写进去的要能读回来");
  assert.equal(back.done.k1.tool, "cutout");

  const file = manifestPath(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{ 坏掉的");
  assert.deepEqual(loadManifest(dir).done, {}, "损坏时按空清单处理，不能崩");
});

test("指纹随内容变化：改了文件就要重新处理", (t) => {
  const dir = tmp(t);
  const f = path.join(dir, "a.png");
  fs.writeFileSync(f, "one");
  const k1 = inputFingerprint(f, "cutout");
  fs.writeFileSync(f, "two-longer");
  const k2 = inputFingerprint(f, "cutout");
  assert.notEqual(k1, k2, "大小变了指纹必须变");
  assert.equal(inputFingerprint(f, "upscale").startsWith("upscale|"), true, "不同工具的键不能互相命中");
});

test("分流：已处理的进 already，新的进 pending，stat 失败不抛", (t) => {
  const dir = tmp(t);
  const a = path.join(dir, "a.png");
  const b = path.join(dir, "b.png");
  fs.writeFileSync(a, "a");
  fs.writeFileSync(b, "b");
  const m = { version: 1, done: {} };
  recordDone(m, inputFingerprint(a, "cutout"), { tool: "cutout", file: a });
  const { pending, already } = splitByManifest([a, b, path.join(dir, "gone.png")], "cutout", m);
  assert.deepEqual(already, [a]);
  assert.deepEqual(pending.map((x) => x.file).sort(), [b, path.join(dir, "gone.png")].sort());
});

test("清单条目有上限，超出按时间砍最旧的", (t) => {
  tmp(t); // 只为把临时配置目录准备好（用例不直接用它）
  const m = { version: 1, done: {} };
  for (let i = 0; i < 5005; i += 1) m.done[`k${i}`] = { at: new Date(1700000000000 + i).toISOString() };
  recordDone(m, "newest", { tool: "x", file: "/x" });
  assert.ok(Object.keys(m.done).length <= 5000, "不能无上限增长");
  assert.ok(m.done.newest, "刚写的不能被砍掉");
  assert.equal(m.done.k0, undefined, "最旧的应当被淘汰");
});

test("清单文件会按天数和数量清理：老的不留，正用的不碰", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { manifestsDir, manifestPath, saveManifest, pruneManifests } = await import("../src/manifest.js");

  fs.rmSync(manifestsDir(), { recursive: true, force: true });
  fs.mkdirSync(manifestsDir(), { recursive: true });
  const dir = manifestsDir();
  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;

  // 40 天前的一个：超过 30 天，应当删掉
  const old = path.join(dir, "old.json");
  fs.writeFileSync(old, "{}");
  fs.utimesSync(old, new Date(now - 40 * DAY), new Date(now - 40 * DAY));

  // 250 个 10 天前的：超过 200 上限，且都老到可以动，应按 mtime 从旧往新删到 200
  for (let i = 0; i < 250; i += 1) {
    const f = path.join(dir, `fresh-${String(i).padStart(3, "0")}.json`);
    fs.writeFileSync(f, "{}");
    const t = new Date(now - (10 * DAY + i * 60_000)); // 10 天前起，i 越大越旧
    fs.utimesSync(f, t, t);
  }

  const { removed } = pruneManifests({ now });
  const left = fs.readdirSync(dir);
  assert.ok(!left.includes("old.json"), "超过 30 天的清单要删掉");
  assert.equal(left.length, 200, `应保留 200 个，实际 ${left.length}`);

  // 新语义：数量超上限时只删「7 天没写过」的。刚用过的清单不能被数量上限带走，
  // 否则那类目录重跑时会重新提交、重新扣额度。
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 250; i += 1) {
    const f = path.join(dir, `recent-${String(i).padStart(3, "0")}.json`);
    fs.writeFileSync(f, "{}");
    const t = new Date(now - i * 60_000); // 全在 250 分钟内
    fs.utimesSync(f, t, t);
  }
  const r2 = pruneManifests({ now });
  assert.equal(r2.removed, 0, "新鲜清单一个都不能删");
  assert.equal(fs.readdirSync(dir).length, 250, "超过 200 但都新鲜时要原样保留");
  assert.equal(removed, 51, "40 天前 1 个 + 超上限 50 个");
  assert.ok(left.includes("fresh-000.json"), "最新的必须留着");
  assert.ok(!left.includes("fresh-249.json"), "最旧的应被删掉");

  // 正在用的目录刚写过：不能被数量上限带走（新语义只删 7 天没写过的）
  const active = path.join("/tmp", "pw-prune-active");
  saveManifest(active, { version: 1, done: { k: { at: new Date().toISOString() } } }, { now });
  assert.ok(fs.existsSync(manifestPath(active)), "刚写过的清单必须还在");
  assert.equal(fs.readdirSync(dir).filter((n) => n.startsWith("recent-")).length, 250, "新鲜清单不能被数量上限删掉");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("读清单出错（不是 ENOENT）时宁可抛错，也不整份覆盖对方记录", () => {
  // 旧实现把任何读失败都当成「没有清单」，直接拿自己的 done 覆盖整份文件——
  // EBUSY / EPERM（Windows 上对方正开着文件）时，对方 2 秒内的记录就被抹掉了。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-mfread-"));
  const out = path.join(dir, "out");
  try {
    saveManifest(out, { version: 1, done: { keep: { at: "1" } } });
    const file = manifestPath(out);
    const realRead = fs.readFileSync;
    // 只让「读清单」这一下失败，模拟文件被别的进程独占
    fs.readFileSync = (target, ...rest) => {
      if (String(target) === file) {
        const err = new Error("resource busy");
        err.code = "EBUSY";
        throw err;
      }
      return realRead(target, ...rest);
    };
    try {
      assert.throws(() => saveManifest(out, { version: 1, done: { mine: { at: "2" } } }), /resource busy/);
    } finally {
      fs.readFileSync = realRead;
    }
    // 抛错之后磁盘上的记录必须还是原来那条，没有被自己那份覆盖掉
    assert.deepEqual(Object.keys(loadManifest(out).done), ["keep"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("符号链接输出目录与真实路径共用一个清单（--skip-existing 不会各算各的）", () => {
  // macOS 上 /tmp 是 /private/tmp 的符号链接，只按 path.resolve 算键会生成两份清单
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-link-"));
  const real = path.join(dir, "real");
  const link = path.join(dir, "link");
  fs.mkdirSync(real);
  try {
    fs.symlinkSync(real, link);
  } catch {
    fs.rmSync(dir, { recursive: true, force: true });
    return; // Windows 无权限建软链：跳过这条
  }
  try {
    saveManifest(real, { version: 1, done: { a: { at: "1" } } });
    assert.equal(manifestPath(link), manifestPath(real), "两个路径必须落到同一个清单文件");
    assert.deepEqual(Object.keys(loadManifest(link).done), ["a"], "从链接读也要读到同一份记录");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("输出目录还不存在时，键不随目录创建而变化", () => {
  // 前一版对整条路径 realpathSync：目录不存在时退回 resolve，于是同一个 -o
  // 在「批量开始前」和「目录被创建后」算出两个键，--skip-existing 失效。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-key-"));
  const out = path.join(dir, "not-created-yet", "out");
  try {
    const before = manifestPath(out);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.mkdirSync(out);
    const after = manifestPath(out);
    assert.equal(after, before, "目录创建前后必须落到同一个清单");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("老键迁移不会覆盖刚被另一进程建好的新清单", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-mig-"));
  const out = path.join(dir, "out");
  try {
    fs.mkdirSync(out);
    const mfDir = path.join(process.env.PWISH_CONFIG_DIR, "manifests");
    fs.mkdirSync(mfDir, { recursive: true });
    // 造一个「老键」：把 resolved 路径的哈希算出来（不依赖 realpath 结果）
    const crypto = await import("node:crypto");
    const legacy = crypto.createHash("sha256").update(path.resolve(out)).digest("hex").slice(0, 16);
    const newKey = path.basename(manifestPath(out), ".json");
    if (legacy === newKey) return; // 该平台上两个键相同，无需迁移测试
    fs.writeFileSync(path.join(mfDir, `${legacy}.json`), JSON.stringify({ version: 1, done: { old: {} } }));
    // 目标已存在：另一进程刚建好的新清单
    fs.writeFileSync(path.join(mfDir, `${newKey}.json`), JSON.stringify({ version: 1, done: { fresh: {} } }));
    loadManifest(out); // 触发迁移
    assert.deepEqual(Object.keys(loadManifest(out).done), ["fresh"], "不能覆盖新清单");
    assert.ok(fs.existsSync(path.join(mfDir, `${legacy}.json`)), "老清单也不能删，避免丢记录");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("老键迁移是原子链接：成功搬家、记录完整", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-mig2-"));
  const out = path.join(dir, "out");
  try {
    fs.mkdirSync(out);
    const mfDir = path.join(process.env.PWISH_CONFIG_DIR, "manifests");
    fs.mkdirSync(mfDir, { recursive: true });
    const legacy = createHash("sha256").update(path.resolve(out)).digest("hex").slice(0, 16);
    const target = manifestPath(out);
    if (path.basename(target) === `${legacy}.json`) return; // 该平台上老键就是新键
    fs.writeFileSync(path.join(mfDir, `${legacy}.json`), JSON.stringify({ version: 1, done: { moved: {} } }));
    assert.deepEqual(Object.keys(loadManifest(out).done), ["moved"], "老记录要能读到");
    assert.ok(fs.existsSync(target), "新键必须有文件");
    assert.ok(!fs.existsSync(path.join(mfDir, `${legacy}.json`)), "搬完删老键");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("两个进程各带 5000 条合并后仍不超过上限", () => {
  // 合并只并集不裁剪：两个进程各自顶到 5000 条，并起来就是 1 万条
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-cap-"));
  const out = path.join(dir, "out");
  const bulk = (prefix) => {
    const done = {};
    for (let i = 0; i < 5000; i += 1) done[`${prefix}-${i}`] = { at: "2026-01-01T00:00:00.000Z" };
    return { version: 1, done };
  };
  try {
    saveManifest(out, bulk("a"));
    saveManifest(out, bulk("b"));
    const n = Object.keys(loadManifest(out).done).length;
    assert.ok(n <= 5000, `合并后应有上限，实际 ${n} 条`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Windows 上 `out.` 与 `out` 必须算同一个键（尾点/尾空格会被系统吃掉）", async () => {
  // Windows 建目录时静默去掉每段结尾的点和空格：`-o out.` 首次写清单用带点的键，
  // 目录建好之后 realpath 回来是不带点的键 → --skip-existing 失效一次、重跑重复扣额度
  const { normalizeWin32Path } = await import("../src/manifest.js");
  assert.equal(normalizeWin32Path("C:\\out."), normalizeWin32Path("C:\\out"), "尾点要归一");
  assert.equal(normalizeWin32Path("C:\\out "), normalizeWin32Path("C:\\out"), "尾空格要归一");
  assert.equal(normalizeWin32Path("C:\\Out\\Sub. "), "c:\\out\\sub", "每段都要归一，且大小写不敏感");
  assert.equal(normalizeWin32Path("C:\\out\\a."), "c:\\out\\a");
  // `\\?\` 扩展长度路径绕过 Win32 的路径规整：结尾的点是**真实字符**，不能剥
  assert.equal(normalizeWin32Path("\\\\?\\C:\\out."), "\\\\?\\c:\\out.");
  assert.notEqual(normalizeWin32Path("\\\\?\\C:\\out."), normalizeWin32Path("\\\\?\\C:\\out"), "扩展路径下 out. 与 out 是两个目录");
});

test("换 realpath 实现后，老清单里的指纹仍然命中（不重复扣额度）", async () => {
  // 主键改成 native realpath 之后，Windows 上老记录（普通 realpath、8.3 短名）会被当成新输入。
  // 查找时两个变体都认，就不用让用户为升级重跑一遍
  const { inputFingerprints, fingerprintHit } = await import("../src/manifest.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-fp-"));
  const file = path.join(dir, "a.png");
  try {
    fs.writeFileSync(file, "x");
    const fps = inputFingerprints(file, "cutout");
    assert.ok(fps.length >= 1);
    // 用「最后那个变体」（模拟老版本写的键）造清单，应当被认成已处理
    const legacy = fps[fps.length - 1];
    const manifest = { version: 1, done: { [legacy]: { at: new Date().toISOString() } } };
    const split = splitByManifest([file], "cutout", manifest);
    assert.equal(split.already.length, 1, "老键也要命中，否则升级后会重跑重复扣额度");
    assert.equal(split.pending.length, 0);

    // POSIX 上两个变体相同（上面这条等于只测了主键）；这里直接测命中判断的机制：
    // 清单里只有「另一个变体」时也必须算处理过
      assert.equal(fingerprintHit({ legacy: {} }, ["primary", "legacy"]), true, "任一变体命中就算处理过");
    assert.equal(fingerprintHit({ other: {} }, ["primary", "legacy"]), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("realpath 失败时不能把 null 拼进指纹（否则同大小的文件互相冒认）", async () => {
  // realpathOf 失败返回 null；以前直接拼进键，所有失败的文件都变成
  // `tool|null|size|mtime`，同大小的文件会被当成「已处理」，--skip-existing 下静默不出图
  // 用真实的失败路径验证：mock 不了 fs，就看代码在拿不到真实路径时抛错而不是产出 null 键
  const { inputFingerprints } = await import("../src/manifest.js");
  assert.throws(
    () => inputFingerprints("/definitely/not/here.png", "cutout"),
    /ENOENT|no such file/i,
    "不存在的文件应当抛错，交给上层按正常校验处理",
  );
  // 直接测拼接逻辑：realpath 全失败时必须抛错，而不是产出一个共享的 null 键
  const { fingerprintKeys } = await import("../src/manifest.js");
  const st = { size: 7, mtimeMs: 1000 };
  assert.throws(() => fingerprintKeys("cutout", st, [null]), /无法解析真实路径/);
  assert.throws(() => fingerprintKeys("cutout", st, [null, ""]), /无法解析真实路径/);
  assert.deepEqual(fingerprintKeys("cutout", st, [null, "/x/a.png"]), ["cutout|/x/a.png|7|1000"]);
  assert.deepEqual(fingerprintKeys("cutout", st, ["/x/a.png", "/x/a.png"]), ["cutout|/x/a.png|7|1000"], "重复变体只留一条");
});
