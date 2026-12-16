# 命令

```bash
pwish whoami                          # 当前账号：会员身份 + 算粒
pwish quota                           # 额度总览：生图模型 / 设计任务 / 图片工具
pwish quota --json                    # 机器可读，含会员到期与算粒字段
# 结构：{ userId, membership{isVip,licenseType,expiredAt}, credits{free,allFree,...},
#        models{<模型>: 剩余次数}, designer{suite,detail,edit,text2img}, tools{<工具>: 剩余次数},
#        toolFlags{<工具>: {free, noBlock}} }
# 注意 tools.<工具> 只是计数：free=true 的工具（convert / dewatermark）计数为 0
# 也能正常用，脚本别按 tools.convert === 0 判定不可用——要看 toolFlags.convert.free
pwish models                          # 模型 / 比例 / 清晰度表
pwish help --json                     # 机器可读的命令目录（含退出码表与环境变量）
pwish --version --json                # {name, version}

pwish gen "提示词" -i 参考图 [-m 模型] [-r 比例] [-s 2K] [--mode economy|stable] [-n 张数] [-o 目录]
pwish suite -i 商品图 [--selling "卖点"] [--site amazon] [--scenes main,core,selling,material,person]
pwish detail -i 商品图 --selling "卖点" [--scenes poster,highlights,feature,detail]

pwish cutout ./photo.jpg              # 抠图 → 透明底 PNG
pwish upscale ./photo.jpg [--type photo|general|text] [--scale 2]
pwish restore ./photo.jpg             # 高清修复（模糊 / 低清 / 老照片）
pwish whitebg -i ./p.jpg -i ./ref.jpg # 商品还原/白底（服务端要求正好 2 张图）
pwish mannequin ./shirt.jpg           # 幽灵模特：服装 3D 图 / 隐形人台
pwish flatlay ./shirt.jpg             # 平铺图：俯拍铺平
pwish wrinkle ./shirt.jpg             # 去衣服褶皱
pwish expand ./photo.jpg --to 16:9    # 图像扩展：自动算四边外扩量
pwish translate ./poster.jpg --to ENG # 图片翻译：保留版式替换文字
pwish batch cutout ./photos -o out/cut   # 批量抠图（目录里所有图片；TTY 下显示 N/M 进度与预计剩余时间）
pwish batch gen ./photos --prompt "白底商品图"   # 批量生图
pwish batch cutout ./photos --skip-existing      # 中断后重跑：跳过已成功的图，不重复扣额度

# 先看会花多少，确认后再跑（不上传、不建任务）
pwish suite -i ./p.jpg --selling "保温杯" --dry-run
pwish batch cutout ./photos --dry-run
pwish bg ./product.jpg --prompt "白色大理石台面"
pwish dewatermark ./photo.jpg
pwish erase ./photo.jpg --mask ./mask.png [--strength 3]
pwish colorize ./bw-photo.jpg
pwish convert ./photo.png --format webp   # 可选 jpg/png/webp/bmp/gif

pwish history [--limit 20] [--all]   # --json: {items, truncated, total, returned, error?}
pwish show <conversation_id>
pwish task <id> [...]                    # 对话任务 / 套图 / 详情图 / 会话 id 都能查
pwish download <id> [-o 目录]           # 同上，三种 id 都可重新下载（show 给的 message_id 也认）
pwish queue
```

### `--json` 各命令输出什么

加 `--json` 时 **stdout 只有一份 JSON**（进度和提示走 stderr），可以直接 `JSON.parse`。
失败也是 JSON：`{"error":{"code","message","taskIds"?,"hint"?}}`，退出码照常。
`hint` 是 CLI 自己给出的修复建议（不是每个错误都有）。

