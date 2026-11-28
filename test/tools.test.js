import assert from "node:assert/strict";
import test from "node:test";
import { convertFormat, expansionForTarget, resultUrls, translateImage, restoreProduct, garmentBody } from "../src/tools.js";

test("resultUrls 只取正式结果，忽略预览图与蒙版", () => {
  const data = {
    task_id: "t1",
    state: 1,
    progress: 100,
    image: "https://cdn.example.com/out.png",
    small_image: "https://cdn.example.com/small.png",
    mask: "https://cdn.example.com/mask.png",
    accelerate_image: "",
  };
  assert.deepEqual(resultUrls(data), ["https://cdn.example.com/out.png"]);
});

test("resultUrls 支持换背景的多张候选图", () => {
  const data = {
    image_1: "https://cdn.example.com/1.jpg",
    image_2: "https://cdn.example.com/2.jpg",
    image_3: "",
    accelerate_image_1: "https://cdn.example.com/1-accel.jpg",
  };
  assert.deepEqual(resultUrls(data), ["https://cdn.example.com/1.jpg", "https://cdn.example.com/2.jpg"]);
});

test("resultUrls 支持对话式任务的 answer 结构", () => {
  const data = {
    answer: [
      [
        { file: "https://cdn.example.com/a.png", thumbnail: "https://cdn.example.com/a-thumb.png" },
        { file: "https://cdn.example.com/b.png" },
      ],
    ],
  };
  assert.deepEqual(resultUrls(data), ["https://cdn.example.com/a.png", "https://cdn.example.com/b.png"]);
});

test("resultUrls 对空结果返回空数组", () => {
  assert.deepEqual(resultUrls({}), []);
  assert.deepEqual(resultUrls(null), []);
  assert.deepEqual(resultUrls({ image: "", small_image: "https://cdn.example.com/small.png" }), []);
});

test("resultUrls 去重", () => {
  assert.deepEqual(resultUrls({ image: "https://cdn.example.com/x.png", url: "https://cdn.example.com/x.png" }), [
    "https://cdn.example.com/x.png",
  ]);
});

test("convertFormat 拒绝不支持的格式（不发起网络请求）", async () => {
  await assert.rejects(() => convertFormat({}, { file: "/tmp/x.png", format: "tiff" }), /不支持的格式/);
});

