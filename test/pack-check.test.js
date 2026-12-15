import assert from "node:assert/strict";
import test from "node:test";

/**
 * npm pack --json 的输出形态随版本变化：
 *   npm 10 → 数组 `[…]`
 *   npm 12 → 对象 `{"pkg": {…}}`
 *
 * 从「第一个 `{`」开始切，在数组形态下会得到残缺 JSON——CI（npm 10）就是这么挂的：
 * 本地 npm 12 全绿，推上去 Node 20/22/24 三档全红。所以两种形态都要钉住。
 */

/** 复刻 scripts/pack-check.js 里的解析逻辑（同源风险，但钉的是 npm 的输出形态）。 */
function sizeKbFrom(raw) {
  const starts = [raw.indexOf("["), raw.indexOf("{")].filter((i) => i >= 0);
  if (starts.length) {
    try {
      const parsed = JSON.parse(raw.slice(Math.min(...starts)));
      const list = Array.isArray(parsed) ? parsed : Object.values(parsed);
      const entry = list.find((v) => v && typeof v.size === "number");
      if (entry) return Math.round(entry.size / 1024);
    } catch {
      /* 落到文案解析 */
    }
  }
  const match = raw.match(/package size:\s*([\d.]+)\s*(kB|MB)/);
  if (!match) return null;
  return Math.round(Number(match[1]) * (match[2] === "MB" ? 1024 : 1));
}

test("npm 10 的数组输出能解析（CI 挂在这里）", () => {
  const raw = `[\n  {\n    "id": "pwish-cli@0.29.0",\n    "size": 146337\n  }\n]\n`;
  assert.equal(sizeKbFrom(raw), 143);
});

test("npm 12 的对象输出能解析", () => {
  const raw = `{\n  "pwish-cli": {\n    "id": "pwish-cli@0.29.0",\n    "size": 151552\n  }\n}\n`;
  assert.equal(sizeKbFrom(raw), 148);
});

test("拿不到 JSON 时退回解析 npm 文案", () => {
  const raw = "npm notice package size: 139.1 kB\nnpm notice unpacked size: 377.2 kB\n";
  assert.equal(sizeKbFrom(raw), 139);
});

test("两种形态都没有就返回 null（不编造体积）", () => {
  assert.equal(sizeKbFrom("nothing useful here"), null);
});
