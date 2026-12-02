import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createClient } from "../src/api.js";
import { isDoneState, isFailureState, resolveTask } from "../src/tasks.js";
import { resetFetch, setFetch } from "../src/net.js";
import { summarizeQuota } from "../src/quota.js";
import { safeName } from "../src/filename.js";
import { isGlobalInstall } from "../src/upgrade.js";

/**
 * 多 agent 全维度评审发现的问题的回归测试。
 * 每个用例对应一条真实缺陷，注释里写明「改前会怎样」。
 */

const TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";
const ok = (data) => ({
  ok: true,
  status: 200,
  text: async () => JSON.stringify({ status: 200, data }),
  headers: { get: () => null },
});

test("所有站点失败码都判失败（漏掉的会空转到超时，把违规说成「排队中」）", () => {
  // 改前只认 -1/15021/15500/15546，而 api.js 的错误码表有 9 个失败码
  for (const state of [-1, -2, -16, -30, 15021, 15022, 15030, 15500, 15502, 15546, 15550, 15558]) {
    assert.equal(isFailureState(state), true, `state=${state} 应判为失败`);
  }
  for (const state of [0, 1, 2, 100]) {
    assert.equal(isFailureState(state), false, `state=${state} 不该判失败`);
  }
  assert.equal(isFailureState(undefined), false, "undefined 不能判失败");
  assert.equal(isFailureState("abc"), false, "非数字不能判失败");
});

test("state=1 但结果还没落库时不能立刻算完成", () => {
  // 改前 state===1 直接 return true → 上层报「未返回图片」，钱已花却拿不到图
  assert.equal(isDoneState(1, { progress: 0, answer: [] }), false, "无结果且进度 0 应继续等");
  assert.equal(isDoneState(1, { progress: 100 }), true, "进度 100 不能再等（否则拖到超时）");
  assert.equal(isDoneState(1, { answer: [{ file: "x" }] }), true);
  assert.equal(isDoneState(1, { image: "https://x/a.png" }), true, "工具接口给 image 字段");
});

test("网关 5xx / 限流 429 不能被当成「任务不存在」", async (t) => {
  t.after(() => resetFetch());
  const client = createClient({ token: TOKEN, base: "http://127.0.0.1:1/api" });
  for (const status of [429, 500, 502, 503]) {
    setFetch(async () => ({ ok: false, status, text: async () => "<html>err</html>", headers: { get: () => null } }));
    await assert.rejects(
      () => resolveTask(client, "11111111-1111-4111-8111-111111111111"),
      (err) => {
        assert.ok(err, `HTTP ${status} 应抛出而不是返回 null`);
        return true;
      },
      `HTTP ${status} 被吞成「不存在」会引导用户重跑 → 重复扣费`,
    );
  }
  // 404 才是真的「这个 id 不认识」
  setFetch(async () => ({ ok: false, status: 404, text: async () => "{}", headers: { get: () => null } }));
  assert.equal(await resolveTask(client, "11111111-1111-4111-8111-111111111111"), null);
});

test("quota 接口返回 data:null 时不能崩", () => {
  // 改前默认参数只兜 undefined，null 直接 TypeError，cmdQuota/cmdWhoami 没有 try/catch
  for (const v of [null, undefined, 0, "", "x", [], {}]) {
    assert.doesNotThrow(() => summarizeQuota(v), `summarizeQuota(${JSON.stringify(v)}) 不该抛`);
  }
});

test("safeName 不切出半个 emoji（落盘会变 U+FFFD）", () => {
  const s = safeName("a" + "😀".repeat(45));
  const roundTrip = Buffer.from(s, "utf8").toString("utf8");
  assert.equal(roundTrip, s, "UTF-8 往返必须无损");
  const last = s.charCodeAt(s.length - 1);
  assert.ok(!(last >= 0xd800 && last <= 0xdbff), "末尾不能是孤立高位代理");
});

test("全局安装判定覆盖 Windows / pnpm，且不误判本地依赖", () => {
  const cases = [
    ["file:///usr/local/lib/node_modules/pwish-cli/src/x.js", {}, true],
    ["file:///Users/x/.nvm/versions/node/v24/lib/node_modules/pwish-cli/src/x.js", {}, true],
    ["file:///Users/x/Library/pnpm/global/5/node_modules/pwish-cli/src/x.js", {}, true],
    // 改前 AppData 正则要求 Roaming 与 npm 之间没有分隔符，Windows 永远判不出全局
    ["file:///C:/Users/x/AppData/Roaming/npm/node_modules/pwish-cli/src/x.js", {}, true],
    // 改前用 file:// URL 直接 startsWith 前缀，这个分支永远不命中
    ["file:///usr/local/lib/node_modules/pwish-cli/src/x.js", { npm_config_prefix: "/usr/local" }, true],
    ["file:///p/node_modules/pwish-cli/src/x.js", {}, false],
    ["file:///Volumes/Work/orca/xiutu-cli/src/x.js", {}, false],
  ];
  for (const [url, env, want] of cases) {
    assert.equal(isGlobalInstall(url, env), want, `${url} → 期望 ${want}`);
  }
});

