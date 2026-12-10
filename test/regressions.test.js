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

test("去重不依赖 inode：ino 撞车（Windows NTFS 64 位 FileID 丢精度）时不会静默丢图", async () => {
  // 真实事故：Windows CI 上 12 张图只建了 11 个任务——两个文件的 ino 被算成同一个。
  // 现在去重键只用 realpath，inode 再怎么撞也不影响。
  const { collectInputs } = await import("../src/cli.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-ino-same-"));
  for (const n of ["a.png", "b.png"]) {
    fs.writeFileSync(path.join(dir, n), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  const realStat = fs.statSync;
  // 所有文件报同一个 ino，模拟精度丢失
  fs.statSync = (p, ...rest) => {
    const st = realStat(p, ...rest);
    return typeof p === "string" && p.endsWith(".png") ? { ...st, ino: 12345, isFile: () => true } : st;
  };
  try {
    assert.equal(collectInputs([dir]).length, 2, "ino 相同也不能合并");
  } finally {
    fs.statSync = realStat;
    fs.rmSync(dir, { recursive: true, force: true });
  }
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

test("HTTP 400 + 业务码 15028 时，报业务码含义而不是裸 400", async (t) => {
  // 站点对「服务端处理失败」回的是 HTTP 400 + body.status=15028。
  // 以前只看 HTTP 码，于是退化成「接口返回 400：server is error」——
  // 用户既不知道是站点故障，也不知道该不该重试
  const client = createClient({ token: TOKEN, base: "http://127.0.0.1:1/api" });
  setFetch(async () => ({
    ok: false,
    status: 400,
    text: async () => JSON.stringify({ status: 15028, message: "server is error" }),
    headers: { get: () => null },
  }));
  t.after(() => resetFetch());
  await assert.rejects(
    () => client.request("tasks/login/auto-watermark-image", { method: "POST", body: {} }),
    (err) => {
      assert.equal(err.code, "SERVER_ERROR");
      assert.match(err.message, /服务端处理失败/);
      return true;
    },
  );
});

test("网关的未知业务码仍然以 HTTP 码为准（不能被 body 里的 200 骗过去）", async (t) => {
  const client = createClient({ token: TOKEN, base: "http://127.0.0.1:1/api" });
  setFetch(async () => ({
    ok: false,
    status: 401,
    text: async () => JSON.stringify({ status: 200, message: "ok" }),
    headers: { get: () => null },
  }));
  t.after(() => resetFetch());
  await assert.rejects(
    () => client.request("image/conversations"),
    (err) => {
      assert.equal(err.code, "UNAUTHORIZED");
      return true;
    },
  );
});

test("多跳重定向按「上一跳」解析相对 Location（CDN 的 /new/path 才会对）", async (t) => {
  const { downloadImage } = await import("../src/tasks.js");
  const { setFetch, resetFetch: reset } = await import("../src/net.js");
  const outs = [];
  let hop = 0;
  setFetch(async (url) => {
    const u = String(url);
    outs.push(u);
    hop += 1;
    if (hop === 1) {
      return { ok: false, status: 302, headers: { get: (k) => (k === "location" ? "https://picwish.oss-cn-shenzhen.aliyuncs.com/a/step1.png" : null) } };
    }
    if (hop === 2) {
      // 相对地址：必须相对 step1 解析成 /a/final.png，而不是相对初始地址
      return { ok: false, status: 302, headers: { get: (k) => (k === "location" ? "final.png" : null) } };
    }
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    return { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => png, text: async () => "" };
  });
  t.after(() => reset());

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-redir-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await downloadImage("https://picwishsz.oss-cn-shenzhen.aliyuncs.com/x/start.png", dir, "t", ".png");
  assert.equal(outs.at(-1), "https://picwish.oss-cn-shenzhen.aliyuncs.com/a/final.png", `实际请求序列：${outs.join(" → ")}`);
});

test("批量失败码归一化：数字 15546 也要变成 CREDIT_NOT_ENOUGH", async (t) => {
  const { waitForTasks } = await import("../src/tasks.js");
  const { setFetch, resetFetch: reset } = await import("../src/net.js");
  setFetch(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () =>
      JSON.stringify({
        status: 200,
        data: { items: { "11111111-1111-4111-8111-111111111111": { state: 15546, code: 15546, progress: 0 } } },
      }),
  }));
  t.after(() => reset());
  const client = createClient({ token: TOKEN, base: "http://127.0.0.1:1/api" });
  const done = await waitForTasks(client, ["11111111-1111-4111-8111-111111111111"], { intervalMs: 1, timeoutMs: 200 });
  const item = done.get("11111111-1111-4111-8111-111111111111");
  assert.equal(item.code, "CREDIT_NOT_ENOUGH", "数字码不归一化，额度熔断就会被绕过");
});

test("missCount 拿到有效结果后清零：间歇性空响应不会累积成放弃", async (t) => {
  const { waitForTasks } = await import("../src/tasks.js");
  const { setFetch, resetFetch: reset } = await import("../src/net.js");
  let call = 0;
  setFetch(async () => {
    call += 1;
    // 每 3 次查询里有 1 次空响应：共 15 轮 → 5 次空，若永不清零也不会触发，
    // 真正要验证的是「进度持续推进时不会因为累计空响应被放弃」
    const empty = call % 3 === 0;
    const items = empty
      ? {}
      : { "11111111-1111-4111-8111-111111111111": { state: 0, progress: Math.min(99, call) } };
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => JSON.stringify({ status: 200, data: { items } }),
    };
  });
  t.after(() => reset());
  const client = createClient({ token: TOKEN, base: "http://127.0.0.1:1/api" });
  // 只要不抛「连续返回空结果」即可（任务一直未完成，最后是超时态）
  const done = await waitForTasks(client, ["11111111-1111-4111-8111-111111111111"], { intervalMs: 1, timeoutMs: 120 });
  assert.equal(done.get("11111111-1111-4111-8111-111111111111").timeout, true);
});

