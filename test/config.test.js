import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pwish-test-"));
process.env.PWISH_CONFIG_DIR = tmpDir;

const { loadConfig, saveConfig, userIdOfToken, resolveToken, UserError, CONFIG_PATH } = await import("../src/config.js");
const { loginWithToken } = await import("../src/api.js");

test("没有 token 时 resolveToken 抛 NO_TOKEN", () => {
  saveConfig({ token: "" });
  assert.throws(() => resolveToken(loadConfig()), (err) => err instanceof UserError && err.code === "NO_TOKEN");
});

test("saveConfig/loadConfig 往返，且文件权限 0600", () => {
  saveConfig({ token: "v2,10000003,482,abc", outDir: "out-test" });
  const cfg = loadConfig();
  assert.equal(cfg.token, "v2,10000003,482,abc");
  assert.equal(cfg.outDir, "out-test");
  assert.equal(cfg.productId, 482);
  if (process.platform !== "win32") {
    // Windows 没有 POSIX 权限位，这里只验证 POSIX 平台
    const mode = fs.statSync(CONFIG_PATH).mode & 0o777;
    assert.equal(mode.toString(8), "600");
  }
});

test("环境变量覆盖配置文件", () => {
  saveConfig({ token: "v2,10000003,482,abc" });
  process.env.PWISH_TOKEN = "v2,10000002,482,def";
  try {
    assert.equal(loadConfig().token, "v2,10000002,482,def");
  } finally {
    delete process.env.PWISH_TOKEN;
  }
});

test("userIdOfToken 解析第二段", () => {
  assert.equal(userIdOfToken("v2,10000001,482,deadbeef"), 10000001);
  assert.equal(userIdOfToken("garbage"), null);
  assert.equal(userIdOfToken(""), null);
});

test("loginWithToken 拒绝格式不对的 token", () => {
  assert.throws(() => loginWithToken("abc"), /格式/);
  assert.throws(() => loginWithToken(""), /格式/);
  assert.equal(loginWithToken(" v2,10000003,482,x "), "v2,10000003,482,x");
});

test("OSS V1 签名用生产函数算，且与手工推导的规范串一致", async () => {
  const { ossV1Signature } = await import("../src/upload.js");
  const secret = "test-secret";
  const date = "Wed, 25 Nov 2026 06:27:53 GMT";
  const token = "sts-token";
  const bucket = "picwishsz";
  const key = "pub/tasks/input/llm_chats/x.png";
  const ossHeaders = { "X-Oss-Date": date, "x-oss-security-token": token }; // 大小写混写，验证归一

  const signature = ossV1Signature({
    verb: "PUT",
    mime: "image/png",
    date,
    ossHeaders,
    bucket,
    key,
    secret,
  });

  const canonical = "x-oss-date:" + date + "\n" + "x-oss-security-token:" + token + "\n";
  const sts = `PUT\n\nimage/png\n${date}\n${canonical}/${bucket}/${key}`;
  const expected = crypto.createHmac("sha1", secret).update(sts).digest("base64");

  assert.equal(signature, expected);
});


test("损坏的配置文件给出明确错误", async () => {
  const { loadConfig } = await import("../src/config.js");
  fs.writeFileSync(CONFIG_PATH, "{not json", { mode: 0o600 });
  assert.throws(() => loadConfig(), (err) => err instanceof UserError && err.code === "BAD_CONFIG");
  fs.rmSync(CONFIG_PATH);
});

test.after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("writeCachedUser 是原子写：失败时不会留下半截 JSON", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-cache-"));
  const saved = process.env.PWISH_CONFIG_DIR;
  process.env.PWISH_CONFIG_DIR = dir;
  try {
    const mod = await import(`../src/config.js?t=${Date.now()}`);
    mod.writeCachedUser({ userId: 1, vip: false, verifiedAt: 123 });
    const file = path.join(dir, "user.json");
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { userId: 1, vip: false, verifiedAt: 123 });
    // 不留下临时文件
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp")), []);
  } finally {
    if (saved === undefined) delete process.env.PWISH_CONFIG_DIR;
    else process.env.PWISH_CONFIG_DIR = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("已存在的宽松配置目录会被收紧到 0700", async (t) => {
  if (process.platform === "win32") return t.skip("Windows 没有 POSIX 权限位");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-perm-"));
  const saved = process.env.PWISH_CONFIG_DIR;
  process.env.PWISH_CONFIG_DIR = dir;
  try {
    // 模拟「历史遗留的 0777 目录」：mkdirSync 的 mode 只在创建时生效
    fs.chmodSync(dir, 0o777);
    const mod = await import(`../src/config.js?t=${Date.now()}`);
    mod.saveConfig({ userId: 1 });
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700, "目录权限要纠正");
    assert.equal(fs.statSync(path.join(dir, "config.json")).mode & 0o777, 0o600, "配置文件要 0600");
  } finally {
    if (saved === undefined) delete process.env.PWISH_CONFIG_DIR;
    else process.env.PWISH_CONFIG_DIR = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
