---
name: pwish
description: 用 `pwish` 命令行工具调用佐糖（picwish.cn）的图片能力：一句话生图、电商套图、电商详情图、抠图去背景、变清晰、高清修复、商品还原/白底、幽灵模特、平铺图、去褶皱、图像扩展、图片翻译、AI 换背景、去水印、去杂物、黑白上色、格式转换，并把结果下载到本地。当用户要生成商品图/电商图/白底图/场景图/模特图/套图/详情图，或要抠图、去背景、换背景、去水印、修图、放大清晰化、给老照片上色、改图片格式，以及提到佐糖/picwish/AI 设计师时使用。
---

# 佐糖 AI 设计师（pwish CLI）

本 skill 让你通过 `pwish` 命令行出电商图。生成能力来自 picwish 网页版同源接口，
算粒/额度按账号走。免费额度出的图**通常带水印**（以站点显示为准，别拿文件名判断）。

## 0.0 哪些能力「真跑过」（对用户承诺前先看）

| 状态 | 能力 | 你怎么说 |
|---|---|---|
| 真跑通（2026-11-26 / 27 / 29） | `cutout` `upscale` `restore` `bg` `erase` `colorize` `convert` `whitebg` `translate` `wrinkle` `mannequin` `flatlay`、`batch gen` | 可以直接做 |
| **当前服务端故障**（2026-12-02 复测） | `dewatermark` | 站点回 `15028 server is error`，**先别承诺能去水印**；失败就说服务端问题，别重试 |
| **需要算粒**（2026-12-02 复测） | `expand` | 免费账号必失败（`15546 use count exceed`），价格按算粒算 |
| 早期跑通、**未再复测** | `gen`（一句话生图） | 可以做，但别打包票「一定出好图」 |
| **无成功样本** | `suite` `detail`（免费账号必失败）、`video` `shadow` `collage` `batch suite` | **不要承诺能出**，先说明需要会员/算粒 |
| **仅本地验证** | `batch <工具>` 的线上批量 | 首次用先拿 2–3 张试，别一上来怼整个目录 |

这些状态会随站点变化而失效。**如果你实际运行失败了，以这次运行结果为准，并如实告诉用户**，
不要因为「文档说验证过」就去质疑用户的账号或反复重试。

## 0. 开工前检查（每次都做）

```bash
pwish whoami   # 有用户 ID 说明登录态可用；同时给出会员身份与算粒
pwish quota    # 生图模型 / 设计任务 / 图片工具 三类免费次数一次看全
```

- `whoami` 失败（退出码 3）→ 走 §1 登录。
- 官方批量套图（`suite-batch`）与 AI 阴影都**只走算粒**，免费额度计数不参与放行；这类请求在免费账号上
  必然失败，不要反复重试，也不要向用户承诺"再等等就能用"。
- `quota` 中目标额度为 0 → 告诉用户「该项免费次数已用完」，给出表里的替代项；
  **不要承诺「明天就恢复」**——实测翻译/扩图跨天后并没有回补，恢复规则以站点为准
  （同表其它还有次数的模型），不要硬跑、也不要自己编造额度数字。
- CLI 自己也会做预检：`gen` / `suite` / 各图片工具在额度为 0 时会直接拦下（退出码非 0），
  并把可换的模型列出来。**看到这个拦截不要加 `--force` 硬冲**，先向用户确认是否还有会员权益。
- 每个任务跑完 CLI 会打印一行额度，并标注本次是否真的扣了：
  `（本次 消耗 N）` 表示计数下降，`（站点计数暂未更新…）` 表示额度接口有延迟——
  后者**不是失败**，不要因此重试或告诉用户“额度没扣成功”。
- 报 `CREDIT_NOT_ENOUGH`（算粒不足）说明免费次数之外还要算粒：把用户引到 `pwish quota` 看余额，
  或建议换便宜模型 / 升级会员，不要原样重试。
- 不要自己猜 API、不要直接用 curl 打接口：CLI 已经封装了上传、轮询、下载与错误码。
- 不确定有哪些命令/退出码时，`pwish help --json` 会给出结构化目录（命令、别名、退出码、环境变量），
  比读人类可读的 `pwish help` 更可靠。

## 0.5 先选对工具（决策表）