test("会员字段是字符串 \"0\" 时，isVip 与 licenseType 不能自相矛盾", async () => {
  const { summarizeQuota } = await import("../src/quota.js");
  const free = summarizeQuota({ vip: "0" });
  assert.equal(free.membership.isVip, false);
  assert.equal(free.membership.licenseType, "free", "Boolean(\"0\") 是真值，会得到 vip 与 isVip:false 矛盾");
  const vip = summarizeQuota({ vip: "1" });
  assert.equal(vip.membership.isVip, true);
  assert.equal(vip.membership.licenseType, "vip");
});

test("whoami/quota 的两个请求是并行的（不是串行两个 RTT）", async () => {
  const { main } = await import("../src/cli.js");
  const { setSink } = await import("../src/output.js");
  setSink(() => {});
  // 每个请求睡 80ms：串行会 ≥160ms，并行应 <150ms
  setFetch(async (url) => {
    const p = new URL(String(url)).pathname;
    await new Promise((r) => setTimeout(r, 80));
    if (p.includes("image/conversations")) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => JSON.stringify({ status: 200, data: { items: [] } }),
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => JSON.stringify({ status: 200, data: { segmentation_login_num: 5 } }),
    };
  });
  const started = Date.now();
  try {
    await main(["whoami", "--json"]);
  } finally {
    setSink(null);
    resetFetch();
  }
  const ms = Date.now() - started;
  assert.ok(ms < 150, `两个请求应并行（各 80ms，合计应 <150ms），实际 ${ms}ms`);
});

test("并行后 token 无效仍优先报 3（不能返回一份假额度）", async () => {
  const { main } = await import("../src/cli.js");
  const { setSink } = await import("../src/output.js");
  setSink(() => {});
  setFetch(async (url) => {
    const p = new URL(String(url)).pathname;
    if (p.includes("image/conversations")) {
      return {
        ok: false,
        status: 401,
        headers: { get: () => null },
        text: async () => JSON.stringify({ status: 401, message: "invalid token" }),
      };
    }
    // 额度接口对无效 token 也回 200 —— 这正是必须并用 verifyToken 的原因
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      text: async () => JSON.stringify({ status: 200, data: { segmentation_login_num: 10 } }),
    };
  });
  try {
    await assert.rejects(() => main(["quota", "--json"]), (err) => err.code === "UNAUTHORIZED");
  } finally {
    setSink(null);
    resetFetch();
  }
});

