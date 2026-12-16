import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { collectInputs } from "../src/cli.js";

const dirs = [];
function tmpDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-batch-"));
  dirs.push(dir);
  return dir;
}

test.after(() => {
  for (const dir of dirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 清理失败不影响结论 */
    }
  }
});

test("collectInputs 只挑图片，按文件名排序", () => {
  const dir = tmpDir();
  for (const name of ["b.png", "a.JPG", "c.webp", "note.txt", "data.json"]) {
    fs.writeFileSync(path.join(dir, name), "x");
  }
  const files = collectInputs([dir]).map((f) => path.basename(f));
  assert.deepEqual(files, ["a.JPG", "b.png", "c.webp"]);
});

test("collectInputs 保留显式传入的文件，忽略扩展名判断", () => {
  const dir = tmpDir();
  const weird = path.join(dir, "raw.bin");
  fs.writeFileSync(weird, "x");
  assert.deepEqual(collectInputs([weird]), [weird]);
});

test("collectInputs 对不存在的路径抛出可读错误", () => {
  assert.throws(() => collectInputs([path.join(os.tmpdir(), "definitely-missing-xyz")]), /路径不存在/);
});

test("collectInputs 空目录返回空数组", () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "readme.txt"), "x");
  assert.deepEqual(collectInputs([dir]), []);
});

test("isQuotaExhausted 只在额度类错误上返回 true", async () => {
  const { isQuotaExhausted } = await import("../src/cli.js");
  for (const code of ["QUOTA_EXCEEDED", "CREDIT_NOT_ENOUGH", "DAILY_LIMIT_EXCEEDED", "FREE_PREVIEW_LIMIT_EXCEEDED"]) {
    assert.equal(isQuotaExhausted({ code }), true, code);
  }
  assert.equal(isQuotaExhausted({ code: "NETWORK_ERROR" }), false);
  assert.equal(isQuotaExhausted(new Error("boom")), false);
  assert.equal(isQuotaExhausted(null), false);
});

test("collectInputs 按真实路径去重：目录与其中的文件混传只算一次", () => {
  const dir = tmpDir();
  for (const name of ["a.png", "b.png"]) fs.writeFileSync(path.join(dir, name), "x");

  const inputs = collectInputs([dir, path.join(dir, "a.png"), `${dir}/./b.png`]);
  assert.equal(inputs.length, 2, `重复路径不应重复计入：${inputs.join(", ")}`);
  assert.deepEqual(
    inputs.map((f) => path.basename(f)).sort(),
    ["a.png", "b.png"],
  );
});

test("collectInputs 返回绝对路径，便于后续按名与去重", () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "c.png"), "x");
  const [abs] = collectInputs([dir]);
  assert.ok(path.isAbsolute(abs), `应为绝对路径：${abs}`);
});

test("numberFlag 拒绝非数字/越界/非整数，避免 NaN 传到下游", async () => {
  const { numberFlag } = await import("../src/cli.js");

  assert.equal(numberFlag(undefined, { flag: "--x", fallback: 7 }), 7);
  assert.equal(numberFlag("3", { flag: "--x" }), 3);
  assert.throws(() => numberFlag("abc", { flag: "--concurrency" }), /需要数字/);
  assert.equal(numberFlag("", { flag: "--x", min: 1, fallback: undefined }), undefined, "空串按未传处理");
  assert.throws(() => numberFlag("1.5", { flag: "--concurrency", integer: true }), /需要整数/);
  assert.throws(() => numberFlag("0", { flag: "--timeout", min: 1 }), /不能小于 1/);
  assert.throws(() => numberFlag("9", { flag: "--concurrency", max: 4 }), /不能大于 4/);
  assert.throws(() => numberFlag("Infinity", { flag: "--timeout" }), /需要数字/);
});

test("--concurrency abc 在联网前就报错（此前会静默变成 0 个 worker）", async () => {
  const { main } = await import("../src/cli.js");
  const { UserError } = await import("../src/config.js");
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "a.png"), "x");

  const saved = process.env.PWISH_TOKEN;
  process.env.PWISH_TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";
  try {
    await assert.rejects(
      () => main(["batch", "cutout", dir, "--concurrency", "abc"]),
      (err) => err instanceof UserError && /--concurrency 需要数字/.test(err.message),
    );
  } finally {
    if (saved === undefined) delete process.env.PWISH_TOKEN;
    else process.env.PWISH_TOKEN = saved;
  }
});

test("--timeout abc 在联网前就报错（此前会让轮询瞬间判超时）", async () => {
  const { main } = await import("../src/cli.js");
  const { UserError } = await import("../src/config.js");
  const dir = tmpDir();
  const img = path.join(dir, "a.png");
  fs.writeFileSync(img, "x");

  const saved = process.env.PWISH_TOKEN;
  process.env.PWISH_TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";
  try {
    await assert.rejects(
      () => main(["cutout", img, "--timeout", "abc"]),
      (err) => err instanceof UserError && /--timeout 需要数字/.test(err.message),
    );
  } finally {
    if (saved === undefined) delete process.env.PWISH_TOKEN;
    else process.env.PWISH_TOKEN = saved;
  }
});

test("enumFlag 拒绝非法枚举并给出可用值", async () => {
  const { enumFlag } = await import("../src/cli.js");
  assert.equal(enumFlag(undefined, { flag: "--x", allowed: ["a"], fallback: "a" }), "a");
  assert.equal(enumFlag("A", { flag: "--x", allowed: ["a"] }), "a");
  assert.equal(enumFlag("4k", { flag: "--size", allowed: ["1K", "2K", "4K"] }), "4K");
  assert.throws(() => enumFlag("9K", { flag: "--size", allowed: ["1K", "2K"] }), /--size 不支持「9K」，可用：1K \/ 2K/);
});

