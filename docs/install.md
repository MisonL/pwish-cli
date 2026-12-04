# 安装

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
