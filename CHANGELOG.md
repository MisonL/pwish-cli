# Changelog

本项目所有重要变更均记录于此。格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

更早的版本（0.1.0 – 0.23.2）在 [CHANGELOG-archive.md](./CHANGELOG-archive.md)，保留完整历史但不进 npm 包（当前版本记录已占包体积的一半以上）。

## [Unreleased]

### Changed

以下两条是**仓库层面的操作记录**（2026-12-05 已完成），不改变包内行为，
因此不会随某个版本「发布」，记在这里是为了让处置有据可查：

- 仓库的 Social preview 已在 Settings 里设置完成：`og:image` 现在指向
  `repository-images.githubusercontent.com/1471515753/...`（1280×640），
  分享链接会显示登录页预览图，不再是 GitHub 自动生成的模板
- GitHub secret scanning 告警 #1 已标记为 wont fix：`src/passport.js` 里的
  `wxd6d7038d8f2449ea` 是佐糖官网首页明文可见的微信**开放平台 AppID**（公开标识符，
  出现在授权 URL 里），不是 AppSecret；本项目既没有对应密钥也没有轮换权限。
  处置理由写在告警的 resolution comment 里，随时可重开

## [0.34.19] - 2026-12-09

修 CI：Windows 红，Ubuntu/macOS 全绿。

### Fixed

- `test/signals.test.js` 的信号用例在 Windows 上跳过。Windows 的 `child.kill()` 走
  `TerminateProcess`，进程被直接终止、JS 里的信号处理函数根本不执行，退出码是 `null`
  而不是 143/130。这不是代码缺陷，是**平台不可测**——真实场景里 Windows 的 Ctrl-C
  产生 SIGINT，处理逻辑照样生效。跳过原因写在 `skip` 字段里，不装成通过

0.34.18 的**功能代码没有问题**（信号处理、`--version` 快路径都在），坏的只是那两条只在
Windows 上才会失败的测试断言。

## [0.34.18] - 2026-12-09

第三轮：把剩下能优化的都做了。先量再改，没量到问题的地方不动。

### Changed

- **`--version` 走快路径**：以前要先加载整张模块图（实测 147ms）才打印版本。
  现在只读 `package.json`，同机实测 658ms → 465ms（省掉模块图加载，node 自身启动占大头）
- **接 SIGTERM**：以前只处理 SIGINT。容器、CI、`timeout` 命令发的是 TERM，
  进程会被内核直接杀掉，已建任务 id 一条都打不出来，用户只能重跑——那会二次扣费。
  现在 TERM 与 INT 同一套处理，退出码按惯例分开：INT = 130、TERM = 143

### 量过但不改的

- **模块图再拆**：`src/cli.js` 整图 147ms，node 自身启动 520ms（本机）。
  拆 `help`/`models` 的收益被启动噪声淹没，跨命令懒加载要动入口和十几个调用点，
  风险大于收益
- **测试墙钟**：416 用例 34s，没有可省的固定等待
- **429 处理**：已经按 `Retry-After` 等，不是固定间隔
- **批量的 `precheckImages`**：只 `stat`，不读文件体
- **`history --all`**：已封顶 20 页

### 测试

新增 `test/signals.test.js`：SIGTERM/SIGINT 退出码、`--version` 快路径。
信号测试改成「等服务端真收到请求再发信号」——按固定毫秒发信号时，慢机器上 node
还没启动完，信号先到，测的其实是操作系统。

验证：三处变异全红（去掉 SIGTERM 处理、TERM 也用 130、版本号硬编码）。

## [0.34.17] - 2026-12-09

第二轮全面评审（源码 + 本机安装）。这轮重点查了「已发布包是否等于仓库」和「提交历史」，
并复审上一版新写的流式下载代码，挖出一个自己引入的缺陷。

### Fixed

- **流式下载的短写（真实 bug）**：`fs.writeSync` 返回实际写入字节数，可能小于缓冲区长度。
  上一版直接调用并忽略返回值——短写时会**静默丢字节**，文件比预期短、图片损坏，而且
  `total` 按读到的字节算，落盘大小对不上却不报错。改成 `writeAllSync` 循环补齐
  （写函数可注入，否则 `node:fs` 属性不可重定义、没法测短写）

### Changed

- CI 加 `permissions: contents: read`：跑测试和打包只需要读代码

### 文档

- 0.34.16 发布后仓库又修了 README 的包体积（157 kB），但已发布的 tarball 里仍是旧数字，
  npm 页面会显示错值。这版把修正带上

评审结论（未改动的部分）：已发布 0.34.16 的 `src/` `bin/` `skill/` 与仓库 HEAD 逐文件零差异；
提交历史里的 8 处 token 形态全部是测试假值与文档示例（`10000001` / `deadbeef` / `xxxx`），
没有真实凭据。

## [0.34.16] - 2026-12-08

把评审里剩下的 P3 也做完了。这版之后没有已知未处理的优化项。

### Changed

