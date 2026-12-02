# Changelog

本项目所有重要变更均记录于此。格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.30.0] - 2026-12-02

评审清单里剩下的体验/健壮性项全部收口。

### Added

- **按命令帮助**：`pwish help gen` / `pwish gen --help` 给出该命令的用法、选项、示例，
  不再一律输出整份 68 行总帮助。`help --json` 的每条命令也带 `usage` / `flags`
- **未知命令/工具给近似建议**：`pwish cutuot` → 「是不是想用 cutout？」
- **`quota --json` 带 `toolFlags`**：`{free, noBlock}`。以前只有计数，脚本按
  `tools.convert === 0` 判「不可用」——而那三个工具实测不扣次数，0 也能用
- **CI 打包冒烟**：`npm pack` → 解包 → `--version` / `skill --showpath` / `help --json` /
  `skill --install`。以前 `files` 漏项（比如漏掉 `skill/`）会静默发出坏包

### Fixed — 额度损失 / 误导

- **轮询中途放弃会丢掉已完成的结果**：`err.done` 从来没人读，注释是空承诺。现在中断时
  已完成的条目照常取回，并在退出码上体现部分成功
- **建单后没有 id 线索**：工具/套图/详情图建单即扣额度，但只有 gen 打印 id。现在建单那刻
  打一次完整 task id
- **Ctrl-C 后什么都没有**：现在按 Ctrl-C 会列出已创建的任务 id，提示用 `pwish task <id>` 取回
- **`state=1` 且无结果时早退报「未返回图片」**：改为按「有结果才算完成」，进度 100 的无结果态
  仍交上层报 NO_RESULT，不会拖到超时
- **网关 5xx / 429 被当成「任务不存在」**：`task`/`download` 探测时原样抛出
- **失败码不全**：`state<0` 一律判失败，并补全 9 个已知失败码；数字型 `code` 归一化成稳定错误码
- **`--json` + 参数错误 stdout 为空**：解析失败时按 argv 兜底识别 json 模式

### Fixed — 体验

- **生成期进度**：同一个百分比只在变化时打一次（以前每 3s 刷一行同样的 40%），
  超过 15s 无变化给心跳并带「已等待 Ns」
- **`--dry-run` 补齐本地校验**：超 20MB 文件、`-o` 不可写都在这一步报，不再等真跑才失败
- **`history` 默认一页会提示「还有 N 个未显示」**
- **`pwish queue`**：原始状态词（`running`）不再和「运行中: 0」并列；改成「队列状态: 空闲」
- **`models` 表加表头**，不再让一列裸数字被读成价格
- **`translate --to auto` 本地拒绝**（列表中也不再出现 auto）
- **`login --no-open`** 不再说成「无法自动打开浏览器」；`--port` 参数错误不再包成「服务启动失败」
- **`task ""`** 报「缺少任务 id」而不是「格式不像」
- **文件不存在**统一句式并附下一步（检查路径 / 用 ls 确认）
- **下载重试只对可重试错误**：地址不合法 / 403 / 404 不再白等 3×120s
- **429 按 `Retry-After` 等待**，不再固定 400ms 在限流窗口里补枪
- **响应体 2MB 上限**：网关回超大 HTML 错误页不会整包进内存

### Fixed — 跨平台 / 脚本

- **升级子进程按退出码判定**：以前只看 `spawn` 事件，npm 因权限不足退出非 0 也报「已后台升级」，
  还把这个版本记进 `attemptedFor` 永不重试
- **`compareVersion` 缺位补 0**：`1.2` vs `1.2.0` 以前算出 NaN，被当成「有新版本」
- **`check.js` 权限检查覆盖 `skill/`**：SKILL.md 变 0600 后 `sudo npm i -g` 装给别人会 EACCES
- **`pwish skill --install --dir` 大小写不敏感**（Windows/APFS）
- **`readStdin` 挂 error 处理**：stdin 出错时不再永不 settle
- **`ino` 恒为 0 的文件系统**（部分 FAT/网络盘）：目录里的图不再被当成同一张，只处理第一张
- 删掉死代码：`api.abs()`、永不可达的 `--base` 分支、`verifyToken` 的死分支、未用的 import

### Docs

- README 运行记录表：`batch gen` 日期 11-27 → 11-26（与 `history` 实际会话一致）
- README：`import.meta.dirname` 只在测试/脚本里用；包体积；文件命名规则按命令区分
- SKILL：`--dry-run` 校验项补上超 20MB 与输出目录；`gemini-3` 不是「国模」
- 自动升级「不拖慢正常执行」→「不拖慢命令本身，但每 24 小时首次运行多等 0.3–3 秒」

### Tests

- 326 → **333**

## [0.29.1] - 2026-12-01

### Fixed

- **`pack:size` 在 npm 10 下解析失败**（CI 三档全红）：`npm pack --json` 的输出形态随版本变——
  npm 10 给数组 `[…]`、npm 12 给对象 `{"pkg": …,}`。从「第一个 `{`」开始切在数组形态下会切出
  残缺 JSON，于是本地（npm 12）全绿、CI（Node 20/22/24 自带 npm 10）全红。现在 `[` 与 `{`
  取最早出现的那个，并补了覆盖两种形态的用例

### Tests

- 322 → **326**

## [0.29.0] - 2026-12-01

多 agent 全维度评审（8 个维度 + 3 个 codex worker）后的修复。每条都附了回归测试。

### Fixed — 会造成额度损失 / 误导的

- **失效 token 被报成「账号正常、还有额度」**：额度接口 `vips/all-free-counts` 对无效 token
  也回 200，而 `whoami` / `quota` / `--dry-run` 只看这个接口。于是格式合法但已失效的 token
  显示「免费账号 · 抠图 10 次」，真干活时每条命令都 401——而 SKILL 恰恰把 `whoami` 写成
  agent 的登录态健康检查。现在这三个入口先 `verifyToken`，无效直接退出 3
- **非交互环境 `pwish login` 干等 10 分钟**：CI/agent 里 stdin+stdout 都不是 TTY 时，
  起登录页没人能扫码，只能等到超时。现在立即退出 2 并给出 `--token` / stdin 两种做法
- **超时/全部失败时丢掉 task id**：建单即扣额度，但失败消息里没有 id，`--quiet` 下连
  进度行里的 8 位前缀都没有，用户只能重跑（二次扣费）。现在失败消息带完整 id 列表，
  `--json` 的 `error.taskIds` 也带
- **网关 5xx / 限流 429 被当成「任务不存在」**：`pwish task` / `download` 探测时把 429/5xx
  吞成 null，报「任务可能已过期」，引导用户重跑。现在这类错误原样抛出
- **轮询只认 4 个失败码**：`api.js` 的错误码表有 9 个失败态（敏感图、违禁词、额度用尽、
  免费预览用完…），轮询层只映射了 4 个，其余既不判失败也不判完成 → 空转到 300–900s，
  最后把「提示词违规」说成「任务可能仍在排队」。现在任意 `state<0` 与全部已知失败码都判失败
- **`state=1` 立刻判完成**：服务端存在「state 先翻 1、结果稍后落库」的时序，早退会让上层
  报「未返回图片」，额度已扣却拿不到图。现在必须有结果才算完成（进度 100 的无结果态交由
  上层报 NO_RESULT，不会拖到超时）
- **数字型失败码不归一化**：`{state:15546, code:15546}` 会被记成 `"15546"`，而批量熔断只认
  `CREDIT_NOT_ENOUGH` → 额度用尽后继续上传、继续建任务。现在统一映射成稳定错误码
- **上传授权失败会把 STS 凭据打进错误信息**：`access_key_secret` / `security_token` 会出现在
  stderr、CI 日志、`--json` 输出里。现在只给字段名，不打响应体
- **换背景下载抠图结果没做逐跳校验**：默认 `redirect: follow` 会跟着 OSS 的
  `x-oss-redirect-location` 跳到任意主机（含 127.0.0.1 / 元数据服务），白名单只覆盖首跳。
  现在和 `downloadImage` 一样 `redirect: manual` + 每跳重新校验
- **`--json` + 参数错误时 stdout 是空的**：`parseArgs` 在 `setJsonMode()` 之前就抛，
  文档却承诺「出错也输出 JSON」。现在解析失败时按 argv 兜底识别（`--` 之后与
  `--json=false` 不算）
- **`--no-download` 在 `download` 上被完全忽略**：照样落盘。现在只打印 URL
- **`gen --json` 的多图任务 `images[].file` 全指向第一张**：`find()` 取首个匹配，
  两张图指向同一个文件。现在按顺序一一对应
- **`summarizeQuota(null)` 抛 TypeError**：`{status:200, data:null}` 会让 `whoami` / `quota`
  直接崩。现在对 null 与其他非对象都安全
- **`history --all` 遇到「有 total 却回空页」时静默丢数据**：报「暂无历史会话」且
  `truncated:false`。现在标记截断、退出 7，并说明「站点有 N 个会话但本页没取到」

### Fixed — 跨平台

- **Windows 上 `pwish login` 必定失败**：`cmd /c start "" <url>` 里的 `&` 被 cmd 当成命令
  分隔符，浏览器实际打开的是缺 `state` 的半截 URL → 400，而 `start` 退出码是 0，
  CLI 还以为打开了。现在显式给 URL 加引号
- **Windows 上自动升级永不触发**：`isGlobalInstall` 拿 `file://` URL 直接和路径前缀比
  （永远不匹配），AppData 正则又要求 `Roaming` 与 `npm` 之间没有分隔符。现在先转成
  真实路径再比，并补 pnpm / AppData 用例
- **`engines` 守卫只看 minor**：`>=8.11` 放行、合法的 `>=22.0` 反而被拒。现在按 major/minor 比
- **`pack:size` 解析 npm 英文文案**：用户 npmrc 里设了 `loglevel=warn` 就解析失败、门禁失效。
  现在用 `npm pack --dry-run --json` 拿结构化尺寸

### Fixed — 测试自身的假绿

- **`--quiet` 的唯一用例恒真**：断言在 stdout 上找一个只存在于 stderr 的字符串。
  现在抓 stderr 断言；变异测试确认删掉 quiet 早退会变红
- **「魔数提醒」用例恒真**：`assert.ok(messages.length === 0 || true)`，且 messages 永远是空数组。
  现在断言提醒真的出现
- **额度预检没有集成测试**：把预检改成永不拦截，47 个 E2E 仍然全绿（后果是「免费次数为 0
  仍建单 → 服务端拒绝但额度已扣」）。现在断言被拦下后**一个建任务请求都不发**

### Docs

- CHANGELOG 0.4.0 的「`detail` 已实测（一次任务产出 3 张）」是**不实**陈述，已就地加作废标注
- SKILL §3 把 `suite` 从「最常用」降级为「结构已实现、尚无成功样本」，删掉「比逐张 gen 便宜
  且一致」这种无依据的比较
- README 包体积 125 kB → 139 kB（实际值）；`convert` 那行不可照抄的 `--format jpg|png|…`
  改为可执行写法；`-n` 上限 10 写进 SKILL；`help` 补上 `--timeout` / `--no-download`

### Tests

- 310 → **322**

## [0.28.0] - 2026-12-01

### Added

- **`--json` 载荷带 `quota` 字段**：`{before, remain, spent, stale}`。以前脚本要跟踪消耗
  只能跑完再调一次 `quota --json` 或解析 stderr 的中文额度行
  - `stale: true` 表示站点计数没更新（抠图/格式转换实测常驻不变），此时 `spent=0`
    不代表没扣费——标记出来是为了防止脚本断言「这次免费」
  - 覆盖 `cutout` / `batch <工具>` / `gen` / `batch gen` / `suite` / `detail`
- **`batch` 总体进度**：TTY 下单行就地刷新 `抠图 3/10 · 成功 2 · 失败 1 · 预计还需 45s`，
  收尾打印总耗时。非 TTY / `--quiet` 下不输出（管道里写 `\r` 只会变成垃圾字符）

### Tests

