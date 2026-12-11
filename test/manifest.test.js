import assert from "node:assert/strict";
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
  const dir = tmp(t);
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