- **下载改成边下边写盘**：以前把整张图读进内存（单文件上限 50MB），`batch --concurrency 4`
  峰值约 200MB；现在只保留开头 64 字节做格式魔数校验，其余直接写临时文件，内存占用与并发数
  基本无关。超限时立刻 `reader.cancel()` 断开，不留半截文件
  - 不支持硬链接的文件系统（SMB/exFAT）改用 `copyFileSync(COPYFILE_EXCL)` 落盘，
    仍然保证不覆盖
  - 删掉了不再使用的 `readBodyCapped`

### Fixed

- **重试退避加抖动（±20%）**：`batch` 的 4 个 worker 同时失败时会同一秒重试，
  把限流再撞一次；下载重试与轮询重试都改成带抖动的间隔

### 文档

- `docs/limits.md` 里「并发下载内存峰值约 200MB」的说法已随流式落盘失效，改成实际行为

验证：四处变异全红——流式写入被去掉、超限不 cancel、指纹忽略内容变化、抖动退化成常数；
415 个用例全绿。

## [0.34.15] - 2026-12-08

补上最后一个未修的 P2：**中断后重跑会重复扣额度**。这是新功能，不是修复。

### Added

- `batch <工具>` 与 `batch gen` 支持 `--skip-existing`：批量每次成功都会往本地清单记账
  （配置目录下的 `manifests/`，按输出目录哈希分文件），带这个开关重跑时跳过已成功处理过的
  输入，不再提交任务、不再扣额度。`--json` 里 `skippedExisting` 是跳过数
- 判断依据是「工具 + 真实路径 + 大小 + 修改时间」：文件改过就算新输入，会重新处理；
  只记**成功且完整**的，失败与部分成功的仍会重跑
- `batch gen` 过滤时输入与提示词同步剪，`--prompt-file` 的行不会错位（有测试钉住）

设计取舍：

- **总是记账，只在加开关时跳过**。反过来（只有带开关才记账）会让功能在最需要的场景失效：
  用户没加开关就跑、中途 Ctrl-C，重跑时清单是空的，什么都跳过不了
- **清单不放输出目录**。输出目录是用户要拿走的成品，塞一个隐藏文件会让 `readdirSync`
  数文件数的脚本突然多一个，打包上传也会带上它。放到 `~/.config/pwish/manifests/`，
  按 `sha256(输出目录)` 分文件
- 清单在整批结束后才落盘；Ctrl-C 属于「已成功但没记账」，下次仍会重跑——宁可多花一次，
  也不要漏掉一张图

验证：四处变异（不跳过 / 不记账 / 提示词错位 / 指纹忽略内容变化）全部变红；412 个用例全绿。

## [0.34.14] - 2026-12-07

全命令面与输入边界扫描（34 个命令 × 缺参/`--json`/`--help`，外加 24 组畸形输入）没有发现
崩溃或契约外退出码。这版修的是扫描过程中由上一版**新引入**的一处不一致。

### Fixed

- **`help --json` 的退出码表补上 130**：0.34.13 把 Ctrl-C 中断写进了 README 和
  `docs/error-codes.md`，却漏了 `help --json`——按 help 判断的脚本会不知道中断也是一种结束。
  同时补了一条双向比对测试（README ↔ `help --json`），只在一边改会红
- 该测试的退出码排序加了数值比较器：`sort()` 默认按字符串排，130 会排到 2 前面，
  断言会以一种很容易被误读成「集合不对」的方式失败

### 文档

- `AGENTS.md` 与 `docs/verification.md` 记下**长期决定**：不跑任何需要算粒的命令，
  也不要在汇报里再提。`suite` / `detail` 无真实样本是长期空档，不是待办

## [0.34.13] - 2026-12-07

对「套图 / 详情图 / 批量编排」做了独立评审（这个模块此前只有结果解析单测）。
没有 P0。三条 P1 全是**扣了额度却拿不到线索**的路径，已修。

### Fixed

- **建单即登记任务 id**：只有 `gen` 路径登记过，套图、详情图、图片工具的建单从不登记。
  结果是批量跑到一半按 Ctrl-C，CLI 会告诉你「没有已创建的任务」——而任务确实在服务端跑、
  额度确实扣了。现在收敛成共享的 `pollTracked()`，四条路径统一登记；成功或终态失败后摘掉，
  超时的任务留在清单里（它可能还在跑）。另加源码守卫测试，新增任务路径绕过它会直接红
- **超时时把最后一次状态带出来**：`pollTask` 抛超时不再只丢一句文案，`err.payload` 带着
  服务端已返回的部分结果，`err.taskId` 带着 id，上层才有机会捞回已生成的图
- **套图 / 详情图少回场景不再静默成功**：请求 6 个只回 4 个时，以前打「完成 4 张」、退出码 0，
  脚本以为整套齐了（额度是按 6 个扣的）。现在 `--json` 带 `missingScenes`，退出码 7