用户说需求时，先在这张表里定位，**不要一上来就 `gen`**——很多需求用专用工具更便宜也更准。

| 用户想要 | 用什么 | 为什么不是别的 |
|---|---|---|
| 电商主图 / 场景图 / 创意图 | `gen "<提示词>" -i 商品图` | 唯一能自由构图、控制光影的入口 |
| 一整套主图+细节+场景（同一商品多张） | `suite -i 商品图 --selling "卖点"` | 请求结构已实现，但**尚无成功样本**（见 §0.0）；按算粒计费，先说明风险 |
| 详情页长图（海报/卖点/参数） | `detail -i 商品图 --selling "卖点"` | 专为详情页排版优化，gen 做不出竖向叙事结构 |
| 去背景 / 要透明底 | `cutout` | 比 `gen` 便宜一个量级，且不改变商品本身 |
| 换背景但不想先抠图 | `bg 商品图 --prompt "..."` | 内部已包含抠图 |
| 图糊 / 分辨率低 / 老照片 | `restore`；只是小图放大用 `upscale` | `upscale` 是纯放大，`restore` 会重建细节 |
| 白底合规图（平台要求纯白） | `whitebg -i 商品图 -i 参考图` | 平台白底有严格规则，专用接口会做边缘处理 |
| 服装：穿在人台/模特上 | `mannequin` | 专用服装接口，gen 容易把版型画歪 |
| 服装：平铺俯拍 | `flatlay` | 同上 |
| 服装：褶皱太多 | `wrinkle` | 只去褶皱，不改版型 |
| 海报要换语种重投 | `translate --to ENG` | 保留版式只换文字，gen 会重画整张图 |
| 裁掉/扩展画面 | `expand --to 16:9` | 自动补全边缘；**需要算粒**，免费账号会失败 |
| 去掉水印/杂物 | `dewatermark` / `erase --mask` | `erase` 需要蒙版；`dewatermark` 当前服务端报 15028，先用 `erase` 兜底 |
| 黑白老照片上色 | `colorize` | — |
| 改格式（png→jpg/webp） | `convert --format jpg` | 本地不处理，走服务端转码，别用系统工具 |
| 手上有一批图要同样处理 | `batch <工具> <目录>` | 逐张跑、逐张报，比循环调 CLI 快；TTY 下有 N/M 进度与预计剩余 |
| 一批商品图各配一句话 | `batch gen <目录> --prompt-file p.txt` | 每行对应一张（按文件名排序） |

**容易选错的三个地方**：

1. **"帮我做成电商图"** —— 先问是**单张创意图**（`gen`）还是**成套/详情页**（`suite` / `detail`）。
   成套是按场景计费，用户可能没预期到消耗。
2. **"这个图背景太乱"** —— 要**纯色/透明**就 `cutout`（或 `whitebg`），要**新场景**才 `bg`/`gen`。
3. **"衣服不好看"** —— 分不清就问：要**人台/模特效果**（`mannequin`）、**平铺**（`flatlay`）、
   还是**只去褶皱**（`wrinkle`）。选错的产出完全没法用。

## 1. 登录

```bash
pwish login
```

在本机 `127.0.0.1` 起一个自建登录页并打开浏览器，用户在页面上：
- **微信扫码** 直接登录，或
- 输入 **手机号 / 邮箱 + 密码** 登录。

拿到登录态后页面显示「授权完成」，终端自动继续，无需复制任何 token。

| 场景 | 命令 |
|---|---|
| 远程 / SSH（不自动开浏览器） | `pwish login --no-open` 后手动打开打印出的链接 |
| 指定端口 | `pwish login --port 8765` |
| CI / 无浏览器 | `pwish login --token 'v2,...'` |

登录态存 `~/.config/pwish/config.json`（0600）。**不要**把 token 写进仓库、日志或最终回答。
需要让用户自己登录时，提示他直接跑 `pwish login`，不要索要账号密码。

## 2. 一句话出图：`pwish gen`

```bash
pwish gen "<提示词>" [-i 参考图 ...] [-m 模型] [-r 比例] [-s 2K] [--mode economy|stable] [-n 张数] [-o 目录]
```

