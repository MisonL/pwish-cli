import { createRequire } from "node:module";
import { say, log, cyan, dim, reset } from "./output.js";
import { TOOLS } from "./registry.js";
import { ERROR_CODES } from "./errors.js";

const require = createRequire(import.meta.url);

/**
 * 编辑距离 1–2 的最近候选，用于「是不是想用 xxx」提示。
 * 只在命令/工具名这种短词表上用，长度限制避免把完全无关的词凑上来。
 */
export function closestName(input, candidates) {
  const s = String(input || "").toLowerCase();
  if (!s) return null;
  let best = null;
  let bestScore = Infinity;
  for (const c of candidates) {
    const t = String(c).toLowerCase();
    if (Math.abs(t.length - s.length) > 2) continue;
    const d = editDistance(s, t);
    if (d < bestScore) {
      bestScore = d;
      best = c;
    }
  }
  // 最多容忍 2 处差异；完全不相干就不猜
  if (!best || bestScore > (s.length <= 4 ? 1 : 2)) return null;
  return best;
}

function editDistance(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const tmp = prev[j];
      prev[j] = Math.min(
        prev[j] + 1,
        prev[j - 1] + 1,
        diag + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      diag = tmp;
    }
  }
  return prev[b.length];
}

export const COMMAND_CATALOG = {
  login: {
    group: "auth",
    summary: "打开本机登录页（微信扫码 / 账号密码）",
    needsLogin: false,
    usage: "pwish login [--no-open] [--port 18999] | pwish login --token 'v2,...'",
    flags: ["--no-open 不自动开浏览器，只打印链接", "--port 本机授权服务端口", "--token 直接给 token（CI/无浏览器）"],
    examples: ['pwish login', "echo \"$PWISH_TOKEN\" | pwish login"],
  },
  logout: { group: "auth", summary: "清除本机登录态", needsLogin: false, usage: "pwish logout" },
  whoami: { group: "auth", summary: "查看当前账号（会员身份 / 算粒）", needsLogin: true, usage: "pwish whoami [--json]" },
  quota: { group: "auth", summary: "额度总览：生图模型 / 设计任务 / 图片工具", needsLogin: true, usage: "pwish quota [--json]" },
  models: { group: "auth", summary: "列出模型 / 比例 / 清晰度", needsLogin: false, usage: "pwish models [--json]" },
  skill: {
    group: "auth",
    summary: "安装或查看内置 agent skill",
    needsLogin: false,
    usage: "pwish skill [--print|--showpath|--install [--dir <目录>]]",
    flags: ["--print 打印 SKILL.md 全文", "--showpath 只给路径", "--install 安装到 agent skills 目录", "--dir 指定安装目录"],
  },
  gen: {
    group: "generate",
    summary: "一句话生图（对话式）",
    needsLogin: true,
    cost: "按模型计费",
    usage:
      'pwish gen "<提示词>" [-i 参考图 ...] [-m 模型] [-r 比例] [-s 1K|2K|2K+|4K] [-n 1-10] ' +
      "[--mode economy|stable] [--format png|jpeg] [-o 目录]",
    flags: [
      "-m/--model 模型（pwish models 查可用值与价格）",
      "-r/--ratio auto|1:1|4:3|3:4|16:9|9:16|3:2|2:3|970:600",
      "-s/--size 1K / 2K / 2K+ / 4K（默认 2K）",
      "-n 一次出几张，1–10（默认 1）",
      "--mode economy|stable（默认 economy）",
      "-i/--image 参考图，可重复",
      "--format 输出格式：png|jpeg（也可写 -f，默认 png）",
      "--prompt 提示词的选项形式（等价于第一位置参数）",
      "--prompt-file 从文件读提示词（与 -n 多图配合，一行一句）",
      "--conv/--conversation 沿用已有会话 id（多轮追问时用）",
      "--timeout 等待上限秒数（默认 300）",
    ],
    examples: ['pwish gen "白底商品图，柔和影棚光" -i ./mug.jpg -m gemini-3 -r 1:1 -s 2K'],
  },
  suite: {
    group: "generate",
    summary: "电商套图（商品图 → 多场景成套图）",
    needsLogin: true,
    cost: "按算粒计费",
    usage: "pwish suite -i ./product.jpg [--selling \"产品名+卖点\"] [--site amazon] [--scenes main,core,selling,material,person]",
    flags: [
      "-i/--image 商品图（必填）",
      '--selling "产品名+卖点"（套图全程按它写文案）',
      "--scenes 套图场景，逗号分隔",
      "--site 目标站点（默认 amazon）",
      "--no-plan 跳过 AI 写提示词这一步（自己给 prompts，省时间）",
      "--country 目标国家（影响本地化风格）",
      "--lang 提示词语言",
      "--conv/--conversation 沿用已有会话 id",
      "-m/--model 模型 -s/--size -r/--ratio --mode -o",
    ],
    examples: ['pwish suite -i ./product.jpg --selling "简约保温杯 500ml"'],
  },
  detail: {
    group: "generate",
    summary: "电商详情图（商品图 → 详情页模块图）",
    needsLogin: true,
    cost: "按算粒计费",
    usage: 'pwish detail -i ./product.jpg --selling "产品名+卖点" [--scenes poster,highlights,feature,detail]',
    flags: [
      "-i/--image 商品图（必填）",
      '--selling "产品名+卖点"（详情页文案的事实来源）',
      "--scenes 要哪几个模块，逗号分隔（默认全部）",
      "场景：poster 海报 / highlights 亮点 / feature 卖点 / detail 细节 / lifestyle 生活 / scenes 多场景 / dimensions 尺寸",
      "--site 目标站点（默认 amazon）",
      "--country 目标国家（影响本地化风格）",
      "--lang 提示词语言",
      "--conv/--conversation 沿用已有会话 id",
      "-m/--model 模型 -s/--size -r/--ratio --mode -o",
    ],
    examples: ['pwish detail -i ./product.jpg --selling "简约保温杯 500ml" --scenes poster,feature'],
  },
  batch: {
    group: "generate",
    summary: "对一个目录批量跑同一个工具",
    needsLogin: true,
    usage: "pwish batch <工具|gen> <目录|文件...> [--concurrency 1-4] [--skip-existing]",
    flags: [
      "--concurrency 并发（默认 1，最多 4）",
      "--skip-existing 跳过输出目录清单里已成功处理过的输入（中断后重跑不重复扣额度）",
      "--prompt-file 批量生图时按行对应提示词",
      "--prompt 批量生图时所有图共用一句提示词",
      "-m 模型 --size --ratio --mode --format -o（batch gen）",
    ],
    examples: ["pwish batch cutout ./photos -o out/cut", 'pwish batch gen ./photos --prompt "白底商品图"'],
  },
  task: {
    group: "query",
    summary: "按 id 查询任务/会话状态",
    needsLogin: true,
    usage: "pwish task <task_id> [...] [--json]",
  },
  history: {
    group: "query",
    summary: "历史会话（--all 翻页拉全量）",
    needsLogin: true,
    usage: "pwish history [--limit 20] [--page N] [--all] [--json]",
    flags: ["--limit 每页条数（默认 20，最多 100）", "--page 指定页", "--all 翻页拉全量（最多 20 页）"],
  },
  show: {
    group: "query",
    summary: "查看某个会话里的任务与图片",
    needsLogin: true,
    usage: "pwish show <conversation_id> [--json]",
    flags: ["--conv 与位置参数等价的写法"],
  },
  download: {
    group: "query",
    summary: "按任务/会话 id 重新下载图片",
    needsLogin: true,
    usage: "pwish download <task_id|conversation_id> [-o 目录] [--no-download] [--json]",
    flags: ["--no-download 只打印 URL，不落盘"],
  },
  queue: { group: "query", summary: "查看服务端任务队列", needsLogin: true, usage: "pwish queue [--json]" },
  video: {
    group: "planned",
    summary: "视频生成（未实现，账号无额度）",
    needsLogin: true,
    implemented: false,
    usage: "pwish video <图片> [--prompt 描述]",
    flags: ["--prompt 视频描述"],
  },
  shadow: {
    group: "planned",
    summary: "AI 阴影（未实现，算粒管线未验证）",
    needsLogin: true,
    implemented: false,
    usage: "pwish shadow <图片> --color '#000000'",
    flags: ["--color 阴影颜色（#RRGGBB）"],
  },
  collage: {
    group: "planned",
    summary: "拼图（未实现，站点在浏览器 canvas 合成）",
    needsLogin: true,
    implemented: false,
    usage: "pwish collage <图片...> [--layout ...]",
    flags: ["--layout 拼图布局"],
  },
};