- **批量部分失败时不再吞掉下载失败清单**：`return 1` 在打印 `downloadsFailed` 之前返回，
  混合批次里那批签名 URL（约 2 小时失效）一条都不显示。现在先打印再决定退出码
- **批量 `gen` 轮询中断时保留已完成的图**：`waitForTasks` 抛错时 `err.done` 里已有完成的任务，
  批量路径原来直接冒泡丢掉，单图 `gen` 却会取回——现在一致
- **建单数不足算部分成功**：`-n 3` 只建出 2 个、或 `suite` 少场景时，退出码 7 而不是 0；
  `gen -n` 的分母改成「用户要的张数」，不再是「成功建出来的张数」
- **批量轮询遇 401/403 立刻停**：与 `pollTask` 共用同一份 fatal 判定，不再白等 5 轮
  并给出「任务可能已完成」这种把原因带偏的提示
- **建单请求超时给出歧义提示**：POST 超时无法区分「服务端没收到」和「建了但回包丢了」，
  现在错误里明确提示先 `pwish history` 确认，别直接重跑（二次扣费）
- **`--no-plan` 且没给卖点在本地拦下**：以前把空卖点直送服务端，上传+建单（扣额度）后才被拒
- **Ctrl-C 的 `--json` 输出**：以前直接 `exit(130)`，stdout 一个字符都没有，脚本会拿到空串。
  现在输出 `{"error":{"code":"INTERRUPTED","taskIds":[…]}}`，退出码 130 写进 README 表
- 批量工具的输出目录只解析一次：每个 worker 各自 `ensureOutDir` 会共用同一个探针文件互相
  truncate/rm

验证：注入「缺场景不报」「`--no-plan` 不拦」「批量轮询不快速失败」「套图绕过 pollTracked」
「超时不带 payload」五处变异全部变红；405 个用例全绿。

## [0.34.12] - 2026-12-07

纯测试修复，包内代码与 0.34.11 完全一致。发这一版是为了让 `v0.34.11` 之后
「签出 tag 跑测试」不再在 Windows 上失败。

### Fixed

- 0.34.11 里新增的「配置损坏时先备份」用例用子进程执行
  `import("D:\...\config.js")`；Windows 的 ESM loader 只接受 `file/data/node`
  三种 scheme，绝对路径必须是 `file://` URL，于是 CI 的 windows job 红了，而 Ubuntu
  三个版本全绿。改用 `pathToFileURL().href`

## [0.34.11] - 2026-12-07

上一版列出的「已知但未处理」项全部处理完。这版之后没有已知未修的安全项。

### Security

- **结果地址不允许指定端口**：白名单是「可注册域后缀」，`https://picwish.cn:6379/` 仍是 https
  却打的是别的服务；现在只接受默认端口
- **`PWISH_API_BASE` 必须是 https**（仅本机回环可用 http）：这个地址上会带
  `Authorization: Bearer <token>`，原来 `http://` 会让 token 明文上路
- **`show` / `download` 的 id 做形状校验**：id 直接拼进 URL path，`../../vips/all-free-counts`
  会被 URL 规范化后打到同一 host 的另一个接口（带 Bearer）
- **上传 key 的 `.` / `..` 段直接拒绝**：URL 规范化会改写实际路径，导致签名与实际请求不一致
- **配置文件损坏时先备份再重写**：原来 `saveConfig` 解析失败就按空配置重写，
  走 `login --token` 这类不经过 `loadConfig` 的路径时，用户会在毫无提示的情况下丢掉原配置

### Fixed

- **升级开关按布尔白名单解析**：`PWISH_NO_AUTO_UPGRADE=0` / `=false` 不再反而把升级关掉，
  `PWISH_ALLOW_LOCAL_UPGRADE=true` 现在生效
- **并发升级加锁**：读缓存 → 判断 → spawn → 写缓存之间没有互斥，两个 pwish 进程同时结束
  会各装一遍，npm 在同一 prefix 下并发安装会互相覆盖；现在配置目录下的 `upgrade.lock`
  保证只装一次（陈旧锁 10 分钟后自动清理）
- **`--quiet` 时不再打印升级提示**：之前绕过 output 层直接写 stderr
- **下载加整体总时限（4 分钟/张）**：单次尝试每跳 120s、最多 6 跳，再叠 3 次重试最坏 36 分钟
- **轮询遇到 401/403 立刻停**：原来按抖动重试 5 次，多打 5 个无效请求、多等 12 秒
- **上传读文件改成按 fd 边读边数**：先 `stat` 再 `readFileSync` 的 TOCTOU 会让 20MB 上限被绕过
- **上传授权缺 `credential` 时给可读错误**：原来抛 `TypeError: Cannot read properties of undefined`
- **下载失败的错误对象补齐 `status`/`code`**（见 0.34.10，本轮补测试）