- 307 → **310**（quota 字段契约、stale 语义、6 个入口都带 quota、e2e 断言真实载荷）

## [0.27.2] - 2026-12-01

### Fixed

- **格式转换/去水印/扩图每次白等 1.8 秒**：额度接口有传播延迟，跑完前后读数一样时会 sleep 再查；
  但这三个工具实测**本来就不扣次数**，计数永远不变，那 1.8s 是纯浪费
  （本地实测 `convert` 单次 3.6–4.2s，其中 1.8s 全在等）。现在已知免费工具直接下结论

### Tests

- 306 → **307**（新增：convert 前后额度一致时不超 1.5s；变异测试确认改回等待会变红）

## [0.27.1] - 2026-12-01

### Fixed

- **截断 id 会白等 2.3 秒并误报「已过期」**：只复制了前 8 位时，CLI 会挨个试探十几个接口。
  现在先做格式校验（36 位 UUID 或纯数字），畸形 id 立即退出 2 并提示「可能复制少了字符」
- **`task <id>` 探测接口慢且浪费请求**：实测过期 id 要 17 次 HTTP / 1.6–2s。
  现在并行探测（真实任务 209ms、过期 id 835ms），套图与会话入口也并行；
  探测请求不再重试、超时从 30s 收到 15s。删掉重复的 `getSuiteTask`

### Tests

- 304 → **306**（新增 id 形态校验、并发探测不退化成串行）

## [0.27.0] - 2026-12-01

### Fixed（真实用户旅程发现的 bug）

按「登录 → 生图 → 查任务 → 查历史 → 重新下载」完整走了一遍（真实抠图，消耗 1 次免费额度）：

- **`pwish task <id>` 查不到刚跑完的工具任务**：报「未找到 / 任务已过期」，但实际任务还活着，
  `state=1` 且图片 URL 有效。根因是工具任务不在对话消息表里，`/image-messages` 只回 `state=15021`
  占位；正确入口是各工具自己的轮询接口（`/segmentation/<id>` 等）。
  现在 `resolveTask` 会按 `TOOL_TASK_ENDPOINTS` 反查，多个工具共用接口只查一次；
  401/403/网络错误仍原样抛出，不会伪装成「找不到」
- **`pwish download <任务id>` 拿不到工具任务的图片**：工具的轮询接口返回 `image` / `images` 字段，
  没有 `answer` 数组，`taskImageUrls` 原来只认 `answer`。现在两种形态都支持

### Tests

- 301 → **304**（新增 3 例：对话接口查不到时反查工具接口、`image`/`images` 形态取 URL、
  共用接口不重复查询）

## [0.26.2] - 2026-12-01

### Docs（把 README / SKILL 当用户手册逐条实走）

把文档里的命令一条条照抄执行（全部 `--dry-run` / 错误路径，**零额度**），修掉三处「照着做会失败」：

- SKILL 的决策表写 `bg --prompt "..."`，**漏了必填的图片参数** → 照抄直接退出 2。
  改为 `bg 商品图 --prompt "..."`。新增门禁：决策表里的命令首词必须是已注册命令
- SKILL 的 `--ratio` 漏了站点特有的 `970:600`（`4K` 当年也是这么漏的）→ 补齐，并加门禁
  比对 `RATIOS`、README、SKILL 三处
- SKILL 的套图站点（15 个）与详情图场景（7 个）没有机器校验 → 加两条门禁，
  从 `SUITE_SITES` / `DETAIL_SCENES` 直接比对
- 另加一条「文档里出现的每个 `--flag` 解析器都认」：以前 `--alpha` 就是这么混进去的

### Tests

- 296 → **301**（新增 5 条文档漂移门禁）

## [0.26.1] - 2026-12-01

### Fixed（真实体验缺口，本地假服务实测发现）

- **单图工具等待期间全程黑屏**：`cutout` / `upscale` / `restore` / `bg` / `dewatermark` / `erase` /
  `translate` / `expand` / `colorize` / `wrinkle` / `mannequin` / `flatlay` / `convert` 轮询时不打印任何东西，
  几十秒到几分钟只能干等，人和 agent 都判断不了是不是卡住了。现在和 `gen`/`suite` 一样输出百分比：
  ```
  抠图去背景：src.png
    30%
    60%
    100%
  ```
  `--quiet` 与 `--json` 下不输出
  - 顺带修掉一个静默漏洞：`onProgress` 在**每个工具函数的入口**就被解构掉了，
    只改 `run()` 不会生效——不报错、只是没反应。已逐个补上并加门禁
- **小文件显示成「0 KB」**：1x1 图标、缩略图落盘后显示 `(0 KB)`，看着像下载失败。
  改为 `<1KB 显示字节数`（`70 B`），`<1MB` 显示 KB，再往上显示 MB

### Docs

- 修正一处名不副实的测试名：`完整授权码 + PKCE 流程` → `完整授权码流程`（PKCE 早已移除，
  名字留着会让人以为这条链路有 PKCE 保护）

### Tests

- 291 → **296**（新增：进度透传门禁、`--quiet` 不输出进度、中间进度确实打印、文件大小格式 5 种边界）

## [0.26.0] - 2026-12-01

### Added

- **`pwish help --json`**：机器可读的命令目录。以前脚本要发现能力只能正则解析人类可读的 help，
  那等于把展示层当接口。现在给出 `{version, commands[], aliases, globalFlags, exitCodes, env}`
  - 来源是真实注册表：图片工具从 `TOOLS` 推导，命令从 `COMMAND_CATALOG` 读，
    并用测试比对 `main()` 的 switch——**加命令忘了登记会直接红**
  - 预留功能标 `implemented: false`，脚本不会把 `video`/`shadow`/`collage` 当成能用
- **`pwish --version --json`** → `{name, version}`

### Tests

- 285 → **291**（新增 6 例：命令覆盖、别名指向、工具扩展名、版本一致、退出码表与 README 对齐、
  预留功能标注）

## [0.25.2] - 2026-12-01

### Docs

- SKILL.md 新增 **§0.0「哪些能力真跑过」**：agent 面对用户时最危险的不是不会用命令，
  而是**把一个没有成功样本的能力说成能用**（`suite` / `detail` / `video` / `shadow` /
  `collage` 一律不该承诺）。表格按「真跑通 / 未再复测 / 无成功样本 / 仅本地验证」四档标注，
  并写明原则：**实际运行失败时以这次运行结果为准，别拿文档去质疑用户**

### Tests

- 285（新增 1 例：SKILL 必须点名无成功样本的能力，且写明「以运行结果为准」）

## [0.25.1] - 2026-12-01

### Docs

- README 的「已经真实验证过的部分」原来是一句没有时间戳的罗列：读者无法判断这些结论
  **现在**还成不成立。改成**逐项带实测日期**的表格，并区分三种状态：
  真跑过（带日期）/ 只有本地假服务验证 / 无成功样本
- 核对时发现一处过度声称：`batch <工具>` 原来与 `batch gen` 并列在「已实测」里，
  但翻遍 CHANGELOG 只有本地用例，**没有线上批量跑过的记录**。已如实降级标注

### Tests

- 284（新增 1 例：实测清单每一行必须带日期或显式局限标注，且不允许未来日期）

## [0.25.0] - 2026-12-01

上一轮明确留着的三件事，这次全部收口。

### Fixed

- **`history --all` 翻页中途失败会丢掉已取数据**：某页 5xx 时前面几十条整批消失、退出码 1。
  现在保留已取条目、退出码按部分成功（7）、`--json` 带 `error.page`；
  401/403 仍然原样抛出（登录失效不能被伪装成「翻页失败」）
- **`pwish login` 超时给的是退出码 2**（文档写的是 1「等待超时」）。现在超时单独打
  `OAUTH_TIMEOUT` → 1；起不了本机服务仍是 2。顺带修掉「等待上限 0 分钟」的文案
- **`openBrowser` 不受超时约束**：headless 机器上 `xdg-open` 会退化成终端浏览器并挂住，
  `--timeout 1` 实测要 9 秒才退出。现在 3 秒封顶，打不开就打印链接继续等扫码
- **Windows 自动升级用 `shell: true` + 参数数组**：Node 24 上打 DEP0190 弃用警告，
  参数还会被拼进命令串。改为显式 `cmd.exe /d /s /c npm.cmd install -g …`，参数各自独立

### Tests

- 276 → **283**（新增历史分页 4 例、登录超时 1 例、安装命令构造 1 例、README `--size` 漂移 1 例、SKILL 扩展名核对 1 例）

## [0.24.5] - 2026-11-30

### Docs

- 补上 0.24.3 变更里**已经承诺但漏写**的一条：`--json` 模式下不打印额度行。
  之前 CHANGELOG 说「文档已写清」，实际 README/SKILL 都没写——这类「变更日志先行」
  是最难查的一类不实陈述，因为它只会在别人照着做失败时才暴露。
  README 与 SKILL 现在都写明：要确认消耗，另跑 `pwish quota`（或 `quota --json`）

## [0.24.4] - 2026-11-30

### Fixed

- **Windows 上「传目录当图片」报错文案不对**：目录的 `size` 是 0，被报成「文件是空的（0 字节）」，
  与真实原因（不是文件）不符。现在先判 `isFile()`，所有平台统一说「不是文件」

## [0.24.3] - 2026-11-30

第二轮审查（含 Orca codex worker 与本地 subagent）的产出。主题：**花钱之前先把能本地拦的都拦住**，
以及把「文档承诺」和「代码实际」之间剩下的缝补上。

### Fixed（会在动手之后才发现的输入问题）

- **`-o` 指向不可写目录或普通文件时，要等图生成完才失败**：任务已建、额度已扣，用户只拿到
  一句 `EACCES`。现在在**建任务之前**就验目录可写，退出码 2。实测 `-o` 给只读目录/
  普通文件时不再产生任何任务
- **`expand` 四边比例不校验**：`--right abc` 被当成 0、`--left 1e999` 变 `Infinity`→JSON `null`，
  照样建付费任务，用户以为扩了右边其实只扩了左边。现在本地按 0–3 的有限数字校验，
  `--to` 与四边同时给直接报错（以前其中一组被静默忽略）
- **同一张图的硬链接 / 大小写变体重复扣额度**：去重键从「真实路径」换成 `dev:ino`。
  macOS APFS / Windows NTFS 上 `Foo.jpg` 与 `foo.JPG` 是同一文件，硬链接同理

### Fixed（错误契约与额度语义）

- **`--json=true` 时错误 JSON 丢失**：`bin/pwish.js` 原来裸扫 `process.argv`，对 `--json=true`
  漏判、对 `-- --json`（位置参数）误判。改读解析后的 flags。实测三种写法现在都对
- **`history --json` 的 `total` 是假的**（恒等于本次条数）：改为透传服务端总数，拿不到就是
  `null`；新增 `returned`。翻页判定也改用服务端 `total`——原来服务端把 `per_page` 压小时，
  第一页就误判「没有更多」
- **`waitForTasks` 的「连续空结果」保护永不触发**：`missCount` 在成功分支被清零，
  服务端恒返回空时任务会一路空转到超时
- **超时被归类成 `NETWORK_ERROR`**（`TIMEOUT` 是死代码）：现在单独打 `TIMEOUT`，
  脚本能区分「慢」和「断」；重试提示改走 `log()`，不再绕过 `--quiet`
- **`link()` 回退漏了 `ENOTSUP/EOPNOTSUPP`**：SMB/FUSE/exFAT 上「为不支持硬链接准备的退路」
  恰好不生效，整次下载失败
- `--json` 下额度行不再静默消失：现在由文档明确写清 `--json` 不带额度行，要看额度用 `quota`

### Fixed（会误导人的文档）

