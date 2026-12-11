import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const BIN = path.join(import.meta.dirname, "..", "bin", "pwish.js");
const TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";

/**
 * 本地假服务：把生成链路（建任务 → 批量查询）截住，
 * 这样 CLI 的端到端行为（参数、payload、轮询、输出、退出码）都能在零网络下验证。
 */
async function startFakeApi({ tasks = "ok", failCreateAt = 0 } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      calls.push({
        method: req.method,
        path: url.pathname,
        body: body ? JSON.parse(body) : null,
        query: Object.fromEntries(url.searchParams),
      });
      const send = (obj) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(obj));
      };

      // gen 前会先建一个会话（拿 conversation_id）
      if (url.pathname === "/image/conversations" && req.method === "POST") {
        return send({ status: 200, data: { conversation_id: "conv-1" } });
      }
      // 额度接口：不满额，避免预检把整条命令拦在出网之前
      if (url.pathname === "/vips/all-free-counts") {
        return send({ status: 200, data: { llm_chat_num_gm30: 5, free_point: 0, all_free_point: 0 } });
      }
      if (url.pathname === "/tasks/login/image-messages" && req.method === "POST") {
        const created = calls.filter((c) => c.path === "/tasks/login/image-messages").length;
        if (failCreateAt && created === failCreateAt) {
          res.writeHead(200, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ status: 15546, message: "insufficient VIP balance" }));
        }
        return send({ status: 200, data: { task_id: `t-${calls.length}` } });
      }
      if (url.pathname === "/tasks/login/image-messages/batch") {
        const ids = (url.searchParams.get("task_ids") || "").split(",").filter(Boolean);
        const items = {};
        for (const id of ids) {
          items[id] =
            tasks === "fail"
              ? { task_id: id, state: -1, progress: 100, error: "生成失败" }
              : { task_id: id, state: 1, progress: 100, answer: [{ file: `https://picwishsz.oss-cn-shenzhen.aliyuncs.com/${id}.png` }] };
        }
        return send({ status: 200, data: { items } });
      }
      send({ status: 404, message: `未模拟的路径 ${url.pathname}` });
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    close: () =>
      new Promise((resolve) => {
        // fetch 的 keep-alive 连接会让 server.close() 在不同 Node 版本上行为不一致：
        // 先掐连接再关，并加 3s 兜底，保证 CI 不会因测试清理挂死。
        server.closeIdleConnections?.();
        server.closeAllConnections?.();
        const timer = setTimeout(resolve, 3000);
        timer.unref?.();
        server.close(() => {
          clearTimeout(timer);
          resolve();
        });
      }),
  };
}

function runCLI(args, env) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pw-e2e-"));
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      env: {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, "cfg"),
        PWISH_TOKEN: TOKEN,
        NO_COLOR: "1",
        PWISH_NO_AUTO_UPGRADE: "1",
        ...env,
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => {
      fs.rmSync(home, { recursive: true, force: true });
      resolve({ code, stdout, stderr });
    });
  });
}

test("gen --json 走完整链路：建 N 个任务、轮询、输出 URL、退出码 0", async (t) => {
  const api = await startFakeApi();
  t.after(() => api.close());

  const res = await runCLI(["gen", "白底商品图", "-n", "2", "--no-download", "--json"], { PWISH_API_BASE: api.url });
  assert.equal(res.code, 0, res.stderr);

  const out = JSON.parse(res.stdout);
  assert.equal(out.images.length, 2);
  assert.equal(out.failed.length, 0);
  assert.ok(out.images.every((img) => img.url.endsWith(".png") && img.taskId));
  assert.equal(out.model, "gemini-3");

  const creates = api.calls.filter((c) => c.path === "/tasks/login/image-messages" && c.method === "POST");
  assert.equal(creates.length, 2, "count=2 应该建两个任务");
  assert.ok(creates[0].body.prompt.includes("白底商品图"));
  assert.equal(creates[0].query.product_id, "482");
});

