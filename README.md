# pwish

**佐糖 AI 设计师的官方账号登录 + 命令行出图工具。** 一句话出电商图、商品图成套出图，结果自动下载到本地。

<p>
  <a href="https://www.npmjs.com/package/pwish-cli"><img alt="npm" src="https://img.shields.io/npm/v/pwish-cli?color=5555FF"></a>
  <a href="https://www.npmjs.com/package/pwish-cli"><img alt="downloads" src="https://img.shields.io/npm/dm/pwish-cli"></a>
  <a href="https://github.com/MisonL/pwish-cli/actions"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/MisonL/pwish-cli/ci.yml?branch=main"></a>
  <img alt="node" src="https://img.shields.io/node/v/pwish-cli">
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

```bash
npm i -g pwish-cli
pwish login                                   # 本机登录页，微信扫码或账号密码
pwish gen "白底商品图，柔和影棚光" -i ./mug.jpg   # 出图并自动下载
pwish suite -i ./mug.jpg --selling "白瓷马克杯 350ml" --scenes main,selling
```

> 非官方工具：账户额度的消耗、图片水印与内容合规规则由佐糖账号与站点政策决定。

## 目录

- [安装](#安装) · [登录](#登录) · [会员与额度反馈](#会员与额度反馈) · [命令](#命令) · [例子](#例子)
- [模型](#模型) · [接口说明](#接口说明随站点更新可能变化) · [Skill](#skill)
- [开发与测试](#开发与测试) · [已知限制](#已知限制)
- [未完成验证的功能](#未完成验证的功能需要算粒--会员账号) · [自动升级](#自动升级)

## 特性

| | |
|---|---|
| **本机登录页** | 微信扫码 / 手机号邮箱密码，视觉与官网一致；密码不落盘，token 存本地配置（0600） |
| **一句话出图** | 支持参考图、模型、比例、清晰度、张数与经济/稳定模式 |
| **电商套图** | 商品图 → AI 写场景提示词 → 白底/卖点/材质/模特成套出图 |
| **电商详情图** | 商品图 + 卖点 → 海报/亮点/卖点/细节/生活/多场景/尺寸模块图 |
| **图片工具** | 抠图、变清晰、高清修复、商品还原/白底、图像扩展、图片翻译、AI 换背景、去水印、去杂物、上色、去褶皱、格式转换 |
| **服装图** | 幽灵模特（服装 3D 图 / 隐形人台）、平铺图（俯拍铺平） |
| **批量处理** | 对一个目录里的图片批量跑同一个工具或批量生图，逐张报告成败 |
| **成本预估** | `--dry-run` 只报告计划与预计消耗，不上传、不建任务、不扣额度 |
| **结果管理** | 任务查询、历史会话、队列状态、过期链接重下 |
| **零依赖** | 只用 Node 内置模块，运行时依赖 0 个 |
| **小体积** | npm 包约 145 kB（截图留在仓库不进包，CI 有体积上限守卫） |

## 安装

从 npm 安装（推荐）：

```bash
npm i -g pwish-cli
pwish --version
```

无需登录 npm；Node.js **≥ 20.11**（使用内置 `fetch`；测试与脚本用到 `import.meta.dirname`）。**无第三方运行时依赖。**

也可以免安装直接运行：`npx -y pwish-cli --version`。

### 安装 agent skill

skill 已随 npm 包一起发布，**不需要单独下载仓库**：

```bash
pwish skill --install    # 安装到 ~/.agents/skills/pwish/SKILL.md
```

其它用法：

| 命令 | 作用 |
|---|---|
| `pwish skill` | 查看安装说明 |
| `pwish skill --install --dir <技能根目录>` | 安装到 `<技能根目录>/pwish/`（如 `--dir ~/.codex/skills`） |
| `pwish skill --install --force` | 目标已存在且内容不同时覆盖（原文件备份为 `SKILL.md.bak`） |
| `pwish skill --showpath` | 打印内置 skill 文件路径 |
| `pwish skill --print` | 直接输出 SKILL.md 内容 |

如果 agent 从其他技能目录加载（如 `~/.codex/skills/`），用 `--dir` 指向那个技能根目录即可，
CLI 会自动在其中创建 `pwish/` 子目录；`--dir` 已经以 `pwish` 结尾时则直接写入该目录。

## 自动升级

CLI 每次运行结束会检查一次 npm 上的最新版本（结果缓存 24 小时），发现新版就**在后台安装**，
**下次运行生效**——当前进程不会中途换代码。

```bash
pwish --version                  # 看当前版本
PWISH_NO_AUTO_UPGRADE=1 pwish …  # 关闭自动升级（CI 里默认关闭）
npm i -g pwish-cli@latest        # 手动升级
```

行为约定：

- 每个版本只尝试安装一次；权限不足 / 找不到 npm 时在当次提示「可手动升级」，之后静默
- 安装启动失败**不会**改变命令本身的退出码，也不会打印崩溃堆栈
- **只在全局安装时升级**：`npx` 临时运行、项目内 `node_modules`、开发仓库一律跳过（不会偷偷装一份全局的）
- 升级子进程拿不到 `PWISH_*` 环境变量（凭据不会交给「从网络装包并执行安装脚本」的进程）
- 离线 / registry 不可用 / 超时一律**静默忽略**，不影响命令本身，1 小时后重试
- 检查与安装都在命令**跑完之后**进行，不拖慢命令本身；stdout 不会被提示污染。
  代价是每 24 小时第一次运行会为「查一次版本」多等约 0.3–1.5 秒（超时上限 1.5s），`--version`/`help` 等纯本地命令会跳过
- `--version` / `help` / `models` / `skill` / `logout` 这类瞬时命令跳过检查（不为查版本多等一次网络）
- `CI=true` 或 `PWISH_NO_AUTO_UPGRADE=1` 时完全跳过
- Windows 下用 `npm.cmd` 后台安装（不会弹控制台窗口），缓存目录与配置目录一致（`%USERPROFILE%\.config\pwish`）

## 开发与测试

```bash
npm run verify   # = check + format:check + test + pack:size（与 CI 四步一致）
npm run check    # 自检：语法 / 未使用 import / 硬编码凭证 / 输出层规范
npm test         # node --test，384 个用例
npm run test:watch
```

测试覆盖：模型 payload 分族构造、套图结果解析、配置与 token 解析、参数解析（含拼错选项/布尔字符串）、
退出码契约（未登录 3 / 参数错 2）、URL 白名单、帮助与工具表一致性、轮询容错、
`gen` 与**全部 14 个图片工具**的端到端链路（本地假服务，零网络）、
文件名消毒、下载超时与图片魔数校验、
OAuth 形态的一次性授权码、同源/Host 防护、跨进程原子落盘、CLI `--version`。
**测试不产生任何 API 请求、不消耗额度。** CI（`.github/workflows/ci.yml`）在 Ubuntu 上跑 Node 20 / 22 / 24，
另有独立的 **windows-latest** 任务跑同一套（路径分隔符、`npm.cmd`、文件权限位这些问题只有 Windows 能暴露）。

| 文件 | 职责 |
|---|---|
| `src/api.js` | 同源接口客户端（Bearer、错误码映射、超时） |
| `src/errors.js` | 错误码总表（`--json` 的 `error.code` 契约，测试强制与源码同步） |
| `src/registry.js` | 图片工具注册表（`run` 函数 + 输出扩展名） |
| `src/help.js` | 命令目录、按命令帮助、`help --json` 载荷 |
| `src/upload.js` | OSS STS 上传（V1 签名 + `x-oss-callback` 换 resource_id） |
| `src/tasks.js` | 建会话 / 建任务 / 批量轮询 / 下载 / 历史 / 队列 |
| `src/suite.js` | 电商套图两步流程（AI 写提示词 → 批量出图） |
| `src/models.js` | **模型表、比例尺寸表、场景表、payload 构造（改版时的主要改点）** |
| `src/auth-server.js` | 本机授权服务：登录页 + 一次性授权码（loopback） |
| `src/passport.js` | 官方账号登录接口客户端（扫码 / 密码） |
| `src/login-page.js` | 自建登录页与结果页（对齐官网视觉） |
| `src/args.js` / `src/output.js` | 参数解析 / 输出与着色（stdout/stderr 分离） |
| `src/cli.js` | 命令路由与业务编排 |
| `scripts/check.js` | 零依赖静态自检 |
| `test/` | 单元与 CLI 冒烟测试 |

版本与变更记录见 `CHANGELOG.md`；许可证见 `LICENSE`（MIT + 非官方工具免责声明）。

## 登录

```bash
pwish login
```

命令会在本机 `127.0.0.1` 启动一个**自建登录页**并自动打开浏览器。视觉对齐佐糖官网登录页：

| 微信扫码 | 密码登录 |
|---|---|
| ![微信扫码登录](https://raw.githubusercontent.com/MisonL/pwish-cli/main/docs/screenshots/login-qr.png) | ![账号密码登录](https://raw.githubusercontent.com/MisonL/pwish-cli/main/docs/screenshots/login-password.png) |

支持两种方式：

- **微信扫码**：页面直接展示官方生成的二维码，手机上确认即可；
- **密码登录**：手机号或邮箱 + 密码。

登录凭据只交给本机服务，由它调用官方账号接口换取登录态，密码不保存、不外传。
拿到登录态后页面提示「授权完成」，终端自动继续。

### 为什么是本机页面

网页端的登录态只能由官方接口签发。为了让 CLI 也能正当地登录，本机起了一个临时授权服务，
页面视觉与佐糖官网登录页一致（品牌紫蓝渐变、白卡片、相同输入框规格），
底层复用官方登录接口，不接触任何第三方：

1. `pwish login` 起服务，生成一次性 `state`，打开授权页；
2. 用户在页面上登录 → 本机服务调用官方接口换取 `api_token`；
3. 服务签发一次性授权码（60 秒、单次使用），页面跳回 `/callback`；
4. CLI 校验 `state` 后收下 token，写入配置。

### 其他入口

| 命令 | 场景 |
|---|---|
| `pwish login --no-open` | 不自动开浏览器，只打印授权链接（远程/SSH） |
| `pwish login --port 8765` | 指定回环端口（默认随机） |
| `pwish login --token 'v2,...'` | CI / 无浏览器环境直接给 token |
| `pwish whoami` / `pwish quota` / `pwish logout` | 账号 / 额度 / 退出 |

安全设计：
- 只 `listen` 在 `127.0.0.1`，校验 `Host` 头，防 DNS rebinding；
- `state` 一次性、随机 22 位；二维码、轮询、密码登录、token 回传四个接口都必须带匹配的 `state`；
- 这四个接口还要求 **`User-Agent` 与打开登录页的浏览器一致**，凭据只交接一次（第二次 409），
  二维码轮询 800ms 节流；`/health` 不回显 `state`。本机其他进程即使读到页面拿到 `state` 也换不到 token；
- 授权码一次性、60 秒过期；`token` 走 POST body，登录完成后再以 `Authorization` 头发请求；
- 密码只在一次请求里透传给官方接口，不落盘；
- 凭证存 `~/.config/pwish/config.json`，目录 `0700`、文件 `0600`（先写临时文件再 rename，避免 0644 窗口期）；
- 结果地址只允许 `*.aliyuncs.com` / `*.aoscdn.com` / `*.picwish.cn` 的 https 链接，
  上传授权域名必须是阿里云 OSS，避免服务端返回的地址把请求带到别处。

环境变量：

| 变量 | 作用 |
|---|---|
| `PWISH_TOKEN` | 临时覆盖 token |
| `PWISH_OUT` | 默认输出目录 |
| `PWISH_API_BASE` | 覆盖接口域名（默认 `https://aw.aoscdn.com/app/picwish`） |
| `PWISH_PASSPORT_BASE` | 覆盖账号登录接口域名 |
| `PWISH_CONFIG_DIR` | 覆盖配置目录 |
| `PWISH_DEBUG` | 出错时打印原始响应/堆栈 |
| `PWISH_QUIET` | 等价于 `--quiet`：只输出结果行 |
| `NO_COLOR` / `FORCE_COLOR` | `NO_COLOR=1` 关颜色（管道里默认也不出转义码）；`FORCE_COLOR=1` 强制彩色 |


## 会员与额度反馈

CLI 对会员、算粒、免费额度的处理是「先看再跑、跑完回读」：

- `pwish quota` 一次看全：账号身份（免费 / 会员 + 到期 + 算粒）、各生图模型免费次数、
  设计任务（文生图 / 套图 / 详情图 / AI 图片编辑，共 4 行）、图片工具（抠图 / 变清晰 / 高清修复 /
  商品还原 / 图像扩展 / 图片翻译 / 去褶皱 / 幽灵模特 / 平铺图 / 换背景 / 去水印 / 去杂物 / 上色 /
  格式转换，共 14 项）。
  抠图/变清晰的「剩余」按 `登录赠送总额 - 已用` 计算（`segmentation_login_num` 是常量，
  真实消耗在 `segmentation_used_free_num`）——直接用总额当剩余会永远显示满额、永远拦不住。
  格式转换 / 去水印实测**不扣次数**，表里会标注「实测不扣次数」。
  图像扩展**不是**这类：2026-12-02 复测它按算粒计费（`15546 use count exceed`）。
- **生成前预检**：`gen` / `suite` / 各图片工具在提交前查一次额度。目标额度为 0 时直接拦下并给出可选项，
  例如 `模型 gemini-3：免费次数已用完，可换用还有额度的模型：nano-banana-pro(1)`（只推荐 CLI 真正支持的模型）。
- **跑完回读**：任务结束会打印一行额度，并说明本次到底有没有扣：
  `额度：图片翻译 当前计数 6 次（本次 消耗 1）`、`额度：抠图去背景 当前计数 6 次（站点计数暂未更新…）`。
  第二句不是 bug——额度接口有传播延迟，刚跑完常读到旧值。
- **强制提交**：账号确实还有会员权益、但 CLI 把额度判成 0 时，加 `--force` 跳过预检。
- **错误码可执行**：`CREDIT_NOT_ENOUGH` / `DAILY_LIMIT_EXCEEDED` / `FREE_PREVIEW_LIMIT_EXCEEDED`
  都会说明「能做什么」（换模型、次日重置、升级会员），而不只是一个数字。

额度数据来自 `GET vips/all-free-counts`，字段语义按站点功能对应；无法确认的字段不猜，
在表里显示为 `—`。

`pwish batch` 会在开跑前用当前工具的剩余额度做一次校验：待处理张数超过剩余次数时直接拦下，
避免跑到一半才发现额度不够；**不扣次数的工具（格式转换/去水印）不参与这道校验**。

**额度什么时候恢复？**

站点文案把免费额度写成「每日免费下载权益」，但**实测这些计数并不都按天回补**，因此 CLI 不承诺「次日恢复」：

| 观察 | 数据 |
|---|---|
| 跨天后翻译额度 | 7 → 7（未回补） |
| 跨天后扩图额度 | 0 → 0（未回补） |
| 抠图额度 | `segmentation_login_num` 连续调用始终 10（常量），真实消耗在 `segmentation_used_free_num`（每跑一次 +1） |
| 免费工具 | 格式转换、去水印连跑 3 次计数完全不动（不扣次数）。图像扩展 2026-12-02 复测改为走算粒，原先「0 次也能出图」已失效 |

结论：这些字段混着「当日发放量」「一次性试用余量」等不同口径，接口里也没有下发重置时间戳。
CLI 只做两件事：把非 0 视为可用、把 0 视为不可用（不扣次数的工具一律放行）；恢复时机以站点实际表现为准。
真正带 `DAILY_LIMIT_EXCEEDED`（15030）的报错才是明确的服务端每日限制。

## 退出码

脚本可以据此判断结果（`bin/pwish.js` 统一出口）：

| 码 | 含义 |
|---|---|
| 0 | 成功 |
| 1 | 任务/接口失败、等待超时（含 `pwish login` 等扫码超时）、`task` 里任一 id 找不到；`batch` 批量**有项失败**也是 1 |
| 2 | 参数或用法错误（未知命令、未知选项、缺必填参数、非法枚举值、0 字节/超 20MB 文件、额度预检拦截） |
| 3 | 未登录 / 登录态失效（`PWISH_TOKEN` 无效） |
| 4 | 功能预留未实现（`video` / `shadow` / `collage` / `batch suite` / `batch detail`），调用会说明卡点与替代方案 |
| 7 | 部分成功：**`gen` 部分张失败**；**或**结果已生成但下载失败（打印 URL，`--json` 带 `downloadsFailed`）；**或** `batch` 里有项**部分成功**（`--json` 的 `partial`，例如 `-n 3` 出 1 张坏 2 张）；**或** `history --all` 翻页中断但已取到的条目已保留（`--json` 带 `error.page`）。注意 `batch` 里某项**整体失败**是 **1** 不是 7 |

### 错误码（`--json` 的 `error.code`）

`--json` 下失败一定是 `{"error":{"code","message"}}`，`code` 是稳定契约。
全部 60+ 个码（含义 + 该怎么做）由 CLI 自己描述，**不需要翻文档**：

```bash
pwish help --json | jq '.errorCodes.NO_SELLING'
# { "text": "套图 / 详情图缺少卖点", "fix": "补 --selling \"产品名 + 卖点\"" }
```

`errorCodes` 与源码强制同步：新增一个抛错点却没登记说明，`npm test` 直接红。
这样 agent 拿到任何 `code` 都能查到「重试」还是「改参数」。

`--json` 模式下 stdout 只有一份 JSON，进度与提示都走 stderr，可以直接管道消费。
**命令抛出错误时也输出 JSON**（`{"error":{"code":"NOT_FOUND","message":"…"}}`），退出码不变，脚本无需解析 stderr。
注意 `--json=true` 与 `--json` 等价，`--` 之后的 `--json` 视为普通位置参数。

**`--json` 模式下不打印额度行**（那行是给人看的），但生成类命令的 JSON 载荷里带 `quota` 字段：

```json
"quota": { "before": 10, "remain": 9, "spent": 1, "stale": false }
```

- `spent` 是前后读数差；**`stale: true` 表示站点计数没更新**，此时 `spent=0` 不代表真没扣费
  （实测抠图/格式转换计数常驻不变），别据此断言免费
- 覆盖 `cutout`/`batch <工具>`/`gen`/`batch gen`/`suite`/`detail`

需要全量额度明细时仍可用 `pwish quota --json`。

部分失败不是 `error` 信封，而是各自的正常载荷加非 0 退出码：
`task <id>` 找不到时是 `[{taskId, found:false}]`；`batch` 是
`{total, ok, partial, failed, skipped, results}`——三类互斥且与 `skipped` 之和等于 `total`，
**别只看 `ok` 就当全成了**；`gen -n` 中途建单失败时 `taskIds` 会带出已提交的任务。解析时按命令区分。

## 命令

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

### 保留期：任务详情 1 小时，会话更久

站点对**任务详情只保留 1 小时**（工具、生图的 `task <id>` 都一样），超过后报
「未找到 / 任务已过期」。但**会话记录保留更久**，所以过期后的正确姿势是：

```bash
pwish history                          # 找会话（会话 id 长期有效）
pwish show <conversation_id>           # 会话里的每条 message 与图片 URL
pwish download <conversation_id> -o dir  # 按会话整体重下
```

另外 OSS 图片 URL 本身有签名有效期（约 2 小时），拿到 URL 后尽快下载到本地。

全局开关：`--json`（机器可读）、`-o/--out`（输出目录，默认 `out/`）、`--version`（版本号）、
`--quiet`（只输出结果行）、`--dry-run`（预估消耗，不上传不建任务）、`--force`（跳过额度预检）。

命令别名：`me`=whoami、`credits`=quota、`draw`/`create`=gen、`taotu`=suite、`xiangqing`=detail、
`ls`=history、`dl`=download。

`--mode` 支持 `economy`（默认）与 `stable`。**`gen` 里只有 `gpt-image-2` 与 nano-banana 系列会把
`pattern` 下发给服务端**（gpt-image-1.5 / seedream / flux 传了无效）；**套图 / 详情图无条件下发**，
不受此限制。`stable` 的出图效果与计费差异尚未实测。

## 例子

```bash
# 白底主图
pwish gen "纯白色背景，商品居中占画面85%，柔和影棚光，高细节" -i ./mug.jpg -m gpt-image-2 -r 1:1 -s 2K

# 电商套图：亚马逊，5 个可用场景里的 3 个
pwish suite -i ./mug.jpg --selling "简约白瓷马克杯 350ml，可微波加热" \
  --site amazon --scenes main,selling,material

# 电商详情图：海报 + 卖点 + 细节 三个模块
pwish detail -i ./mug.jpg --selling "简约白瓷马克杯 350ml，可微波加热" \
  --site amazon --scenes poster,feature,detail -o out/detail

# 一次出 3 张备选
pwish gen "白底商品图，柔和阴影" -i ./mug.jpg -n 3 -o out/v1

# 竖图改成 16:9 横版（电商主图 / 详情页头图）
pwish expand ./mug.jpg --to 16:9 -o out/wide

# 服装图：一件衣服 → 幽灵模特 / 平铺图（各一张，可用 --ratio 指定画幅）
pwish mannequin ./dress.jpg --ratio 3:4 -o out/ghost
pwish flatlay ./dress.jpg --ratio 1:1 -o out/flat

# 商品还原：商品图 + 参考图（两张，服务端硬性要求）
pwish whitebg -i ./product.jpg -i ./reference.jpg -o out/clean

# 一个目录里的商品图全部抠成透明底
# 同一张图被重复传入（目录里已包含、又单独写一遍）只处理一次，不会重复扣额度
pwish batch cutout ./photos -o out/cut --concurrency 2

# 同一套提示词，给每张商品图各出一张图
pwish batch gen ./photos --prompt "白底商品图，柔和影棚光" -m nano-banana-pro -o out/gen

# 每张图配不同提示词：每行对应一张，顺序与文件名排序一致
pwish batch gen ./photos --prompt-file prompts.txt -o out/gen

# 中文海报换成英文版（文字替换，版式保留）
pwish translate ./poster.jpg --from CHS --to ENG -o out/en
# 注意：--from auto 服务端不支持（会 task failed），要按实际语种传 CHS / ENG 等

# 商品图：抠透明底 → 换场景背景
pwish cutout ./mug.jpg -o out/cut
pwish bg ./mug.jpg --prompt "浅灰水泥台面，右侧窗光，浅景深" -o out/bg

# 老图修复三连：变清晰 → 上色 → 去水印
pwish restore ./old.jpg -o out/fix
pwish colorize ./old.jpg -o out/fix
pwish dewatermark ./old.jpg -o out/fix
```

## 模型

| key | id | 说明 |
|---|---|---|
| `gemini-3` | 6 | 电商模型 3.0（最强，10-20 算粒/张） |
| `nano-banana-pro` | 72 | 电商模型 2.0 |
| `nano-banana-2-lite` | 61 | 电商模型 1.0（最便宜） |
| `gpt-image-2` | 195 | GPT Image 2（补贴通用模型，3-5 算粒/张） |
| `gpt-image-2-flare` | 89 | GPT Image 2 Flare |
| `gpt-image-1.5` | 190 | GPT Image 1.5 |
| `gpt-image-1` | 83 | GPT Image 1 |
| `gemini-2.5` | 154 | Gemini 2.5 Flash Image |
| `seedream-5-pro` / `-flash` / `5.5` | 78 / 79 / 94 | Seedream 系列 |
| `jimeng-4.5` | 41 | 即梦 4.5 |
| `flux` | 1 | FLUX |

比例：`auto 1:1 2:3 3:2 3:4 4:3 9:16 16:9 970:600`；清晰度：`1K 2K 2K+ 4K`（→ standard/high/super）。

### 场景（`--scenes`）

电商套图支持 5 个场景：`main`(白底主图) `core`(核心卖点图) `selling`(卖点图) `material`(材质图) `person`(模特展示图)。
站点 UI 还有「场景展示图」「多场景拼图」两个选项，其接口参数尚未确认，CLI 暂不支持。

> 注意：场景**参数与请求结构**是按站点接口实现并校验过的，但套图整体**尚未取得真实成功样本**
> （账号算粒为 0，实测会被 `CREDIT_NOT_ENOUGH` 拦下），详见 [未完成验证的功能](#未完成验证的功能需要算粒--会员账号)。

## 接口说明（随站点更新可能变化）

基址 `https://aw.aoscdn.com/app/picwish`，`Authorization: Bearer <passport_api_token>`，
所有请求带 `product_id=482&language=zh`。

| 用途 | 接口 |
|---|---|
| 额度 | `GET vips/all-free-counts` |
| 建会话 | `POST image/conversations` |
| 一句话出图 | `POST tasks/login/image-messages` |
| 批量查任务 | `GET tasks/login/image-messages/batch?task_ids=` |
| 队列 | `GET image/conversations/task-queue` |
| 会话列表/详情 | `GET image/conversations`、`GET image/conversations/{id}` |
| 套图：AI 写提示词 | `POST tasks/login/suite/prompt` → `GET tasks/login/suite/prompt/{task_id}` |
| 套图：出图 | `POST tasks/login/suite` → `GET tasks/login/suite/{task_id}` |
| 套图：推荐场景 | `POST tasks/login/suite/recommend` → `GET tasks/login/suite/recommend/{task_id}` |
| 详情图：写提示词 | `POST tasks/login/suite/prompt`（`from=detail-custom-prompt`） |
| 详情图：出图 | `POST tasks/login/suite`（`from=design-detail`，结果按场景放在 `items`） |
| 抠图 | `POST tasks/login/segmentation` → `GET tasks/login/segmentation/{task_id}` |
| 变清晰 | `POST tasks/login/scale` → `GET tasks/login/scale/{task_id}` |
| 高清修复 | `POST tasks/login/scale-pro` → `GET tasks/login/scale-pro/{task_id}` |
| 商品还原/白底 | `POST tasks/login/external/gem-image-edit` → `GET tasks/login/external/gem-image-edit/{task_id}` |
| 幽灵模特 / 平铺图 | `POST tasks/login/external/gem-image-edit`（`from=ghost-model` / `flat-lay`，`model_type=195`） |
| 去褶皱 | `POST tasks/login/external/remove-wrinkle` → `GET tasks/login/external/remove-wrinkle/{task_id}` |
| 图像扩展 | `POST tasks/login/self-image-expand` → `GET tasks/login/self-image-expand/{task_id}` |
| 图片翻译 | `POST tasks/login/external/image-translate` → `GET tasks/login/external/image-translate/{task_id}` |
| AI 换背景 | `POST tasks/login/background` → `GET tasks/login/background/{task_id}` |
| 去水印 | `POST tasks/login/auto-watermark-image` → `GET tasks/login/auto-watermark-image/{task_id}` |
| 去杂物 | `POST tasks/login/object-refine` → `GET tasks/login/object-refine/{task_id}` |
| 上色 | `POST tasks/login/colorization` → `GET tasks/login/colorization/{task_id}` |
| 格式转换 | `POST tasks/image-conversion` → `GET tasks/image-conversion/{task_id}` |
| 上传授权 | `POST authorizations/oss`（STS，随后 PUT 到 OSS 带 `x-oss-callback` 换 `resource_id`） |

生成结果轮询到 `state=1`（或 `progress=100`）后，`answer[].file` 即图片 URL（OSS 签名约 2 小时有效）。

## Skill

`skill/pwish/SKILL.md` 是为 agent 准备的用法协议（额度预检、模型选择、套图配方、错误码处理、提示词方法论），
已随 npm 包一起发布。安装方式见上文「安装 agent skill」，最简单的是：

```bash
pwish skill --install
```

代理：CLI 用 Node 内置 `fetch`，需要走代理时用 `NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:7890 pwish gen ...`
（Node 24+ 支持；不引入第三方依赖）。

## 未完成验证的功能（需要算粒 / 会员账号）

下面这些功能**没有真实成功样本**——不是没写代码，而是免费账号跑不通，无法验证产出与契约。
按「能不能用」的顺序排列，后面附上需要什么条件才能补完。

| 功能 | 当前状态 | 卡点 | 补完需要 | 对应命令 |
|---|---|---|---|---|
| 电商套图 | 请求结构已实现，**无成功样本** | 放行看免费次数，实际出图按算粒；免费账号必失败 | 有算粒的账号跑一次单场景 | `pwish suite -i 图 --selling "卖点" --scenes main` |
| 电商详情图 | 同上 | 同上 | 同上 | `pwish detail -i 图 --selling "卖点" --scenes poster` |
| 视频生成 | **未封装**（`video` 预留入口） | 账号无视频额度，接口无法实测 | 有视频额度的账号 | `pwish video`（当前直接提示未实现） |
| AI 阴影 | **未封装**（`shadow` 预留入口） | 单张建任务后 `task failed`；批量直接算粒不足 | 会员账号 + 有效参数样本 | `pwish shadow`（当前直接提示未实现） |
| 官方批量套图 | **未封装**（`batch suite` 预留入口） | 只走算粒，免费额度不参与放行 | 算粒充足的账号 | `pwish batch suite 目录`（当前提示改用 `pwish suite` 循环） |
| 拼图 | **未实现**（`collage` 预留入口） | 站点在浏览器 canvas 完成合成，无服务端接口 | 无需账号，需要有人实现本地合成 | `pwish collage`（当前直接提示未实现） |
| `gen --mode stable` | 未实测 | `gen` 里只有 `gpt-image-2` 与 nano-banana 系列会下发 `pattern`（套图/详情图无条件下发） | 对应模型有额度 | `pwish gen "..." --mode stable` |
| 高并发 / 大批量 | 未压测 | 需要足够额度才能跑几十张 | 大额度账号 | `pwish batch cutout 目录 --concurrency 4` |

### 已经真实验证过的部分（**附实测日期**）

「实测」指的是：对线上接口真实上传 → 建任务 → 轮询 → 下载，拿到能打开的结果文件；不只是跑通测试。

| 能力 | 最近一次实测 | 当时的证据 |
|---|---|---|
| `cutout` `upscale` `restore` `bg` `dewatermark` `erase` `colorize` `convert` | 2026-11-26 | 8 个工具全链路跑通（0.2.0） |
| `whitebg`（商品还原/白底） | 2026-11-27 | 939 KB PNG，额度 4 → 3（0.13.0） |
| `translate`（图片翻译） | 2026-11-27 | 版式保留、文字替换成功（0.13.x） |
| `wrinkle` / `mannequin` / `flatlay` | 2026-11-27 | 分别出图，额度 4→3 / 2→0 / 2→1（0.15.0） |
| `expand`（扩图） | 2026-11-29 | 198 KB 正常落盘。**2026-12-02 复测改为走算粒**（`15546 use count exceed`），免费账号已无法使用 |
| `convert` / `dewatermark` 不扣次数 | 2026-11-29 | 连跑 3 次计数不动（0.22.2） |
| `batch gen` | 2026-11-26 | 1 张图 → 1 张成品（nano-banana-pro） |
| `batch <工具>` | **仅本地假服务验证** | 逐张成败/汇总/并发上限都有用例，**未对线上批量跑过** |
| `history` / `show` / `task` / `download` / `queue` / `quota` / `whoami` | 2026-12-01 | 只读命令，每轮审查都复检 |
| `gen`（一句话生图） | **2026-11-25**（早期） | 早期跑通；之后未再复测 |
| `suite` / `detail` | **无成功样本** | 见上表，免费账号必失败 |

**怎么读这张表**：日期就是「这条结论在当时成立」。接口是站点私有的、随时可能变，
超过一个月的结论会慢慢变成「历史记录」而不是「当前事实」——真出问题时以你本机这次运行为准。

> 维护约定：改动了某个工具的参数或结果解析，就把对应行的日期更新掉。
> **不要因为「测试全绿」就去改这个日期**——测试证明的是本地逻辑，不是线上接口还认这个形状。

### 欢迎协助补完（提供额度 / 提 PR）

如果你有**已充值或会员**的佐糖账号，愿意帮忙验证上面任何一项，非常欢迎：

1. 跑对应命令，加 `--json` 便于贴结果，例如：

   ```bash
   pwish suite -i ./product.jpg --selling "保温杯 500ml" --scenes main --json -o /tmp/verify
   pwish detail -i ./product.jpg --selling "保温杯 500ml" --scenes poster --json -o /tmp/verify
   ```

2. 把**命令 + 输出（含 `--json` 结果）+ 结果文件是否正常**发到 issue 或 PR。
3. **务必不要贴 token**：`~/.config/pwish/config.json` 里的 `token`、环境变量 `PWISH_TOKEN`
   都等同于账号凭据；贴之前请确认已删除（输出里不会包含 token，但截图容易带上）。

PR 同样欢迎，尤其是：

- 把某一项预留入口从「提示未实现」变成真实实现（`src/planned.js` 里有每项需要的接口信息与阻塞原因）
- 修正文档里与实测不符的描述（接口无公开文档，字段全靠实测）
- 新增站点上线的新工具

## 已知限制

**能力边界**（没做 / 没验证，不要当成能用）：

- **视频生成未实现**：接口存在（`tasks/login/video-messages`），账号无视频额度，未能实测，因此没有封装。
- **官方批量套图未接入**：`POST tasks/login/suite-batch` 已确认入参结构
  （顶层 `model_type/size/site/country/lang/scene/items[]`，每个 item 必须有 `source_resource_ids`），
  但这个管线**只走算粒**：结构正确时直接返回 `CREDIT_NOT_ENOUGH · insufficient VIP balance`，
  免费额度 `suite_batch` 计数不参与放行。免费账号无法端到端验证，所以不封装；
  CLI 的 `pwish batch suite` 类需求可用现有的 `pwish suite` 循环替代。
- **AI 阴影未接入**：`tasks/login/ai-shadow` 参数已摸清（`bg_color` 必填，否则 `15557 Error color`），
  但单张模式建任务后 `task failed`、批量模式直接算粒不足，同样无法验证产出。
- **`suite` / `detail` 未做端到端验证**：两者的放行闸门是免费次数（`llm_chat_suite` / `llm_chat_detail`），
  但**实际出图按算粒计费**。用 `suite --force` 真跑过一次，服务端返回
  `CREDIT_NOT_ENOUGH · use count exceed`（且提示词那步已经白跑）。所以这两个命令的**请求结构**是按站点接口写的、
  但**产出质量与完整链路没有真实成功样本**；账号有算粒后应优先补验这一项。
- **商品还原需要 2 张图**：`pwish whitebg` 是站点后处理接口，服务端硬性校验 `exactly 2 source images`。
- **AI 试衣没有独立接口**：`virtual-try-on-clothes` 页面是把用户导流进 AI 设计师，计费项叫
  `virtualTryOnOrArt`（会员 12 / 免费 5）。也就是说它等价于「AI 设计师 + 两张参考图（人像 + 衣服）」，
  用 `pwish gen "把第二张图的衣服穿到第一张图的人身上" -i ./person.jpg -i ./shirt.jpg` 走同一条路，
  没有单独的 `tasks/*` 端点可接。
- **拼图同样是前端合成**：`product-collage-maker` 页面里没有建任务接口（只有 `vips/task/deduct`
  的计费埋点），拼接在浏览器 canvas 完成；零依赖约束下 CLI 不做图像合成。
- **套图场景 5/7**：见上文「场景」，「场景展示图」「多场景拼图」不支持。
- **`--mode stable` 未实测**：`gen` 里只有 `gpt-image-2` 与 nano-banana 系列会下发 `pattern`，
  其余模型传了也没用。
- **换背景需要提示词**：`pwish bg` 先用抠图得到透明底，再调背景生成；一次返回 1-4 张候选。
- **去杂物需要蒙版**：`pwish erase` 的 `--mask` 是标注擦除区域的图，CLI 不做画布交互。
- **上传单文件上限 20MB**（CLI 侧保护，超出按参数错误退出码 2）。实际站点限制未逐一验证。
- **上传前会本地体检**：0 字节文件直接报错；开头字节不像常见图片格式只**提醒**不拦截
  （站点能收 TIFF/HEIC 等，不能误杀）。
- **落盘文件名按字节裁剪并保留结尾的时间戳**：超长中文名也不会把 `-工具名-时间戳` 挤掉，
  两次运行不会互相覆盖。

**产品与环境限制**：

- **哪些工具不扣次数**（实测连跑 3 次计数不动）：格式转换、去水印。图像扩展 2026-12-02 复测已改为算粒计费。
  `pwish quota` 会标注「实测不扣次数」，`--dry-run` 也报「预计消耗 0 次」。
- **抠图 / 变清晰的剩余按「登录赠送总额 - 已用」算**：站点给的 `*_login_num` 是常量，
  真实消耗记在 `*_used_free_num`。
- **额度接口有传播延迟**：刚跑完可能读到旧值，所以额度行会写「站点计数暂未更新」而不是断言没扣。
- 免费额度生成的图片**通常带水印**（以站点页面为准）。本地文件名是 CLI 自己拼的
  （`gen` 是时间戳 + task 前缀，工具类是原文件名 + 工具名 + 时间戳），**不含水印标记**，别拿文件名判断有没有水印。
- 结果图片 URL 是签名链接（约 2 小时），过期用 `pwish download` 重新拉：它会重新查询任务，
  拿到服务端当时返回的最新地址；CLI 本身不做签名计算。
- 多图上传走 3 路并发（实测 2 张图从 2.6s 降到 0.5s），返回顺序仍与入参一致；
  同一次命令里重复传同一文件只会真上传一次（按「前缀+路径+大小+mtime」记忆）。
- `--dry-run` 只读一次额度就返回，不做预检拦截；报告里会提示额度不够时正式执行会被拦下。
- 生成任务的轮询容忍偶发查询失败：连续 5 次才放弃，单次网络抖动不会让几分钟的任务作废。
- 接口无公开文档，字段以实测为准；站点改版可能导致失效，`src/models.js` 是模型/比例/场景的单一改点。
