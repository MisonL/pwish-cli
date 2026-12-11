import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("下载失败的消息里不能出现签名凭据", async (t) => {
  // 结果地址是 OSS 预签名 URL，query 里带短期凭据。它会被拼进错误消息，
  // 而错误消息无条件进 stderr、--json 时还进 stdout——用户把报错贴进 issue 就漏了。
  const { setFetch, resetFetch } = await import("../src/net.js");
  const { downloadImage } = await import("../src/tasks.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-dlredact-"));
  t.after(() => {
    resetFetch();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const signed =
    "https://b.oss-cn-shenzhen.aliyuncs.com/out/a.png?OSSAccessKeyId=STS.Nsecret&Expires=1700000000" +
    "&Signature=Zm9v%2Bbar%3D&security-token=CAIS%2Bxyz";
  setFetch(async () => ({ ok: false, status: 403, headers: new Map(), text: async () => "denied" }));
  await assert.rejects(
    () => downloadImage(signed, dir, "a", ".png"),
    (err) => {
      assert.match(err.message, /403/, "要带 HTTP 状态码");
      for (const secret of ["STS.Nsecret", "Zm9v", "CAIS"]) {
        assert.ok(!err.message.includes(secret), `消息里不能出现凭据片段 ${secret}：${err.message}`);
      }
      assert.match(err.message, /b\.oss-cn-shenzhen\.aliyuncs\.com/, "主机要保留，方便排查");
      return true;
    },
  );
});