- README 声称内置 **LevelDB/Snappy 自实现**——源码里根本不存在（全仓检索除这两行外零命中）
- README 的 `--size` 仍漏 `4K`（同一问题上一版只修了 SKILL.md）；比例补 `970:600`
- 包体积 `79 kB` → 实测 **125 kB**；`Node ≥ 20` → **≥ 20.11**（测试用到 `import.meta.dirname`）
- 「项目内 `node_modules` 一律跳过升级」与实现相反：`isGlobalInstall` 只判断路径含
  `node_modules/pwish-cli/`，项目本地依赖也满足 → 会偷偷装一份全局包。
  现在与 npm 全局前缀比对，本地依赖一律不动；registry 返回的版本号也先过 semver 校验再拼命令行
- `--mode` 的作用域写清：套图/详情图**无条件下发** `pattern`，不受「只有两个模型族」限制
- 「次日重置」的承诺与 README/SKILL 自己的口径打架，CLI 文案改为「是否回补以站点为准」
- 去褶皱的 `--alpha` 开关**不存在**，SKILL 却教用户传；改为「CLI 固定 alpha=0」
- `quota` 的设计任务/图片工具条目数写错（4 / 14）

### Changed

- `writeFileAtomic`、`uniquePath` 已是死代码（职责被 `writeFileUnique` 取代），删除；
  其测试迁移到 `writeFileUnique`（验证「同名换名、原文件不变」）
- `pwish login` 的 `auth-server` 改为懒加载：它 import `node:http` 实测 400ms+，
  而只有登录需要它。启动中位数 881ms → 706ms

### Tests

- 274 → **276**

## [0.24.2] - 2026-11-30

skill 文档复核：把「写错了也不会报错」的说明书纳入门禁。

### Fixed

- **SKILL.md 的 `--size` 漏了 `4K`**：agent 照文档用会以为最高只有 `2K+`，白白少一个档位
- **工具输出扩展名写错**：`dewatermark` / `colorize` 实际输出 PNG，文档写 JPG。
  另外补上「落盘扩展名以真实字节为准」，避免把「URL 是 .png 内容是 JPEG」当成 bug
- **「文件名含 `-wm_` 表示带水印」是错的**：本地文件名由 CLI 自己拼（时间戳 + task 前缀），
  根本不含水印标记。原文教 agent 用文件名判断水印，会导致「用了免费额度却告诉用户无水印」。
  改为「以站点显示为准，别拿文件名判断」
- **历史会话写「30 天内」无依据**：改为只写实际行为（每页 20 条）
- `--mode` 的适用范围写得更准：只有 `gpt-image-2` 与 nano-banana 系列会真正下发 `pattern`

### Added

- **skill 文档漂移测试**（6 个）：把 SKILL.md 里可机械核对的事实与源码对一遍——
  `--size` 取值 vs `GEN_SIZES`、工具扩展名 vs `TOOLS`、套图场景 vs `SUITE_SCENES`、
  翻译语言码 vs `TRANSLATE_LANGS`、提到的命令是否都注册、以及**不该出现的承诺**
  （`--paste`、PKCE、自动识别水印、用文件名判断水印）。已用「故意删掉 4K」验证会红

### Tests

- 265 → **271**

## [0.24.1] - 2026-11-30

上一条发版记录里描述的三个修复（并发抢名、`task` 误报不存在、入口用例测错对象）
实际就是本版：0.24.0 的提交里漏了版本号与本节。

### Fixed

- 并发下结果互相覆盖：`uniquePath` 与写入之间的 TOCTOU，改用 `O_EXCL` 抢名
- `pwish task <id>` 把登录失效报成「任务不存在」
- 三个入口用例实际在测「网络失败」而非「查不到」，改用可达假接口；并修掉
  `spawnSync` 阻塞事件循环造成的测试死锁

## [0.24.0] - 2026-11-30

主题：把「测试全绿」变成「测试真的能发现问题」。这轮没有新功能，全是覆盖缺口、假绿、
门禁失效和行为细节。

### Added

- 套图 / 详情图的**端到端用例**（8 个）：此前这两个头牌功能只有结果解析单测，CLI 一层零覆盖。
  现在断言 `from` 字段（`suite-prompt` / `design-suite` / `detail-custom-prompt` / `design-detail`，
  决定服务端走哪条链路）、提示词下发、`--no-plan` 跳过第一步、服务端补回卖点、场景过滤、
  非法参数不触网、0 字节文件本地拦截
- 登录链路**端到端用例**（8 个）：手机号/邮箱分流、密码只进 POST body 不进 query、
  微信扫码「等扫码 → 拿 token」全流程、二维码失效报错
- `history --all` 到翻页上限时明确告知被截断（此前静默只给前 200 条）；
  `--json` 输出 `{items, truncated, total}`

### Changed

- **假服务不再「什么请求都成功」**：e2e 假接口按接口声明必填字段，缺字段直接回业务错误；
  14 个工具逐个断言关键请求字段（`output_type`、`task_type`、`from`、`model_type`、
  扩图方向等）。故意删掉 `cutout` 的 `output_type`、改错 `dewatermark` 的 `task_type`
  来验证——现在都会红
- **落盘扩展名以真实字节为准**：第三方 CDN 常见「URL 是 .png、内容是 JPEG」，
  以前会存成「.png 里装 JPEG」。现在按嗅探结果纠正
- **结果文件名时间戳改用本地时间**（仍含毫秒）：文件名是给人看、给人排序的，
  跟 `ls -l` 对得上比跟 UTC 对得上更有用
- `passport.js` 改走 `netFetch`：原来用裸 fetch，`setFetch` 注入不进去，登录链路无法测试
- 登录失败时不再把服务端英文原文（如 `password incorrect`）当用户文案，原始响应只挂在 `payload` 上

### Fixed

- 门禁里两条规则其实没生效：`printWidth=120` 只写在 `.prettierrc`，没有任何检查；
  网络超时规则只匹配裸 `fetch(`，项目统一走 `netFetch` 后等于半失效
- `.prettierrc` 的 `printWidth` 改为 140（与新增的行宽门禁一致），全库超宽行已压平

### Gates

- `format-check` 新增行宽检查（按显示宽度算，中文占 2 列，上限 140）
- `check.js` 的超时规则改为覆盖 `netFetch`，并已用「造一个无 signal 的调用」验证能抓到

### Fixed（续）

- **并发下结果仍可能互相覆盖**：`uniquePath` 与写入之间是 TOCTOU，`--concurrency 4`
  时两个 worker 可能同时判定同一名字空闲。改用 `O_EXCL` 抢名写入，
  4 个 worker 同一 basename 现在稳定落 4 个文件
- **`pwish task <id>` 把登录失效报成「任务不存在」**：`resolveTask` 吞掉所有异常，
  token 过期会被误导成「站点只保留 1 小时」。现在 401/403、网络错误、超时原样抛出
- **三个入口用例其实在测「网络失败」而非「查不到」**：它们把 API 指向不可达主机，
  和真实场景（接口可达但没有这个 id）输出完全不同。改用可达的假接口，
  并修掉 `spawnSync` 阻塞事件循环导致同进程假服务永远不回包的死锁

### Tests

- 245 → **265**

## [0.23.2] - 2026-11-30

两个 codex 审查者（对抗式源码 / 额度一致性）在 0.23.x 之后交卷，补修它们新报的问题。

### Fixed

- **拼错的内联选项被静默接受**：`--dryrun=true` 会落成 `flags.dryrun`，命令检查的
  `flags["dry-run"]` 仍为空——用户以为在预演，实际会上传建任务、扣额度。
  现在内联形式同样拒绝未知选项（退出码 2）
- **OSS 上传目标只校验了拼接后的字符串**：bucket/endpoint 未做格式校验，
  含分隔符的异常字段能让「白名单后缀」落在路径里，实际请求打到别的主机。
  现在分别校验 bucket 名与 `oss-*.aliyuncs.com` 形 endpoint，并对最终 URL 的 `origin` 再确认一次
- **`gen -n N` 的预检只判「有没有额度」**：只剩 1 次时仍会提交 2 张，第二张注定失败。
  预检现在接收本次需要的次数；套图/详情图按场景数、`gen` 按 `-n` 计算
- **换背景（`bg`）只检查换背景额度**：它内部先跑一次抠图，抠图用完时整批会在中途失败。
  预检现在同时检查抠图额度
- **轮询阶段的额度失败丢失错误码**：`poll()` 把服务端终态转成普通 `Error`，
  批量 worker 认不出「额度耗尽」，会继续建后面的任务、继续扣费。
  现在保留业务错误码，`15546` 也归为终态失败

### Tests

- 242 → **245**：内联未知选项、`origin` 校验、按张数预检、`bg` 组合额度、
  轮询错误码保留、`15021` 立即判过期

## [0.23.1] - 2026-11-30

收尾剩下三处「已扣额度却拿不到结果 / 一次抖动就报废整批 / 文档比实现更安全」。

### Fixed

- **`-n N` 逐个建任务时，中途失败会丢掉前面已扣额度任务的 id**：第 k 张建失败，前 k-1 个已创建的任务
  既不轮询也不下载，用户钱花了、图没了。现在已创建的任务继续轮询下载，失败信息里带上 try 与
  「已创建 N 个任务」提示，`--json` 增加 `taskIds` 方便事后 `pwish task <id>` 重取
- **OSS PUT 一次网络抖动就报废整批上传**：同 key/同签名/同 `x-oss-date` 的 PUT 天然幂等，
  现在对网络错误与 5xx 重试 2 次；4xx（签名/权限）立即失败，不做无意义重试
- **登录页宣称 PKCE，实际是进程内自签自验**：授权码的「客户端」和持有 verifier 的都是同一个进程，
  PKCE 零防护价值。删除该实现与全部文档表述（README、CLI 横幅、模块注释），
  只保留真实防线：loopback、Host 校验、一次性 state、60s 单次授权码、同源 + JSON、UA 绑定

### Tests

- 241 → **242**：建任务中途失败仍保留已完成任务、OSS PUT 重试/4xx 不重试

## [0.23.0] - 2026-11-29

13 个审查者（8 个独立 agent + 5 个 Orca codex worker）对源码、测试、打包、契约、真实运行、
认证安全、网络容错、跨平台做了全维度审查；以下按影响排序，全部有实测或代码行依据。

### Fixed — 会丢数据 / 谎报成功

- **同一秒内的同名结果会互相覆盖**：时间戳只到秒，批量里两个目录都叫 `1.png` 时后一次直接冲掉前一次。
  时间戳加毫秒，且落盘遇到同名自动追加 `-1`/`-2`（`uniquePath`），绝不静默覆盖
- **批量把「下载失败」当成功**：`batch <工具>` 无条件 `ok: true`，`batch gen` 用 `urls.length > 0` 判成功——
  CDN 全部失败时退出码 0、磁盘 0 个文件、输出一片 ✓。现在要求真有文件落盘，否则返回 **7** 并打印可手动重取的 URL
- **批量轮询零容错**：`waitForTasks` 一次网关抖动就抛错，已完成的结果和 task_id 一起丢失。
  现在连续 5 次失败才放弃，且把 `taskIds` 挂在错误上提示用 `pwish task <id>` 找回
- **GET 重试形同虚设**：判的是 `err.payload.status`（响应体），而网关 502/503 通常回 HTML、没有 body，
  于是**一次都不重试**。改判 `err.status`，并把 429/5xx 纳入可重试；GET 重试次数 2 → 1
  （以前「连上但不回包」会让只读命令静默挂 180s）
- **任务终态只认 `state<0`**：`15021`（已过期）/`15500`（不存在）是正数，会被当成「还在跑」而轮询到超时，
  用户看到的是「等待超时」而不是「任务已过期」。现在有明确的终态文案
- **完成判据两处不一致**：`pollTask` 只认 `progress=100`，可能早于结果 URL 落库，上层报「未返回图片」。
  两条路径统一为 `state===1 || (progress===100 && 有结果)`

### Fixed — 额度与参数

- **抠图/变清晰的「剩余」永远是满额**：用了 `*_login_num`（登录赠送**总额**，常量），真实消耗在
  `*_used_free_num`。改为 `总额 - 已用`（抠图 10-4=6、变清晰 100-4=96）
- **批量拦免费工具**：`batch convert` 在计数为 0 时报 `QUOTA_EXCEEDED`，而单图 `convert` 正常。
  批量闸门现在与 `preflight` 一致，跳过不扣次数的工具
