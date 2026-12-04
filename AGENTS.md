# pwish-cli 开发约定

给在这个仓库干活的 agent 看。全局规则见 `~/.dsh/AGENTS.md`，这里只写项目特有的部分。

## 这是什么

佐糖（picwish.cn）AI 设计师能力的命令行封装 + 一个 agent skill。
零运行时依赖、零 devDependencies、无构建步骤：源码就是产物，`npm pack` 出来的东西直接能跑。

## 硬约束

- **Node.js ≥ 20.11**，ESM，只用内置模块。新增依赖需要先证明没有替代方案。
- **不碰真实额度**：任何会扣额度/算粒的命令（`gen` `suite` `detail` `cutout` 等）在开发期一律加
  `--dry-run`。需要真跑时先问，并说明会消耗什么。
- **不写死凭据**：token 只从 `PWISH_TOKEN` 或配置目录读；任何日志、错误、`--json` 里都不能出现 token。
- **输出分两路**：结果走 stdout（`output.js` 的 `say`/`log`/`json`），进度与提示走 stderr。
  `--json` 时 stdout 必须是纯 JSON，一个字符都不能多。

## 门禁

提交前跑：

```bash
npm run verify   # = check + format:check + test + pack:size，与 CI 四步一致
```

- `scripts/check.js` 静态自检：语法、未使用 import、硬编码凭证、输出层规范
- `scripts/check-version.js`：`package.json` / `VERSIONING.md` / changelog 版本一致
- `scripts/format-check.js`：行宽 140（中文按 2 列）、无 tab、LF、末尾换行
- `scripts/pack-size.js`：包体积上限 300 kB

测试有一条硬规矩：**测试隔离**。`test/setup.js` 会把 `PWISH_CONFIG_DIR` 指到临时目录并清掉
`PWISH_TOKEN`，所以本地跑等于 CI 跑。**不要绕过它**——过去有用例靠开发机的真实登录态在本地过、
到 CI 就 `NO_TOKEN` 变红。需要真实配置的用例自己覆盖环境变量。

改了行为就改测试；关键修复要先让测试红一次（变异验证），光说"改坏会变红"不算。

## 发布

标准顺序，任何一步失败就停：

```bash
npm run verify
# 更新 CHANGELOG.md（Keep a Changelog 分类）与 README/SKILL 里受影响的描述
npm version <x.y.z> --no-git-tag-version
git add -A && git commit -m "fix: ...（x.y.z）"
git tag -a vX.Y.Z -m "pwish-cli X.Y.Z"
git push origin main && git push --tags
npm publish
gh release create vX.Y.Z --title "vX.Y.Z" --notes-file <changelog 摘录>
npm i -g pwish-cli@X.Y.Z           # 从 registry 装一遍验证
cp -R skill/pwish/. ~/.agents/skills/pwish/   # skill 与包内的一致
```

发布后盯 CI：Ubuntu × Node 20/22/24 + windows-latest 四个 job 全绿才算完。
Windows 任务必跑——路径分隔符、`npm.cmd`、文件权限位只有它能暴露（历史上有三次只有 Windows 红）。

## 文档结构

- `README.md` ≤ 200 行，只放定位、快速开始、退出码表、文档索引
- `docs/*.md` 放细节：安装与升级、登录、命令、例子、模型、额度、错误码、接口、验证状态、限制、开发
- `skill/pwish/SKILL.md` 是给 agent 的用法协议（额度预检、模型选择、套图配方、错误码处理）
- `CHANGELOG.md` 给用户看；更早的记录在 `CHANGELOG-archive.md`（不进包）

改了行为要同时看三处：README（描述）、SKILL（agent 用法）、docs（细节）。有测试盯着
`docs/models.md` 与源码常量的一致性，改 `src/models.js` 时别忘。

## 改哪里

| 要改什么 | 改哪 |
|---|---|
| 模型、比例、清晰度、套图场景 | `src/models.js`（单一改点） |
| 新增图片工具 | `src/tools.js` + `src/registry.js` + `src/help.js` 的命令目录 |
| 新增命令 | `src/cli.js` 的 `cmdX` + `src/help.js` 的 catalog（有测试比对两者） |
| 错误码含义 | `src/errors.js` 的 `ERROR_CODES`（有测试强制与源码同步） |
| 预留入口的卡点说明 | `src/planned.js` |
| 站点接口变化 | `src/api.js` / `src/tasks.js` / `src/suite.js` |

## 诚实边界

`docs/verification.md` 记录每个功能「有没有真实成功样本」和最后实测日期。
**测试全绿不等于线上能用**——测试证明的是本地逻辑，接口是站点私有的、随时可能变。
不要因为测试过了就去更新实测日期。

当前无成功样本：`suite` / `detail`（免费账号必被算粒拦下）、`video` / `shadow` / `collage`
（预留入口）。`batch <工具>` 只做过本地假服务验证。