| 参数 | 取值 | 说明 |
|---|---|---|
| `-i/--image` | 本地文件路径，可重复 | 参考图（商品原图），单文件 ≤ 20MB。会先上传拿 resource_id |
| `-m/--model` | `gemini-3`(默认) `nano-banana-pro` `nano-banana-2-lite` `gpt-image-2` `gpt-image-1.5` `seedream-5-pro` … | `pwish models` 看全表 |
| `-r/--ratio` | `auto`(默认) `1:1` `2:3` `3:2` `3:4` `4:3` `9:16` `16:9` `970:600` | 参考图是商品图时，`1:1` 最稳妥；`970:600` 是站点特有的宽幅 |
| `-s/--size` | `1K` `2K`(默认) `2K+` `4K` | 实际像素由比例×档位决定，2K 约 2048px；4K 更贵也更慢 |
| `--mode` | `economy`(默认) `stable`(稳定) | `gen` 里只有 `gpt-image-2` 与 nano-banana 系列会真正下发 `pattern`（套图/详情图无条件下发）；gpt-image-1.5 / seedream / flux 传了无效。stable 的出图与计费差异未实测 |
| `-n` | 整数 1–10，默认 1 | 同提示词并发出多张（上限 10，超过直接退出 2）|
| `-o/--out` | 目录，默认 `out/` | 下载目录 |
| `--json` | 开关 | 机器可读输出，便于后续处理 |

模型选择经验：
- **电商/商品图**：`gemini-3`（Gemini 3 / Nano Banana Pro，效果最好但最贵）→ `gpt-image-2`（便宜且有补贴）→ `nano-banana-2-lite`（最便宜）。
- **纯文生图、无参考图**：`gpt-image-2` 或 `seedream-5-pro` 性价比高。
- 先用 `nano-banana-2-lite` 试构图，满意再换 `gemini-3` 出终稿，省额度。

## 3. 电商套图：`pwish suite`（结构已实现，⚠️ 尚无成功样本）

一张商品图 → AI 写各场景提示词 → 批量出一套电商图。

```bash
pwish suite -i ./product.jpg \
  --selling "简约白瓷马克杯 350ml，可微波加热，适合办公室" \
  --site amazon --scenes main,selling,material -o out/
```

| 参数 | 说明 |
|---|---|
| `-i` | 商品图，**必填**，可多张（同一产品） |
| `--selling` | 商品卖点。**写得越具体，成图越准**：产品名 + 核心卖点 + 适用人群 + 期望场景 + 参数 |
| `--site` | `amazon`(默认) `taobao` `temu` `pdd` `shein` `ozon` `tiktok` `douyin` `shopee` `kuaishou` `xiaohongshu` `ali` `jd` `walmart` `coupang` |
| `--scenes` | `main`(白底主图) `core`(核心卖点图) `selling`(卖点图) `material`(材质图) `person`(模特展示图) —— 只有这 5 个可用 |
| `--no-plan` | 跳过「AI 写提示词」这一步，直接把空 prompts 交给出图接口（站点会用默认提示词）。想控制每个场景的文案，目前只能不加该参数、让 AI 写 |
| `-m --size --ratio` | 同 gen；套图默认 `gemini-3 / 2K / 1:1` |

`--site` 会同时决定站点默认的语言与地区（如 amazon→US/en、taobao→CN/zh、ozon→RU/ru），
图上的文案语言随之变化。需要覆盖时加 `--lang` `--country`。

**每多一个 scene 就多一次模型调用**，注意额度：先用 1-2 个场景试，确认风格后再跑全套。

**没有的能力**（用户要时直接说明做不到，别尝试用现有命令硬凑）：电商视频、
套图的「场景展示图 / 多场景拼图」两个场景。站点上有这些功能，CLI 尚未支持。

## 3.4 电商详情图：`pwish detail`

一张商品图 + 卖点 → 详情页各个模块图，每个模块自带文案版式。

```bash
pwish detail -i ./product.jpg --selling "简约白瓷马克杯 350ml，可微波加热" \
  --site amazon --scenes poster,feature,detail -o out/detail
```