test("生成类参数在联网前校验：-s 9K / --format gif 都不发请求", async () => {
  const { main } = await import("../src/cli.js");
  const { UserError } = await import("../src/config.js");
  const saved = process.env.PWISH_TOKEN;
  process.env.PWISH_TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";
  try {
    await assert.rejects(
      () => main(["gen", "一只猫", "-s", "9K"]),
      (err) => err instanceof UserError && /--size 不支持/.test(err.message),
    );
    await assert.rejects(
      () => main(["gen", "一只猫", "--format", "gif"]),
      (err) => err instanceof UserError && /--format 不支持/.test(err.message),
    );
  } finally {
    if (saved === undefined) delete process.env.PWISH_TOKEN;
    else process.env.PWISH_TOKEN = saved;
  }
});

test("服装类画幅不接受 auto，非法比例本地拦下", async () => {
  const { main } = await import("../src/cli.js");
  const { UserError } = await import("../src/config.js");
  const dir = tmpDir();
  const img = path.join(dir, "cloth.png");
  fs.writeFileSync(img, "x");
  const saved = process.env.PWISH_TOKEN;
  process.env.PWISH_TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";
  try {
    await assert.rejects(
      () => main(["mannequin", img, "--ratio", "auto"]),
      (err) => err instanceof UserError && /--ratio 不支持/.test(err.message),
    );
  } finally {
    if (saved === undefined) delete process.env.PWISH_TOKEN;
    else process.env.PWISH_TOKEN = saved;
  }
});

test("--skip-existing 把输入全过滤掉时，JSON 形状与正常路径一致（只少 quota）", async () => {
  // 这条分支以前少了 skipped / downloadsFailed，脚本要为它写特例
  const { main } = await import("../src/cli.js");
  const { inputFingerprint, manifestPath, saveManifest } = await import("../src/manifest.js");
  const dir = tmpDir();
  const out = path.join(dir, "out");
  const img = path.join(dir, "a.png");
  fs.writeFileSync(img, "x");

  // 先按工具的指纹写一份「已处理」清单，让分流全部命中
  const manifest = { version: 1, done: {} };
  manifest.done[inputFingerprint(img, "cutout")] = { at: new Date().toISOString(), tool: "cutout", file: img };
  fs.mkdirSync(path.dirname(manifestPath(out)), { recursive: true, mode: 0o700 });
  saveManifest(out, manifest);

  const chunks = [];
  const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = (c) => {
    chunks.push(String(c));
    return true;
  };
  let code;
  try {
    code = await main(["batch", "cutout", dir, "-o", out, "--skip-existing", "--json"]);
  } finally {
    process.stdout.write = orig;
  }
  const payload = JSON.parse(chunks.join(""));
  assert.equal(code, 0);
  for (const k of ["tool", "total", "ok", "partial", "failed", "skipped", "skippedExisting", "downloadsFailed", "results"]) {
    assert.ok(k in payload, `全跳过时缺字段 ${k}：${JSON.stringify(payload)}`);
  }
  assert.equal(payload.skippedExisting, 1);
  assert.deepEqual(payload.downloadsFailed, []);
  assert.equal(payload.quota, undefined, "没建任务就没有额度差额");
});

test("-o \"~/图\" 的清单要落在展开后的目录（否则换写法重跑认不出）", async (t) => {
  // 以前清单目录直接用 args.flags.out 原串：`-o "~/图"` 的清单键算在 <cwd>/~/图 上，
  // 图片却落在 $HOME/图，换个写法重跑 --skip-existing 就重复提交、重复扣额度
  const { main } = await import("../src/cli.js");
  const { manifestPath } = await import("../src/manifest.js");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pw-home-"));
  const cwd = tmpDir();
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  const savedCwd = process.cwd();
  t.after(() => {
    process.env.HOME = saved.HOME;
    process.env.USERPROFILE = saved.USERPROFILE;
    process.chdir(savedCwd);
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  });
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.chdir(cwd);

  // 只跑到「全跳过」这一步就够：清单路径会出现在提示里，同时能验证键的位置
  const img = path.join(home, "图", "a.png");
  fs.mkdirSync(path.join(home, "图"), { recursive: true });
  fs.writeFileSync(img, "x");
  const { inputFingerprint, saveManifest } = await import("../src/manifest.js");
  const target = path.join(home, "图");
  fs.mkdirSync(path.dirname(manifestPath(target)), { recursive: true, mode: 0o700 });
  fs.mkdirSync(target, { recursive: true });
  const m = { version: 1, done: {} };
  m.done[inputFingerprint(img, "cutout")] = { at: new Date().toISOString(), tool: "cutout", file: img };
  saveManifest(target, m);

  const chunks = [];
  const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = (c) => {
    chunks.push(String(c));
    return true;
  };
  let code;
  try {
    code = await main(["batch", "cutout", dirnameOf(img), '-o', "~/图", "--skip-existing", "--json"]);
  } finally {
    process.stdout.write = orig;
  }
  const payload = JSON.parse(chunks.join(""));
  assert.equal(code, 0, "应当全跳过");
  assert.equal(payload.skippedExisting, 1, "清单要能被认出来（说明键算在展开后的目录上）");
  assert.ok(!fs.existsSync(path.join(cwd, "~")), "不该在 cwd 建出字面 ~ 目录");
});

function dirnameOf(p) {
  return p.slice(0, p.lastIndexOf("/"));
}