验证：注入「去掉 envFlag」「去掉升级锁」「去掉 API base 校验」「去掉 id 校验」「去掉端口限制」
「去掉轮询致命判定」「去掉 credential 校验」「去掉点段校验」「不真备份配置」九处变异，
各自都能让测试变红。其中「API base」和「配置备份」两条第一次没变红——前者测试只测了函数、
没测调用点，后者变异没真正破坏备份；补强测试后才真正守住。400 个用例全绿。

## [0.34.10] - 2026-12-07

两轮独立评审（上传/网络/任务层、升级/配置/入口层）的发现已修完。
这版没有 P0/P1 未处理项。

### Security

- **自动升级固定安装来源**：原来执行的是裸 `npm install -g pwish-cli@X`，从哪个源装由 npm
  按配置加载顺序决定，其中**项目级 `.npmrc` 来自当前工作目录**。在不受信任的仓库里跑任何
  一条命令，就可能被指向恶意源，装到「版本号相同、内容不同」的包并执行安装脚本。
  现在显式带 `--registry=https://registry.npmjs.org/`（与查版本同源）、`--ignore-scripts`、
  `--no-audit`、`--no-fund`，并把子进程 `cwd` 隔离到临时目录
- **root 下不再自动升级**：sudo 装的全局包很常见，一旦来源被污染，代价从当前用户变成整台机器
- **上传 PUT 不再跟随重定向**：默认 follow 时，跨源 307 会剥掉 `Authorization`，但
  `x-oss-security-token` 和整个请求体（图片字节）会被原样重放到新主机
- **接口请求不再跟随重定向**：302 能把请求带到任意地址（含 127.0.0.1 与内网），307/308 还会
  重放 POST body。现在 3xx 直接报 `UNEXPECTED_REDIRECT`
- **下载加 50MB 上限**：原来整包 `arrayBuffer()` 进内存，白名单里任意对象返回几 GB 就顶爆内存
- **配置临时文件改为独占创建 + 随机后缀**：固定 `<pid>.tmp` 可预测，配置目录一旦可被他人写
  （历史上被别的工具建成 0777，或 HOME 在共享盘），就能预置软链让写入截断任意文件，
  而写进去的内容含 token
- **`skill --install` 拒绝写入符号链接**：`--dir` 指向预置了软链的目录时，原来的
  `copyFileSync` 会顺着链接覆盖 `~/.bashrc` 之类；现在解析真实路径、`lstat` 拒绝软链、
  并用「临时文件 + rename」写入
- **`PWISH_DEBUG` 打印响应体前按字段名脱敏**：`secret` / `token` / `password` /
  `authorization` / `credential` 一律替换为 `***`，不再赌服务端返回什么形状

### Fixed

- **下载失败的错误对象补上 `status` 与 `code`**：包装时丢字段，导致 403/404 和「地址不合法」
  被当成网络抖动重试 3 次，每张坏图白等 3×120 秒
- 写盘失败（磁盘满/配额超限）时会残留与整图等大的 `.part` 文件：清理逻辑在另一个 try 块上，
  写失败时执行不到
- 管道提前关闭（`pwish models | head -1`）不再打出带安装路径的堆栈
- 升级提示改成「已在后台**开始**升级，结果见日志」：父进程 120ms 就返回，npm 之后仍可能失败，
  说成「已升级」会让用户以为成功

验证：注入「去掉上传 redirect」「去掉接口 redirect」「去掉下载上限」「去掉 status 挂载」
「去掉 --ignore-scripts」「去掉软链检查」六处变异，各自都能让测试变红；恢复后 391 个用例全绿。

## [0.34.9] - 2026-12-06

独立安全评审发现的两条 P1 已修：登录流程不再把 token 交给浏览器。

### Security

- **移除 `/session`（P1）**：原来的握手是「服务端把 api_token 回给页面 → 页面再 POST 回 `/session`」，
  而 `/session` 只校验 UA 和 `state`，不校验这个 token 是不是本服务刚拿到的。同机旁路进程
  拿到 `state`（它会出现在 argv 和终端输出里）就能把自己的 token 塞进来，把受害者 CLI 绑到
  攻击者账号上，造成账号替换；发一次畸形请求还能置位交接状态，让正常登录一直等到超时
- **token 不再经过页面（P1）**：密码登录和二维码轮询成功时，由服务端直接签发授权码，
  只把跳转地址回给页面。api_token 现在只存在于本进程内存与一次性授权码里
- **不再打印带 `state` 的完整链接**：浏览器已打开时只提示可用 `--no-open` 重新获取；
  `--no-open` 打印链接时补一句「含一次性标识，别贴到公开位置」。`state` 会留在终端回滚、
  tmux 日志、CI 日志与屏幕录制里，同机旁路进程读到就能搭车
- **`state` 作废改用 `null`**：以前置成空串，而 `?state=` 取出来正好也是空串，于是「已作废」
  反而能通过校验。现在的校验显式拒绝 `state === null`