test("响应体上限是「边读边数」：超大响应不会先整包进内存", async (t) => {
  const client = createClient({ token: TOKEN, base: "http://127.0.0.1:1/api" });
  let pulled = 0;
  const chunks = Array.from({ length: 40 }, () => new Uint8Array(256 * 1024)); // 共 10MB
  setFetch(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null }, // 故意不给 content-length
    body: {
      getReader() {
        let i = 0;
        return {
          read: async () => {
            if (i >= chunks.length) return { done: true };
            pulled += chunks[i].byteLength;
            return { done: false, value: chunks[i++] };
          },
          cancel: async () => {
            pulled = -1; // 标记已主动放弃
          },
        };
      },
    },
  }));
  t.after(() => resetFetch());
  await assert.rejects(
    () => client.request("image/conversations"),
    (err) => err.code === "BAD_RESPONSE" && /响应体过大/.test(err.message),
  );
  assert.equal(pulled, -1, "超限后必须 cancel 掉剩余的流，不能继续往里灌");
});

test("限流响应是 HTML 时也要带回 Retry-After（否则会在窗口内再补一枪）", async (t) => {
  const client = createClient({ token: TOKEN, base: "http://127.0.0.1:1/api" });
  setFetch(async () => ({
    ok: false,
    status: 429,
    headers: { get: (k) => (k === "retry-after" ? "12" : null) },
    text: async () => "<html>Too Many Requests</html>",
  }));
  t.after(() => resetFetch());
  await assert.rejects(
    () => client.request("image/conversations"),
    (err) => {
      assert.equal(err.retryAfter, "12", "非 JSON 的 429 也要带 Retry-After");
      return true;
    },
  );
});

test("OSS object key 含 # / ? 时 URL 编码正确（否则签名对不上）", async () => {
  const { encodeOssKey } = await import("../src/upload.js");
  assert.equal(encodeOssKey("pub/a#b.png"), "pub/a%23b.png");
  assert.equal(encodeOssKey("pub/a?b.png"), "pub/a%3Fb.png");
  assert.equal(encodeOssKey("pub/a b.png"), "pub/a%20b.png");
  // 已经是转义形式的不再二次编码
  assert.equal(encodeOssKey("pub/a%20b.png"), "pub/a%20b.png");
  assert.equal(encodeOssKey("pub/中文.png"), "pub/%E4%B8%AD%E6%96%87.png");
});