| 参数 | 说明 |
|---|---|
| `-i` | 商品图，必填，可多张 |
| `--selling` | **必填**。详情图每个模块都要写文案，卖点写得越具体成图越准 |
| `--scenes` | 默认 `poster,highlights,feature,detail`；可选 `poster`(海报) `highlights`(亮点合集) `feature`(卖点) `detail`(细节) `lifestyle`(场景生活) `scenes`(多场景) `dimensions`(尺寸标注) |
| `--site / --country / --lang` | 同套图，决定文案语言与站点风格 |
| `-m --size --ratio --mode` | 同 gen；默认 `gemini-3 / 2K / 1:1 / economy` |

流程与套图的区别：详情图会先按场景让 AI 写「带排版描述的提示词」，再逐场景出图，
结果按场景命名下载（`<时间戳>-detail-<scene>.png`）。**每个场景都是一次模型调用**，
先挑 2-3 个场景试风格再跑全套。

额度口径与套图分开：`pwish quota` 里的「详情图」一行就是它。
套图 / 详情图有场景没出图时退出码是 7，`--json` 的 `missingScenes` 列出缺了哪些——
**不要把这个当成成功**：额度是按请求的场景扣的。任务 id 会打印出来，超时/中断后可用
`pwish task <id>` 或 `pwish download <id>` 取回已扣额度的结果。

## 3.5 图片工具：一图一任务

不走对话、不需提示词（`bg` 除外），一张图进、一张图出，几秒到一分钟完成：

落盘扩展名按**下载到的真实字节**判定（URL 挂 `.png` 而内容是 JPEG 时会存成 `.jpg`），
下表是常见值，具体以命令输出的文件名为准。

| 命令 | 作用 | 必填参数 | 输出（常见） |
|---|---|---|---|
| `pwish cutout ./p.jpg` | 抠图去背景 | — | 透明底 PNG |
| `pwish upscale ./p.jpg` | 变清晰 / 放大 | — | JPG；`--type photo\|general\|text`，`--scale 2` |
| `pwish restore ./p.jpg` | 高清修复（模糊、低清、老照片） | — | JPG |
| `pwish whitebg -i ./p.jpg -i ./ref.jpg` | 商品还原 / 白底 | 正好 2 张图 | PNG |
| `pwish mannequin ./p.jpg` | 幽灵模特（服装 3D 图） | `--ratio`（默认 1:1） | PNG |
| `pwish flatlay ./p.jpg` | 平铺图（俯拍） | `--ratio`（默认 1:1） | PNG |
| `pwish wrinkle ./p.jpg` | 去衣服褶皱 | — | JPG |
| `pwish expand ./p.jpg --to 16:9` | 图像扩展 / 扩图 | `--to` 或 `--left/--top` | PNG |
| `pwish translate ./p.jpg --to ENG` | 图片翻译（换字保版式） | `--from/--to` 语言码 | JPG |
| `pwish bg ./p.jpg --prompt "..."` | AI 换背景（内部先抠图） | `--prompt` | 1-4 张 JPG 候选 |
| `pwish dewatermark ./p.jpg` | 自动去水印 | — | PNG |
| `pwish erase ./p.jpg --mask ./m.png` | 去杂物 / 擦除 | `--mask` 蒙版图 | PNG；`--strength 1-5` 默认 3 |
| `pwish colorize ./bw.jpg` | 黑白照片上色 | — | PNG |
| `pwish convert ./p.png --format jpg` | 格式转换 | — | `jpg/png/webp/bmp/gif` |
| `pwish batch <工具> <目录>` | 批量跑同一个工具 | 同单图参数 | 同该工具 |
| `pwish batch gen <目录> --prompt "..."` | 批量生图（每图一张） | `--prompt` 或 `--prompt-file` | 同 gen |

用法要点：

- **抠图后换背景**：`pwish bg` 已包含抠图，不用先跑 `cutout`；只要透明底就单独用 `cutout`。
- **`erase` 的蒙版**：白色（或任意非透明）区域 = 要擦掉的区域，尺寸应与原图一致。
  用户没有蒙版图时，请让他用任意画图工具涂一块再导出，别自称能自动识别。
- **组合流水线**：老照片修复常见顺序 `restore` → `colorize` → `dewatermark`，每步单独下载。
- **扩图**：`--to 16:9` 会按原图尺寸自动算左右外扩量；只想手动控制就用
  `--left/--right/--top/--bottom`（0-1 的比例，0.2 表示外扩原边长的 20%）。改比例前先确认用途，
  竖图转横图方向搞反会得到“被压扁”的构图。
