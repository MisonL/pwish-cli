import assert from "node:assert/strict";
import test from "node:test";
import { renderLoginPage, renderDonePage, renderErrorPage } from "../src/login-page.js";

/**
 * 自建登录页此前完全没有测试（唯一零覆盖模块）。
 * 它是用户明确要求的功能，且把 origin/state 拼进 <script> 上下文——必须钉住。
 */

test("登录页包含必要的交互元素，且只注入 state（origin 已不再注入）", () => {
  const html = renderLoginPage({ state: "abc123" });
  for (const needle of ["<!doctype html", "<title>", "abc123", 'id="pane-qr"', 'id="pane-pwd"']) {
    assert.ok(html.includes(needle), `页面缺少 ${needle}`);
  }
  // state 是我们的随机串，必须以 JS 字符串字面量形式注入
  assert.match(html, /var STATE = "abc123"/);
  // 请求一律走相对路径：页面无论用 127.0.0.1 还是 localhost 打开都对，
  // 同时少一处「把值拼进 <script>」的注入面
  assert.ok(!html.includes("var ORIGIN"), "origin 不该再注入脚本");
});

test("注入到 <script> 里的值不会截断脚本（</script> 必须被转义）", () => {
  // origin 由 CLI 自己拼，但防御性转义要有：万一以后来源变化，
  // 一个 `</script>` 就能把页面变成任意脚本执行。
  // 断言方式：整份文档里 `</script>` 的出现次数必须等于 `<script>` 的次数
  //（即注入内容里不能多出一个），且注入行本身不能含字面 `</script>`
  const html = renderLoginPage({ state: '</script><script>alert(1)</script>"x' });
  const opens = (html.match(/<script>/g) || []).length;
  const closes = (html.match(/<\/script>/g) || []).length;
  assert.equal(closes, opens, `开合标签数应相等（注入内容不能自带 </script>）：${opens} vs ${closes}`);

  const stateLine = html.split("\n").find((l) => l.includes("var STATE"));
  assert.ok(stateLine, "应能找到 STATE 注入行");
  assert.ok(!stateLine.includes("</script>"), `STATE 行不能含字面 </script>：${stateLine}`);
  // 引号必须转义成 \" ，否则 state 里的 " 会提前闭合字符串
  assert.match(stateLine, /\\"x/, `state 里的引号未转义：${stateLine}`);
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

test("二维码刷新有代次护栏：旧请求回来不能起第二个轮询", async () => {
  // 竞态：点「刷新」时上一轮 /api/qrcode 还在飞，它的 .then 会再起一个 setInterval，
  // 两个轮询并发调 finish → 一次性 token 被兑换两次，成功也可能被失败响应覆盖
  const html = renderLoginPage({ state: "s1" });
  assert.match(html, /var gen = 0/, "应有代次计数");
  assert.ok(html.includes("++gen"), "loadQr 应自增代次");
  // loadQr 里有 5 个异步落点（取码 then/catch、定时器入口、轮询 then/catch），
  // 每一个都要先比对代次；少一处就会多出一条陈旧的回调链
  const guards = (html.match(/mine !== gen/g) || []).length;
  assert.equal(guards, 5, `每个异步回调都要先比对代次，实际 ${guards} 处`);
});

test("非 2xx 响应也要读出服务端 message，不能一律报「连接中断」", async () => {
  const html = renderLoginPage({ state: "s1" });
  assert.ok(html.includes("function readJson"), "应统一走 readJson");
  assert.ok(html.includes("r.ok"), "要检查 r.ok，别把 500 当成成功");
});