test("上传授权失败的错误信息不泄漏 STS 凭据", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-leak-"));
  const f = path.join(dir, "a.png");
  fs.writeFileSync(f, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  setFetch(async () => ok({ bucket: "b", endpoint: "e", credential: { access_key_secret: "SECRET-LEAK-CHECK" } }));
  t.after(() => resetFetch());
  const { uploadFile } = await import("../src/upload.js");
  const client = createClient({ token: TOKEN, base: "http://127.0.0.1:1/api" });
  await assert.rejects(
    () => uploadFile(client, f, "tasks/"),
    (err) => {
      assert.doesNotMatch(String(err.message), /SECRET-LEAK-CHECK/, "错误信息里不能出现凭据");
      return true;
    },
  );
});

test("--json 下参数解析失败也要输出 JSON 信封", async () => {
  // 改前 parseArgs 在 setJsonMode 之前就抛，stdout 一个字节都没有，
  // 而文档承诺「出错也输出 {error:{code,message}}」
  const { spawnSync } = await import("node:child_process");
  const bin = path.join(import.meta.dirname, "..", "bin", "pwish.js");
  const run = (args) =>
    spawnSync(process.execPath, [bin, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PWISH_NO_AUTO_UPGRADE: "1" },
    });

  const json = run(["--json", "--bogus"]);
  assert.equal(json.status, 2);
  assert.ok(json.stdout.trim(), "stdout 不能是空的");
  const payload = JSON.parse(json.stdout);
  assert.equal(payload.error.code, "UNKNOWN_FLAG");

  // 反例：--json=false 与 `--` 之后都不该当成 json 模式
  assert.equal(run(["--json=false", "--bogus"]).stdout.trim(), "");
  assert.equal(run(["task", "--", "--json"]).stdout.trim(), "");
});

test("download --no-download 只给 URL，不落盘", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-nodl-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const id = "11111111-1111-4111-8111-111111111111";
  setFetch(async (url) => {
    const p = new URL(String(url)).pathname;
    // 批量接口给一条真实存在的任务，答案里带图片 URL
    if (p.includes("image-messages/batch")) {
      return ok({
        items: { [id]: { task_id: id, message_id: "m", answer: [{ file: "https://picwishsz.oss-cn-shenzhen.aliyuncs.com/a.png" }] } },
      });
    }
    return ok({});
  });
  t.after(() => resetFetch());

  const { main } = await import("../src/cli.js");
  const { setSink } = await import("../src/output.js");
  let out = "";
  setSink((c) => (out += c));
  t.after(() => setSink(null));
  process.env.PWISH_TOKEN = TOKEN;
  const code = await main(["download", id, "--no-download", "-o", dir]);
  assert.equal(code, 0, `退出码 ${code}`);
  assert.deepEqual(fs.readdirSync(dir), [], "不该有文件落盘");
  assert.match(out, /a\.png/, "应打印 URL 供用户自行取用");
});

test("无效 token：whoami / quota / --dry-run 必须报 3，不能报「额度还有 10 次」", async () => {
  // 改前：额度接口对无效 token 也回 200，于是 whoami 显示「账号正常」、dry-run 显示
  // 「当前剩余 10 次」，而每条真命令都 401 —— SKILL 把 whoami 当健康检查，这里必须准
  const { spawnSync } = await import("node:child_process");
  const bin = path.join(import.meta.dirname, "..", "bin", "pwish.js");
  const run = (args) =>
    spawnSync(process.execPath, [bin, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PWISH_TOKEN: "v2,111,482,deadbeef", PWISH_NO_AUTO_UPGRADE: "1" },
    });

  const who = run(["whoami"]);
  assert.equal(who.status, 3, `whoami 应退出 3，实际 ${who.status}\n${who.stdout}${who.stderr}`);
  assert.doesNotMatch(who.stdout, /用户 ID/);

  const q = run(["quota"]);
  assert.equal(q.status, 3, `quota 应退出 3，实际 ${q.status}`);

  const dry = run(["cutout", "package.json", "--dry-run"]);
  assert.equal(dry.status, 3, `--dry-run 应退出 3，实际 ${dry.status}\n${dry.stdout}`);
  assert.doesNotMatch(dry.stdout, /当前剩余/, "不能报出假的剩余次数");
});

