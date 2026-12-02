import assert from "node:assert/strict";
import test from "node:test";
import { main } from "../src/cli.js";
import { UserError } from "../src/config.js";
import { setFetch, resetFetch } from "../src/net.js";
import { setSink } from "../src/output.js";

/**
 * `history --all` 的分页语义。
 *
 * 这里守的是一条很容易被写错的规则：**翻页中途失败时，已经取到的数据不能丢**。
 * 以前只要某页 5xx，前面的几十条就全部消失、退出码 1，用户得从头再来。
 */

const TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";
const API = "http://127.0.0.1:1/api";

function fakeHistory({ pages, total, failOnPage, failStatus = 500 }) {
  return async (url) => {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/api/, "");
    const page = Number(u.searchParams.get("page") || 1);
    if (path === "/image/conversations") {
      if (failOnPage && page === failOnPage) {
        return { ok: false, status: failStatus, text: async () => "boom", headers: { get: () => null } };
      }
      const items = pages[page] || [];
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ status: 200, data: { items, total } }),
        headers: { get: () => null },
      };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ status: 200, data: {} }) };
  };
}

// 每页的 id 必须唯一：重复 id 会被翻页去重逻辑当成「服务端忽略了 page 参数」
let convSeq = 0;
const conv = (n) => Array.from({ length: n }, () => ({ conversation_id: `c-${(convSeq += 1)}`, title: "t" }));

async function run(args) {
  let out = "";
  setSink((c) => {
    out += c;
  });
  const saved = { ...process.env };
  process.env.PWISH_TOKEN = TOKEN;
  process.env.PWISH_API_BASE = API;
  process.env.PWISH_CONFIG_DIR = "/tmp/pwish-history-none";
  try {
    const code = await main(args);
    return { code: code ?? 0, out };
  } catch (err) {
    return { code: err instanceof UserError ? 2 : 1, out: `${out}${err.message}`, error: err };
  } finally {
    process.env = saved;
    resetFetch();
  }
}

test("整页拉全后按服务端 total 停止，truncated 为 false", async (t) => {
  t.after(() => resetFetch());
  convSeq = 0;
  setFetch(fakeHistory({ pages: { 1: conv(20), 2: conv(5) }, total: 25 }));
  const res = await run(["history", "--all", "--json"]);
  assert.equal(res.code, 0, res.out);
  const data = JSON.parse(res.out);
  assert.equal(data.returned, 25);
  assert.equal(data.total, 25);
  assert.equal(data.truncated, false);
});

test("中途某页 5xx：已取到的条目保留，退出码 7", async (t) => {
  t.after(() => resetFetch());
  convSeq = 0;
  setFetch(fakeHistory({ pages: { 1: conv(20), 2: conv(20) }, total: 100, failOnPage: 3 }));
  const res = await run(["history", "--all", "--json"]);
  assert.equal(res.code, 7, `部分成功应为 7，实际 ${res.code}\n${res.out}`);
  const data = JSON.parse(res.out);
  assert.equal(data.returned, 40, "前两页的 40 条不能丢");
  assert.equal(data.truncated, true);
  assert.equal(data.error.page, 3);
});

test("第一页就失败：没有可保留的数据，退出码 1", async (t) => {
  t.after(() => resetFetch());
  setFetch(fakeHistory({ pages: {}, total: 10, failOnPage: 1 }));
  const res = await run(["history", "--all"]);
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /拉取历史会话失败/);
});

test("登录失效不伪装成翻页失败", async (t) => {
  t.after(() => resetFetch());
  setFetch(fakeHistory({ pages: { 1: conv(20) }, total: 100, failOnPage: 2, failStatus: 401 }));
  const res = await run(["history", "--all", "--json"]);
  assert.equal(res.code, 1, "401 应原样抛出，不能当成「部分成功」");
  assert.doesNotMatch(res.out, /"truncated": true/);
});

test("服务端忽略 page 参数（每页都回同一批）时不会重复追加，也不谎报完整", async (t) => {
  t.after(() => resetFetch());
  convSeq = 0;
  const page = conv(5);
  setFetch(fakeHistory({ pages: { 1: page, 2: page, 3: page }, total: 50 }));
  const res = await run(["history", "--all", "--json"]);
  const data = JSON.parse(res.out);
  assert.equal(data.returned, 5, "同一批数据只能计一次");
  assert.equal(data.truncated, true, "服务端说 50 条却只拿到 5 条，必须标记截断");
});