export const COMMAND_ALIASES = {
  me: "whoami",
  credits: "quota",
  draw: "gen",
  create: "gen",
  taotu: "suite",
  xiangqing: "detail",
  ls: "history",
  dl: "download",
};

const EXIT_CODES = {
  0: "成功",
  1: "任务/接口失败、等待超时、找不到 id、批量有项失败",
  2: "参数或用法错误",
  3: "未登录 / 登录态失效",
  4: "功能预留未实现",
  5: "额度不足（本地预检未过，或服务端回算粒/次数不足）。改参数重试无效，需要换模型、等次日或升级会员",
  7: "部分成功（gen 部分张失败 / 下载失败 / suite、detail 有场景没出图 / history 翻页中断；batch 有项失败是 1）",
  130: "被 Ctrl-C 中断（已建任务 id 在 stderr；--json 下 stdout 给 INTERRUPTED 信封）",
  143: "被 SIGTERM 终止（容器/CI/timeout 常用；处理方式同 130，退出码按惯例分开）",
};


/** 单条工具的用法行（按工具各自的必填/可选参数拼）。 */
export function toolUsage(name) {
  const t = TOOLS[name];
  if (!t) return "";
  if (name === "whitebg") return "pwish whitebg -i ./product.jpg -i ./ref.jpg [-o 目录]";
  if (name === "erase") return "pwish erase ./photo.jpg --mask ./mask.png [--strength 1-5] [-o 目录]";
  if (name === "expand") return "pwish expand ./photo.jpg (--to 16:9 | --left 0.2 --top 0.1 ...) [-o 目录]";
  if (name === "translate") return "pwish translate ./poster.jpg [--from CHS] [--to ENG] [-o 目录]";
  if (name === "bg") return 'pwish bg ./product.jpg [--prompt "场景描述"] [-o 目录]';
  if (["mannequin", "flatlay"].includes(name)) return `pwish ${name} ./shirt.jpg [--ratio 1:1] [-o 目录]`;
  if (name === "convert") return "pwish convert ./photo.png --format jpg|png|webp|bmp|gif [-o 目录]";
  const extra = name === "upscale" ? " [--type photo|general|text] [--scale 2]" : "";
  return `pwish ${name} ./photo.jpg${extra} [-o 目录]`;
}

