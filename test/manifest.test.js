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