- **批量前先估成本**：拿不准会花几次额度时，先加 `--dry-run`：
  `pwish suite -i ./p.jpg --selling "..." --dry-run` 会打印「预计消耗 N 次（当前剩余 M 次）」，
  不上传、不建任务、不扣额度。用户问"要花多少"时用它回答，不要靠猜。
- **批量**：`pwish batch cutout ./photos -o out/cut` 会对目录里所有图片依次跑同一个工具，
  逐张打印成败，任一张失败不影响其它张，最后汇总 `完成 N/M`。
  **退出码分三种**：某项整体失败 → 1；只出了部分图（`partial`）、下载失败、或建单数少于
  `-n` → 7；全成 → 0。
  **中断后不要直接重跑**：加 `--skip-existing` 会按本地清单跳过已经成功处理过的输入
  （按「工具 + 真实路径 + 大小 + 修改时间」判断，文件改过就会重新处理），
  `--json` 里的 `skippedExisting` 是跳过数。清单在配置目录，不写进输出目录。
  **部分成功时务必把线索交回用户**：失败项的签名 URL 约 2 小时失效；已建任务的 id 会打印
  出来（`pwish task <id>` 可取回）。中断（退出码 130，或容器/CI 下的 143）后**不要直接重跑**，那会把同样的图
  再建一遍、再扣一次额度——先用 `pwish history` 看，批量加 `--skip-existing` 续跑。
  开跑前会核对剩余额度，张数超过剩余次数会直接拦下（除非加 `--force`）。并发用
  `--concurrency 2`（默认 1，最多 4），并发越高越容易撞服务端限流。
- **单图工具一次只吃一张**：`cutout`/`upscale`/`restore` 等给两张会直接报错（退出码 2），
  不会静默只处理第一张。要批量就用 `pwish batch <工具> <目录>`。
- **批量生图**：`pwish batch gen ./photos --prompt "白底商品图"` 给每张图各生成一张，整批共用一个会话。
  `--prompt-file` 每行对应一张（顺序按文件名排序），只写 1 行则会复用到所有图；条数对不上会直接报错。
  批量生图按「张数 × --n」核对模型额度。
- **试衣**：没有独立命令，用双图 gen 代替——`pwish gen "把第二张图的衣服穿到第一张图的人身上"
  -i ./person.jpg -i ./shirt.jpg`。这是站点自己的实现路径（计费项 `virtualTryOnOrArt`）。
- **拼图**：站点是前端 canvas 合成，没有服务端接口，CLI 不做；需要排版时建议用 `pwish suite` 出图后自行拼接。
- **幽灵模特 / 平铺图**：同一件衣服分别出「隐形人台」和「铺平」效果，底层是同一个外部编辑接口，
  用 `from` 和 `quality` 区分；`--ratio` 只接受站点画幅（1:1 / 3:4 / 4:3 / 16:9 等）。
- **去褶皱**：CLI 固定下发 `alpha=0`（没有 `--alpha` 开关；服务端要求是 0 以上数字）。
- **商品还原/白底**：服务端**硬性要求正好 2 张源图**，少一张多一张都会报
  `product-restore requires exactly 2 source images`；用 `-i` 传两次。`--size` 控制画幅（默认 1:1）。
- **图片翻译**：默认中译英（`--from CHS --to ENG`），语言码用三字母大写（CHS/CHT/ENG/JPN/KOR/FRA/DEU/
  ESP/POR/PTB/ROM/RUS/VIN/ARA/THA）。译文替换画面文字、保留原有版式，适合把国内详情图换语种重投。
  源语言写 `auto` 服务端会直接返回 `task failed`（实测），CLI 已在本地拦掉并提示，按图片实际语种传 `CHS` 等语言码。
- **额度和生图分开**：这些工具走各自的免费次数，不受生图模型算粒影响；`pwish quota` 的「图片工具」
  一节能看到每个工具的**当前计数**（已用量字段语义未确认，CLI 不显示）。失败时报 `CREDIT_NOT_ENOUGH`
  通常就是次数用完了。