test("gen 任务失败时退出码非 0，且错误信息可见", async (t) => {
  const api = await startFakeApi({ tasks: "fail" });
  t.after(() => api.close());

  const res = await runCLI(["gen", "测试", "--no-download"], { PWISH_API_BASE: api.url });
  // 单张 gen 全失败是任务层面失败 → 1（不是部分成功 7：一张都没成）
  assert.equal(res.code, 1, `任务全失败应退 1，实际 ${res.code}`);
  assert.match(`${res.stdout}${res.stderr}`, /生成失败|无图片返回|失败/);
});

test("gen -n 超范围在发起请求前就被拦下", async (t) => {
  const api = await startFakeApi();
  t.after(() => api.close());

  const res = await runCLI(["gen", "测试", "-n", "99"], { PWISH_API_BASE: api.url });
  assert.equal(res.code, 2);
  assert.match(res.stderr, /一次最多 10 张/);
  assert.equal(api.calls.length, 0, "参数不合法时不应发出任何请求");
});

test("waitForTasks：state<0 即使带 progress=100 与 answer 也算失败", async (t) => {
  const api = await startFakeApi();
  t.after(() => api.close());

  // 覆盖批量查询：第一次回「失败 + 100% + 有图」，看 CLI 是否会误判成功
  const { waitForTasks } = await import("../src/tasks.js");
  const fakeClient = {
    request: async () => ({
      data: {
        items: {
          "t-fail": {
            task_id: "t-fail",
            state: -1,
            progress: 100,
            error: "渲染失败",
            answer: [{ file: "https://picwishsz.oss-cn-shenzhen.aliyuncs.com/x.png" }],
          },
        },
      },
    }),
  };
  const done = await waitForTasks(fakeClient, ["t-fail"], { intervalMs: 1, timeoutMs: 2000 });
  assert.equal(done.get("t-fail").failed, true);
});

test("-n 3 时第 2 张创建失败：第 1 张仍然等待并下载（已扣额度的任务不丢）", async (t) => {
  const api = await startFakeApi({ failCreateAt: 2 });
  t.after(() => api.close());
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "pw-n-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));

  const res = await runCLI(["gen", "一只杯子", "-n", "3", "-o", out, "--no-download", "--json"], { PWISH_API_BASE: api.url });

  // 要 3 张只建出 1 张：分母必须是「用户要的张数」，否则会退 0，脚本把少图当成功
  assert.equal(res.code, 7, `只建出 1/3 必须退 7（部分成功），实际 ${res.code}\n${res.stderr}`);
  const payload = JSON.parse(res.stdout);
  assert.equal(payload.taskIds.length, 1, "只成功创建 1 个任务");
  assert.equal(payload.images.length, 1, "已创建的任务必须继续轮询并拿到结果");
  assert.match(res.stderr, /创建失败/, "要告诉用户第几张没建成");
  assert.match(res.stderr, /已创建|继续等待/, "要说明已创建的任务仍在跑");
});

test("批量生图的失败记录里带着已建任务 id（源码形状守卫）", async () => {
  // 已建任务=已扣额度，id 丢了用户只能重跑（二次扣费）。
  // 这条不跑网络，只确保 catch 分支没有把 err.taskIds 又漏掉——
  // 这类「静默丢字段」不会抛错，只有断言源码形状能盯住。
  const src = fs.readFileSync(new URL("../src/cli.js", import.meta.url), "utf8");
  const catches = [...src.matchAll(/\} catch \(err\) \{\n\s+results\[index\] = \{[\s\S]{0,400}?\n\s+\};/g)];
  assert.ok(catches.length >= 2, `应能找到批量 gen/工具的 catch 块（实际 ${catches.length}）`);
  for (const [block] of catches) {
    assert.match(block, /taskIds/, "失败记录必须带上已建任务 id");
  }
});
