/**
 * 工具注册表。
 *
 * 单独成文件是为了打破循环依赖：`cli.js`（调度）和 `help.js`（帮助/目录）
 * 都要用它，放在任何一边都会让另一边反向 import。
 */
import {
  removeBackground,
  upscale,
  changeBackground,
  removeWatermark,
  removeObject,
  restorePhoto,
  restoreProduct,
  expandImage,
  translateImage,
  colorize,
  removeWrinkle,
  garmentModel,
  convertFormat,
} from "./tools.js";

/**
 * 一图一任务的图片工具。`run` 是纯客户端调用（不含输出与下载）。
 * `ext` 决定落盘扩展名；格式转换由 `--format` 决定，所以是空串。
 */
export const TOOLS = {
  cutout: { label: "抠图去背景", run: removeBackground, ext: ".png" },
  upscale: { label: "变清晰", run: upscale, ext: ".jpg" },
  bg: { label: "AI 换背景", run: changeBackground, ext: ".jpg" },
  dewatermark: { label: "去水印", run: removeWatermark, ext: ".png" },
  erase: { label: "去杂物", run: removeObject, ext: ".png" },
  restore: { label: "高清修复", run: restorePhoto, ext: ".jpg" },
  whitebg: { label: "商品还原/白底", run: restoreProduct, ext: ".png" },
  expand: { label: "图像扩展", run: expandImage, ext: ".png" },
  translate: { label: "图片翻译", run: translateImage, ext: ".jpg" },
  colorize: { label: "黑白上色", run: colorize, ext: ".png" },
  wrinkle: { label: "去褶皱", run: removeWrinkle, ext: ".jpg" },
  mannequin: {
    label: "幽灵模特",
    run: (client, opts) => garmentModel(client, { ...opts, mode: "mannequin" }),
    ext: ".png",
  },
  flatlay: {
    label: "平铺图",
    run: (client, opts) => garmentModel(client, { ...opts, mode: "flatlay" }),
    ext: ".png",
  },
  convert: { label: "格式转换", run: convertFormat, ext: "" },
};
