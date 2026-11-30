/**
 * 预留功能入口。
 *
 * 这些能力站点有页面/接口，但**免费账号跑不通或没有服务端接口**，所以没有真正封装。
 * 与其让用户猜「为什么没有」，不如提供命令入口，调用时直接说清楚卡在哪、需要什么条件，
 * 并欢迎有额度的人提供实测数据或直接提 PR。
 */

export const PLANNED = {
  video: {
    label: "视频生成",
    usage: "pwish video <图片> [--prompt 描述]",
    endpoint: "tasks/login/video-messages",
    blocker: "接口路径已知，但账号没有视频额度，参数与产出都没能实测。",
    need: "有视频额度的账号（或用算粒试一次的账号）",
    alternative: "静态图请用 `pwish gen`；想要动效目前没有替代方案。",
  },
  shadow: {
    label: "AI 阴影",
    usage: "pwish shadow <图片> --color '#000000'",
    endpoint: "tasks/login/ai-shadow",
    blocker:
      "参数已摸清（`bg_color` 必填，否则返回 `15557 Error color`），但单张建任务后 `task failed`、批量模式直接算粒不足。",
    need: "会员账号 + 一份能成功的参数样本",
    alternative: "需要投影时可以在提示词里描述（`pwish gen \"白色背景，商品下方自然投影\"`）。",
  },
  collage: {
    label: "拼图",
    usage: "pwish collage <图片...> --layout 2x2",
    endpoint: null,
    blocker: "站点在浏览器 canvas 里完成合成，没有服务端接口（只有 `vips/task/deduct` 的计费埋点）。",
    need: "不需要账号——需要有人实现本地图像合成（零依赖约束下要自己写）",
    alternative: "先 `pwish suite` 出图，再用系统/在线工具拼接。",
  },
  "batch-suite": {
    label: "官方批量套图（suite-batch）",
    usage: "pwish batch suite <目录> --selling \"卖点\"",
    endpoint: "POST tasks/login/suite-batch",
    blocker:
      "入参结构已确认（顶层 `model_type/size/site/country/lang/scene/items[]`，每个 item 必须有 `source_resource_ids`），" +
      "但这条管线**只走算粒**，免费额度 `suite_batch` 不参与放行。",
    need: "算粒充足的账号",
    alternative: "用现有命令循环：`for f in ./photos/*.jpg; do pwish suite -i \"$f\" --selling \"卖点\"; done`",
  },
};

/** 渲染成给人看的提示（含卡点、需要什么、替代方案、欢迎协助）。 */
export function plannedNotice(key) {
  const item = PLANNED[key];
  if (!item) return `该功能预留中：${key}`;
  return [
    `${item.label}：尚未实现（预留入口）`,
    `  用法（预留）：${item.usage}`,
    `  卡点：${item.blocker}`,
    item.endpoint ? `  接口：${item.endpoint}` : null,
    `  补完需要：${item.need}`,
    `  现在可以：${item.alternative}`,
    "",
    "  欢迎提供有额度的账号实测，或直接提 PR：",
    "  https://github.com/MisonL/pwish-cli",
  ]
    .filter((line) => line !== null)
    .join("\n");
}