- 输出文件默认落在 `out/`，命名 `<原文件名>-<工具名>-<时间戳>`；`--no-download` 只打印 URL。
  时间戳是**本地时间且含毫秒**（`2026-11-30T12-30-00-123`），跟 `ls -l` 对得上；
  同名结果会自动加 `-1`/`-2`，并发跑也不会互相覆盖。

## 4. 结果查询与重下

**保留期**：任务详情站点只留 1 小时，会话记录更久。超过 1 小时后别反复重试 `task <id>`，
走 `history` → `show <会话id>` → `download <会话id>` 重新取图。

```bash
pwish history [--limit 20]        # 历史会话（默认每页 20 条）
pwish history --all               # 翻页拉全量（最多 20 页；到顶会明确提示被截断）
pwish show <conversation_id>      # 会话里每条任务与图片 URL
pwish task <task_id> [...]        # 任务状态（state=1 完成）
pwish download <task_id|conversation_id> -o dir   # 重新下载（OSS URL 会过期，及时下）
pwish queue                       # 服务端队列状态
```

`pwish history --json` 输出 `{items, truncated, total, returned}`：

- `total` 是**站点会话总数**（服务端没给就是 `null`）；`returned` 是本次返回条数——两者不是一回事
- **用 `truncated` 判断是否还有更早的会话**，不要拿 `returned` 当总数
- 翻页中途失败时退出码 7，`items` 里仍是已取到的条目，`error.page` 指出断在第几页

### 额度语义速查

- 抠图 / 变清晰的「剩余」= 登录赠送总额 − 已用（站点给的总数字段是常量，不会变）。
- **格式转换 / 去水印实测不扣次数**，`--dry-run` 报「预计消耗 0 次」，批量也不会被额度拦。
- **图像扩展不是**：2026-12-02 复测它按算粒计费（计数 `image_expand_num` 并不放行），
  免费账号调用会得到 `15546 use count exceed`。别再说「0 次也能扩」。
- 额度接口有传播延迟：刚跑完回读可能还是旧值，看到「站点计数暂未更新」属正常。
- `--json` 不打印额度行，但生成类命令带 `quota:{before,remain,spent,stale}`。
  **`stale:true` 表示计数没更新，此时 `spent:0` 不代表没扣费**——不要据此告诉用户「这次免费」。
- `--dry-run` 会做本地校验（模型、比例、语言、画幅、文件存在性、0 字节、超 20MB、输出目录可写），
  校验不过退出码 2；通过才真正上传。
- **预检按「本次需要几次」算**：`gen -n 3` 在只剩 2 次时会被直接拦下（不是跑到第三张才失败）；
  `suite` / `detail` 按场景数算。
- **`bg` 是两步**：内部先抠图再换背景，两个额度都得有；抠图用完时会在本地就拦下。

## 5. 出错怎么办

退出码速查：`0` 成功 · `1` 任务/接口失败 · `2` 用法或参数错 · `3` 未登录/登录过期 ·
`4` 预留入口未实现 · **`5` 额度不足（算粒/免费次数）** · `7` 部分成功 · `130`/`143` 被中断。