test("convertFormat 接受常见格式别名（jpeg → jpg），且真的把 jpg 发出去", async () => {
  const calls = [];
  const client = {
    request: async (reqPath, opts) => {
      calls.push({ path: reqPath, opts });
      if (reqPath === "authorizations/oss") {
        return {
          data: {
            bucket: "picwishsz",
            endpoint: "oss-cn-shenzhen.aliyuncs.com",
            objects: { "x.png": "pub/x.png" },
            credential: { access_key_id: "id", access_key_secret: "sec", security_token: "tok" },
          },
        };
      }
      return { data: { task_id: "t1", state: 1, progress: 100, image: "https://picwishsz.oss-cn-shenzhen.aliyuncs.com/x.jpg" } };
    },
  };
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-conv-"));
  const file = path.join(dir, "x.png");
  fs.writeFileSync(file, "png");

  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, text: async () => JSON.stringify({ data: { resource_id: "rid" } }) });
  try {
    await convertFormat(client, { file, format: "jpeg" });
    const create = calls.find((c) => c.path === "tasks/image-conversion");
    assert.ok(create, "应当调用格式转换接口");
    assert.equal(create.opts.body.target_format ?? create.opts.body.format, "jpg");
  } catch (err) {
    assert.fail(`别名应正常走通，实际报错：${err.message}`);
  } finally {
    globalThis.fetch = realFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("resultUrls 支持扩图的 image1-4 结构，忽略原图占位", () => {
  const data = {
    state: 1,
    progress: 100,
    image1: "https://cdn.example.com/exp-1.png",
    image2: "https://cdn.example.com/exp-2.png",
    image3: "",
    ori_image1: "https://cdn.example.com/ori-1.png",
    accelerate_image1: "https://cdn.example.com/exp-1-accel.png",
  };
  assert.deepEqual(resultUrls(data), ["https://cdn.example.com/exp-1.png", "https://cdn.example.com/exp-2.png"]);
});

test("expansionForTarget 比原图宽时补左右", () => {
  const edges = expansionForTarget({ width: 512, height: 512, to: "16:9" });
  assert.equal(edges.top, 0);
  assert.equal(edges.bottom, 0);
  assert.ok(Math.abs(edges.left - (16 / 9 - 1) / 2) < 1e-9);
  assert.equal(edges.left, edges.right);
});

test("expansionForTarget 比原图高时补上下", () => {
  const edges = expansionForTarget({ width: 1600, height: 900, to: "9:16" });
  assert.equal(edges.left, 0);
  assert.equal(edges.right, 0);
  assert.ok(edges.top > 0);
  assert.equal(edges.top, edges.bottom);
});

test("expansionForTarget 已是目标比例时四边为 0", () => {
  const edges = expansionForTarget({ width: 1920, height: 1080, to: "16:9" });
  assert.deepEqual(edges, { left: 0, right: 0, top: 0, bottom: 0 });
});

test("expansionForTarget 拒绝未知画幅", () => {
  assert.throws(() => expansionForTarget({ width: 10, height: 10, to: "21:9" }), /不支持的目标画幅/);
});

test("translateImage 拒绝不支持的语言（不发起网络请求）", async () => {
  const client = { request: () => assert.fail("不应发起请求") };
  await assert.rejects(() => translateImage(client, { file: "x.png", to: "XXX" }), /不支持的目标语言|不支持的--to语言/);
});

test("translateImage 拒绝源语言与目标语言相同", async () => {
  const client = { request: () => assert.fail("不应发起请求") };
  await assert.rejects(() => translateImage(client, { file: "x.png", from: "ENG", to: "ENG" }), /相同/);
});

test("translateImage 本地拦截 auto 源语言（服务端会 task failed）", async () => {
  const client = { request: () => assert.fail("不应发起请求") };
  await assert.rejects(() => translateImage(client, { file: "x.png", from: "auto", to: "ENG" }), /不支持自动识别/);
});

test("restoreProduct 要求正好 2 张源图（服务端限制）", async () => {
  const client = { request: () => assert.fail("不应发起请求") };
  await assert.rejects(() => restoreProduct(client, { images: ["a.png"] }), /正好 2 张/);
  await assert.rejects(() => restoreProduct(client, { images: ["a.png", "b.png", "c.png"] }), /正好 2 张/);
  await assert.rejects(() => restoreProduct(client, { images: [] }), /正好 2 张/);
});

test("garmentBody：幽灵模特与平铺图的固定参数", () => {
  const ghost = garmentBody({ mode: "mannequin", ratio: "1:1", resourceId: "r1" });
  assert.equal(ghost.from, "ghost-model");
  assert.equal(ghost.quality, "default");
  assert.equal(ghost.model_type, 195);
  assert.equal(ghost.provider_model, 195);
  assert.deepEqual(ghost.source_resource_ids, ["r1"]);

  const flat = garmentBody({ mode: "flatlay", ratio: "3:4", resourceId: "r2" });
  assert.equal(flat.from, "flat-lay");
  assert.equal(flat.quality, "high");
  assert.equal(flat.aspect_ratio, "3:4");
});

test("garmentBody 未知 mode 回落到幽灵模特而不是发空 from", () => {
  const body = garmentBody({ mode: "whatever", resourceId: "r" });
  assert.equal(body.from, "ghost-model");
});

test("resultUrls 优先正式结果，忽略预览图与蒙版", async () => {
  const { resultUrls } = await import("../src/tools.js");
  // 抠图真实响应形态（实测）：image + small_image + mask + accelerate_*
  const data = {
    task_id: "t",
    state: 1,
    image: "https://x.aliyuncs.com/big.png",
    small_image: "https://x.aliyuncs.com/small.png",
    mask: "https://x.aliyuncs.com/mask.png",
    accelerate_image: "https://x.aliyuncs.com/fast.png",
    accelerate_mask: "https://x.aliyuncs.com/fastmask.png",
  };
  assert.deepEqual(resultUrls(data), ["https://x.aliyuncs.com/big.png"]);
});

test("resultUrls 在正式字段缺失时用 accelerate 兜底（而不是报没有图片）", async () => {
  const { resultUrls } = await import("../src/tools.js");
  assert.deepEqual(resultUrls({ state: 1, accelerate_image: "https://x.aliyuncs.com/fast.png" }), [
    "https://x.aliyuncs.com/fast.png",
  ]);
});

test("resultUrls 解析生图真实形态：answer[].file（忽略 thumbnail）", async () => {
  const { resultUrls } = await import("../src/tools.js");
  const data = {
    status: 1,
    answer: [
      {
        file: "https://x.aliyuncs.com/out-wm_1.png",
        file_id: "out-wm_1",
        thumbnail: "https://x.aliyuncs.com/thumb.png",
      },
    ],
  };
  assert.deepEqual(resultUrls(data), ["https://x.aliyuncs.com/out-wm_1.png"]);
});
