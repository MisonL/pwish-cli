import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { assertSafeUrl } from "../src/tasks.js";

test("assertSafeUrl 只放行 https + 白名单域名", () => {
  const ok = "https://picwishsz.oss-cn-shenzhen.aliyuncs.com/pub/x.png?Expires=1";
  assert.equal(assertSafeUrl(ok), ok);
  assert.ok(assertSafeUrl("https://qncdn.aoscdn.com/a.png"));
  assert.throws(() => assertSafeUrl("http://picwishsz.oss-cn-shenzhen.aliyuncs.com/a.png"), /https/);
  assert.throws(() => assertSafeUrl("https://evil.example.com/a.png"), /白名单/);
  assert.throws(() => assertSafeUrl("https://aliyuncs.com.evil.com/a.png"), /白名单/);
  assert.throws(() => assertSafeUrl("not-a-url"), /不合法/);
});

test("downloadImage 带超时信号，且拒绝白名单外的地址", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { downloadImage } = await import("../src/tasks.js");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-dl-"));
  let seenSignal = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_url, opts) => {
    seenSignal = opts?.signal;
    return {
      ok: true,
      arrayBuffer: async () => {
        const b = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
      },
    };
  };
  try {
    const out = await downloadImage(
      "https://picwishsz.oss-cn-shenzhen.aliyuncs.com/a.png",
      dir,
      "../../escape",
    );
    assert.ok(seenSignal, "必须传 AbortSignal 兜住卡住的下载");
    // 文件名被消毒：不能跳出目标目录
    assert.equal(path.dirname(out.file), dir);
    assert.equal(path.basename(out.file), "escape.png");
  } finally {
    globalThis.fetch = realFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }

  await assert.rejects(
    () => downloadImage("https://evil.example.com/a.png", dir, "x"),
    /白名单/,
  );
});