| 现象 / 错误码 | 处理 |
|---|---|
| **退出码 5**（`CREDIT_NOT_ENOUGH` / `DAILY_LIMIT_EXCEEDED` / `QUOTA_EXCEEDED`，`batch` 里也一样） | **换参数重试不会变好**：要么换便宜模型/减少张数，要么让用户充值。看到 5 就别原样重跑 |
| `CREDIT_NOT_ENOUGH` | 算粒不足。减少张数/换便宜模型（`gpt-image-2`、`nano-banana-2-lite`），或让用户充值 |
| `DAILY_LIMIT_EXCEEDED` | 今日免费额度用完，换模型或升级会员。**不要替用户承诺「明天就恢复」**——回补规则以站点为准 |
| `INVALID_WORDS` / `IMAGE_POLICY_VIOLATION` | 提示词/图片违规。**改写提示词**（去掉品牌名、真人明星、敏感词），不要原样重试 |
| `SENSITIVE_IMAGE` | 参考图被判敏感，换一张图 |
| `UNAUTHORIZED` / 退出码 3 | 登录态过期 → 重新 `pwish login` |
| 退出码 7 | 部分成功：有任务失败或下载失败，**或 `batch` 里有项只出了一部分图**。**看输出里的 URL**（额度已消耗，别重复生成）；`--json` 读 `downloadsFailed`，`batch` 还要看 `partial`（>0 表示有项没拿全）。`history --all` 翻页中途失败也是 7，已取到的条目在 `items` 里，`error.page` 指出断在哪页 |
| 等待超时（退出码 1） | 任务还在排队：用 `pwish task <id>` 或 `pwish queue` 看，别重复提交 |
| `gen -n N` 中途建任务失败 | 前面已建的任务**不会丢**：CLI 会继续等它们并下载，`--json` 的 `taskIds` 给出全部 id（额度已扣，别重跑） |
| `task` / `download` 报「未找到」 | 任务详情超过 1 小时就没了。先 `pwish history` 找会话，再 `pwish show <会话id>` 或 `pwish download <会话id>` |
| 退出码 4 / 提示「尚未实现」 | 这是预留入口（`video` / `shadow` / `collage` / `batch suite`）。**不要反复重试**，把提示里的替代方案转告用户；有额度可帮忙实测或提 PR |
| `UNSUPPORTED_FLAG`（退出码 2） | 选项用错了工具：`--mask`/`--strength` 只给 `erase`，`--scale`/`--type` 只给 `upscale`，`--prompt` 只给 `bg`，`--format` 只给 `convert`，`--ratio` 只给 `mannequin`/`flatlay`。**别硬试，换对应的工具** |
| `INVALID_PARAM` | 参数不对：检查 `--ratio/--size/--scenes` 取值 |
| 错误里带「服务端要求约 N 秒后再试」 | 服务端限流要等的时间超过自动重试上限（30 秒），CLI 直接失败而不是干等。**等一会儿再跑**，别立刻重试，否则又撞限流 |
| 任何错误 + `--json` | 失败时 stdout 仍是 `{"error":{"code","message"}}`，可直接解析；人看的提示在 stderr |
| 要写脚本解析输出 | **`task --json` 是裸数组**，别的命令都是对象。各命令的完整字段见仓库 `docs/commands.md` 的「`--json` 各命令输出什么」；`skippedExisting` 只算本次提交，`results[i].partial` 表示生成了但没全下下来（重跑会再扣额度） |
| `task` / `download` 报「未找到」但刚登录过 | 先确认不是登录失效：token 过期现在会明确报 `UNAUTHORIZED`，不会伪装成「任务已过期」 |

### 5.0 不知道某个 `error.code` 是什么意思

**别猜，查表**：`pwish help --json` 里的 `errorCodes` 是完整的码表，
每个码都带 `text`（含义）和 `fix`（该做什么——重试还是改参数）。

```bash
pwish help --json | jq -r '.errorCodes.NO_SELLING.fix'
# 补 --selling "产品名 + 卖点"
```

这张表和源码强同步（新增抛错点没登记会直接测试失败），所以**表里没有的码就是不存在**，
不要凭经验编一个处理方式。

### 5.1 失败后的处理顺序（照这个顺序，别跳步）

1. **先判断额度是否已经扣掉**：生成类任务只要建单成功，额度就消耗了。
   看输出里的额度行（`（本次 消耗 N）`）。**已扣过就不要重复提交**，先想办法把结果拿回来。
   注意 `--json` 模式下**不打印额度行**，要确认消耗得另跑一次 `pwish quota`（或读 `quota --json`）。
2. **再判断任务是否其实成功了**：超时/中断 ≠ 失败。先 `pwish task <task_id>` 或
   `pwish queue`，若 `state=1` 就用 `pwish download <task_id> -o dir` 重下。
3. **下载失败单独处理**：退出码 7 且带 `downloadsFailed` 时，URL 仍在输出里。
   OSS 链接约 2 小时有效，尽快让用户点开或 `pwish download` 重取，**不要重新生成**。
4. **参数/内容类错误必须改东西**：`INVALID_PARAM`、`INVALID_WORDS`、`SENSITIVE_IMAGE`
   原样重试一定同样失败。改提示词、换参考图、改比例，再跑。
