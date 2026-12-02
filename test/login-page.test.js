import assert from "node:assert/strict";
import test from "node:test";
import { renderLoginPage, renderDonePage, renderErrorPage } from "../src/login-page.js";

/**
 * 自建登录页此前完全没有测试（唯一零覆盖模块）。
 * 它是用户明确要求的功能，且把 origin/state 拼进 <script> 上下文——必须钉住。
 */

test("登录页包含必要的交互元素与正确的 origin/state 注入", () => {
  const html = renderLoginPage({ origin: "http://127.0.0.1:18999", state: "abc123" });
  for (const needle of ["<!doctype html", "<title>", "http://127.0.0.1:18999", "abc123"]) {
    assert.ok(html.includes(needle), `页面缺少 ${needle}`);
  }
  // state 是我们的随机串，必须以 JS 字符串字面量形式注入
  assert.match(html, /var STATE = "abc123"/);
  assert.match(html, /var ORIGIN = "http:\/\/127\.0\.0\.1:18999"/);
});

test("注入到 <script> 里的值不会截断脚本（</script> 必须被转义）", () => {
  // origin 由 CLI 自己拼，但防御性转义要有：万一以后来源变化，
  // 一个 `</script>` 就能把页面变成任意脚本执行。
  // 断言方式：整份文档里 `</script>` 的出现次数必须等于 `<script>` 的次数
  //（即注入内容里不能多出一个），且注入行本身不能含字面 `</script>`
  const html = renderLoginPage({ origin: "http://x/</script><script>alert(1)</script>", state: 'a"b' });
  const opens = (html.match(/<script>/g) || []).length;
  const closes = (html.match(/<\/script>/g) || []).length;
  assert.equal(closes, opens, `开合标签数应相等（注入内容不能自带 </script>）：${opens} vs ${closes}`);

  const originLine = html.split("\n").find((l) => l.includes("var ORIGIN"));
  assert.ok(originLine, "应能找到 ORIGIN 注入行");
  assert.ok(!originLine.includes("</script>"), `ORIGIN 行不能含字面 </script>：${originLine}`);

  // 引号也必须转义，否则 state 里的 " 会提前闭合字符串
  const stateLine = html.split("\n").find((l) => l.includes("var STATE"));
  assert.ok(stateLine && !/var STATE = "a"b";/.test(stateLine), `state 引号未转义：${stateLine}`);
});

test("renderErrorPage 转义 HTML 特殊字符（错误信息可能含 < > &）", () => {
  const html = renderErrorPage("<script>alert(1)</script> & \"quoted\"");
  assert.ok(!html.includes("<script>alert(1)</script>"), "错误信息必须转义");
  assert.ok(html.includes("&lt;script&gt;"), "应转成实体");
});

test("renderErrorPage 对非字符串输入不抛（err?.message 可能是 undefined）", () => {
  assert.doesNotThrow(() => renderErrorPage(undefined));
  assert.doesNotThrow(() => renderErrorPage(null));
  assert.doesNotThrow(() => renderErrorPage(42));
});

test("renderDonePage 是完整 HTML 文档", () => {
  const html = renderDonePage();
  assert.match(html, /^<!doctype html>/i);
  assert.ok(html.includes("</html>"));
});