| 命令 | 输出形状 |
|---|---|
| `gen` | 对象：`conversationId` `model` `taskIds` `prompt` `images` `files` `failed` `downloadsFailed` `quota`<br>`images[i]` = `{taskId, url, file}`；`failed[i]` = `{taskId, error}` |
| `gen -n N` / `batch gen` | 对象：`tool` `conversationId` `model` `total` `ok` `partial` `failed` `skipped` `skippedExisting` `downloadsFailed` `results` `quota`，记账没落成时多一个 `ledgerWriteFailed: true` |
| 图片工具（`cutout` 等） | 对象：`tool` `taskId` `images` `files` `downloadsFailed` `quota` |
| `suite` / `detail` | 对象：`ok` `partial` `taskId` `conversationId` `model` `scenes` `files` `downloadsFailed` `quota` |
| `batch <工具>` | 对象：`tool` `total` `ok` `partial` `failed` `skipped` `skippedExisting` `downloadsFailed` `results` `quota`，记账没落成时多 `ledgerWriteFailed` |
| `history` | 对象：`items` `truncated` `total` `returned`，翻页失败再加 `error:{page,code,message}` |
| `show` | 对象：`conversationId` `title` `items` |
| `task` | **数组**（不是对象）：每项 `taskId` `kind` `found` `state` `progress` `model` `error` `images` `conversationId` |
| `download` | 对象：`files` `downloadsFailed`；只给 URL 不下载时是 `files: []` 加 `urls` |
| `queue` | 对象：站点原始载荷透传（`running_list` / `queued_list` / `running_count` / `queued_count` / `task_queue_status`），字段随站点变化，**不保证稳定** |
| `quota` | 对象：`userId` `membership` `credits` `models` `designer` `tools` `toolFlags`。`tools` 是「工具 → 剩余次数」的扁平表；**「免费工具」的标记在 `toolFlags.<工具>.free`**（顶层没有 `free`） |
| `models` | 对象：模型 key → `{id, family, label, credits}` |
| `whoami` | 对象：`userId` `vip` `membership` `credits` `apiBase` `configPath` `cached` |
| `login` | 对象：`ok` `tokenSavedTo` `userId` `vip` |
| `logout` | 对象：`ok` `loggedOut` `hadToken` |
| `skill` | 对象：`name` `version` `builtin` `installTarget` `installed` `actions`（`--print` 给 `{path, content}`，`--showpath` 给 `{path}`） |
| `help` | 对象：`name` `version` `description` `commands` `aliases` `globalFlags` `exitCodes` `errorCodes` `env` |
| 预留入口（`video` 等） | 对象：`planned` `feature` `label` `usage` `blocker` `need` `alternative` `endpoint` |

三个容易读错的地方：

- **`task --json` 是裸数组**，别的命令都是对象。脚本里别写 `JSON.parse(out).results`。
- **`quota`**（跑完任务后附带的差额）：`{kind, key, before, remain, spent}`。站点计数常常不随调用
  递减，`spent: 0` **不代表没扣**——余额以 `pwish quota` 为准。
- **「本轮全部跳过」也是同一套字段**：`--skip-existing` 把输入全过滤掉时，返回
  `ok/partial/failed/skipped` 全为 0、`downloadsFailed: []` 加一句 `message`，**只是不带 `quota`**
  （没建任务，没有差额可算）
- **`skipped` 与 `skippedExisting` 是两回事**：`skippedExisting` 是 `--skip-existing` 按清单跳过的数量；
  `skipped` 是本轮没跑完的（中断/超时留下的）。`total` 只算本次要处理的。
- **`results[i]`**（批量逐项）：`file` `ok` `partial` `taskId` `files` `images` `downloadsFailed`。
  `ok: true` 且 `partial: true` 表示生成成功但没全下下来，**重跑会重新扣额度**，先用 `images` 里的
  URL 手动补下。`skippedExisting` 是 `--skip-existing` 跳过的条数，`total` 只算本次提交的。

上表按源码逐个核对（`src/cli.js` / `src/help.js` 里 `json(...)` 的实际入参）。改输出时这张表要一起改。
想自己抽查离线可跑的那些：

```bash
pwish models --json | head -c 300
pwish help --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(Object.keys(JSON.parse(s))))'
```

### 保留期：任务详情 1 小时，会话更久

站点对**任务详情只保留 1 小时**（工具、生图的 `task <id>` 都一样），超过后报
「未找到 / 任务已过期」。但**会话记录保留更久**，所以过期后的正确姿势是：

```bash
pwish history                          # 找会话（会话 id 长期有效）
pwish show <conversation_id>           # 会话里的每条 message 与图片 URL
pwish download <conversation_id> -o dir  # 按会话整体重下
```

另外 OSS 图片 URL 本身有签名有效期（约 2 小时），拿到 URL 后尽快下载到本地。

全局开关：`--json`（机器可读）、`-o/--out`（输出目录，默认 `out/`；开头写 `~` 或 `~/` 会展开成家目录，
`~user` 这种**不展开**——别指望它解析别人的主目录）、`--version`（版本号）、
`--quiet`（只输出结果行）、`--dry-run`（预估消耗，不上传不建任务）、`--force`（跳过额度预检）。

**工具的选项是专属的**：`--mask`/`--strength` 只给 `erase`，`--scale`/`--type` 只给 `upscale`，
`--from`/`--to` 只给 `translate`/`expand`，`--prompt` 只给 `bg`，`--format` 只给 `convert`，
`--ratio` 只给 `mannequin`/`flatlay`。传错工具会直接报 `UNSUPPORTED_FLAG`（退出码 2）而不是
静默忽略——以前 `pwish cutout a.png --mask m.png` 会悄悄不贴蒙版，额度照扣。

命令别名：`me`=whoami、`credits`=quota、`draw`/`create`=gen、`taotu`=suite、`xiangqing`=detail、
`ls`=history、`dl`=download。

`--mode` 支持 `economy`（默认）与 `stable`。**`gen` 里只有 `gpt-image-2` 与 nano-banana 系列会把
`pattern` 下发给服务端**（gpt-image-1.5 / seedream / flux 传了无效）；**套图 / 详情图无条件下发**，
不受此限制。`stable` 的出图效果与计费差异尚未实测。
