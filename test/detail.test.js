import assert from "node:assert/strict";
import test from "node:test";
import { DETAIL_SCENES, detailImagesOf } from "../src/detail.js";

test("详情图场景表覆盖服务端返回的 7 个场景", () => {
  assert.deepEqual(Object.keys(DETAIL_SCENES).sort(), [
    "detail",
    "dimensions",
    "feature",
    "highlights",
    "lifestyle",
    "poster",
    "scenes",
  ]);
});

test("detailImagesOf 按场景抽出结果图（与套图同构）", () => {
  const raw = {
    items: {
      poster: { answer: [{ file: "https://cdn.example.com/poster-1.png" }] },
      feature: {
        answer: [
          { file: "https://cdn.example.com/feature-1.png" },
          { file: "https://cdn.example.com/feature-2.png" },
        ],
      },
      detail: { answer: [] },
    },
  };
  const out = detailImagesOf(raw);
  assert.deepEqual(Object.keys(out).sort(), ["feature", "poster"]);
  assert.equal(out.feature.length, 2);
  assert.equal(out.poster[0].url, "https://cdn.example.com/poster-1.png");
});

test("detailImagesOf 兼容没有 items 的平铺结果", () => {
  const out = detailImagesOf({ answer: [{ file: "https://cdn.example.com/a.png" }] });
  assert.deepEqual(Object.keys(out), ["unknown"]);
  assert.equal(out.unknown[0].url, "https://cdn.example.com/a.png");
});

test("详情图 --timeout 同样限制写提示词的那次请求", async () => {
  const { planDetailPrompts } = await import("../src/detail.js");
  const seen = [];
  const client = {
    async request(path, opts = {}) {
      seen.push({ path, timeout: opts.timeout });
      if (opts.method === "POST") return { data: { task_id: "t1" } };
      return { data: { state: 1, progress: 100, prompts: { poster: "x" } } };
    },
  };
  await planDetailPrompts(client, {
    resourceIds: ["r1"],
    sellingPoints: "杯子",
    scenes: ["poster"],
    timeoutMs: 5000,
  });
  assert.equal(seen[0].timeout, 5000, "建提示词任务那次请求应受 --timeout 约束");
  assert.ok(seen.every((x) => !x.timeout || x.timeout <= 90_000), "没有一处该超过 90 秒");
});