/** 单条工具的可选项（只列该工具真的认的）。 */
/**
 * 某个工具真正认识的选项（规范化后的 key）。
 *
 * 给「选项用错命令」的校验用：`--mask` 只对 `erase` 有意义，把它传给 `cutout`
 * 以前会被静默忽略——用户以为加了蒙版，拿到的是没加蒙版的图，额度已经扣了。
 */
export function toolFlagKeys(name) {
  if (!TOOLS[name]) return [];
  const keys = new Set(["json", "out", "no-download", "dry-run", "force", "image"]);
  for (const spec of toolFlags(name)) {
    // 形如 "-o/--out 输出目录"、"--left/--right/--top/--bottom 四边比例"：
    // 去掉说明文字，再按 / 拆开多个写法
    const head = spec.split(/\s{2,}|\s/)[0];
    for (const part of head.split("/")) {
      const k = part.replace(/^-+/, "").trim();
      if (k) keys.add(k);
    }
  }
  return [...keys];
}

export function toolFlags(name) {
  if (!TOOLS[name]) return [];
  const common = ["--json 机器可读输出", "-o/--out 输出目录", "--no-download 只给 URL", "--dry-run 只预估", "--force 跳过额度预检"];
  const own = {
    whitebg: ["-i/--image 商品图与参考图，各一张（必填，正好 2 张）", "--size 输出画幅（默认 1:1，如 1:1 / 3:4）"],
    erase: ["--mask 蒙版图（必填，白色=要擦除区域）", "--strength 强度 1–5（默认 3）"],
    expand: ["--to 目标比例", "--left/--right/--top/--bottom 四边扩展比例（与 --to 二选一）"],
    translate: ["--from 源语言（默认 CHS）", "--to 目标语言（默认 ENG）"],
    bg: ["--prompt 背景描述"],
    mannequin: ["--ratio 服装比例（默认 1:1）"],
    flatlay: ["--ratio 服装比例（默认 1:1）"],
    convert: ["--format 目标格式（默认 png）"],
    upscale: ["--type photo|general|text（默认 photo）", "--scale 放大倍数（默认 2）"],
    restore: ["--type 修复类型 0–2（默认 0）"],
    cutout: [],
    dewatermark: [],
    colorize: [],
    wrinkle: [],
  }[name] || [];
  return [...own, ...common];
}