- **`--dry-run` 文本与 JSON 自相矛盾**：文本用 `steps > remain` 报「额度不够、会被拦下」，
  JSON 却是 `enough: true`。统一按实际 `cost` 判断
- **参数错误被当成任务失败（退出码 1）**：非法模型、非法语言/画幅/`--type`（此前还会**静默降级**）、
  `--prompt-file` 不存在、`gen/suite/detail` 的 `-i` 不存在——现在都是 `UserError` → **2**，
  且 `gen/suite/detail` 补上了上传前体检（0 字节 / 坏文件）
- **预留命令按 help 用法执行反而退出 2**：`shadow --color`、`collage --layout` 被当未知选项。
  `color/layout/duration/aspect` 已加入解析表，现在正确返回 **4**
- **未知命令 `--json` 往 stdout 打 69 行 help**：改为输出 `{error:{code:"UNKNOWN_COMMAND"}}`，help 走 stderr
- **`download --json` 先打印文件路径再打 JSON**：JSON 模式下不再单独打印路径
- **`--json` 下出错时 stdout 是空的**：现在统一输出 `{"error":{"code","message"}}`，退出码不变
- `quota` 文本表漏掉 `text2img`（JSON 里有、表里没有）；`models` 的清晰度文案缺 `4K`（校验却接受）
- 预检推荐的「还有额度的模型」可能是 CLI 未接入的 key（如 `jimeng-5-flash`），点进去又被拒；
  现在只推荐 `MODELS` 里真实支持的
- 算粒字段是字符串时会拼成 `"5"+"0"` 显示「算粒 50」→ 统一 `Number()`

### Fixed — 安全

- **畸形 `Host` 头能打死登录进程**：`new URL` 在 try 之外抛 `TypeError`，async handler 逃逸成
  unhandledRejection（实测复现），现在 URL 解析进 try + `clientError` 兜底
- **登录页 `state` 不是一次性**：兑换成功后立即作废（README/横幅原本宣称一次性）
- **跨站请求未校验**：所有 POST 现在要求 `Origin` 同源 + `Content-Type: application/json`
- **空 UA 绕过**：首个无 UA 请求会把绑定置空，之后谁都能过；现在空 UA 不算凭据，
  且 `/authorize` 首次设定后不可改写
- 登录页补 `Referrer-Policy: no-referrer` / `X-Frame-Options: DENY` / `X-Content-Type-Options: nosniff`
- **下载地址可被 302 带到任意主机**：白名单只校验首跳。改为 `redirect: "manual"`，每跳重新校验
- **升级子进程拿到 `PWISH_TOKEN`**：环境变量过滤后再交给「从网络装包并执行安装脚本」的进程

### Fixed — 打包 / 工程化

- **源码以 `0600` 打进 npm 包**：`sudo npm i -g` 后普通用户读不到文件、直接跑不起来。
  统一 `644`（`bin` 保持 `755`），并在自检里断言
- **Windows 上自动升级永不生效**：`spawn("npm.cmd")` 未加 `shell`，Node ≥20.12 会 EINVAL；
  `scripts/pack-size.js` 同样问题，且 CI 的 windows 任务恰好没跑它。两处都修，pack:size 进 Windows 门禁
- **npx / 非全局安装也会被静默升级成全局包**：新增 `shouldAutoUpgrade()`，只在确认全局安装时升级
- 新增 `scripts/check-version.js`：package.json / CHANGELOG / engines 一致性，纳入 `npm run check`
- `release` 脚本与 `npm version` 都会打 tag，互相冲突 → `release` 只做 verify，tag 交给 `npm version`
- `pwish skill --install` 会静默覆盖用户改过的 SKILL.md → 现在要求 `--force`，并备份 `.bak`
- `bin/pwish.js` 的错误与升级提示硬编码 ANSI，`NO_COLOR` / 管道重定向无效 → 统一走 `output.js`；
  `FORCE_COLOR=0` 不再被当成「强制开色」

### Tests

- 234 → **241**：HTML 502 重试、`null` 响应体、同秒覆盖、`uniquePath`、302 跳转到白名单外、
  npx 不升级、升级子进程无凭据、免费工具批量放行、`总额-已用`
- 真实 CLI 子进程测试补上 `HOME`/`PWISH_CONFIG_DIR`/`PWISH_NO_AUTO_UPGRADE` 隔离，
  不再读写开发者真实配置、也不再有触发 `npm i -g` 的可能

## [0.22.2] - 2026-11-29

### Fixed（逐工具核对 dry-run 预估 vs 实际扣减后暴露）

实测 9 个工具，跑之前/之后各读一次额度，发现问题出在**三个地方**：

- **抠图/变清晰的「剩余」永远显示满额**：`segmentation_login_num` 是**登录赠送总额（常量，
  跑多少次都不变）**，真实消耗记在 `segmentation_used_free_num`（每跑一次 +1）。
  之前直接拿总额当剩余 → 抠图永远显示 10 次，预检永远不会因为用光而拦。
  现在按 `总额 - 已用` 算（实测抠图 10-4=6、变清晰 100-4=96）
- **`--dry-run` 对免费工具谎报消耗**：实测 `convert`、`dewatermark` **连跑 3 次计数完全不动**，
  `expand` 也是 0 ——格式转换、去水印、扩图根本不扣次数。之前统一报「预计消耗 1 次」。
  现在标为「实测该工具不扣次数」，`--json` 里带 `free: true`、`cost: 0`，也永不参与预检拦截
- **跑完断言「站点计数未变化」是不准确的**：额度接口有传播延迟，刚跑完常读到旧值。
  改口为「站点计数暂未更新，接口有延迟；本次是否消耗以站点为准」，并加一次 1.8s 后的重读

### Docs

- README / SKILL 同步额度语义：哪些工具不扣次数、`总额 - 已用` 的算法、延迟导致的旧值

### Tests

- 新增 4 条（232 → 234）：免费工具不拦、`总额 - 已用` 计算、归类用例按新语义修正

## [0.22.1] - 2026-11-29

### Fixed

- **`pwish expand` 被额度预检误拦**：`image_expand_num` 实测为 **0 时扩展依然成功**
  （真实跑过一次，198 KB 正常落盘），也就是说这个计数不参与放行。之前 `pwish expand`
  不给 `--force` 就直接报「免费次数已用完」，**拒绝了站点允许的操作**。
  现在该工具标记为「计数不参与放行」：预检放行，`pwish quota` 里也标注「（不计次，0 也能用）」
- 对照检查：`mannequin`（幽灵模特）计数 0 时服务端确实返回 `CREDIT_NOT_ENOUGH`，
  所以其它工具仍然照常拦截，只有 expand 按实测豁免

### Tests

- 新增 `test/stress-batch.test.js`（3 条）：并发 4 跑 12 张时在飞请求 ≤4、文件名不冲突、
  无 `.part` 残留；单张失败隔离；**额度耗尽后立即停手**（假服务用真实的 15546 状态码）
- 新增 2 条 quota 单测（expand 豁免 / mannequin 仍拦）——219 → 232

## [0.22.0] - 2026-11-29

### Fixed（异常输入实测后发现）

- **超长文件名会把时间戳后缀截掉，导致两次运行互相覆盖**：`downloadImage` 对已经拼好的
  基名（`名字-工具名-时间戳`）又跑了一遍 `safeName`，后者按 80 字截断——长中文名截掉的正好是
  末尾的时间戳。实测两次抠图落到**同一个文件**。现在分开两步：`sanitizeName` 只消毒不截断，
  `fitName` 按**字节**裁剪并**保留结尾**（中文 3 字节/字，留出 255 字节上限余量）
- **上传前做本地体检**：实测 `fake.png`（文本伪装）能上传成功、建任务时才报
  `-1 could not parse image data`，白花带宽；0 字节文件必然无效。现在：
  - 0 字节 / 读不到 → 建任务前直接报错并列出文件名（批量整批拦下）
  - 魔数不认识 → 只提醒不拦截（TIFF/HEIC 等站点可能能收的格式不能误杀）
  - 提醒走 stderr，`--json` 的 stdout 仍然纯净
- **超过 20MB 的文件按输入错误退出（2）**：之前抛普通 Error 变成 1（任务失败），
  语义不对；提示也补上了当前体积与压缩建议

### Tests

- 新增 8 条（219 → 227）：文件名消毒/字节裁剪、长名不覆盖、上传前体检 4 条、超大文件分类

## [0.21.6] - 2026-11-29

### Fixed（Windows 实跑后暴露）

- **自检脚本在 Windows 上误报自己的 FIXME**：`walk()` 用 `path.join()` 拼出 `scripts\check.js`，
  而排除判断写的是 `"scripts/check.js"`，于是把脚本里作为字面量出现的 FIXME 当成遗留问题。
  路径统一按 `/` 拼
- **格式检查在 Windows 上全红（9736 项）**：Windows runner 默认 `core.autocrlf=true`，
  工作区变成 CRLF 而规则按 LF 写。新增 `.gitattributes`（`* text=auto eol=lf`，图片标 binary）

### CI

- Windows 任务从红到绿：**219 条测试在 windows-latest 全过**
  （含路径分隔符、`npm.cmd`、权限位、临时目录、spawn 行为）

## [0.21.5] - 2026-11-29

### Fixed

- 测试不再假设 POSIX 环境：`/tmp` 硬编码改为 `os.tmpdir()`，文件权限 `0600` 断言在
  Windows 上跳过（Windows 没有 POSIX 权限位）

### CI

- **新增 `windows-latest` 任务**。之前只在 `ubuntu-latest` 上跑，导致
  「`spawn("npm")` 在 Windows 必 ENOENT」「升级缓存退到当前目录」这类问题永远暴露不出来

## [0.21.4] - 2026-11-29

### Fixed（Windows 兼容）

- **自动升级在 Windows 上永远起不来**：Windows 的 npm 是可执行脚本 `npm.cmd`，
  `spawn("npm", …)` 直接 ENOENT。现在按平台选择命令名（`npm.cmd` / `npm`）
- **升级缓存在 Windows 上会落到当前目录**：原来读 `HOME`，Windows 只有 `USERPROFILE`，
  于是退化成 `process.cwd()/.config`。改用 `os.homedir()`，与配置目录同一套解析
- 后台安装加 `windowsHide`，避免 Windows 上弹出控制台窗口

### Docs

- README 自动升级一节标注 Windows 下的行为

### Tests

- 新增 2 条（217 → 219）：平台命令名选择、缓存路径不依赖 `HOME`

## [0.21.3] - 2026-11-29

### Docs

- README「自动升级」补充两条实际行为：失败提示只出现一次、启动失败不改变退出码
- 同步测试数量到 217（0.21.2 发布时 README 漏改）

## [0.21.2] - 2026-11-29

### Fixed

- **没有 npm 时自动升级会让 CLI 抛未捕获异常**：`spawn("npm", …)` 失败是**异步** `error` 事件，
  之前没有监听，于是命令跑完后打出一整段 Node 崩溃堆栈（精简镜像、PATH 被改、CI 里常见）。
  现在监听 `spawn`/`error` 两个事件：
  - 启动失败 → 给一次性提示「可手动 `npm i -g pwish-cli`」，**不改命令本身的退出码**
  - 失败也记录 `attemptedFor`，避免每次运行都重试并重复刷提示
- 同一版本安装失败后不再每次运行都提示（提示只在失败那一次出现）

### Tests

- 新增 2 条（215 → 217）：`npm` 缺失时输出无崩溃堆栈且退出码不变、安装起不来时的一次性提示语义

## [0.21.1] - 2026-11-29

### Fixed

- **0.21.0 的升级测试在 CI 上失败**：`runUpgradeCheck()` 在 `CI=true` 时会跳过检查，
  而测试用例默认继承 `process.env`，于是「应该联网检查」的断言在 CI 里全部落空
  （本地 `CI` 未设置，一直是绿的）。测试改为**显式传 `env: {}`**，不再依赖运行环境的变量

