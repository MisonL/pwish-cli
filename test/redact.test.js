import assert from "node:assert/strict";
import test from "node:test";

const { scrubText, redactValue } = await import("../src/redact.js");
const { isValidToken } = await import("../src/auth-server.js");

test("签名下载地址里的凭据参数要打码，其余部分保留", () => {
  // OSS 的预签名地址形如 ?OSSAccessKeyId=…&Signature=…&security-token=…
  // 它会被拼进「下载失败 HTTP 403：<url>」这类消息，直接进 stderr 和 --json 的 stdout。
  const url =
    "https://b.oss-cn-shenzhen.aliyuncs.com/out/a.png?OSSAccessKeyId=STS.Nabc&Expires=1700000000&" +
    "Signature=Zm9v%2Bbar%3D&security-token=CAIS%2Bxyz&x-oss-process=image/resize";
  const out = scrubText(url);
  assert.ok(!out.includes("STS.Nabc"), "AccessKeyId 不能留");
  assert.ok(!out.includes("Zm9v"), "Signature 不能留");
  assert.ok(!out.includes("CAIS"), "security-token 不能留");
  assert.ok(out.includes("b.oss-cn-shenzhen.aliyuncs.com/out/a.png"), "主机与路径要留着，否则没法排查");
  assert.ok(out.includes("Expires=1700000000"), "过期时间不是凭据，保留");
  assert.ok(out.includes("x-oss-process=image/resize"), "普通参数保留");
});

test("Bearer / Basic 整段替换，普通文本不动", () => {
    // 占位符必须不像真凭据：之前这里用了 JWT 形状的字符串，被 GitGuardian 判成 Bearer Token
  assert.equal(scrubText("Authorization: Bearer fake-test-placeholder-not-a-real-token"), "Authorization: Bearer ***");
  assert.equal(scrubText("头 OSS STS.abc:Zm9v"), "头 OSS ***");
  // 复评指出的误伤：这些话不是凭据，别打码
  assert.equal(scrubText("OSS AccessKeyId 无效"), "OSS AccessKeyId 无效");
  assert.equal(scrubText("https://x/a?policy=public"), "https://x/a?policy=public");
  assert.equal(scrubText("token 已过期"), "token 已过期");
  const plain = "下载失败 HTTP 404：https://example.com/a.png";
  assert.equal(scrubText(plain), plain);
  assert.equal(scrubText(""), "");
  assert.equal(scrubText(undefined), undefined);
});

test("redactValue 按字段名脱敏，且钻进字符串值里", () => {
  const payload = {
    credential: { access_key_secret: "s", access_key_id: "i" },
    items: [{ security_token: "t" }, { note: "Signature=abc123", keep: "ok" }],
  };
  const out = redactValue(payload);
  assert.equal(out.credential, "***", "命中字段名的整棵子树直接替换");
  assert.equal(out.items[0].security_token, "***");
  assert.equal(out.items[1].note, "Signature=***");
  assert.equal(out.items[1].keep, "ok", "无关字段不能动");
});

test("passport 自己的 token 形状也要拦住", () => {
  // Bearer 那条字符类不含逗号，`v2,<uid>,482,<hex>` 以前一个字符都匹配不上——
  // 而这正是本项目最常见的 token 形态
  const secret = "v2,10000001,482,deadbeefdeadbeefdeadbeefdeadbeef";
  const out = scrubText(`Authorization: Bearer ${secret}`);
  assert.ok(!out.includes("deadbeef"), `整段都要打码：${out}`);
  assert.ok(!out.includes("10000001"), `user_id 也在凭据里：${out}`);
  assert.equal(scrubText(`token=${secret}`), "token=***");

  // 别把普通文本吃进去：这三条都不该出现 ***
  assert.equal(scrubText("OSS AccessKeyId 无效"), "OSS AccessKeyId 无效");
  assert.equal(scrubText("接口返回 429，请稍后重试"), "接口返回 429，请稍后重试");
  assert.equal(scrubText("版本号 v2,1.0.0 兼容"), "版本号 v2,1.0.0 兼容");
});

test("不靠字段名也能拦住：按值形状打码", () => {
  // 字段名来自上游，拼法与大小写都不受我们控制；只按名字打码一定有漏口
  // （passport token 那次就是——Bearer 的字符类里没有逗号）
  const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N";
  assert.ok(!scrubText(`令牌 ${jwt}`).includes("eyJ"), "裸 JWT 要整段打码");
  assert.ok(!scrubText("临时凭据 STS.NTNJhZjg4YmEwMjM0 无效").includes("NTNJ"), "STS AccessKeyId 要打码");
  assert.ok(!scrubText("扫码失败 hashKey=1234567890abcdef1234567890abcdef").includes("1234567890abcdef"), "QR 会话凭据要打码");
  assert.ok(!scrubText("上游返回 session_key: abcdef1234567890").includes("abcdef1234567890"));
  assert.ok(!scrubText("Cookie: sessionid=abcdef123456").includes("abcdef123456"), "整行 Cookie 都要打码");

  // 反向：正常文案不能被吃掉
  assert.equal(scrubText("请打开 /api/qrcode 轮询"), "请打开 /api/qrcode 轮询");
  assert.equal(scrubText("token 已过期，请重新登录"), "token 已过期，请重新登录");
  assert.equal(scrubText("版本号 v2,1.0.0 兼容"), "版本号 v2,1.0.0 兼容");
});

test("凡是通过 isValidToken 的 token，都必须被打码（两处形状绑在一起）", () => {
  // 病根：校验器和脱敏各写一份形状，长 uid 的 token 能过校验却不被打码。
  // 这条用例直接把两者绑住——改动任一边都会被它抓到。
  for (const uid of ["1", "10000001", "1234567890123", "98765432109876543210"]) {
    const token = `v2,${uid},482,0123456789abcdef0123456789abcdef`;
    assert.ok(isValidToken(token), `样例本身要合法：${token.slice(0, 20)}…`);
    const masked = scrubText(`Authorization: Bearer ${token}`);
    assert.ok(!masked.includes("0123456789abcdef"), `过校验的 token 必须被打码：${masked}`);
    assert.equal(scrubText(`token=${token}`), "token=***");
  }
});

test("没有前缀的 30 位 AccessKeySecret 也能认出，且不误伤哈希/UUID", () => {
  // AccessKeySecret 没有前缀可认，只能按形状：30 位且同时含大小写与数字
  const secret = "AbCdEf0123456789AbCdEf01234567"; // 正好 30
  assert.equal(scrubText(`上传失败 secret 是 ${secret} 请检查`), "上传失败 secret 是 *** 请检查");
  // 反例：纯小写十六进制（git sha / md5）、纯数字、UUID 都带连字符或有大小写特征缺失
  assert.equal(scrubText("commit 4b825dc642cb6eb9a060e54bf8d69288 保留"), "commit 4b825dc642cb6eb9a060e54bf8d69288 保留");
  assert.equal(scrubText("订单 123456789012345678901234567890 保留"), "订单 123456789012345678901234567890 保留");
  assert.equal(
    scrubText("任务 123e4567-e89b-12d3-a456-42661417 保留"),
    "任务 123e4567-e89b-12d3-a456-42661417 保留",
  );
});