/** `pwish help <命令>` / `pwish <命令> --help` 的单命令帮助。 */
export function commandHelp(name) {
  const tool = TOOLS[name];
  const cmd = COMMAND_CATALOG[name];
  if (!tool && !cmd) return null;
  return {
    name,
    summary: tool ? tool.label : cmd.summary,
    usage: tool ? toolUsage(name) : cmd.usage,
    flags: tool ? toolFlags(name) : cmd.flags || [],
    examples: cmd?.examples || [],
    needsLogin: tool ? true : cmd.needsLogin,
    cost: cmd?.cost || (tool ? "按免费次数/算粒计费（pwish quota 查看）" : undefined),
    implemented: cmd?.implemented !== false,
  };
}

/** `pwish help --json` 的载荷；除版本号外全部由真实注册表推导。 */
export function helpPayload() {
  const tools = Object.entries(TOOLS).map(([name, t]) => ({
    name,
    group: "tool",
    summary: t.label,
    needsLogin: true,
    outputExt: t.ext || null,
    usage: toolUsage(name),
    flags: toolFlags(name).map((flag) => flag.split(" ")[0]),
  }));
  return {
    name: "pwish",
    version: require("../package.json").version,
    description: "佐糖（picwish.cn）AI 设计师命令行工具",
    commands: [...Object.entries(COMMAND_CATALOG).map(([name, c]) => ({ name, ...c })), ...tools],
    aliases: COMMAND_ALIASES,
    globalFlags: {
      json: "机器可读输出（出错也输出 {error:{code,message}}）",
      out: "输出目录（默认 out/，可用 PWISH_OUT 覆盖）",
      force: "跳过额度预检",
      quiet: "只输出结果行",
      dryRun: "只预估消耗，不上传不建任务",
    },
    exitCodes: EXIT_CODES,
    // 错误码总表：脚本 / agent 靠 code 分支，必须能自描述（test/error-codes.test.js 守）
    errorCodes: Object.fromEntries(
      Object.entries(ERROR_CODES).map(([code, v]) => [code, { text: v.text, fix: v.fix }]),
    ),
    env: [
      "PWISH_TOKEN",
      "PWISH_API_BASE",
      "PWISH_OUT",
      "PWISH_CONFIG_DIR",
      "PWISH_PASSPORT_BASE",
      "PWISH_DEBUG",
      "PWISH_QUIET",
      "PWISH_NO_AUTO_UPGRADE",
      "PWISH_ALLOW_LOCAL_UPGRADE",
    ],
  };
}


/** 单命令帮助的文本输出（与 helps 的总表风格一致）。 */
export function commandHelpText(detail) {
  say(`${cyan}pwish ${detail.name}${reset} — ${detail.summary}`);
  say(`\n${dim}用法${reset}\n  ${detail.usage}`);
  if (detail.flags?.length) {
    say(`\n${dim}选项${reset}`);
    for (const f of detail.flags) say(`  ${f}`);
  }
  if (detail.examples?.length) {
    say(`\n${dim}示例${reset}`);
    for (const e of detail.examples) say(`  ${e}`);
  }
  const meta = [];
  if (detail.cost) meta.push(`计费：${detail.cost}`);
  if (detail.implemented === false) meta.push("状态：预留未实现（调用会说明卡点与替代方案）");
  if (meta.length) say(`\n${dim}${meta.join("　")}${reset}`);
  say(`\n${dim}全局选项：--json --quiet --dry-run --force --timeout/-o 见 pwish help${reset}`);
  return 0;
}

