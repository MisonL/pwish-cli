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

  // 提醒走 log() → stderr，以前这里 setSink 收的是 stdout，messages 永远是空的，
  // 断言又写成 `length === 0 || true`（恒真）→ 把提醒整段删掉测试也不会红
  const errLines = [];
  const orig = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk) => {
    errLines.push(String(chunk));
    return true;
  };
  try {
    const out = precheckImages([file]);
    assert.deepEqual(out, [file], "不应拦截");
  } finally {
    process.stderr.write = orig;
  }
  assert.match(errLines.join(""), /开头字节不像常见图片格式/, "应给出提醒");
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

test("超过 20MB 在 precheck 阶段就拦下（--dry-run 也要能发现）", (t) => {
  const dir = tmp(t);
  const big = path.join(dir, "big.png");
  // 只写 1 字节头 + 稀疏文件扩展，避免真的占 21MB 磁盘
  const fd = fs.openSync(big, "w");
  fs.writeSync(fd, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  fs.ftruncateSync(fd, 21 * 1024 * 1024);
  fs.closeSync(fd);
  // 以前这里要等真正上传才报 FILE_TOO_LARGE，dry-run 会说「计划 OK」
  assert.throws(() => precheckImages([big]), /超过 20MB 上限/);
});
