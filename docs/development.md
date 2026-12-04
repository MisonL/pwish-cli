# 开发与测试

```bash
npm run verify   # = check + format:check + test + pack:size（与 CI 四步一致）
npm run check    # 自检：语法 / 未使用 import / 硬编码凭证 / 输出层规范
npm test         # node --test，385 个用例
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
