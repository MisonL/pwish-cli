## 错误码（`--json` 的 `error.code`）

`--json` 下失败一定是 `{"error":{"code","message"}}`，`code` 是稳定契约。
全部 60+ 个码（含义 + 该怎么做）由 CLI 自己描述，**不需要翻文档**：

```bash
pwish help --json | jq '.errorCodes.NO_SELLING'
# { "text": "套图 / 详情图缺少卖点", "fix": "补 --selling \"产品名 + 卖点\"" }
```

`errorCodes` 与源码强制同步：新增一个抛错点却没登记说明，`npm test` 直接红。
这样 agent 拿到任何 `code` 都能查到「重试」还是「改参数」。

`--json` 模式下 stdout 只有一份 JSON，进度与提示都走 stderr，可以直接管道消费。

### 参数错（2）优先于未登录（3）

本地参数校验一律排在读登录态之前。所以 `--ratio 99:1` 即使没登录也报 **2**，不是 3——
脚本按 3 去重新登录只会白跑一趟，真正要改的是参数。

判断顺序：**先看参数、再看登录、最后看额度**。对应退出码 2 → 3 → 5。
`--size 9K`、`--mode weird`、`--limit abc`、`-i` 缺值都走这条；只有参数本身合法、
只是缺登录态时才给 3。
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

被 Ctrl-C 中断时退出码是 130，被 SIGTERM 终止时是 143（容器、CI、`timeout` 发的都是 TERM）：
stderr 列出已建任务 id，`--json` 下 stdout 是
`{"error":{"code":"INTERRUPTED","taskIds":[…]}}`。**中断后不要直接重跑**——同样的输入
会再建一遍任务、再扣一次额度，先用 `pwish history` 确认。

建单请求（POST）超时或连接中断时，错误里会多一行提示：服务端可能已经建好并扣了额度。
这不是可以忽略的套话——`--json` 下它同样出现在 `message` 里。

**`batch` 的处理清单写不进去时退 7**：图片本身处理成功，但 `--skip-existing` 下次认不出这些文件，
重跑会重复提交、重复扣额度。`--json` 里带 `ledgerWriteFailed: true`。
**同一批里还有失败项时退出码是 1**（失败优先于记账），此时靠 `ledgerWriteFailed` 字段判断记账问题。
批量里的优先级顺序是 **额度耗尽 5 → 有失败项 1 → 部分成功 7 → 干净 0**。

**额度不足是 5（批量也是）**：`batch <工具>` / `batch gen` 撞到额度会立刻停手，退出码同为 5，
`--json` 里 `failed`/`skipped` 给出停在哪。**不是 2**：`QUOTA_EXCEEDED`（本地预检）和 `CREDIT_NOT_ENOUGH` /
`DAILY_LIMIT_EXCEEDED`（服务端算粒/次数不足）都退 5。以前落进「参数错误 2」，
脚本会去改参数白跑一轮；看到 5 就该换模型、等次日或升级会员，重试原命令没有意义。

部分失败不是 `error` 信封，而是各自的正常载荷加非 0 退出码：
`task <id>` 找不到时是 `[{taskId, found:false}]`；`batch` 是
`{total, ok, partial, failed, skipped, results}`——三类互斥且与 `skipped` 之和等于 `total`，
**别只看 `ok` 就当全成了**；`gen -n` 中途建单失败时 `taskIds` 会带出已提交的任务。解析时按命令区分。