- **登录页补 CSP**：禁止外部脚本、外连、iframe 与表单提交，登录态没有外发通道
- **`PWISH_PASSPORT_BASE` 必须是 https**：密码是明文塞在 JSON body 里发给它的，
  允许 `http://` 等于允许密码走明文链路。文档里这个变量是公开的，配置错不该放大成凭据泄露
- 删掉从未被调用的 `escapeHtml()`，避免后人用它二次转义已转义的内容

验证：注入「把 token 塞回响应」「把 `state` 改回空串」「把 `/session` 加回来」三处变异，
各自都能让测试变红；恢复后 386 个用例全绿。

## [0.34.8] - 2026-12-05

修两个「守卫自己失效」的问题。

### Fixed

- **测试数量守卫从 0.34.5 起就静默失效了**：那条检查在 README 里找
  `node --test，N 个用例`，而 0.34.5 把这段说明搬进了 `docs/development.md`，
  正则匹配不到、`claimed` 为 `null`，整个检查被跳过——**门禁一直显示通过，其实什么都没查**。
  现在改读 `docs/development.md`，并且把「找不到这段声明」本身判为失败，
  再被搬家会直接报错而不是悄悄失效
- **`--flag` 一致性检查只扫 SKILL 和 README**：命令全表与示例拆分后都在 `docs/` 里，
  写错选项没人管。现在把 `docs/*.md` 一起纳入同一套校验

两个修复都做了变异验证：把测试数改成 99、删掉声明行、在 `docs/examples.md` 塞
`--alpha`，各自都能让检查变红，恢复后转绿。

## [0.34.7] - 2026-12-05

按全局标准复核一遍：changelog 分类、README 首屏、仓库元数据、单一来源。

### Changed

- **CHANGELOG 分类收敛到 Keep a Changelog 六类**：0.34.3 起的 `### Tests` / `### Docs` /
  `### Gates` / `### Refactored` 与带括号后缀的 `### Fixed（…）` 全部归并成标准分类，
  同段内重复标题已合并。更早版本保持原样（历史记录不重写）
- **README 首屏补「一行期望输出」**：`pwish --version` 与 `gen` 现在带注释形式的示例输出，
  版本用 `<version>` 占位避免每次发版都要改
- **README 的提示块改用 GitHub 原生语法**（`> [!WARNING]`），不再是一行普通引用
- **README 的「验证状态」不再抄 `docs/verification.md` 的清单**：同一份内容维护两处必然漂移，
  现在只留一句话摘要和链接
- **仓库元数据补齐**：Topics 8 个、homepage 指向 npm 页；`docs/screenshots/social-preview.png`
  是 1280×640 的社交预览图（GitHub 没有对应 API，需在 Settings 手动上传）
- **发布流程只留一份**：`VERSIONING.md` 是唯一来源（补上「从 registry 装一遍验证」
  「建 GitHub Release」「确认四个 CI job」三步），`AGENTS.md` 改成链接过去并只留三条补充

### Fixed

- `AGENTS.md` 说 `check-version.js` 校验 `VERSIONING.md`，实际并不校验；改成它真正做的三件事

## [0.34.6] - 2026-12-04

0.34.5 拆分文档时留下的三处断链/漏项。

### Fixed

- `docs/limits.md` 的「见上文『场景』」指向已不存在的章节，改成链到 `docs/models.md`
- `docs/install.md` 补上「自动升级」小节：README 的文档索引写着「安装与升级」，
  但升级内容原在独立的 `docs/upgrade.md` 里，索引没指向它。合并成一篇后索引与文件一一对应
- `docs/development.md` 的源码文件表补全 9 个缺失文件（`config` `detail` `filename`
  `imagebytes` `net` `planned` `quota` `tools` `upgrade`）与三个 `scripts/`

### Changed

- `docs/` 从 12 篇收敛到 11 篇，与 README 索引行数一致

## [0.34.5] - 2026-12-04

按全局标准调整仓库结构：README 从 598 行降到 114 行，细节移入 `docs/`；补项目级 `AGENTS.md`。

### Changed

- **README 收敛到标准要求的 200 行内**（598 → 114）。首屏只留项目名、一句话价值、5 个徽章、
  一张登录页截图、可复制的快速开始；命令全表、模型、接口、验证清单等移入 `docs/`
- **新增 `docs/`**：安装与升级、登录、命令、例子、模型、额度、错误码、接口、验证状态、已知限制、
  开发与测试，共 11 篇
- **新增项目级 `AGENTS.md`**：硬约束（不碰真实额度、不写死凭据、输出分两路）、门禁、
  发布流程、改哪里、诚实边界
- `format-check` 把 `docs/*.md` 与 `AGENTS.md` 纳入同一套规则（复用已有检查，不新建门禁）

### Fixed

- README 里的 `docs/` 链接改成 GitHub 绝对地址：npm 页面不重写相对链接，而 `docs/` 不进包

- 三条断言 README 内容的用例改为读 `docs/models.md` / `docs/verification.md`，
  测试跟着文档走而不是把文档钉在原地

## [0.34.4] - 2026-12-04

