# pwish

**佐糖 AI 设计师的命令行出图工具。** 一句话出电商图、商品图成套出图，结果自动下载到本地。

<p>
  <a href="https://www.npmjs.com/package/pwish-cli"><img alt="npm" src="https://img.shields.io/npm/v/pwish-cli?color=5555FF"></a>
  <a href="https://github.com/MisonL/pwish-cli/actions"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/MisonL/pwish-cli/ci.yml?branch=main"></a>
  <img alt="node" src="https://img.shields.io/node/v/pwish-cli">
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <img alt="deps" src="https://img.shields.io/badge/dependencies-0-brightgreen">
</p>

![本机登录页](https://raw.githubusercontent.com/MisonL/pwish-cli/main/docs/screenshots/login-qr.png)

```bash
npm i -g pwish-cli
pwish --version
# pwish <version>

pwish login                                   # 本机登录页，微信扫码或账号密码
pwish gen "白底商品图，柔和影棚光" -i ./mug.jpg   # 出图并自动下载
# ✓ 完成 1/1 张  会话: <id>
#   out/2026-12-04T18-30-12-345-task1a2b3c4d.png (312 KB)

pwish suite -i ./mug.jpg --selling "白瓷马克杯 350ml" --scenes main,selling
```

> [!WARNING]
> 非官方工具：账户额度的消耗、图片水印与内容合规规则由佐糖账号与站点政策决定。

## 能做什么

| | |
|---|---|
| **一句话出图** | 支持参考图、模型、比例、清晰度、张数与经济/稳定模式 |
| **电商套图** | 商品图 → AI 写场景提示词 → 白底/卖点/材质/模特成套出图 |
| **电商详情图** | 商品图 + 卖点 → 海报/亮点/卖点/细节/生活/多场景/尺寸模块图 |
| **图片工具** | 抠图、变清晰、高清修复、商品还原/白底、图像扩展、图片翻译、AI 换背景、去水印、去杂物、上色、去褶皱、格式转换 |
| **服装图** | 幽灵模特（服装 3D 图）、平铺图（俯拍铺平） |
| **批量处理** | 对目录里的图片批量跑同一工具或批量生图，逐张报告成败 |
| **成本预估** | `--dry-run` 只报告计划与预计消耗，不上传、不建任务、不扣额度 |
| **结果管理** | 任务查询、历史会话、队列状态、过期链接重下 |
| **零依赖** | 只用 Node 内置模块，运行时依赖 0 个；包约 196 kB（上限 300 kB，`npm run pack:check` 实测） |

## 安装

```bash
npm i -g pwish-cli
pwish --version
```

Node.js **≥ 20.11**。也可免安装运行：`npx -y pwish-cli --version`。
agent skill 随包发布，`pwish skill --install` 安装。详见 [安装与升级](https://github.com/MisonL/pwish-cli/blob/main/docs/install.md)。

## 常用命令

```bash
pwish whoami / quota / models         # 账号、额度、模型表
pwish gen "提示词" -i 参考图 -n 2      # 出图（-m 模型 -r 比例 -s 清晰度）
pwish suite -i 商品图 --selling "卖点"  # 电商套图
pwish detail -i 商品图 --selling "卖点" # 电商详情图
pwish cutout / upscale / restore 图    # 单图工具，一次一张
pwish batch cutout ./photos -o out/cut # 批量，逐张报成败
pwish history / show / task / download # 历史与重下
```

完整命令、参数与例子见 [命令](https://github.com/MisonL/pwish-cli/blob/main/docs/commands.md) 和 [例子](https://github.com/MisonL/pwish-cli/blob/main/docs/examples.md)。

## 退出码

`bin/pwish.js` 统一出口，脚本据此判断结果：

| 码 | 含义 |
|---|---|
| 0 | 成功 |
| 1 | 任务/接口失败、等待超时（含 `pwish login` 扫码超时）、`task` 里任一 id 找不到；`batch` 某项**整体失败**也是 1 |
| 2 | 参数或用法错误（未知命令/选项、缺必填、非法枚举值、0 字节或超 20MB 文件、额度预检拦截） |
| 3 | 未登录 / 登录态失效（`PWISH_TOKEN` 无效） |
| 4 | 功能预留未实现（`video` / `shadow` / `collage` / `batch suite`），会说明卡点与替代方案 |
| 5 | 额度不足：本地预检没过（`QUOTA_EXCEEDED`）或服务端回算粒/次数不足（`CREDIT_NOT_ENOUGH`、`DAILY_LIMIT_EXCEEDED`）。改参数重试没用，换模型、等次日或升级会员 |
| 7 | 部分成功：`gen` 部分张失败；处理清单写入失败（图片成功但下次重跑会重复扣额度）；结果已生成但下载失败（打印 URL，`--json` 带 `downloadsFailed`）；`batch` 某项**部分成功**（`--json` 的 `partial`）；`suite`/`detail` 有场景没出图（`--json` 带 `missingScenes`）；`history --all` 翻页中断但已取到的条目已保留 |
| 130 | 被 Ctrl-C 中断。已建任务会列在 stderr；`--json` 下 stdout 输出 `{"error":{"code":"INTERRUPTED","taskIds":[…]}}` |
| 143 | 被 SIGTERM 终止（容器、CI、`timeout` 命令常用）。处理方式同 130，只是退出码按惯例分开 |

`--json` 下失败一定是 `{"error":{"code","message"}}`，`code` 是稳定契约，可用
`pwish help --json | jq '.errorCodes'` 查全部含义。错误码与部分成功的完整说明见
[错误码](https://github.com/MisonL/pwish-cli/blob/main/docs/error-codes.md)。

## 文档

| 文档 | 内容 |
|---|---|
| [安装与升级](https://github.com/MisonL/pwish-cli/blob/main/docs/install.md) | npm / npx / agent skill；自动升级的行为约定 |
| [登录](https://github.com/MisonL/pwish-cli/blob/main/docs/login.md) | 本机登录页、OAuth 形态授权码、安全设计与环境变量 |
| [命令](https://github.com/MisonL/pwish-cli/blob/main/docs/commands.md) | 全部命令与参数；任务 1 小时保留期 |
| [例子](https://github.com/MisonL/pwish-cli/blob/main/docs/examples.md) | 常见电商场景的完整命令 |
| [模型](https://github.com/MisonL/pwish-cli/blob/main/docs/models.md) | 模型表、比例、清晰度、套图场景 |
| [会员与额度](https://github.com/MisonL/pwish-cli/blob/main/docs/quota.md) | 额度语义、预检、回读、恢复时机 |
| [错误码](https://github.com/MisonL/pwish-cli/blob/main/docs/error-codes.md) | `--json` 的 `error.code` 全表 |
| [接口说明](https://github.com/MisonL/pwish-cli/blob/main/docs/api.md) | CLI 调用的站点接口（随站点更新可能变化） |
| [验证状态](https://github.com/MisonL/pwish-cli/blob/main/docs/verification.md) | 哪些功能真跑通过、哪些没有成功样本 |
| [已知限制](https://github.com/MisonL/pwish-cli/blob/main/docs/limits.md) | 能力边界与产品限制 |
| [开发与测试](https://github.com/MisonL/pwish-cli/blob/main/docs/development.md) | 门禁、测试策略、源码文件职责 |

## 验证状态

功能按「有没有真实成功样本」分三级：真跑通过（附实测日期）、无成功样本、仅本地验证。
**不要默认都能用**——`suite` / `detail` 在免费账号上必被算粒拦下，`video` / `shadow` / `collage`
是预留入口。

完整清单、每个功能的实测日期与补完条件见
[验证状态](https://github.com/MisonL/pwish-cli/blob/main/docs/verification.md)（唯一来源，
别在这里再抄一份）。如果你有算粒充足的账号，欢迎帮忙补验。

## 参与

- 有会员/算粒账号：按 [验证状态](https://github.com/MisonL/pwish-cli/blob/main/docs/verification.md) 里的命令跑一次，把输出贴到 issue
- 提 PR：`src/planned.js` 记录了每个预留入口缺什么；接口字段无公开文档，全靠实测
- **不要贴 token**：`~/.config/pwish/config.json` 里的 `token` 等同于账号凭据
- 报安全问题走 [SECURITY.md](https://github.com/MisonL/pwish-cli/blob/main/SECURITY.md) 的私密渠道，别开公开 issue

## License

MIT，见 [LICENSE](LICENSE)。非官方工具，与佐糖官方无隶属关系。