### Tests

- 补一条约束：整个套件在 `CI=true` 与不带 `CI` 两种环境下都必须全绿（本次即按此验证）

## [0.21.0] - 2026-11-29

### 新增：自动升级

每次运行结束检查一次 npm 最新版本（缓存 24 小时），发现新版就**后台安装，下次运行生效**
（当前进程不会中途换代码）：

- 缓存 24 小时，失败 1 小时后重试，离线/超时**静默忽略**，不影响命令本身
- 同一版本只尝试安装一次；权限不足时改为提示「可手动 `npm i -g pwish-cli`」，不会反复重试
- `--version` / `help` / `models` / `skill` / `logout` 等瞬时命令跳过检查（不为查版本多等一次网络）
- `CI=true` 或 `PWISH_NO_AUTO_UPGRADE=1` 完全跳过
- 检查与安装都在命令跑完之后，stdout 不被污染；提示只走 stderr

### 新增：预留功能入口（退出码 4）

未实现/未验证的能力不再「查无此命令」，而是提供入口并说明卡点、所需条件与替代方案：

| 命令 | 现状 | 替代方案 |
|---|---|---|
| `pwish video` | 接口已知，账号无视频额度 | 无（静态图用 `pwish gen`） |
| `pwish shadow` | 需会员算粒，未能实测 | 提示词里描述投影 |
| `pwish collage` | 站点是前端 canvas，无接口 | `pwish suite` 出图后自行拼接 |
| `pwish batch suite` | 只走算粒，免费额度不放行 | `for f in ./photos/*; do pwish suite -i "$f" …; done` |

- 新退出码 **4** = 功能预留未实现（区别于 2 = 参数错误），`--json` 返回 `{planned:true, blocker, need, alternative}`
- `pwish help` 增加「预留」分组

### Docs

- README 新增「未完成验证的功能（需要算粒 / 会员账号）」表：逐项列出状态、卡点、补完条件、对应命令
- 同一节增加「欢迎协助补完」：怎么跑、怎么反馈、**不要贴 token**、欢迎 PR
- 修正一处不实描述：`suite` 的 5 个场景此前写着「均已实测」，实际**从未取得成功样本**，已改为明确警示

### Tests

- 新增 `test/upgrade.test.js`（8 条）与 `test/planned.test.js`（5 条）：202 → 214

## [0.20.10] - 2026-11-29

### Docs

- 「已知限制」补齐 `suite` / `detail` 的真实状态：请求结构按站点接口实现，但**没有真实成功样本**
  （实测 `--force` 返回 `CREDIT_NOT_ENOUGH · use count exceed`，且提示词阶段已白跑）。
  明确标注「账号有算粒后应优先补验这一项」，避免后来者误以为已验证

## [0.20.9] - 2026-11-29

### Fixed

- **`pwish queue` 不显示排队中的任务**：只打印了 `running_list`，而 `queued_list` 完全没展示。
  用户正是在「卡住了」的时候才会跑这个命令，只给个数字等于没说。现在：
  - 运行中与排队中分组展示，排队带序号
  - 空队列时明确说「当前没有运行中或排队的任务」，而不是甩一行 0
  - 字段缺失时 id 退化成 `?`，不会崩

### Tests

- 新增 `test/queue.test.js`（3 条）：空队列提示、排队逐条列出、缺字段不崩（199 → 202）

## [0.20.8] - 2026-11-29

### Tests

- 新增 `test/json-purity.test.js`（5 条）：把「`--json` 时 stdout 只有一份 JSON」变成受测契约
  - 覆盖 `models` / `quota` / `whoami` / `history` / `queue`
  - 断言方式不只是「能解析」：还要求输出以 `{` 或 `[` 开头，混入提示文字会立刻失败
- 顺带实测确认 `show` / `task --json` 也是纯净 JSON，`--quiet` 只保留结果行
- 测试 194 → 199

## [0.20.7] - 2026-11-29

### 结论：套图额度字段已确认

实测排查了「`quota` 显示套图 0 次，但原始响应里有 `suite: 15`」这个疑点：

- 用 `suite --force` 真跑了一次（单场景），服务端返回 **`CREDIT_NOT_ENOUGH · use count exceed`**，
  说明 `llm_chat_suite = 0` 才是真正的放行闸门，`suite: 15` 不是可用次数
- 顺带确认 `--force` 的代价：跳过预检后会先**花时间生成各场景提示词**，然后才被服务端拒绝
  （实测约 40s 白跑），所以这个预检值得做得更准

### Fixed

- 套图/详情图的预检文案改为说明真实计费方式：
  - 算粒为 0：`套图/详情图按算粒计费，当前算粒为 0（免费次数不参与放行）`
  - 算粒 > 0：`免费次数为 0；账号有算粒，加 --force 可按算粒计费生成`
  - 默认仍然拦下（避免意外花钱），`--force` 仍可强行尝试

### Tests

- 新增 2 条（192 → 194）：套图预检的两种算粒状态文案

## [0.20.6] - 2026-11-29

### Fixed

- **`download` 找不到任务时退出码是 2（参数错误）而不是 1（任务失败）**：`UserError` 统一映射成 2，
  但「任务已过期/不存在」不是用户参数写错，脚本会误判。新增任务级错误码集合（`NOT_FOUND` / `NO_RESULT`）
  映射到 1
- `download` 找不到时给出保留期提示：任务详情只留 1 小时，应改用 `history` → `show` → `download <会话id>`
- `download` 多图下载也走重试，失败时保留 URL 并返回退出码 7（与生图/工具一致）

### Docs

- README 新增「保留期：任务详情 1 小时，会话更久」小节，说明过期后的正确取图路径
- SKILL 补同一结论与错误处理表一行

### Tests

- 新增 1 条（191 → 192）：`download` 坏 id 退出码 1 且提示保留期（断言 stderr，错误信息不进 stdout）

## [0.20.5] - 2026-11-29

### Fixed

- **`pwish task` 查不到 id 时会抛 `missing is not defined`**：0.18.2 记录「查不到的 id 计入退出码」
  时只写了返回值没声明变量。退出码恰好也是 1，所以测试一直是绿的——和 0.18.1 的
  `timestamp is not defined` 是同一类错误
- **`pwish show` 给出的 id 无法用于 `task` / `download`**：`show` 打印的是 `message_id`，
  而 `resolveTask` 只查了批量、套图、会话三个入口。现在补上单条消息接口
  （`tasks/login/image-messages/<id>`），最近 1 小时内的任务可以直接查
- 查不到时提示「任务可能已过期：站点只保留 1 小时」，而不是干巴巴一句「未找到」

### Tests

- 新增 `resolve-task` 用例 3 条（message_id 解析 / 过期不崩溃 / 优先命中）与 1 条 CLI 级回归
  （断言 `task` 坏 id 退出码 1 且输出里不含 `is not defined`）
- 补回被我误覆盖的 3 条原有 `resolveTask` 覆盖（套图按场景取图、会话回退等）
- 测试 187 → 191

## [0.20.4] - 2026-11-28

### Fixed

- **正式结果字段为空时会误判「没有图片」**：实测抠图响应是
  `{image, small_image, mask, accelerate_image, accelerate_mask}`，其中 `accelerate_*`
  是同一张图的快速 CDN。此前它们被整体忽略——如果服务端某次只回了 `accelerate_image`，
  CLI 会直接报「未返回图片」并丢掉已扣额度的结果。现在改为**兜底**：
  正式字段 > 其它 http 字段 > 加速地址

### Verified（真实接口回捞响应形态）

- 抠图轮询：`image` / `small_image` / `mask` / `accelerate_image` / `accelerate_mask`
  → CLI 只取 `image`，预览图与蒙版不会混进结果
- 生图会话 item：`answer[].{file, file_id, thumbnail}` + `status`/`task_status`/`quota`
  → CLI 取 `file`，忽略 `thumbnail`
- 顺带确认任务有效期只有 1 小时（超过返 `TASK_EXPIRED`），所以 `pwish download` 要趁早

### Tests

- 新增 3 条（184 → 187）：真实响应形态下的字段取舍、accelerate 兜底、生图 `answer[].file`

## [0.20.3] - 2026-11-28

### Fixed

- **枚举参数写错会静默降级或白跑一次**：
  - `gen -s 9K`：`SIZE_TO_QUALITY[9K]` 取不到就回落 `high`，用户以为出了 9K 图，实际是 2K
  - `gen --format gif`：服务端只认 png/jpeg，会把非法值原样下发
  - `mannequin/flatlay --ratio 7:3`（含 `auto`）：服装接口只接受站点画幅，写错要白传一次图
  - `convert --format tiff`：此前靠 tools 层兜底报错，现在在参数阶段就拦下
- 新增 `enumFlag()`：非法值直接报错并列出可用项，大小写不敏感并归一（`-s 4k` → `4K`）
- 覆盖 `--size`（1K/2K/2K+/4K）、单图工具 `--format`（png/jpeg）、`convert --format`
  （jpg/png/webp/bmp/gif）、服装 `--ratio`（不含 `auto`）

### Tests

- 新增 3 条（181 → 184）：`enumFlag` 边界、生成参数零请求校验、服装画幅拒绝 `auto`

## [0.20.2] - 2026-11-28

### Fixed

- **数值参数传错会静默出错**：
  - `--concurrency abc` → `Number("abc")` 是 NaN，`Array.from({length: NaN})` 是空数组，
    批量任务**一个 worker 都不启动、直接报「全部跳过」**，看起来像端点问题
  - `--timeout abc` → 超时变成 NaN，`Date.now() - started < NaN` 恒为 false，
    任务**瞬间被判超时**，一次正常生成被记成失败
  - `--scale abc`、`--strength abc`、`--type abc`、`--port abc`、`--page/--limit abc` 同类问题
- 新增 `numberFlag()` 统一校验（非数字 / 非整数 / 越界都给出明确文案），
  覆盖 `--timeout`、`--concurrency`、`--scale`、`--strength`、`--type`、`--port`、`--limit`、`--page`
- 参数校验提前到任何网络请求之前（此前 `--concurrency abc` 会先查一次额度才报错）

### Tests

- 新增 3 条：（178 → 181）`numberFlag` 边界、`--concurrency abc` 与 `--timeout abc` 均零请求报错

## [0.20.1] - 2026-11-28

### Docs

- README 同步测试数量（178）并说明批量去重行为；0.20.0 发布时 README 漏改

## [0.20.0] - 2026-11-28

### Fixed

- **批量处理重复计费**：`pwish batch cutout ./photos ./photos/a.png` 这类写法（目录与其内部文件
  同时传入）此前会把同一张图跑两遍，**多扣一次额度**。现在 `collectInputs` 按真实路径
  （`realpath`，兼容符号链接）去重，只处理一次
- `collectInputs` 统一返回绝对路径，避免同名文件在不同相对路径下互相覆盖

### Tests

- 新增 `test/e2e-batch-gen.test.js`（5 条）：提示词文件逐行对应、单行复用、条数不匹配零请求、
  单张失败不影响其它张、目录与文件混传去重
- `test/batch.test.js` 补去重与绝对路径两条单测
- 测试 171 → 178

## [0.19.6] - 2026-11-28

### Tests

- 新增 `test/e2e-all-tools.test.js`（15 条）：**全部 14 个图片工具**参数化端到端覆盖
  - 每个工具断言：命中正确 endpoint、按工具期望扩展名落盘、文件名带原图前缀、无 `.part` 残留
  - `erase`：断言原图与蒙版各自上传，`source_resource_id` ≠ `mask_resource_id`
  - `whitebg`：断言两图进 `source_resource_ids`、`template_type=1`、`from=product-restore`
  - `expand --to 16:9`：断言依赖上传回调返回的宽高（假服务补齐 `width/height`）
  - 全部工具 `--dry-run` 均打印「预计消耗」且**零建任务请求**
- 这一步直接堵住 0.18.1 那类回归的盲区：此前只有 3 个工具被真实跑过，其余只能靠单测
- 测试 156 → 171

