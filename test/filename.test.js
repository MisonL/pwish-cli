import assert from "node:assert/strict";
import test from "node:test";
import { safeName, timestamp } from "../src/filename.js";

test("timestamp 生成可跨平台的文件名片段（本地时间 + 毫秒）", () => {
  // 用本地构造的 Date，避免测试结果随 CI 时区漂移
  const s = timestamp(new Date(2026, 10, 27, 10, 30, 0, 123));
  assert.equal(s, "2026-11-27T10-30-00-123", "含毫秒：只到秒会让同一秒内的两次运行互相覆盖");
  assert.ok(!/[:.]/.test(s), "不能含冒号或点，Windows 会拒绝");
});

test("timestamp 用本地时间，跟 ls -l 对得上", () => {
  const local = new Date(2026, 0, 2, 3, 4, 5, 6);
  const s = timestamp(local);
  assert.ok(s.startsWith("2026-01-02T03-04-05"), `本地时间应为 03-04-05，实际 ${s}`);
});

test("safeName 清掉路径分隔符，防止写出到目标目录之外", () => {
  assert.equal(safeName("../../etc/passwd"), "etc-passwd");
  assert.equal(safeName("a/b\\c"), "a-b-c");
  assert.equal(safeName("main"), "main");
});

test("safeName 处理 Windows 保留字符、控制字符与首尾点", () => {
  assert.equal(safeName('a:b*c?d"e<f>g|h'), "a-b-c-d-e-f-g-h");
  assert.equal(safeName("x\u0000y\u001fz"), "x-y-z");
  assert.equal(safeName("...hidden..."), "hidden");
  assert.equal(safeName("  spaced  "), "spaced");
});

test("safeName 空值与超长输入都有兜底", () => {
  assert.equal(safeName(""), "image");
  assert.equal(safeName(undefined), "image");
  assert.equal(safeName("../"), "image");
  assert.equal(safeName("x".repeat(200)).length, 80);
});

test("safeName 保留中文与常见符号", () => {
  assert.equal(safeName("白底主图"), "白底主图");
  assert.equal(safeName("main-v2 (1)"), "main-v2 (1)");
});

test("sanitizeName 只消毒不截断（保留时间戳等后缀）", async () => {
  const { sanitizeName } = await import("../src/filename.js");
  const long = `${"长".repeat(80)}-cutout-2026-11-29T06-51-55`;
  const out = sanitizeName(long);
  assert.ok(out.endsWith("-cutout-2026-11-29T06-51-55"), `后缀被截掉了：${out.slice(-30)}`);
  assert.ok(out.includes("长"));
  assert.equal(sanitizeName("a/b:c*d"), "a-b-c-d");
});

test("fitName 按字节裁剪并保留结尾（中文 3 字节）", async () => {
  const { fitName } = await import("../src/filename.js");
  const long = `${"超".repeat(100)}-cutout-2026-11-29T06-51-55`;
  const out = fitName(long, 240);
  assert.ok(Buffer.byteLength(out, "utf8") <= 240, "超出字节上限");
  assert.ok(out.endsWith("-cutout-2026-11-29T06-51-55"), "结尾必须保留");
  assert.equal(fitName("short", 240), "short");
});

test("文件大小格式：小于 1KB 显示字节，不再出现「0 KB」", async () => {
  const { formatBytes } = await import("../src/cli.js");
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(12), "12 B");
  assert.equal(formatBytes(1023), "1023 B");
  assert.equal(formatBytes(1024), "1 KB");
  assert.equal(formatBytes(53807), "53 KB");
  assert.equal(formatBytes(1536000), "1.5 MB");
  assert.equal(formatBytes(undefined), "0 B", "空值也不能抛");
});
