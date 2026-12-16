# 开发与测试

```bash
npm run verify   # = check + format:check + test + pack:check（与 CI 四步一致）
npm run check    # 自检：语法 / 未使用 import / 硬编码凭证 / 输出层规范
npm test         # node --test，487 个用例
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
| `src/detail.js` | 电商详情图：按场景写提示词 → 逐模块出图 |
| `src/tools.js` | 14 个单图工具的实现（上传 → 建任务 → 轮询 → 下载） |
| `src/quota.js` | 会员 / 算粒 / 免费额度映射（字段语义不确定的一律显示 `—`） |
| `src/config.js` | 配置目录、token 读写、原子落盘（目录 0700、文件 0600） |
| `src/net.js` | HTTP 出口；测试用 `setFetch()` 注入假实现，业务代码不替换 |
| `src/upgrade.js` | 自动升级：24 小时缓存、后台安装、失败静默、日志落配置目录 |
| `src/filename.js` | 文件名消毒与时间戳（服务端返回的 scene/task id 不可信） |
| `src/imagebytes.js` | 下载内容魔数校验（拦住 HTTP 200 的错误体变成「假图片」） |
| `src/planned.js` | 预留入口的卡点说明（`video` / `shadow` / `collage`） |
| `src/args.js` / `src/output.js` | 参数解析 / 输出与着色（stdout/stderr 分离） |
| `src/cli.js` | 命令路由与业务编排 |
| `scripts/check.js` | 零依赖静态自检 |
| `scripts/format-check.js` | 行宽、缩进、行尾、末尾换行（含 `docs/` 与 `AGENTS.md`） |
| `scripts/pack-check.js` | 发布包守卫：体积上限、README「包约 N kB」一致性，以及**按 npm 的 files 清单拼出的产物能不能跑**（version / help --json / skill 安装 / 无 token 的纯 JSON 失败路径） |
| `test/setup.js` | 测试隔离：切配置目录、清 `PWISH_TOKEN` |
| `test/` | 单元与 CLI 冒烟测试 |

### 代码风格约定

- 导入分两组：`node:` 内置模块在前，本地 `./` 模块在后；组内不强求字母序
- 注释写「为什么」，不写「做了什么」；`//` 后留一个空格
- 字符串统一双引号，**只有内容本身含双引号时**才用单引号
- 不用 emoji；缩进两个空格（`format-check` 覆盖行宽、tab、行尾与末尾换行）

`.github/workflows/codeql.yml` 跑 JS/TS 的 security-and-quality 规则集（push / PR / 每周一次）。
**处理规矩**：`src/` 与 `scripts/` 的告警要么修掉、要么在告警页按「误报」写明技术理由；
`test/` 的告警一律按「仅在测试中使用」关闭——本地假服务本来就要按子串匹配 URL、
往对象里写远端键名，那不是生产路径。新增告警不要放着不管：堆到几十条就没人看了。

版本与变更记录见 `CHANGELOG.md`；许可证见 `LICENSE`（MIT + 非官方工具免责声明）。