## [0.19.5] - 2026-11-28

### Docs（skill 从命令手册升级为决策手册）

- 新增 **§0.5 选对工具决策表**：18 类需求 → 对应命令，并标出三个最容易选错的场景
  （「做成电商图」要先问单张还是成套；「背景太乱」要分清纯色/透明还是换新场景；
  「衣服不好看」要分人台/平铺/去褶皱）
- 新增 **§5.1 失败处理顺序**：先判断额度是否已扣 → 再判断任务是否其实成功 →
  下载失败单独处理 → 参数/内容类必须改东西 → 额度类不要 `--force` → 只有网络错误值得立刻重试
- 新增 **§5.2 三种"看起来失败其实没失败"**：计数未变化 / 超时但任务仍在跑 / 文件名带 `-wm_` 的水印图
- SKILL 238 → 293 行

## [0.19.4] - 2026-11-28

### Docs

- README 新增「退出码」章节：0 / 1 / 2 / 3 / 7 的完整契约，说明 `--json` 下 stdout 只有一份 JSON
- SKILL 补充退出码 7 的处理建议（看保留的 URL，别重复生成浪费额度）

## [0.19.3] - 2026-11-28

### Fixed（真实痛点）

- **下载失败不再吞掉已生成的结果**：生图/工具/套图/详情图/批量生图任一结果下载失败时，
  此前会直接抛错并丢掉所有 URL——而额度已经消耗掉了。现在：
  - 每次下载自动重试 2 次（间隔 0.5s / 1s）
  - 仍然失败时**保留 URL 并打印**（`! N 张下载失败（额度已消耗），可用下面的 URL 手动重取`）
  - `--json` 增加 `downloadsFailed: [{url, taskId/scene, error}]` 字段
  - 退出码改为 7（与「部分生成失败」一致），脚本可据此判断

### Tests

- 新增「下载失败重试后成功」「始终失败时退出码 7 且保留 URL」两条端到端用例（154 → 156）

## [0.19.2] - 2026-11-28

### Fixed

- **结果文件改为原子落盘**：先写同目录 `*.part` 再 `rename`，中途崩溃或磁盘满不会留下半截文件
  被后续误当成完整图片（失败时清理临时文件）
- 换背景内部拉取的抠图结果也加了图片魔数校验（此前只检查 `res.ok`）
- **上传缓存加上限（200 条，FIFO 淘汰）**：批量跑上千张图时进程内缓存不再无限增长

### Tests

- 新增原子写用例 2 条（正常写入 / 失败不留残file）、上传缓存淘汰用例 1 条（151 → 154）

## [0.19.1] - 2026-11-28

### Fixed

- **HTTP 200 + XML/JSON 错误体被当成图片落盘**：OSS / CDN 在签名过期或对象不存在时可能返回 200
  加一段 `<Error><Code>AccessDenied</Code></Error>`，此前会直接写成几百字节的「假图片」。
  现在下载后按魔数校验（PNG/JPEG/WEBP/GIF/BMP），错误时给出开头片段诊断信息且不落盘
- 换背景内部拉抠图结果也走同一校验（此前只检查 `res.ok`）

### Tests

- 新增 `test/imagebytes.test.js`（4 条）与「HTTP 200 XML 错误体不落盘」用例（146 → 151）

## [0.19.0] - 2026-11-28

### Tests

- 端到端用例扩到 7 条（143 → 146），新增：
  - `upscale --type text --scale 2`：断言 `type=2` / `scale_factor=2` 正确下发，落盘为 `.jpg`
  - `translate --from CHS --to ENG`：断言语言码下发，并从 `images[].image` 取结果
  - `translate --from auto`：本地拦下（退出码 1），且**不上传、不建任务**（只允许额度预检那一次查询）
- 假接口按各工具真实响应结构返回：商品还原/抠图 `answer[]`、翻译 `images[]`、变清晰 `image`

### Verified（真实接口）

- `upscale`：170 KB JPG，额度计数未变（100）
- `translate`：102 KB JPG，`本次 消耗 1`（5 → 4），确认下载路径与结果解析正常

## [0.18.9] - 2026-11-28

### Fixed

- **CI 挂起的真正根因**：`test/auth-server.test.js` 里的用例若在 `await auth.close()` 之前断言失败，
  监听中的 HTTP server 就把测试进程挂住，runner 一直等到 job 超时（0.18.6/0.18.7 各挂 10~12 分钟）。
  改为统一在 `t.after()` 里关闭，失败也会清理
- **授权码 TTL 边界**：`Date.now() > expiresAt` 改为 `>=`，否则 `codeTtlMs: 0` 在同一毫秒内仍能兑换成功
  （CI 上偶发 `200 !== 400`）

### Chore

- 测试恢复并行执行（根因已修，串行不再必要）；保留 `--test-timeout=120000` 与 CI job `timeout-minutes: 12` 兜底
- 本地连跑 15 次 auth-server 用例全绿验证不再抖动

## [0.18.8] - 2026-11-28

### Chore

- `npm test` 改为串行执行（`--test-concurrency=1`）：CI 的 Node 24 上并行跑偶发整步挂死
  （0.18.6 / 0.18.7 两次各挂 10~12 分钟，本地复现不了）。串行后本地 15~22s，
  且一旦再挂，日志最后一个文件就是嫌疑点，便于定位

## [0.18.7] - 2026-11-28

### Fixed

- **CI 偶发挂住**（同一份测试 0.18.5 用 21s 跑完、0.18.6 却卡 10 分钟）：给 `startAuthServer`
  的 `shutdown()` 也加上 3s 兜底计时器（此前只有 e2e 假服务有），个别 Node 版本上
  `server.close()` 回调可能迟迟不来

### Chore

- `npm test` 加 `--test-timeout=120000`：卡住的用例会明确失败，而不是让 job 一直挂着
- CI 加 `timeout-minutes: 12` 兜底

## [0.18.6] - 2026-11-28

### Docs

- 补齐 0.18.3 / 0.18.4 / 0.18.5 的 CHANGELOG 条目（前两次发版只改代码、漏写记录）
- README 测试数量同步到 143

## [0.18.5] - 2026-11-28

### Fixed（严重回归）

- **0.18.1 起所有带下载的命令都会崩**：重构时间戳时漏了 `timestamp()` / `safeName()` 的 import，
  任何 `cutout / upscale / whitebg / suite / detail / gen`（未显式 `--no-download`）都会抛
  `timestamp is not defined`。0.18.1~0.18.4 受影响，本版修复
- 用真实接口复跑抠图确认下载恢复（302 KB PNG 落盘）

### Tests

- 新增 `test/e2e-tools.test.js`（4 条端到端）：`whitebg` 完整链路（2 图上传 → 建任务 → 轮询 → 落盘，
  断言 `source_resource_ids` 长度 2、`from=product-restore`）、`whitebg` 单图零请求、
  `batch cutout --concurrency 2 --json`（3 文件、JSON 可解析、实测并发峰值 ≤ 2）、`batch` 未知工具零请求
- 新增两个测试注入点：`src/net.js`（`setFetch` 替换 HTTP 出口）、`src/output.js`
  （`setSink` 收集结果行，避免改 `process.stdout` 吞掉测试报告）
- 测试 139 → 143

## [0.18.4] - 2026-11-27

### Fixed

- 假服务关闭改为「先 `closeAllConnections()` 再 `close()` + 3s 兜底计时器（`unref()`）」：
  keep-alive 连接会让 `server.close()` 在 CI 的 Node 22/24 上间歇挂住，两次挂起 7~16 分钟

## [0.18.3] - 2026-11-27

### Fixed

- 假服务关闭时先 `closeAllConnections()` 再 `close()`（第一次修复，Node 22 仍会挂，见 0.18.4）

## [0.18.2] - 2026-11-27

### Fixed

- `waitForTasks` 与 `pollTask` 对齐失败优先级：`state<0` 即使同时带 `progress=100` 和 `answer`
  也判失败（此前可能把失败任务当成功，输出一张实际不存在的图）

### Tests

- 假服务关闭时先 `closeAllConnections()` 再 `close()`，并加 3s 兜底：keep-alive 连接会让
  `server.close()` 在 CI 的 Node 22/24 上间歇挂住（本地复现不了，被测到两次）；
  兜底计时器 `unref()`，不影响正常退出
- 新增**零网络端到端测试**（`test/e2e-gen.test.js`）：本地假服务模拟 `POST /image/conversations`、
  `POST image-messages`、`GET image-messages/batch`，真实 spawn CLI 验证完整链路：
  建 N 任务、`--json` 输出结构、任务失败退出码、非法 `-n` 零请求（135 → 139）
- 端到端用例顺带锁死 `gen --json` 的 `images[] = {taskId,url,file}` 结构

## [0.18.1] - 2026-11-27

### Security / Fixed

- **文件名消毒**：结果文件名会拼进服务端返回的 `scene`/任务片段与原始文件名，
  现在统一清掉路径分隔符、Windows 保留字符、控制字符与首尾点（`src/filename.js`），
  防止 `../` 之类的内容把文件写到目标目录之外
- **下载/上传补超时**：结果下载 120s、上传 PUT 180s、抠图结果拉取 120s；
  此前 `fetch` 没有 `AbortSignal`，网络卡住会无限挂起

### Changed

- 时间戳生成从 6 处重复实现收敛到 `timestamp()`（统一 `2026-11-27T10-30-00` 格式，Windows 可用）
- `npm run release`：发布前校验 + 打 `vX.Y.Z` 标签；**补打历史标签 v0.7.0 ~ v0.18.0**
  （此前一直用 `npm version --no-git-tag-version` 发布，仓库里一个 tag 都没有）

### Chore

- `scripts/check.js` 新增两条自检：`src/` 里禁止 `process.exit`、`fetch` 必须带超时；
  新增 `test/filename.test.js`（5 条）与下载超时用例（129 → 135）

## [0.18.0] - 2026-11-27

### Changed

- **npm 包从 698 kB 降到 79 kB**：两张登录截图（616 kB）留在仓库、README 改用 GitHub raw 链接，
  不再塞进 tarball；新增 `npm run pack:size` 守卫（上限 300 kB），已接入 `verify` 与 CI

### Added

- `NO_COLOR` / `FORCE_COLOR` 支持：管道默认无色，`NO_COLOR=1` 强制关，`FORCE_COLOR=1` 强制开

### Tests

- 新增颜色策略契约测试（128 → 129）

## [0.17.0] - 2026-11-27

### Security

- **登录凭据交接加固**：`/api/qrcode`、`/api/qrcode/poll`、`/api/login/password`、`/session`
  除 `state` 外还要求 `User-Agent` 与打开登录页的浏览器一致；凭据只交接一次（第二次 409）；
  二维码轮询 800ms 节流。此前本机其他进程读到登录页拿到 `state` 就能换到 token

### Added

- `pwish history --all`：翻页拉全量会话（最多 20 页）
- GET 请求遇到 502/503/504 自动重试（POST 仍绝不重试，避免重复建任务）
- README 补代理用法：`NODE_USE_ENV_PROXY=1 HTTPS_PROXY=...`（Node 24+ 内置，不引依赖）

### Tests

- 新增 UA 不符 403、凭据二次交接 409、轮询节流 429 三条用例
- `startAuthServer` 支持注入 `pollQr`，登录相关用例不再依赖上游网络
- API 客户端补「GET 502 重试 / POST 不重试」用例（124 → 128）

## [0.16.2] - 2026-11-27

### Docs

- README 补 `pwish quota --json` 的输出结构，说明 `tools` / `models` 是「剩余次数」数字映射
- 修正额度统计口径：查询固定带 `website=zh`（此前不传 cfg 会退化成 en，同一账号在两侧计数不同，
  例如 `jimeng-5-flash` 在 en 侧显示 3、zh 侧为 0）

## [0.16.1] - 2026-11-27

Codex 指出的「测试给假绿」与几处额度/模型小 bug，一并修掉。测试 123 → 124。

### Fixed

