# 安装与升级

从 npm 安装（推荐）：

```bash
npm i -g pwish-cli
pwish --version
```

无需登录 npm；Node.js **≥ 20.11**（使用内置 `fetch`；测试与脚本用到 `import.meta.dirname`）。**无第三方运行时依赖。**

也可以免安装直接运行：`npx -y pwish-cli --version`。

## 安装 agent skill

skill 已随 npm 包一起发布，**不需要单独下载仓库**：

```bash
pwish skill --install    # 安装到 ~/.agents/skills/pwish/SKILL.md
```

其它用法：

| 命令 | 作用 |
|---|---|
| `pwish skill` | 查看安装说明（加 `--json` 返回结构化状态：内置路径、安装目标、是否已安装） |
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
- `CI=true` 或 `PWISH_NO_AUTO_UPGRADE=1` 时完全跳过。这两个开关按**布尔白名单**解析：
  `1/true/yes/on` 算开，`0/false/no/off` 算关，其他值当没设——写 `=0` 不会反而把升级关掉
- 安装固定从 `registry.npmjs.org` 拉（与查版本同源），并禁用 npm 安装脚本
  （`ignore-scripts`）：本包零依赖零脚本，禁掉没有代价；不这么做的话，
  项目级 `.npmrc` 就能把安装指到别的源并执行脚本
- 子进程的工作目录隔离到临时目录，读不到当前仓库的 `.npmrc`
- 以 root 运行（`sudo pwish`）时不自动升级。Windows 上没有 `geteuid`，**识别不出「以管理员
  身份运行的普通账户」**，所以这条保护在 Windows 的提权终端里不生效——那里 `npm i -g` 的
  默认 prefix 在用户目录下（`%APPDATA%\npm`），本来也不需要提权；真把 prefix 指到 Program Files
  时，无人值守安装会失败并留下日志，不会静默改系统目录
- 多个 pwish 进程同时结束时只会有一次真正安装（配置目录下的 `upgrade.lock`）
- Windows 下用 `npm.cmd` 后台安装（不会弹控制台窗口），缓存目录与配置目录一致（`%USERPROFILE%\.config\pwish`）