export function help({ stream = "stdout" } = {}) {
  // 未知命令时 help 走 stderr：stdout 要保持可管道化（--json 时更是只能有一份 JSON）
  const write = stream === "stderr" ? log : say;
  write(`pwish — 佐糖 AI 设计师命令行工具（picwish.cn/ai-design-create）

${cyan}登录
  pwish login                    打开本机登录页（微信扫码 / 账号密码）
  pwish login --no-open          不自动开浏览器，手动访问打印的链接
  pwish login --token 'v2,...'   CI/无浏览器环境直接给 token
  pwish whoami                   查看当前账号（会员身份 / 算粒）
  pwish quota                    额度总览：模型、设计任务、图片工具
  pwish logout

${cyan}一句话出图（AI 设计师对话式生图）
  pwish gen "<提示词>" [-i 参考图 ...] [-m 模型] [-r 比例] [-s 2K] [--mode economy|stable] [-n 张数] [-o 输出目录]
  例：pwish gen "白底商品图，柔和影棚光" -i ./mug.jpg -m gemini-3 -r 1:1 -s 2K

${cyan}电商套图（商品图 → 多场景成套图）
  pwish suite -i ./product.jpg [--selling "产品名+卖点"] [--site amazon] [--scenes main,core,selling,material,person]
  可选：-m 模型 --size 2K --ratio 1:1 -o 输出目录

${cyan}电商详情图（商品图 → 详情页模块图）
  pwish detail -i ./product.jpg --selling "产品名+卖点" [--scenes poster,highlights,feature,detail]
  场景：poster(海报) highlights(亮点) feature(卖点) detail(细节) lifestyle(生活) scenes(多场景) dimensions(尺寸)
  可选：-m 模型 --size 2K --ratio 1:1 --mode economy -o 输出目录

${cyan}图片工具（一图一任务，直接出图）
  pwish cutout ./photo.jpg                        抠图去背景 → 透明底 PNG
  pwish upscale ./photo.jpg [--type photo|general|text] [--scale 2]   变清晰/放大
  pwish restore ./photo.jpg                       高清修复（模糊、低清、老照片）
  pwish whitebg -i ./product.jpg -i ./ref.jpg    商品还原/白底（服务端要求正好 2 张图）
  pwish expand ./photo.jpg --to 16:9              图像扩展/扩图（也可 --left 0.2 --top 0.1）
  pwish translate ./poster.jpg --to ENG           图片翻译（默认中→英，--from 指定源语言）
  pwish bg ./product.jpg --prompt "白色大理石台面"  AI 换背景（自动先抠图）
  pwish dewatermark ./photo.jpg                   自动去水印
  pwish erase ./photo.jpg --mask ./mask.png [--strength 3]  去杂物/擦除
  pwish colorize ./bw-photo.jpg                   黑白照片上色
  pwish wrinkle ./shirt.jpg                       去衣服褶皱
  pwish mannequin ./shirt.jpg                     幽灵模特（服装 3D 图 / 隐形人台）
  pwish flatlay ./shirt.jpg                       平铺图（俯拍铺平）
  pwish convert ./photo.png --format jpg          格式转换（jpg/png/webp/bmp/gif）

${cyan}批量处理（对目录里的图片跑同一个工具）
  pwish batch cutout ./photos -o out/cut          批量抠图
  pwish batch translate ./photos --from CHS --to ENG
  pwish batch gen ./photos --prompt "白底商品图"   批量生图（一张参考图配一条提示词）
  可选：--concurrency 2 并发（默认 1，最多 4） --prompt-file prompts.txt 按行对应
  中断后重跑加 --skip-existing：按输出目录的清单跳过已成功的输入，不会重复扣额度

${cyan}查询与下载
  pwish task <task_id> [...]    查询任务状态
  pwish history [--limit 20] [--all]  历史会话（--all 翻页拉全量）
  pwish show <conversation_id>  会话详情
  pwish download <id> [-o dir]  重新下载图片
  pwish queue                   查看任务队列

${cyan}预留（尚未实现/未验证，调用会说明卡点与替代方案）
  pwish video <图片>            视频生成（账号无视频额度，未能实测）
  pwish shadow <图片> --color   AI 阴影（会员算粒管线，未能实测）
  pwish collage <图片...>       拼图（站点是前端 canvas，无服务端接口）
  pwish batch suite <目录>      官方批量套图（只走算粒，免费额度不放行）

${cyan}其他
  pwish models                  列出模型/比例/清晰度
  pwish skill --install         安装 agent skill
  --timeout <秒> 「等待生成/处理」的上限（默认 300s，套图/详情图 900s）。
                套图/详情图也会用同一上限约束「AI 写提示词」那一步；
                不含上传与下载耗时
  --no-download  只生成不落盘：单图与 gen 打印 URL，download 也只给 URL
  全局：--json 机器可读输出   --out/-o 输出目录（默认 out/，可用 PWISH_OUT 覆盖）
        --force 跳过额度预检（账号还有会员权益但 CLI 判为 0 时用）
        --quiet 只输出结果行，不打印进度（脚本用；也可用 PWISH_QUIET=1）
        --dry-run 只预估消耗与计划，不上传、不建任务
  别名：me=whoami  credits=quota  draw/create=gen  taotu=suite  xiangqing=detail  ls=history  dl=download

${dim}接口来自 picwish 网页版同源 API，生成图片带水印（免费额度），商用请按站点规则升级。
`);
  return 0;
}