test("非交互环境下 login 立即失败并指向 --token（不能干等 10 分钟）", async () => {
  const { spawnSync } = await import("node:child_process");
  const bin = path.join(import.meta.dirname, "..", "bin", "pwish.js");
  const started = Date.now();
  const res = spawnSync(process.execPath, [bin, "login"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 20_000,
    env: { ...process.env, PWISH_TOKEN: "", PWISH_CONFIG_DIR: path.join(os.tmpdir(), "pw-no-tty"), PWISH_NO_AUTO_UPGRADE: "1" },
  });
  const elapsed = Date.now() - started;
  assert.equal(res.status, 2, `应退出 2，实际 ${res.status}`);
  assert.match(res.stderr, /非交互环境/);
  assert.match(res.stderr, /--token/);
  assert.ok(elapsed < 8000, `应立即失败，实际 ${elapsed}ms`);
});

test("额度预检真的会拦住联网（不能只测纯函数 preflight）", async (t) => {
  // 变异测试暴露过：把 cli.js 的预检改成 `if (false && …)`，47 个 E2E 全绿。
  // 这里断言「额度为 0 时一个建任务请求都不发」。
  const created = [];
  const client = createClient({ token: TOKEN, base: "http://127.0.0.1:1/api" });
  setFetch(async (url, init = {}) => {
    const p = new URL(String(url)).pathname;
    if (p.includes("image/conversations")) return ok({ items: [] }); // verifyToken 通过
    if (p.includes("all-free-counts")) {
      // cutout 剩余 0 次（total - used）
      return ok({ segmentation_login_num: 3, segmentation_used_free_num: 3 });
    }
    if ((init.method || "GET") === "POST") created.push(p);
    return ok({});
  });
  t.after(() => resetFetch());

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-guard-"));
  const img = path.join(dir, "a.png");
  fs.writeFileSync(img, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const { main } = await import("../src/cli.js");
  process.env.PWISH_TOKEN = TOKEN;
  const { setSink } = await import("../src/output.js");
  setSink(() => {});
  t.after(() => setSink(null));

  await assert.rejects(
    () => main(["cutout", img, "-o", path.join(dir, "out")]),
    (err) => {
      assert.equal(err.code, "QUOTA_EXCEEDED", "应为额度拦截");
      return true;
    },
  );
  assert.deepEqual(created, [], "被拦下后不能再发任何建任务请求");
  void client;
});

test("下载重试只对可重试错误生效（地址不合法/404 不该等三次）", async () => {
  const { isRetryableDownloadError } = await import("../src/cli.js");
  assert.equal(isRetryableDownloadError({ code: "TIMEOUT" }), true);
  assert.equal(isRetryableDownloadError({ code: "NETWORK_ERROR" }), true);
  assert.equal(isRetryableDownloadError({ status: 500 }), true);
  assert.equal(isRetryableDownloadError({ status: 429 }), true);
  // 这三类重试三次也不会变好，只会让每张坏图白等 3×120s
  assert.equal(isRetryableDownloadError({ code: "BAD_URL" }), false);
  assert.equal(isRetryableDownloadError({ status: 404 }), false);
  assert.equal(isRetryableDownloadError({ status: 403 }), false);
});

test("ino 恒为 0 的文件系统上，目录里的图不会被当成同一张", async () => {
  // 部分 FAT/exFAT/网络盘 ino 恒为 0：以前所有文件得到同一个去重键 →
  // 目录里只处理第一张，静默丢活
  const { collectInputs } = await import("../src/cli.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-ino-"));
  const files = ["a.png", "b.png", "c.png"].map((n) => {
    const f = path.join(dir, n);
    fs.writeFileSync(f, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    return f;
  });
  const realStat = fs.statSync;
  fs.statSync = (p, ...rest) => {
    const st = realStat(p, ...rest);
    // 模拟 ino=0 的文件系统
    if (typeof p === "string" && p.endsWith(".png")) return { ...st, ino: 0, isFile: () => true };
    return st;
  };
  try {
    const out = collectInputs([dir]);
    assert.equal(out.length, 3, `应收集 3 张，实际 ${out.length}`);
  } finally {
    fs.statSync = realStat;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  void files;
});