0.34.3 的 CI 红了：一条新用例在本地靠开发者 `~/.config/pwish/config.json` 的真实登录态
跑过，推到干净环境直接 NO_TOKEN。

### Fixed

- **测试套件不再依赖本机登录态**：`test/setup.js` 在加载业务代码前把
  `PWISH_CONFIG_DIR` 指到临时目录、清掉 `PWISH_TOKEN`，本地跑等于 CI 跑。
  `npm test` 与 `npm run test:watch` 都带上它；确实需要真实配置的用例
  自己覆盖环境变量即可（`PWISH_TEST_KEEP_CONFIG=1` / `PWISH_TEST_KEEP_TOKEN=1` 是逃生门）
- 触发问题的那条用例补上 `withEnv`

### Changed

- 384 → **385**：新增「无登录态时 `gen` 抛 `NO_TOKEN`」的探针，钉住隔离本身有效
  （去掉 setup 这条就会红）

## [0.34.3] - 2026-12-04

收尾：把 0.33.0 以来改过的行为补进文档，并补上「部分成功」在批量工具路径的用例。

### Changed

- **文档与行为对齐**（此前落后两版）：
  - README 的退出码 7 与 `--json` 契约现在写明 `batch` 也有 `partial`
    和 `{total, ok, partial, failed, skipped, results}`
  - SKILL 补「单图工具一次只吃一张，给两张直接报错」和批量的三种退出码
  - `pwish help` 的 `--timeout` 说明补上「套图/详情图也用它约束 AI 写提示词那一步」

- 382 → **384**：`batch <工具>` 某项只落盘部分图 → `partial: 1`、`ok: 0`、退出码 7
  （此前只有批量生图那条路径被覆盖）

## [0.34.2] - 2026-12-04

### Fixed

- **0.34.1 的新用例在 Windows 上必红**：断言里写了 `/tmp/pwish-log-probe/upgrade.log`
  这样的 POSIX 路径，而 Windows 上 `path.join` 产出反斜杠。
  改为用 `mkdtempSync` + `path.join` 构造期望值

## [0.34.1] - 2026-12-04

把剩下 11 个模块也交给 codex，补完覆盖。查出 3 条，其中一条是**上一版留在源码里的
`ReferenceError`**。

### Fixed

- **`upgrade.js` 里引用了未定义的 `CONFIG_DIR`**：我加升级日志时直接用了这个标识符，
  但该文件里只有 `PWISH_CONFIG_DIR` 环境变量，没有 `CONFIG_DIR` 常量。
  `check.js` 只做语法检查、测试也没走到那条分支，**要等用户真的触发后台升级才炸**。
  新增作用域守卫用例（裸 `CONFIG_DIR` 引用必须有定义）
- **后台升级的输出被丢进黑洞**：`stdio: "ignore"` 让 npm 权限不足/文件占用这类失败
  无迹可查。现在写进 `<配置目录>/upgrade.log`（0600，每次覆盖）
- **`detail` 的 `--timeout` 不限制「AI 写提示词」请求**：固定 90s / 60s，
  用户设 `--timeout 5` 仍要等满 90 秒。与上一版对 `suite` 的修法一致，改为跟着 `--timeout` 收

### Tests

- 378 → **382**（升级日志路径、作用域守卫、suite/detail 的 timeout 透传）

## [0.34.0] - 2026-12-04

补齐登录链路（`auth-server.js` / `login-page.js`）的审查 —— 这是此前唯一没被 codex 覆盖的两个文件。

### Fixed

- **刷新二维码会起两条轮询（P1）**：点「刷新」时上一轮 `/api/qrcode` 还在飞，
  它的 `.then` 会再起一个 `setInterval`。两个轮询并发调 `finish`，一次性 token 被兑换两次，
  成功提示还可能被随后回来的失败响应覆盖。加代次护栏（`gen`），5 个异步落点逐个比对
- **非 2xx 响应没有检查 `r.ok`**：登录页把响应一律当成功解析，服务端 500 时
  只能落到 `.catch` 报「连接中断」，用户不知道发生了什么。统一走 `readJson`，
  读不出 `message` 时按真实状态码提示
- **登录页注入了一个从未使用的 `ORIGIN` 变量**：请求全走相对路径（页面用
  127.0.0.1 或 localhost 打开都对），这个变量纯属多出来的一处注入面，已移除
- 上一轮的两处（错误响应未兜住断连、错误页双重转义）合并进这一版

### Tests

- 376 → **378**：二维码代次护栏（改少一处必须变红）、`readJson` 与 `r.ok` 的形状守卫

## [0.33.2] - 2026-12-03

Windows CI 红了，查出 0.33.1 里的一个真 bug。

### Fixed

- **去重键用 inode，Windows 上会误合并不同文件**：NTFS 的 FileID 是 64 位，
  Node 用 double 承载会丢精度，两个不同文件可能算出同一个 ino。
  Windows CI 上表现是「12 张图只建了 11 个任务」——**一张图被静默丢掉**。
  去重改为只用 `realpath`（大小写不敏感由 realpath 自身归一，不需要 inode）

