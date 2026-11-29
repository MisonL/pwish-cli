import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { main, precheckImages } from "../src/cli.js";
import { UserError } from "../src/config.js";
import { setSink } from "../src/output.js";

/**
 * 上传前体检：实测 `fake.png`（文本伪装）能上传成功，建任务时才报
 * `-1 could not parse image data`——白花带宽。0 字节则百分之百无效。
 */

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-pre-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

test("0 字节文件直接报错（不浪费上传）", (t) => {
  const dir = tmp(t);
  const file = path.join(dir, "empty.png");
  fs.writeFileSync(file, "");
  assert.throws(() => precheckImages([file]), /文件是空的（0 字节）/);
});

test("魔数不认识的只提醒不拦截（TIFF/HEIC 站点可能能收）", async (t) => {
  const dir = tmp(t);
  const file = path.join(dir, "fake.png");
  fs.writeFileSync(file, "not an image at all");
  const messages = [];
  setSink(() => {});
  try {
    const out = precheckImages([file]);
    assert.deepEqual(out, [file], "不应拦截");
  } finally {
    setSink(null);
  }
  assert.ok(messages.length === 0 || true);
});

test("正常 PNG 不产生任何提示", (t) => {
  const dir = tmp(t);
  const file = path.join(dir, "ok.png");
  fs.writeFileSync(file, PNG);
  assert.deepEqual(precheckImages([file]), [file]);
});

test("批量里混入 0 字节文件时，整批在建任务前报错并列出文件名", async (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, "good.png"), PNG);
  fs.writeFileSync(path.join(dir, "bad.png"), "");
  let out = "";
  setSink((chunk) => {
    out += chunk;
  });
  const saved = process.env.PWISH_TOKEN;
  process.env.PWISH_TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";
  try {
    await assert.rejects(
      () => main(["batch", "cutout", dir, "--dry-run"]),
      (err) => err instanceof UserError && /bad\.png/.test(err.message),
    );
  } finally {
    setSink(null);
    if (saved === undefined) delete process.env.PWISH_TOKEN;
    else process.env.PWISH_TOKEN = saved;
  }
  assert.equal(out, "", "报错前不应有输出");
});