- **`vip:"0"` 被判成会员**：站点把布尔位当字符串给，`Boolean("0")` 为真；改为 `toFlag()` 按数值/字符串判断
- **额度查询默认退化到英文站**：`freeCounts(client)` 不传 cfg 时 `website` 变成 `en`，改为默认 `zh`
- **`-m jimeng-5-flash` 报「未知模型」**：额度表里有它但 CLI 没摸到 `model_type`，
  现在明确提示「站点可用、CLI 未接入」

### Tests

- **授权码一次性**：原用例在服务已关闭后才重放，「拒绝」其实来自连不上；改为服务存活时重放，
  断言 400 + 授权码提示
- **CODE_TTL**：原来只断言常量；改为注入 `codeTtlMs: 0` 走真实的过期分支
- **OSS V1 签名**：原来在测试里复制了一份签名实现自证；改为直接调生产函数 `ossV1Signature` 比对
- **格式转换别名**：原来只断言「不是不支持的格式」，`ENOENT` 也能过；改为断言真的发出 `format: jpg`
- **`/api/*` 错误**：原来会真的打上游、只断言「不是 HTML」；改为本地坏 JSON，断言 500 + JSON + 文案
- 补临时目录清理（batch / upload / exit-code）；CI 矩阵加 Node 24

### Docs

- SKILL 的 `--no-plan` 与 `--mode stable` 描述按实现纠正（`--no-plan` 并不会带自定义提示词）

## [0.16.0] - 2026-11-27

全面复核（含 Codex 独立审查）后的加固批次。测试 113 → 123。

### Security

- **登录事务隔离**：`/api/qrcode`、`/api/qrcode/poll`、`/api/login/password`、`/session` 四个接口
  现在都必须带匹配的 `state`，二维码缓存按 `state` 绑定；`/health` 不再回显 `state`。
  此前本机其他进程可以凭空轮询二维码接口拿到 token
- **结果地址白名单**：下载与换背景只允许 `https` + `*.aliyuncs.com` / `*.aoscdn.com` / `*.picwish.cn`；
  上传授权返回的 OSS 域名必须是阿里云，防止服务端返回的地址把请求带到任意主机
- **配置写入**：先写 `0600` 临时文件再 rename，消除 0644 窗口期；环境变量覆盖值不再被固化进配置文件

### Fixed

- `pollTask` 先判断 `state<0` 再判断 `progress===100`，失败任务不再被当成成功
- HTTP 401/5xx 不再被 body 里的 `status:200` 掩盖
- 响应体读取纳入超时保护（此前只限制到首字节）
- 拼错的选项直接报错（`--dryrun` 以前会静默变成真跑，可能白扣额度）
- `--force=false` / `--dry-run=no` 正确解析为关闭；`--prompt=a=b` 不再被截断；
  `--image=` 与 `-i` 混用时不会把字符串拆成字符
- `-n 1.5` / `-n 0` / `-n 11` 在本地报错，不再让服务端兜底
- `batch --json` 输出可被 `JSON.parse`（逐条进度改走 stderr）
- `batch gen --no-download` 按 URL 判定成功，不再全部记为失败
- `batch whitebg` 明确拒绝（每张图需配一张参考图，目录批量语义不成立）
- `pwish task` 有查不到的 id 时退出码 1（文本与 `--json` 一致）
- 未登录退出码统一为 3（此前 `NO_TOKEN` 落进通用分支返回 2），新增退出码契约测试
- `quota` 文本表补上去褶皱 / 幽灵模特 / 平铺图
- `--dry-run --json` 输出结构化 JSON（`{dryRun, action, steps, remain, enough}`）
- 上传一张失败即中止后续，不再继续烧带宽

### Removed

- `pwish login --paste`（剪贴板读 token）整体移除：与「自建登录页走官方 OAuth」的既定交互冲突，
  CI 场景用 `--token`

### Docs

- 测试数量、`--mode stable`（只有 `nano-banana` / `gpt-image-2` 会下发 `pattern`）、
  「今日已用」（并未显示）、`download` 重下机制（重新查询而非本地签名）等描述按实现纠正
- 新增命令别名与全局开关说明；README 安全设计章节重写

### Chore

- CI 增加 `npm run format:check`
- 测试临时目录补清理；`auth-server` 补 2 条 state 隔离用例

## [0.15.2] - 2026-11-27

### Research → 文档纠正

抓了试衣页（`/virtual-try-on-clothes`）与拼图页（`/product-collage-maker`）的依赖树
（420 + 202 个 chunk），结论修正了之前「找不到接口」的模糊说法：

- **AI 试衣没有独立任务接口**：页面只是把用户导进 AI 设计师，计费项在设计师成本表里叫
  `virtualTryOnOrArt`（会员 12 / 免费 5）。等价于「双图 gen」：人像 + 衣服，
  用 `pwish gen "把第二张图的衣服穿到第一张图的人身上" -i person.jpg -i shirt.jpg`
- **拼图是前端 canvas 合成**：页面里只有 `vips/task/deduct` 的计费埋点（`source: TypeVisualCollage`），
  没有建任务端点；零依赖下 CLI 不做本地合成

README / SKILL 已按这个结论改写，不再写「找不到服务端接口」这类含糊说法。

## [0.15.1] - 2026-11-27

### Fixed

- `pwish help` 漏掉了 `wrinkle / mannequin / flatlay` 三个新命令（0.15.0 里替换锚点没命中且没有断言）

### Tests

- 新增 `test/help.test.js`：遍历 `TOOLS` 断言每个工具在 help 里都有用法行，并检查
  `--dry-run / --quiet / --force / --json` 四个全局开关（111 → 113）。以后新增工具漏写帮助会直接红

## [0.15.0] - 2026-11-27

### Added

- **`pwish wrinkle` 去褶皱**：`POST tasks/login/external/remove-wrinkle`（`alpha` 必为 0 以上数字，
  传布尔报 `must be equal or greater than 0`），实测出图，额度 4 → 3
- **`pwish mannequin` 幽灵模特**（服装 3D 图 / 隐形人台）：`gem-image-edit` + `from=ghost-model`
  + `model_type=195` + `quality=default`，实测出图（1.4 MB PNG），额度 2 → 0
- **`pwish flatlay` 平铺图**：同一接口 `from=flat-lay` + `quality=high`，实测出图（1 MB PNG），额度 2 → 1
- 抽出 `garmentBody()` 纯函数，补 2 条参数测试（109 → 111）

### Research

- 这三个能力是从服装工具页的 chunk 树（295 个文件）里挖出来的，取代了之前「找不到服务端接口」的结论
- `aspect_ratio` 只接受站点画幅枚举（1:1/16:9/9:16/3:7/7:3/4:3/3:4/2:3/3:2/9:21/21:9 及几个商品图尺寸）；
  传 `auto` 会报 400

## [0.14.0] - 2026-11-27

### Added

- **`--dry-run`**：只读一次额度就返回计划，打印「预计消耗 N 次（当前剩余 M 次）」，
  额度不足时提示正式执行会被拦下。覆盖 `gen / suite / detail / batch / 全部图片工具`，
  不上传图片、不建任务
- 同一次命令内重复上传同一文件只真上传一次（按「前缀+路径+大小+mtime」记忆），
  失败不缓存；跨进程不复用，避免拿到已失效的 resource_id

### Fixed

- 并发上传同一文件时，两个调用会各自发起一次授权请求（记忆的是结果而非进行中的 Promise）；
  改为缓存 in-flight Promise，实测并发两次只 PUT 一次

### Tests

- `test/upload.test.js` 补 1 条：同文件并发只上传一次、不同前缀各算一次（108 → 109）

## [0.13.1] - 2026-11-27

### Research → 已知限制

- 摸清官方批量套图 `POST tasks/login/suite-batch` 的入参结构：顶层 `model_type`、`size`、`site`、
  `country`、`lang`、`scene`、`items[]`，每个 item 必须带 `source_resource_ids`（否则
  `The SourceResourceIds field is required`）
- **该管线只走算粒**：结构正确后直接返回 `CREDIT_NOT_ENOUGH · insufficient VIP balance`，
  免费额度 `suite_batch=10` 不参与放行。免费账号无法端到端验证，因此不封装，记入已知限制
- 文档同步：README 已知限制补批量套图 / AI 阴影 / 商品还原两张图的硬性约束；SKILL 提醒不要重试

## [0.13.0] - 2026-11-27

### Added

- **`pwish whitebg` 商品还原/白底**：`POST tasks/login/external/gem-image-edit`（`from=product-restore`，
  `provider_model=72`），结果在 `answer[].file`，已实测出图（939 KB PNG），额度 4 → 3
  - 服务端硬性要求**正好 2 张源图**：`-i` 传两次，少/多都会报 15026
  - 参数踩坑记录：`resolution` 只接受 `standard/high/super`（传 `2k` 报 400）；
    `template_type` 必须在 1-6（不传报 15026）
  - 接入额度预检与回读（`product_restore`）

### Research

- 官方批量套图接口已定位：`POST tasks/login/suite-batch`、`GET .../groups/recent`、
  `POST .../groups/resume`、`PUT .../sub-tasks/{id}/title`、`GET .../history`、`.../tags`、
  `.../results/retry`。创建入参对象所在的批量页 chunk 尚未抓到，暂不实现

## [0.12.0] - 2026-11-27

### Changed

- 多图上传改为 3 路并发（`uploadFiles`），保持返回顺序；实测 2 张图 2572ms → 487ms
- `pollTask` 容忍偶发查询失败（默认连续 5 次才放弃），单次网络抖动不再让几分钟的任务作废；
  进度回调额外带 `elapsedMs`

### Tests

- 新增 `test/poll.test.js` 6 条：正常完成、偶发失败恢复、连续失败放弃、state<0 立即失败、
  超时提示、已用时长透传（101 → 107）

## [0.11.0] - 2026-11-27

按最新确认的计数行为调整反馈，避免误导：

### Changed

- 跑完回读改成**前后对比**：计数下降才说「本次 消耗 N」，没变化就明确写「站点计数未变化」
  （抠图、格式转换的计数本就不随调用变化，旧文案会让人以为额度没被扣）
- 额度预检拦截时始终提示 `--force` 出口，不再只对会员显示
- `pwish translate --from auto` 在本地直接拦下并提示按实际语种传参，不再白跑一次服务端任务

### Tests

- 新增 `test/quota-delta.test.js`（4 条：消耗/增加/未变化/缺数据），并补 auto 拦截测试（96 → 101）

## [0.10.0] - 2026-11-27

### Added

- `--quiet`（或 `PWISH_QUIET=1`）：只输出结果行，不打印进度，便于脚本调用
- 批量任务遇到额度耗尽（`CREDIT_NOT_ENOUGH` / `DAILY_LIMIT_EXCEEDED` / `FREE_PREVIEW_LIMIT_EXCEEDED`）
  会立即停止并汇总「跳过 N」，不再把剩余图片逐个撞一遍
- GET 请求遇到网络错误自动重试 2 次（400ms/800ms 退避）；POST 绝不重试，避免重复建任务/扣额度
- 补测试：GET/POST 重试差异、`isQuotaExhausted` 判定（94 → 96）

### Changed

- **纠正额度恢复口径**：跨天实测翻译 7→7、扩图 0→0 均未回补，抠图计数从不随调用变化。
  CLI 不再提示「次日重置」，改为「是否回补以站点为准」；README 补实测数据表

## [0.9.1] - 2026-11-26

### Changed

- `pwish quota` 不再显示「今日已用 N」：站点的 `*_used_free_num` 字段对抠图、格式转换连续成功后
  并不变化（翻译、扩图会实时递减），语义无法确认，只保留可信的「剩余」列
- README 增加「额度什么时候恢复」说明：免费用户按天、会员按月；接口不下发重置时间戳，
  前端用本地日期归零，CLI 不把具体时刻写成确定值

## [0.9.0] - 2026-11-26

### Added