test("downloadImage 遇到 HTTP 200 的 XML 错误体不会落盘", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { downloadImage } = await import("../src/tasks.js");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-dl2-"));
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => "",
    arrayBuffer: async () => {
      const s = '<?xml version="1.0"?><Error><Code>AccessDenied</Code></Error>';
      return new TextEncoder().encode(s).buffer;
    },
  });
  try {
    await assert.rejects(
      () => downloadImage("https://picwishsz.oss-cn-shenzhen.aliyuncs.com/a.png", dir, "x"),
      /下载结果不是图片.*AccessDenied/,
    );
    assert.deepEqual(fs.readdirSync(dir), [], "错误体不能被写成图片文件");
  } finally {
    globalThis.fetch = realFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("downloadImage 对超长文件名保留时间戳后缀，避免两次运行互相覆盖", async () => {
  const { downloadImage } = await import("../src/tasks.js");
  const { setFetch, resetFetch } = await import("../src/net.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-long-"));
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  setFetch(async () => ({
    ok: true,
    status: 200,
    arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength),
  }));
  try {
    const base = `${"超".repeat(80)}-cutout-2026-11-29T06-51-55`;
    const a = await downloadImage("https://x.aliyuncs.com/a.png", dir, base, ".png");
    const b = await downloadImage("https://x.aliyuncs.com/a.png", dir, `${base}-b`, ".png");
    assert.notEqual(a.file, b.file, "不同基名必须落成不同文件");
    assert.match(path.basename(a.file), /cutout-2026-11-29T06-51-55\.png$/, "时间戳后缀不能丢");
    assert.ok(Buffer.byteLength(path.basename(a.file), "utf8") <= 255);
  } finally {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("结果地址 302 到非白名单主机时拒绝（不自动跟随重定向）", async () => {
  const { downloadImage } = await import("../src/tasks.js");
  const { setFetch, resetFetch } = await import("../src/net.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-redir-"));
  const seen = [];
  setFetch(async (url) => {
    seen.push(String(url));
    return {
      status: 302,
      ok: false,
      headers: { get: (k) => (k.toLowerCase() === "location" ? "http://127.0.0.1:8080/steal.png" : null) },
      text: async () => "",
      arrayBuffer: async () => new ArrayBuffer(0),
    };
  });
  try {
    await assert.rejects(
      () => downloadImage("https://picwishsz.oss-cn-shenzhen.aliyuncs.com/pub/a.png", dir, "x", ".png"),
      /只允许|白名单|不允许/,
    );
    assert.equal(seen.length, 1, "不该真的去请求内网地址");
  } finally {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("落盘扩展名以真实字节为准：URL 写 .png 但内容是 JPEG 时存成 .jpg", async (t) => {
  const { downloadImage } = await import("../src/tasks.js");
  const { setFetch, resetFetch } = await import("../src/net.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-sniff-"));
  t.after(() => {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9]);
  setFetch(async () => ({
    ok: true,
    status: 200,
    arrayBuffer: async () => jpg.buffer.slice(jpg.byteOffset, jpg.byteOffset + jpg.byteLength),
  }));

  // 第三方 CDN 常见：URL 是 .png，实际返回 JPEG
  const saved = await downloadImage("https://x.aliyuncs.com/a.png", dir, "cutout", ".png");
  assert.ok(saved.file.endsWith(".jpg"), `应按字节存成 .jpg，实际 ${saved.file}`);
  const files = fs.readdirSync(dir);
  assert.deepEqual(files, [path.basename(saved.file)], "不该留下扩展名不符的 .png 空壳");
});

test("并发下载同名结果不会互相覆盖（O_EXCL 抢名）", async (t) => {
  const { downloadImage } = await import("../src/tasks.js");
  const { setFetch, resetFetch } = await import("../src/net.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-race-"));
  t.after(() => {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 5, 5]);
  setFetch(async () => ({
    ok: true,
    status: 200,
    arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength),
  }));

  // 4 个 worker 用同一个 basename：以前「检查空闲 → 写入」之间有窗口，会覆盖成 1 个文件
  const urls = ["a", "b", "c", "d"].map((n) => `https://x.aliyuncs.com/${n}.png`);
  const saved = await Promise.all(urls.map(() => downloadImage(urls[0], dir, "same", ".png")));

  const files = fs.readdirSync(dir);
  assert.equal(files.length, 4, `4 次下载应落 4 个文件，实际 ${files.length}：${files.join(", ")}`);
  assert.equal(new Set(saved.map((s) => s.file)).size, 4, "每次都要拿到不同的路径");
});

test("写入失败时不留下「名字正常、内容半截」的文件", { skip: process.platform === "win32" }, async (t) => {
  const { writeFileUnique } = await import("../src/tasks.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-partial-"));
  const out = path.join(dir, "out");
  fs.mkdirSync(out);
  // 目标目录不可写，模拟落盘失败；清理要先恢复权限（钩子按注册顺序执行）
  fs.chmodSync(out, 0o500);
  t.after(() => {
    try {
      fs.chmodSync(out, 0o700);
    } catch {
      /* 目录可能已被移除 */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  assert.throws(() => writeFileUnique(path.join(out, "a.png"), Buffer.from([1, 2, 3])));
  fs.chmodSync(out, 0o700);
  assert.deepEqual(fs.readdirSync(out), [], "失败后不该留下任何文件（含 .part）");
});

test("并发同 basename 时每个人拿到的都是完整文件", async (t) => {
  const { writeFileUnique } = await import("../src/tasks.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-intact-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const payloads = Array.from({ length: 4 }, (_, i) => Buffer.alloc(2048, i + 1));
  const paths = payloads.map((buf) => writeFileUnique(path.join(dir, "same.png"), buf));

  assert.equal(new Set(paths).size, 4, "4 次写入应得 4 个不同路径");
  for (const [i, p] of paths.entries()) {
    const content = fs.readFileSync(p);
    assert.equal(content.length, 2048, "不能是半截文件");
    assert.ok(content.every((b) => b === i + 1), "内容必须是这次写入的那份，不能混");
  }
  assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith(".part")), "不该残留 .part");
});

test("writeFileUnique 在 240 字节超长名上也不超文件系统上限（临时名不能吃掉预算）", async () => {
  const { writeFileUnique } = await import("../src/tasks.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-lim-"));
  try {
    // fitName 的上限是 240 字节，扩展名再加 4 字节；临时名若再拼 stem 就会 ENAMETOOLONG
    const stem = "超".repeat(80);
    const out = writeFileUnique(path.join(dir, stem + ".png"), Buffer.from("x"));
    assert.ok(Buffer.byteLength(path.basename(out)) <= 255, `最终名 ${Buffer.byteLength(path.basename(out))} 字节`);
    assert.deepEqual(fs.readdirSync(dir), [path.basename(out)], "临时文件必须清理干净");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("白名单/协议/端口三条分支都带 BAD_URL，不会被当成可重试", async () => {
  const { assertSafeUrl } = await import("../src/tasks.js");
  const { isRetryableDownloadError } = await import("../src/cli.js");
  for (const url of ["http://aliyuncs.com/a.png", "https://aliyuncs.com:8080/a.png", "https://evil.com/a.png"]) {
    let err = null;
    try {
      assertSafeUrl(url);
    } catch (e) {
      err = e;
    }
    assert.ok(err, `${url} 应当被拒`);
    assert.equal(err.code, "BAD_URL", `${url} 的错误要带 BAD_URL：${err.message}`);
    // 这才是当初「白跑 3 轮」的病根：白名单/协议/端口的拒绝必须是不可重试的
    assert.equal(isRetryableDownloadError(err), false, `${url} 被拒后不该重试`);
  }
});

test("下载的总预算是「整张图」的，不是每一跳各给一份", async (t) => {
  // 以前每跳重定向都重新拿一份 timeoutMs（6 跳 = 6 倍），外层算好的总预算失效
  const { downloadImage } = await import("../src/tasks.js");
  const { setFetch, resetFetch } = await import("../src/net.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-hop-"));
  t.after(() => {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // 永远回 302，逐步拖时间；总预算 300ms，若每跳重置就会远超这个数
  let calls = 0;
  setFetch(async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 120));
    return {
      status: 302,
      headers: { get: (k) => (k.toLowerCase() === "location" ? "https://aliyuncs.com/next.png" : null) },
    };
  });
  const started = Date.now();
  let err = null;
  try {
    await downloadImage("https://aliyuncs.com/a.png", dir, "x", ".png", { timeoutMs: 300 });
  } catch (e) {
    err = e;
  }
  const elapsed = Date.now() - started;
  assert.ok(err, "应当失败（预算用尽或跳转过多）");
  // 主判据是请求次数：正解在第 4 跳前就用尽 300ms 预算；若每跳各给一份，会跑满 5 跳。
  // 时间只做宽松上界，避免慢机器上抖动
  assert.ok(calls <= 4, `预算用尽后不该继续发请求，实际发了 ${calls} 次`);
  assert.ok(elapsed < 2000, `不该拖到每跳各算一份预算，实际 ${elapsed}ms`);
});
