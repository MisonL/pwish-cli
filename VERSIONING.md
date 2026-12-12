> 发布标签：`vX.Y.Z`（从 v0.7.0 开始补打，历史版本以 CHANGELOG 为准）。
> 每次发版执行 `git tag -a vX.Y.Z -m "pwish-cli X.Y.Z" && git push --tags`。

# 版本与发布管理

## 版本格式

遵循 [Semantic Versioning 2.0.0](https://semver.org/lang/zh-CN/)：`MAJOR.MINOR.PATCH`。

| 变化类型 | 规则 | 例子 |
|---|---|---|
| PATCH | 向后兼容的 bug 修复 | 0.2.0 → 0.2.1 |
| MINOR | 向后兼容的新功能 | 0.2.0 → 0.3.0 |
| MAJOR | 不兼容的 API/行为变更 | 0.2.0 → 1.0.0 |

当前阶段所有版本均 < 1.0.0，表示接口非官方、可能随站点变化。

## 发布流程

这份是唯一的发布流程，别在别处再写一套。

1. **改代码**，确保 `npm run verify` 全绿（自检 + 版本一致性 + 格式 + 全部测试 + 包体积）。
2. **更新 CHANGELOG.md**：在 `[Unreleased]` 之下写新版本段落（`## [X.Y.Z] - YYYY-MM-DD`），标注日期。
   分类用 Keep a Changelog 的六类：Added / Changed / Deprecated / Removed / Fixed / Security。
3. **升版本号**：`npm version patch|minor|major --no-git-tag-version`（`npm version` 默认会自己
   打 tag，与手动 `git tag` 二选一，别两边都打）。
4. **提交并推送 main**：`git add -A && git commit`，然后 `git push`。**这一步先不要打 tag。**
5. **发布**：`npm publish`（`prepublishOnly` 会自动再跑一遍 verify）。
   **verify 看退出码，别 grep `✓`**：只匹配成功行会把失败那一行滤掉——
   0.34.38 就是这么让 tag 先跑在了 publish 前面，结果 tag 指着个从未发布的提交。
5b. **发布成功后再打 tag**：`git tag -a vX.Y.Z && git push origin refs/tags/vX.Y.Z`。
   这样 tag 永远指向真正发布出去的那个提交；已经推上去的 tag 一律不移动、不删除，
   发错了就补一个小版本（见 0.34.38 / 0.34.39）。
6. **等 registry 真有这个 tarball 再装**：`npm publish` 成功不代表立刻能装，CDN 同步要几分钟
   （实测每次要轮询十几到二十次）。先探测
   `curl -s -o /dev/null -w "%{http_code}" https://registry.npmjs.org/pwish-cli/-/pwish-cli-X.Y.Z.tgz`
   拿到 200，再 `npm i -g pwish-cli@X.Y.Z && pwish --version`。没等就装会拿到 404，
   误判成"发布失败"。
7. **建 GitHub Release**：说明写这版有什么、修了什么、怎么升级，别只贴 commit 列表。
8. **同步 skill 安装副本**：`cp -R skill/pwish/. ~/.agents/skills/pwish`。
9. **确认 CI**：Ubuntu 20/22/24 + windows-latest 四个 job 全绿才算完。Windows 必看——
   路径分隔符、`npm.cmd`、文件权限位只有它能暴露。

## 禁止事项

- 不要把 token、用户 ID、本机绝对路径（`/Users/...`、`C:\Users\...`）写进代码、测试或文档。
  测试用例里的 token 必须是明显占位符（如 `v2,10000001,482,deadbeef`）。
- 不要在文档里描述接口获取方式的实现细节。
- 不要跳过 `verify`；CI 会在 Ubuntu 上跑 Node 20 / 22 / 24，另有 windows-latest 任务跑同一套门禁。
- 不要手动改 `package.json` 的版本却不写 CHANGELOG：`npm run check` 里的版本一致性检查会直接失败。

## 已发布版本

见 CHANGELOG.md 或 `npm view pwish-cli versions`。
