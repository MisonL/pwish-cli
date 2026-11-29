import assert from "node:assert/strict";
import test from "node:test";
import { main } from "../src/cli.js";
import { setSink } from "../src/output.js";
import { resetFetch, setFetch } from "../src/net.js";
import { PLANNED } from "../src/planned.js";

/** 预留入口：调用时说明卡点与替代方案，退出码 4，且不发任何网络请求。 */

async function run(t, argv) {
  setFetch(() => assert.fail("预留功能不应发起网络请求"));
  t.after(resetFetch);
  let out = "";
  setSink((chunk) => {
    out += chunk;
  });
  const saved = process.env.PWISH_TOKEN;
  process.env.PWISH_TOKEN = "v2,10000001,482,0123456789abcdef0123456789abcdef";
  try {
    const code = await main(argv);
    return { code: code ?? 0, out };
  } finally {
    setSink(null);
    if (saved === undefined) delete process.env.PWISH_TOKEN;
    else process.env.PWISH_TOKEN = saved;
  }
}

for (const key of ["video", "shadow", "collage"]) {
  test(`${key} 预留入口：说明卡点、给出替代方案、退出码 4`, async (t) => {
    const { code, out } = await run(t, [key, "./x.jpg"]);
    assert.equal(code, 4);
    assert.match(out, /尚未实现/);
    assert.match(out, /卡点/);
    assert.match(out, /现在可以/);
    assert.match(out, /欢迎提供/);
    assert.ok(PLANNED[key].label.length > 0);
  });
}

test("batch suite 预留入口：提示改用 pwish suite 循环", async (t) => {
  const { code, out } = await run(t, ["batch", "suite", "./photos"]);
  assert.equal(code, 4);
  assert.match(out, /只走算粒/);
  assert.match(out, /pwish suite/);
});

test("预留入口支持 --json，方便脚本判断", async (t) => {
  const { code, out } = await run(t, ["video", "--json"]);
  assert.equal(code, 4);
  const payload = JSON.parse(out);
  assert.equal(payload.planned, true);
  assert.equal(payload.feature, "video");
  assert.ok(payload.blocker.length > 0);
  assert.ok(payload.need.length > 0);
});