### Tests

- 375 → **376**：新增「ino 撞车时不能合并」的回归用例；
  并发压测的总数闭合断言改为 `ok + partial + failed + skipped`

## [0.33.1] - 2026-12-03

0.33.0 的回修 + 登录链路自审。

### Fixed

- **「部分成功」只写进 JSON，退出码仍是 0**（codex 复核 0.33.0 的 diff 时发现）：
  `-n 2` 出一张坏一张，`partial: true` 但 `ok` 照算成功，汇总「完成 2/2」、退出码 0。
  现在 `ok` / `partial` / `failed` 三类互斥，`partial` 计入退出码 7。
  汇总逻辑抽成 `summarizeBatch()`，可直接单测
- **登录服务在连接断开时会写响应失败**：`/api/*` 出错后写响应，若浏览器已关标签页，
  写操作会抛错 → async handler 的 rejection 变成 `unhandledRejection` 打死 CLI 进程。
  错误响应现在整段兜住
- **错误页双重转义**：`renderErrorPage` 内部已转义，调用处又 `escapeHtml` 一次，
  页面上会显示成 `&lt;` 字面量

### Tests

- 371 → **375**（新增：超长/畸形请求体的响应形状、异常断开后服务仍存活、批量汇总分类）

## [0.33.0] - 2026-12-02

codex 分段审查 `src/cli.js`（2320 行切三段），另外自查了「代码认、帮助不认」的选项。
**10 条缺陷，全部核实为真并修复**，每条都有能变红的测试。

### Fixed — 静默丢数据 / 丢额度

- **单图工具收到多张输入时静默丢弃**：`cutout a.png b.png` 只处理第一张、还报成功。
  现在明确报错并指路 `pwish batch`
- **批量结果里丢掉已建任务 id**：任务已建（额度已扣）但轮询失败时，id 没进结果，
  用户只能重跑 → 二次扣费。现在 id 进结果并写明「可用 pwish task 取回」
- **批量「部分成功」被记成整条 ✓**：`-n 3` 出 1 张坏 2 张，汇总仍算完成。
  新增 `partial` 字段与 `!` 标记
- **`history --all` 用「不满一页」判结束**：服务端限流会把 `per_page` 压小，
  那一页看着不满其实还有，一次静默丢几十条还报成功。改为空页才结束，并加 id 去重
  （服务端忽略 `page` 参数时不再重复 20 份）
- **套图 / 详情图 `--json` 恒定 `ok: true`**：有图没落盘时退出码是 7、正文却说成功，
  脚本会拿着不完整结果继续跑。改为 `ok: downloadFailed.length === 0` + `partial`

### Fixed — 参数与超时

- **`--scenes ","` 不报错**：场景解析成空数组后照样上传、扣费，最后才失败
- **套图 `--timeout` 不覆盖「AI 写提示词」阶段**：那段固定用 90s/300s，用户设的超时形同虚设
- **下载重试把 408 / 425 当永久失败**：这两个是暂时性 4xx，应当重试

### Fixed — 显示与映射

- **`queue` 状态判断恒为真**：用数字的 `.length` 判断，永远打印「当前没有运行中或排队的任务」
- **`--json` 按任务 id 前 8 位前缀匹配文件**：两个任务前缀相同会互相串；改为完整 id
- **翻译选项死代码**：`opts.source/target` 写了没人读（值由 `translateImage` 自己归一）

### Fixed — 帮助

- **代码认、帮助不认的选项**：`gen` 的 `--prompt` `--prompt-file` `--conv`、
  `suite` 的 `--no-plan` `--country` `--lang`、`detail` 的 `--site` `--country` `--lang` 等。
  新增门禁：读源码里每个 `cmdX` 函数用到的 `args.flags`，逐个比对 `help <命令>` 的选项表

### Tests

- 366 → **371**

## [0.32.0] - 2026-12-02

codex 静态审查（api / upload / models / help）＋ 文档/帮助一致性。

### Fixed — codex 审出（均已核实并做变异验证）

- **响应体 2MB 上限是假门禁**：先 `await res.text()` 再判长度 —— 整包早就进内存了，
  网关回个几百 MB 的错误页照样能顶爆进程；而且 `text.length` 数的是 UTF-16 码元不是字节。
  改为按流边读边数，超限立刻 `cancel()` 剩余数据
- **非 JSON 的 429 丢失 `Retry-After`**：网关限流常回 HTML，JSON 解析失败会在读响应头之前抛错，
  于是重试只能按默认 400ms 在限流窗口里再补一枪。现在所有错误路径都带上 `retryAfter`
- **OSS object key 未编码就拼进 URL**：key 含 `#` 会被当 fragment、`?` 会被当查询串，
  实际请求路径与签名覆盖的资源不一致 → `SignatureDoesNotMatch`，重试无效。
  改由 URL 的 pathname 编码（保住 key 里已有的 `%xx`，不二次编码）