- **`pwish batch gen <目录> --prompt "..."`**：批量生图，每张参考图各出一张（`--n` 可多张），
  整批共用一个会话；`--prompt-file` 每行对应一张，单行则复用；条数与图片数不一致直接报错
  - 已实测：1 张图 → 1 张成品（nano-banana-pro）
  - 按「张数 × --n」核对模型额度，超额直接拦下，`--force` 可越过

### Changed

- 抽出 `resolveBatchPrompts`（提示词分配）与 `describeApiError`（错误码翻译）两个纯函数，便于单测
- `loginWithToken` 的格式提示不再提浏览器 localStorage，改为「`pwish login` 拿到的 token」

### Tests

- 94 条（原 78）：新增 `test/api.test.js`（错误码映射 4 条）、`test/upload.test.js`（MIME 与 OSS 签名 4 条）、
  `test/gen-batch.test.js`（提示词分配 4 条）、`test/quota.test.js` 边界 4 条

## [0.8.0] - 2026-11-26

### Added

- **`pwish batch <工具> <目录|文件...>`**：对一个目录里的图片批量跑同一个工具
  - 逐张打印成败，单张失败不影响其它张，最后汇总 `完成 N/M`（有失败时退出码 1）
  - 开跑前核对剩余额度，张数超过剩余次数直接拦下，`--force` 可越过
  - `--concurrency 1-4` 控制并发，默认 1
  - 只挑图片扩展名（jpg/jpeg/png/webp/bmp/gif/heic/avif），显式传入的文件不校验扩展名
- 单图与批量共用同一套执行/下载逻辑（`runToolOnce`），行为与输出保持一致
- 补 4 条 `collectInputs` 测试（测试 74 → 78）

## [0.7.0] - 2026-11-26

### Added

- **`pwish translate` 图片翻译**：把画面文字换成目标语言、保留原有版式，已实测
  （中文截图 → 英文，`images[].image` 取图；两次任务分别消耗 1 次额度）
  - `--from/--to` 用站点语言码（CHS/CHT/ENG/JPN/KOR/FRA/DEU/ESP/POR/PTB/ROM/RUS/VIN/ARA/THA）
  - 接入额度预检与回读（`image_translate_num`）
  - 语言码非法或源/目标语言相同时不发起请求
- 补 2 条翻译参数校验测试（测试 72 → 74）

### Fixed

- 图片翻译的 `source_language` 传 `auto` 会被服务端判为 `task failed`（实测），
  因此默认值定为 `CHS`，并在文档里写明要按图片实际语种传具体语言码

## [0.6.1] - 2026-11-26

审查与清理（无功能变化）：

### Changed

- 收回 12 处内部符号的 `export`（`API_ERRORS`、`TOKEN_PATTERN`、`CONFIG_DIR`、`MODEL_ALIASES`、
  `DEFAULT_MODEL`、`DIMENSIONS`、`WECHAT_CLIENT_ID`、`batchTasks`、`getSuiteTask`、`mimeOf` 等），
  删除未使用的 `red` 颜色常量
- 扩图的外扩量计算抽成纯函数 `expansionForTarget`，便于测试与复用
- 登录页 `/api/*` 的内部错误码（`BODY_TOO_LARGE` / `BAD_JSON`）转成中文提示
- Windows 下读取剪贴板失败时给出可执行提示，不再抛原始 ENOENT
- 帮助信息补「别名」一行（`me / credits / draw / create / taotu / xiangqing / ls / dl`）

### Added

- 测试从 66 增至 72：扩图比例计算 4 条、登录错误码映射 2 条

## [0.6.0] - 2026-11-26

### Added

- **`pwish expand` 图像扩展**：按目标画幅（`--to 16:9`）或四边比例（`--left/--right/--top/--bottom`，0-1）外扩，
  已实测（512×512 扩到 16:9，返回 `image1`-`image4`）
- `resultUrls` 兼容 `image1`-`image4` 与 `ori_image*`（原图占位不下载）
- 扩图接入额度预检与回读（`image_expand_num`），补扩图参数与结果解析测试

## [0.5.0] - 2026-11-26

### Added

- `resolveTask`：`pwish task` / `pwish download` 自动识别任务来源——对话式任务（`image-messages`）、
  套图 / 详情图任务（`tasks/login/suite`）、会话 id（`image/conversations`），三种 id 都能直接查与重下
- `test/resolve-task.test.js`：覆盖未知 id 占位对象、对话式、套图、会话回退四条路径

### Fixed

- 套图 / 详情图任务此前查不到（误用对话式批量接口，返回 `15027 not found`）
- 批量接口对任意未知 id 都会返回 `state=15021` 的占位对象，导致 `pwish task` 把无效 id 误报成「已过期」；
  现在按 `message_id`/`task_id` 是否为空判定，无效 id 正常显示「未找到」
- `pwish download <conversation_id>` 不再被占位对象截胡

## [0.4.1] - 2026-11-26

### Fixed

- 帮助信息里详情图场景名写错（`highlight` → `highlights`），并修正重复的 `-m` 说明

## [0.4.0] - 2026-11-26

### Added

- **`pwish detail` 电商详情图**：商品图 + 卖点 → 详情页模块图（请求结构已对线上接口确认）
  - ⚠️ **自我修正**：此处原写「已实测（一次任务产出 3 张）」，是**不实陈述**。
    后续多次复测均未取得成功样本（免费账号必失败），以 README / SKILL 的「无成功样本」为准。
  - 场景：`poster` 海报、`highlights` 亮点合集、`feature` 卖点、`detail` 细节、
    `lifestyle` 场景生活、`scenes` 多场景、`dimensions` 尺寸标注
  - 两段式流程：先用 `tasks/login/suite/prompt`（`from=detail-custom-prompt`）按场景写带排版描述的提示词，
    再用 `tasks/login/suite`（`from=design-detail`）出图，结果按场景命名下载
  - 接入配额预检与跑后额度回读（「详情图」独立额度池）
- 场景推荐接口 `tasks/login/suite/recommend` 打通，用于确认详情图可用场景

### Changed

- README / SKILL.md 增补详情图命令、场景表、额度口径与「先试 2-3 个场景」的用量建议
- 已知限制中移除「详情图未实现」，仅保留视频（账号无视频额度，未实测）

## [0.3.2] - 2026-11-26

### Fixed

- 未登录提示不再提「自动读取已登录浏览器」（该能力已在 0.1.4 移除）

## [0.3.1] - 2026-11-26

### Fixed

- 额度表模型口径与 `pwish models` 对齐：`nano-banana-pro` 同时计入 Nano Banana 2 与 Gemini 3.1 两个额度池
  （多候选字段取最大值，避免有额度却判成 0），并单列「即梦 5.0 Flash」

## [0.3.0] - 2026-11-26

### Added

- 会员 / 算粒 / 额度体系化反馈（`src/quota.js`）：
  - `pwish quota` 重做：账号身份（免费或会员、到期、算粒）+ 生图模型免费次数 +
    设计任务（套图 / 详情图 / AI 图片编辑）+ 图片工具（含「今日已用」计数），中英混排按显示宽度对齐
  - `pwish quota --json` 输出会员、算粒、各模块额度结构，便于脚本消费
  - 生成前预检：`gen` / `suite` / 图片工具在额度为 0 时直接拦下，并列出还有额度的替代模型
  - 任务结束后回读额度，打印 `额度：xxx 免费剩余 N 次`
  - `--force` 跳过预检（账号仍有会员权益但被判为 0 时使用）
- `pwish whoami` 增加会员身份与算粒摘要
- `test/quota.test.js`：额度归类、会员身份、预检拦截的回归测试

### Changed

- 额度相关错误码改为可执行提示：`CREDIT_NOT_ENOUGH`、`DAILY_LIMIT_EXCEEDED`、
  `FREE_PREVIEW_LIMIT_EXCEEDED` 都说明下一步该做什么
- 帮助信息补充 `--force` 与新的 quota / whoami 说明

## [0.2.1] - 2026-11-26

### Fixed

- `pwish skill --install --dir` 现在把 `--dir` 当作技能根目录，自动创建 `pwish/` 子目录
  （此前会直接把 SKILL.md 放到根目录下，与本机默认路径结构不一致）
- 工具缺少必填参数的用例改用临时文件，CI 不再依赖本地 `/tmp` 残留

## [0.2.0] - 2026-11-26

### Added

- 8 个图片工具命令，均已对线上接口实测跑通（上传 → 建任务 → 轮询 → 下载全链路）：
  - `pwish cutout` 抠图去背景，输出透明底 PNG
  - `pwish upscale` 变清晰 / 放大，支持 `--type photo|general|text` 与 `--scale`
  - `pwish restore` 高清修复（模糊、低清、老照片）
  - `pwish bg` AI 换背景：内部先抠透明底再生成场景，一次返回多张候选
  - `pwish dewatermark` 自动去水印
  - `pwish erase` 去杂物 / 擦除，需 `--mask` 蒙版与可选 `--strength`
  - `pwish colorize` 黑白照片上色
  - `pwish convert` 图片格式转换（jpg / png / webp / bmp / gif）
- `resultUrls` 统一结果解析：忽略预览图、蒙版与加速地址，自动兼容单图、多候选与 `answer` 结构
- `test/tools.test.js`：工具结果解析与格式校验回归测试；args 测试补充工具参数与缺参提示

### Changed

- 帮助信息与 README / SKILL.md 增补图片工具章节、接口表与组合用法

## [0.1.5] - 2026-11-26

### Fixed

- 端口被占用时给出可读提示与换端口建议（此前只抛 EADDRINUSE）
- 登录页 `/api/*` 异常统一返回 JSON，上游故障时页面能显示真实原因
- 清理无用命令行开关与未使用的导出

### Added

- 端口冲突与 API 错误格式的回归测试（共 44 个）

## [0.1.4] - 2026-11-25

### Changed

- 移除旧的「从已登录浏览器读取 localStorage」路径及其解析器；登录统一走本机登录页，
  包体更小，行为与文档一致

## [0.1.3] - 2026-11-25

### Fixed

- `npm test` 改用 `node --test` 自动发现测试，兼容 Node 20 与 CI（CI 现已全绿）

## [0.1.2] - 2026-11-25

- 修复 0.1.1 发布中断导致的包不可安装问题（重新发布同内容）

## [0.1.1] - 2026-11-25

### Added

- `pwish skill` 命令：从 npm 包一键安装 agent skill 到 `~/.agents/skills/pwish`，
  支持 `--install --dir`、`--showpath`、`--print`
- README 增加登录页截图与从 npm 安装、skill 安装的完整引导

### Fixed

- Host 头校验正则转义，避免形如 `127x0x0x1` 的伪造主机绕过
- 参数解析器登记 skill 命令相关 flag

## [0.1.0] - 2026-11-25

首个公开版本。

### Added

- **本机登录页**：`pwish login` 在 `127.0.0.1` 起临时授权服务并打开自建登录页，
  支持微信扫码与手机号/邮箱 + 密码两种方式，视觉对齐佐糖官网登录页；
  登录凭据经本机服务调用官方账号接口换取登录态，密码不落盘
- OAuth 2.0 授权码 + PKCE(S256) 回环流程（state 防 CSRF、授权码一次性 60 秒、Host 校验防 DNS rebinding）
- 一句话出图 `pwish gen`：参考图上传、模型/比例/清晰度/张数/经济与稳定模式
- 电商套图 `pwish suite`：AI 按场景写提示词后批量出图（白底主图、核心卖点、卖点、材质、模特）
- 结果管理：`task`、`history`、`show`、`download`、`queue`、`quota`、`models`
- agent skill `skill/pwish/SKILL.md`
- 跨平台支持：macOS / Linux / Windows 的浏览器授权链接打开与剪贴板读取
- 工程化：静态自检、格式检查、CI（Node 20 / 22）、44+ 单元测试

### 说明

- 套图支持 5 个场景；「场景展示图」「多场景拼图」暂不支持
- 电商详情图、电商视频暂不支持
- `--mode stable` 参数可下发，出图效果与计费差异未经实测
- 免费额度生成的图片带水印，去水印需按站点规则升级