5. **额度类错误不要硬冲**：`CREDIT_NOT_ENOUGH`、`DAILY_LIMIT_EXCEEDED`、预检拦截——
   加 `--force` 只是把失败推迟到服务端。把 `pwish quota` 的结果给用户看，让他决定。
6. **只有网络类错误值得立刻重试**：连接失败/超时重试一次即可；再失败就当作环境问题，
   告诉用户检查网络/代理，而不是无限重试。

### 5.2 三种"看起来失败其实没失败"的情况

| 现象 | 真实情况 |
|---|---|
| 额度行写着 `（站点计数暂未更新…）` | 额度接口有延迟，或该工具本就不扣次数；**任务已成功**，别当成失败 |
| 命令超时退出，但没看到错误 | 任务可能还在服务端跑，用 `pwish task` 查，别重新提交 |
| 想知道这张图有没有水印 | **不要靠文件名判断**：本地文件名由 CLI 生成（时间戳 + task 前缀），不含水印标记。带不带水印取决于账号权益，以站点页面显示为准 |

### 5.3 预留功能不要硬试

`pwish video` / `pwish shadow` / `pwish collage` / `pwish batch suite` 是**预留入口**：
命令会打印卡点（为什么没做）、需要什么条件、现在的替代方案，然后以退出码 4 结束。

- 不要换参数反复试，也不要自己拼 URL 直接打接口
- 用户要这些能力时，把「替代方案」给出来（例如 `batch suite` → 用 `pwish suite` 循环）
- 用户若有会员/算粒账号并愿意协助，欢迎实测后反馈或提 PR

## 6. 提示词方法论（决定成图质量）

一句话万能结构：**主体 + 材质细节 + 背景/场景 + 光线 + 构图 + 输出规格**。

- 白底图：`纯白色背景（RGB 255,255,255），商品居中，占画面 80-90%，仅展示完整产品，无道具无场景，柔和影棚光，高细节真实质感`
- 场景图：`<场景>，<材质>质感，<光线>，主体位于画面<位置>，<留白区> 留给文案`
- 细节图：`微距特写，聚焦<部位>，浅景深，背景虚化`
- 英文提示词对海外站点（amazon/walmart/temu）更稳，中文站点用中文。
- 一次只改一个变量（比例、光线、背景）做迭代，别整段重写——这样才能定位差异。

## 7. 交付与合规

- 生成文件在 `-o` 目录（默认 `out/`）。命名规则按命令不同：
  `gen`/`batch gen` 是 `<时间戳>-<task 前 8 位>.png`；工具类是 `<原文件名>-<工具名>-<时间戳>.png`；
  套图/详情图是 `<时间戳>-suite-<场景>.png` / `<时间戳>-detail-<场景>.png`；`download` 是 `<时间戳>-<序号>.png`。
- 免费额度出的图**通常带水印**（站点为了防白嫖会加）。**本地文件名看不出这一点**——
  文件名是 CLI 自己拼的（时间戳 + task 前缀），没有水印标记，别用「文件名没 -wm_」当作无水印的证据。
  用户要商用无水印 → 按站点规则升级会员，不要承诺 CLI 能去水印。
- OSS 图片 URL 有签名有效期（约 2 小时），需要长期保存就下载到本地。
- 最终回答里给用户：本地文件路径 + 用到的提示词 + 模型/比例/张数 + 消耗的额度。

## 8. 常用配方

```bash
# 白底主图（淘宝/京东）
pwish gen "纯白色背景，商品居中占画面85%，柔和影棚光，高细节，电商主图" -i ./p.jpg -m gpt-image-2 -r 1:1 -s 2K

# 场景图（亚马逊）
pwish gen "现代木质餐桌场景，自然侧光，浅灰背景留白，商品居中偏右，商业摄影质感" -i ./p.jpg -m gemini-3 -r 1:1 -s 2K

# 九宫格备选：同提示词一次出 3 张
pwish gen "白底商品图，柔和阴影" -i ./p.jpg -n 3 -o out/v1

# 全套电商套图
pwish suite -i ./p1.jpg -i ./p2.jpg --selling "不锈钢保温杯 500ml，24小时保温，防漏盖，适合通勤" --site amazon --scenes main,core,selling,material,person
```