- **自己抛的 `ApiError` 被重新包装成 `NETWORK_ERROR`**：「响应体过大」被改写成网络故障后，
  上层就分不清该不该重试

### Fixed — 帮助/文档一致性

- **`pwish help <命令>` 少列选项**：`suite` / `detail` 的 `-i` `--selling` `--scenes`、
  `gen` 的 `--format`、`batch gen` 的 `--prompt` 只出现在「用法」行里，选项表没有。
  文档写的是「用 `pwish help <cmd>` 看该命令支持的选项」——少列一个等于藏起来。
  新增门禁：`usage` 与 `examples` 里出现的每个选项都必须在 `flags` 里登记

### Tests

- 362 → **366**

## [0.31.2] - 2026-12-02

最后一轮清扫：没有功能缺口，只剩两处健壮性与测试效率。

### Fixed

- **`writeCachedUser` 直接覆盖写 `user.json`**：进程被 Ctrl-C 或磁盘满会留下半截 JSON。
  读侧虽有兜底（返回 null），但缓存就白丢了。改为和 `saveConfig` 一样的「临时文件 + rename」

### Changed

- **测试套件 9.6s → 6.9s**
  - 假服务补上 `image/conversations`：此前 dry-run 测试里 `verifyToken` 每次都撞上
    「假服务未模拟」→ 400ms 重试一次 → 被 `readQuota` 静默降级。**14 个工具白等 5 秒，
    而且「额度预检」根本没被验证到**
  - `npm pack` 清单在两个用例间复用（一次 ~2s）

### Tests

- 361 → **362**

## [0.31.1] - 2026-12-02

0.31.0 的 CI 回修。

### Fixed

- **超长文件名落盘 `ENAMETOOLONG`**：临时文件名曾是 `.{stem}.{pid}.{rand}.part`，
  而 `fitName` 已把 stem 裁到 240 字节，再拼二十几字节就破 255 上限——
  80 个中文字 + 时间戳正好踩线（CI 的 Node 24 首挂）。
  临时名改为固定短前缀 `.pwish-<pid>-<rand>.part`，不再吃文件名预算
- **Windows 上新加的打包测试跑不起来**：`import(绝对路径)` 在 Windows 上必须
  转成 `file://` URL；`npm pack` 经 shell 执行时输出解析也加了空值断言

### Tests

- 360 → **361**

## [0.31.0] - 2026-12-02

评审收尾后的结构性优化。行为保持不变的地方都用测试钉住了。

### Added

- **错误码总表 `src/errors.js`**：`--json` 的 `error.code` 是对脚本 / agent 的稳定契约，
  但此前 27 个码散落在各文件、文档只覆盖 7 个（且不是同一批）。现在每个码都有
  `text`（含义）和 `fix`（该重试还是改参数），通过 `pwish help --json | jq '.errorCodes'` 查询。
  `test/error-codes.test.js` 强制双向同步：新增抛错点没登记会红，登记了却没人抛也会红
- **按命令帮助**（上一版已有）现在有真实二进制级测试：`test/cli-help-e2e.test.js`

### Changed

- **`whoami` / `quota` 的两个请求改为并行**：验登录态与读额度互不依赖，以前串行多一个 RTT
- **自动升级的版本查询超时 3s → 1.5s**：它挂在命令跑完之后，慢一点就是用户白等
- **`suite.js` / `detail.js` 改为按需加载**：纯本地命令（`--version` / `help` / `models`）
  不再为它们付解析成本
- **CHANGELOG 拆分**：当前记录 495 行，0.1.0–0.23.2 移到 `CHANGELOG-archive.md`（不进 npm 包）。
  包体积 152 kB → **136 kB**

### Refactored（行为不变，测试全绿）

- `src/cli.js` 2702 → 2320 行：
  - `src/registry.js`：图片工具注册表（打破 cli ↔ help 的循环依赖）
  - `src/help.js`：命令目录、按命令帮助、`help --json` 载荷、总帮助文本

### Fixed

- **超长文件名落盘 `ENAMETOOLONG`**：临时文件名曾是 `.{stem}.{pid}.{rand}.part`，而
  `fitName` 已把 stem 裁到 240 字节，再加二十几字节就超 255 —— 中文文件名 + 时间戳
  正好踩线。临时名改为固定短前缀 `.pwish-<pid>-<rand>.part`，不再吃文件名预算
- **自建登录页把 `origin` / `state` 直接 `JSON.stringify` 进 `<script>`**：值里出现 `</script>`
  会提前结束脚本块。改为 `<` 等转义，并补了该模块的首个测试（此前是唯一零覆盖模块）
- **`cli.js` 拆模块后 `help <命令>` / 未知命令一度抛 `ReferenceError`**：暴露了「帮助路由
  从没有二进制级测试」这个盲区，现已补上

### Tests

- 333 → **361**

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