test("单图工具收到多张输入时明确报错，不静默丢图", async () => {
  const { main } = await import("../src/cli.js");
  const { setSink } = await import("../src/output.js");
  setSink(() => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-multi-"));
  const a = path.join(dir, "a.png");
  const b = path.join(dir, "b.png");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  fs.writeFileSync(a, png);
  fs.writeFileSync(b, png);
  try {
    await assert.rejects(() => main(["cutout", "-i", a, "-i", b, "--dry-run"]), (err) => {
      assert.equal(err.code, "BAD_INPUT_COUNT");
      assert.match(err.message, /batch cutout/);
      return true;
    });
    await assert.rejects(() => main(["cutout", a, b, "--dry-run"]), (err) => err.code === "BAD_INPUT_COUNT");
  } finally {
    setSink(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("下载重试把 408 / 425 当暂时性错误（4xx 一律不重试会让抖动直接变失败）", async () => {
  const { isRetryableDownloadError } = await import("../src/cli.js");
  assert.equal(isRetryableDownloadError({ status: 408 }), true);
  assert.equal(isRetryableDownloadError({ status: 425 }), true);
  assert.equal(isRetryableDownloadError({ status: 404 }), false);
  assert.equal(isRetryableDownloadError({ status: 403 }), false);
  assert.equal(isRetryableDownloadError({ status: 503 }), true);
});

test("批量汇总：部分成功不并进 ok（否则退出码 0、脚本以为拿全了）", async () => {
  const { summarizeBatch } = await import("../src/cli.js");
  const s = summarizeBatch(
    [
      { ok: true },
      { ok: true, partial: true }, // 出图了但有张没落盘
      { ok: false },
    ],
    4, // 4 张，只处理了 3 张
  );
  assert.deepEqual(s, { ok: 1, partial: 1, failed: 1, skipped: 1 });
  // 三类之和 + 跳过 = 总数，任何一张都不会凭空消失
  assert.equal(s.ok + s.partial + s.failed + s.skipped, 4);
});

test("批量汇总：全成功时 partial/failed 为 0", async () => {
  const { summarizeBatch } = await import("../src/cli.js");
  assert.deepEqual(summarizeBatch([{ ok: true }, { ok: true }], 2), { ok: 2, partial: 0, failed: 0, skipped: 0 });
});

test("下载 404 抛出的错误带 status，重试判定才不会白等三次", async () => {
  // 改前：downloadImage 抛的是裸 Error，没挂 status，postDownload 判不出 4xx，
  // 于是每张坏图都按「网络抖动」重试 3 次。判定函数本身有测试，但真实抛出的对象没测过。
  const { downloadImage } = await import("../src/tasks.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-dl-404-"));
  setFetch(async () => ({ ok: false, status: 404, text: async () => "not found" }));
  try {
    await assert.rejects(
      () => downloadImage("https://picwishsz.oss-cn-shenzhen.aliyuncs.com/a.png", dir, "x.png"),
      (err) => {
        assert.equal(err.status, 404, "404 必须挂到错误对象上");
        return true;
      },
    );
    const { isRetryableDownloadError } = await import("../src/cli.js");
    const err = await downloadImage("https://picwishsz.oss-cn-shenzhen.aliyuncs.com/b.png", dir, "y.png").catch((e) => e);
    assert.equal(isRetryableDownloadError(err), false, "404 不该被重试");
  } finally {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("下载有大小上限：超大响应被拒绝，不会整包进内存", async () => {
  // 改前：下载侧完全没有上限，白名单里任意对象返回几 GB 就会顶爆内存（上传侧早有 20MB 上限）。
  const { downloadImage } = await import("../src/tasks.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-dl-big-"));
  const huge = 60 * 1024 * 1024;
  setFetch(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => String(huge) },
    arrayBuffer: async () => {
      throw new Error("不该走到 arrayBuffer：应当在读 content-length 时就拒绝");
    },
  }));
  try {
    await assert.rejects(
      () => downloadImage("https://picwishsz.oss-cn-shenzhen.aliyuncs.com/a.png", dir, "x.png"),
      (err) => {
        assert.equal(err.code, "TOO_LARGE");
        return true;
      },
    );
    assert.equal(fs.readdirSync(dir).length, 0, "被拒绝的下载不该留下文件");
  } finally {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("上传 PUT 不跟随重定向（凭据与图片字节不能被重放到别的主机）", async () => {
  // 改前：upload.js 的 netFetch 没传 redirect，默认 follow。实测跨源 307 会剥掉
  // Authorization，但 x-oss-security-token 和整个请求体（图片字节）会被原样重放。
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { uploadFile } = await import("../src/upload.js");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-up-redir-"));
  const img = path.join(dir, "a.png");
  fs.writeFileSync(img, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  const client = {
    request: async () => ({
      data: {
        bucket: "picwishsz",
        endpoint: "oss-cn-shenzhen.aliyuncs.com",
        objects: { "a.png": "pub/a.png" },
        credential: { access_key_id: "id", access_key_secret: "sec", security_token: "tok" },
      },
    }),
  };

  const seen = [];
  setFetch(async (url, init = {}) => {
    seen.push({ url: String(url), redirect: init.redirect, method: init.method || "GET" });
    return { ok: true, status: 200, text: async () => JSON.stringify({ data: { resource_id: "rid" } }) };
  });
  try {
    await uploadFile(client, img);
    const put = seen.find((c) => c.method === "PUT");
    assert.ok(put, "应当发出过一次 PUT");
    assert.equal(put.redirect, "error", "上传不能被重定向带走凭据与图片字节");
  } finally {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("接口请求不跟随重定向：3xx 直接报 UNEXPECTED_REDIRECT", async () => {
  // 改前：api.js 也没传 redirect，默认 follow。aw.aoscdn.com 回 302 就能把请求
  // 带到任意地址（含 127.0.0.1 与内网），307/308 还会重放 POST body —— 盲 SSRF。
  const { createClient } = await import("../src/api.js");
  const client = createClient({ apiBase: "https://aw.aoscdn.com/app/picwish", token: TOKEN });
  const seen = [];
  setFetch(async (url, init = {}) => {
    seen.push({ url: String(url), redirect: init.redirect });
    return {
      ok: false,
      status: 302,
      headers: { get: (k) => (String(k).toLowerCase() === "location" ? "http://127.0.0.1:9/x" : null) },
      text: async () => "",
    };
  });
  try {
    await assert.rejects(
      () => client.request("/vips/all-free-counts"),
      (err) => {
        assert.equal(err.code, "UNEXPECTED_REDIRECT");
        return true;
      },
    );
    assert.equal(seen[0].redirect, "manual", "接口请求必须自己处理重定向，不能默认跟随");
  } finally {
    resetFetch();
  }
});

test("接口地址校验：非 https 且非本机回环一律拒绝（token 不能明文上路）", async () => {
  // 改前：PWISH_API_BASE 什么值都收，http:// 和任意主机都会收到 Bearer token。
  const { assertApiBase, createClient } = await import("../src/api.js");
  for (const ok of ["https://aw.aoscdn.com/app/picwish", "http://127.0.0.1:8080/api", "http://localhost:9000"]) {
    assert.doesNotThrow(() => assertApiBase(ok), `应当放行：${ok}`);
  }
  for (const bad of ["http://evil.test/api", "ftp://x.test/api", "not a url"]) {
    assert.throws(() => assertApiBase(bad), /接口地址/, `应当拒绝：${bad}`);
  }
  // 关键：真正建 client 时也要走这道校验。只测函数本身等于没测调用点——
  // 函数写得再对，createClient 里不调用它，token 照样发出去。
  for (const bad of ["http://evil.test/api", "ftp://x.test/api"]) {
    assert.throws(
      () => createClient({ apiBase: bad, token: "v2,1,482,deadbeefdeadbeefdeadbeefdeadbeef" }),
      /接口地址/,
      `createClient 不该接受 ${bad}`,
    );
  }
});

test("show / download 的 id 带路径分隔符时直接拒绝（不能被打到同 host 的其他接口）", async () => {
  // 改前：id 直接拼进 URL path，`../../vips/all-free-counts` 会被规范化成别的 API 路径。
  const { main } = await import("../src/cli.js");
  for (const cmd of ["show", "download"]) {
    await assert.rejects(
      () => main([cmd, "../../vips/all-free-counts"]),
      (err) => {
        assert.equal(err.code, "BAD_ID");
        return true;
      },
      `${cmd} 应当拒绝路径穿越形状的 id`,
    );
  }
});

test("结果地址不允许指定端口（https://picwish.cn:6379 不该被放行）", async () => {
  const { assertSafeUrl } = await import("../src/tasks.js");
  assert.throws(() => assertSafeUrl("https://picwish.cn:6379/x.png"), /端口/);
  assert.doesNotThrow(() => assertSafeUrl("https://oss.x.aliyuncs.com/a.png"));
});

test("轮询遇到鉴权失败立刻停，不按抖动重试 5 次", async () => {
  // 改前：401 也被当成抖动，重试 5 次 → 多打 5 个无效请求、多等 4×interval。
  const { pollTask } = await import("../src/tasks.js");
  let calls = 0;
  const err = Object.assign(new Error("未登录"), { code: "UNAUTHORIZED" });
  await assert.rejects(
    () =>
      pollTask(
        async () => {
          calls += 1;
          throw err;
        },
        { timeoutMs: 5000, intervalMs: 10 },
      ),
    (e) => e === err,
  );
  assert.equal(calls, 1, "鉴权失败只该请求一次");
});

test("上传授权缺 credential 时给可读错误，不抛 TypeError", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { uploadFile } = await import("../src/upload.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-up-cred-"));
  const f = path.join(dir, "a.png");
  fs.writeFileSync(f, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const client = {
    request: async () => ({
      data: { bucket: "picwishsz", endpoint: "oss-cn-shenzhen.aliyuncs.com", objects: { "a.png": "pub/a.png" } },
    }),
  };
  try {
    await assert.rejects(() => uploadFile(client, f), /credential|凭据/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("上传 key 含点段时明确报错（URL 规范化会让实际路径与签名不一致）", async () => {
  const { encodeOssKey } = await import("../src/upload.js");
  assert.throws(() => encodeOssKey("../../x"), /非法路径段/);
  assert.doesNotThrow(() => encodeOssKey("pub/tasks/a.png"));
});

test("配置文件损坏时先备份再重写，不静默冲掉原内容", async () => {
  // 改前：saveConfig 解析失败直接按空配置重写，走 login --token 时用户毫无察觉。
  // 必须开子进程：CONFIG_DIR 在模块加载时就定了，同进程里改环境变量不生效。
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath, pathToFileURL } = await import("node:url");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-cfg-corrupt-"));
  const cfgPath = path.join(dir, "config.json");
  fs.writeFileSync(cfgPath, "{ 半截 json");
  try {
    // 必须转成 file:// URL：Windows 上动态 import 的绝对路径写成 D:\... 会报
    // ERR_UNSUPPORTED_ESM_URL_SCHEME（只有 file/data/node 三种 scheme 能用）
    const mod = pathToFileURL(fileURLToPath(new URL("../src/config.js", import.meta.url))).href;
    const script = `const { saveConfig } = await import(${JSON.stringify(mod)});
saveConfig({ token: "v2,1,482,deadbeefdeadbeefdeadbeefdeadbeef" });`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      env: { ...process.env, PWISH_CONFIG_DIR: dir, PWISH_TOKEN: "" },
    });
    assert.equal(r.status, 0, r.stderr);
    const backups = fs.readdirSync(dir).filter((n) => n.includes(".corrupt-"));
    assert.equal(backups.length, 1, "应当留下一个损坏备份");
    assert.match(fs.readFileSync(path.join(dir, backups[0]), "utf8"), /半截 json/);
    assert.match(fs.readFileSync(cfgPath, "utf8"), /deadbeef/, "新配置应当写入");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("pollTracked：建单即登记、成功即摘掉、超时保留且错误带 taskId", async () => {
  // 改前：只有 gen 路径登记过任务 id，套图/详情图/图片工具都没登记，
  // Ctrl-C 时会告诉用户「没有已创建的任务」——而任务确实在跑、额度确实扣了。
  const { pollTracked, liveTaskIds } = await import("../src/tasks.js");
  const before = new Set(liveTaskIds());

  // 成功：登记后要摘掉
  const data = await pollTracked("1777-success", async () => ({ state: 1, progress: 100, answer: [{ file: "x" }] }), {
    timeoutMs: 2000,
    intervalMs: 5,
  });
  assert.ok(data.answer);
  assert.equal(liveTaskIds().includes("1777-success"), false, "成功后要从 Ctrl-C 清单摘掉");

  // 超时：任务可能还在跑，必须保留在清单里，且错误上带 id
  const err = await pollTracked("1777-timeout", async () => ({ state: 0, progress: 10 }), {
    timeoutMs: 60,
    intervalMs: 10,
  }).catch((e) => e);
  assert.equal(err.taskId, "1777-timeout");
  assert.deepEqual(err.taskIds, ["1777-timeout"]);
  assert.ok(err.payload, "超时要把最后一次状态带出来，上层才有机会捞回部分结果");
  assert.equal(liveTaskIds().includes("1777-timeout"), true, "超时的任务仍可能完成，必须留在清单里");

  // 终态失败：不会再有结果，摘掉
  const fatalErr = await pollTracked("1777-fail", async () => ({ state: -2, progress: 100 }), {
    timeoutMs: 2000,
    intervalMs: 5,
  }).catch((e) => e);
  assert.ok(fatalErr.terminal, "终态失败要打标");
  assert.equal(liveTaskIds().includes("1777-fail"), false, "终态失败后不该再出现在 Ctrl-C 清单");

  // 清理，避免影响其它用例
  for (const id of liveTaskIds()) if (!before.has(id)) liveTaskIds();
});

test("批量轮询遇 401 立刻停，不白等 5 轮", async () => {
  const { waitForTasks } = await import("../src/tasks.js");
  let calls = 0;
  const client = {
    request: async () => {
      calls += 1;
      throw Object.assign(new Error("未登录"), { code: "UNAUTHORIZED" });
    },
  };
  await assert.rejects(
    () => waitForTasks(client, ["a"], { timeoutMs: 5000, intervalMs: 10 }),
    (e) => e.code === "UNAUTHORIZED",
  );
  assert.equal(calls, 1, "鉴权失败只该请求一次");
});

test("结构守卫：所有建任务的模块都必须走带登记的轮询", async () => {
  // 这个坑踩过两次：套图/详情图真正的生成步骤最初没接上 trackTaskId，
  // Ctrl-C 时谎报「没有已创建的任务」。用源码守卫钉住，新增任务路径别绕过 pollTracked。
  const fs = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const root = fileURLToPath(new URL("../src/", import.meta.url));
  for (const f of ["tools.js", "suite.js", "detail.js"]) {
    const src = fs.readFileSync(root + f, "utf8");
    assert.doesNotMatch(src, /await pollTask\(/, `${f} 不该直接用 pollTask：请改走 pollTracked`);
    assert.match(src, /pollTracked/, `${f} 建任务必须走 pollTracked（否则 Ctrl-C 报不出任务 id）`);
  }
  // tools.js 的 create() 在建单成功后立刻登记，覆盖「建完还没开始轮询」的窗口
  assert.match(fs.readFileSync(root + "tools.js", "utf8"), /trackTaskId\(taskId\)/);
});

test("下载走流式写入：不把整张图读进内存，字节数与文件一致", async () => {
  // 改前是整包 arrayBuffer 再落盘：--concurrency 4 的批量峰值能到 4x50MB。
  // 这里用真实 ReadableStream 覆盖流式路径（假响应只有 arrayBuffer 走的是回退分支）。
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { downloadImage } = await import("../src/tasks.js");
  const { setFetch, resetFetch } = await import("../src/net.js");

  const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const chunks = [new Uint8Array(PNG_HEAD), new Uint8Array(1024).fill(7), new Uint8Array(2048).fill(9)];
  const expected = chunks.reduce((n, c) => n + c.length, 0);

  setFetch(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: new ReadableStream({
      start(controller) {
        for (const c of chunks) controller.enqueue(c);
        controller.close();
      },
    }),
  }));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-stream-"));
  try {
    const res = await downloadImage("https://oss-cn-shenzhen.aliyuncs.com/a.png", dir, "a", ".png");
    assert.equal(res.bytes, expected, "返回的字节数要等于流的总长度");
    assert.equal(fs.statSync(res.file).size, expected, "落盘大小必须一致");
    assert.equal(fs.readFileSync(res.file).subarray(0, 8).toString("hex"), Buffer.from(PNG_HEAD).toString("hex"));
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith(".part")), [], "不应残留 .part");
  } finally {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("流式下载超限：中途断开并抛 TOO_LARGE，不留半截文件", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { downloadImage } = await import("../src/tasks.js");
  const { setFetch, resetFetch } = await import("../src/net.js");

  let pulled = 0;
  let cancelled = false;
  const chunk = new Uint8Array(8 * 1024 * 1024); // 8MB
  chunk.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  setFetch(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: new ReadableStream({
      pull(controller) {
        pulled += 1;
        if (pulled > 20) return controller.close(); // 上限 50MB，20x8MB=160MB
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    }),
  }));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-stream2-"));
  try {
    await assert.rejects(
      () => downloadImage("https://oss-cn-shenzhen.aliyuncs.com/big.png", dir, "big", ".png"),
      (err) => {
        assert.equal(err.code, "TOO_LARGE");
        return true;
      },
    );
    assert.deepEqual(fs.readdirSync(dir), [], "超限时不该留下任何文件");
    assert.ok(pulled < 20, `超限后应当立刻停止读取，实际拉了 ${pulled} 块`);
    // 不 cancel 的话响应体一直挂着：批量里几张超大结果就能占住一批连接
    assert.equal(cancelled, true, "超限后必须主动取消响应流");
  } finally {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("重试退避带抖动：落在 ±20% 区间内，且不是常数", async () => {
  const { jitter } = await import("../src/tasks.js");
  const base = 1000;
  const samples = Array.from({ length: 200 }, () => jitter(base));
  for (const v of samples) {
    assert.ok(v >= 800 && v <= 1200, `抖动越界：${v}`);
    assert.ok(Number.isInteger(v), "应当返回整数毫秒");
  }
  // 固定值等于没抖动：多个 worker 还是会同步重试
  assert.ok(new Set(samples).size > 1, "抖动必须产生不同值");
  assert.equal(jitter(0), 0, "0 不该变成负数或非零");
});

test("writeAllSync：短写要循环补齐，不能静默丢字节", async (t) => {
  // 真实场景很难触发短写，用 mock 把 writeSync 改成每次只写 3 字节。
  // 不循环的话文件会比预期短，图片直接坏掉，而且没有任何报错。
  const fsMod = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { writeAllSync } = await import("../src/tasks.js");

  const dir = fsMod.mkdtempSync(path.join(os.tmpdir(), "pw-wr-"));
  const file = path.join(dir, "out.bin");
  const data = Buffer.from(Array.from({ length: 20 }, (_, i) => i));
  const fd = fsMod.openSync(file, "wx");
  const realWrite = fsMod.writeSync;
  let calls = 0;
  const shortWrite = (handle, buf, offset = 0, length = buf.length - offset) => {
    calls += 1;
    return realWrite(handle, buf, offset, Math.min(3, length)); // 每次最多 3 字节
  };
  try {
    const written = writeAllSync(fd, data, shortWrite);
    assert.equal(written, data.length, "返回值应是完整长度");
  } finally {
    fsMod.closeSync(fd);
  }
  assert.ok(calls > 1, `应当发生多次写入，实际 ${calls} 次`);
  assert.equal(fsMod.readFileSync(file).toString("hex"), data.toString("hex"), "落盘内容必须完整");
  fsMod.rmSync(dir, { recursive: true, force: true });
});

test("下载前清掉残留的 .part：只删自己的一小时前文件", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { sweepStaleParts } = await import("../src/tasks.js");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-parts-"));
  const hour = 60 * 60 * 1000;
  const now = Date.now();
  const mk = (name, age) => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, "x");
    fs.utimesSync(f, new Date(now - age), new Date(now - age));
    return f;
  };
  // 硬杀留下的旧半截：删
  const stale = mk(".pwish-111-abcdef.part", 2 * hour);
  // 另一个进程正在写：留
  const live = mk(".pwish-222-abcdef.part", 60_000);
  // 用户自己的文件，长得像但不是我们的命名规则：绝不碰
  const user = mk("my-picture.part", 30 * 24 * hour);
  const userPng = mk("photo.png", 30 * 24 * hour);

  // 目录不存在时不能记进「已扫过」：否则目录稍后建出来，本进程里就再也不清了
  assert.equal(sweepStaleParts(path.join(dir, "not-yet"), { now }), 0);
  fs.mkdirSync(path.join(dir, "not-yet"));
  fs.writeFileSync(path.join(dir, "not-yet", ".pwish-444-abcdef.part"), "x");
  const late = path.join(dir, "not-yet", ".pwish-444-abcdef.part");
  fs.utimesSync(late, new Date(now - 2 * hour), new Date(now - 2 * hour));
  assert.equal(sweepStaleParts(path.join(dir, "not-yet"), { now }), 1, "失败过的目录下次还要能清");

  const removed = sweepStaleParts(dir, { now });
  assert.equal(removed, 1);
  // 同一进程同一目录只扫一次：再扫一遍不会再删（目录几千个文件时每次 33ms，
  // 批量 500 张图会白扫十几秒）。这里用「扫完之后又出现一个陈旧文件」来验证行为
  const later = mk(".pwish-333-abcdef.part", 2 * hour);
  assert.equal(sweepStaleParts(dir, { now }), 0, "同一目录不重复扫描");
  assert.ok(fs.existsSync(later), "重复调用不再清理（按进程缓存）");
  assert.ok(!fs.existsSync(stale), "一小时前的残留应删除");
  assert.ok(fs.existsSync(live), "正在写的不能删");
  assert.ok(fs.existsSync(user), "命名不匹配的不能删");
  assert.ok(fs.existsSync(userPng), "普通文件不能删");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("轮询间隔带抖动：并发任务不会同一毫秒一起打服务端", async () => {
  const { pollDelay } = await import("../src/tasks.js");
  // 批量并发 4 时，固定 3s 会让 4 个任务每 3 秒同时请求一次；抖动把它们摊开
  const base = 3000;
  const seen = new Set();
  for (let i = 0; i < 40; i += 1) {
    const d = pollDelay(base);
    assert.ok(Number.isInteger(d), "间隔应是整数毫秒");
    assert.ok(d >= base * 0.8 && d <= base * 1.2, `抖动应在 ±20% 内，实际 ${d}`);
    seen.add(d);
  }
  assert.ok(seen.size > 5, `40 次取值应有明显差异，实际只有 ${seen.size} 种`);
});
