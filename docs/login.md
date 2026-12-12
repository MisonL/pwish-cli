# 登录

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
3. 服务**自己**签发一次性授权码（60 秒、单次使用），只把跳转地址回给页面；页面跳回 `/callback`；
4. CLI 校验 `state` 后收下 token，写入配置。

`api_token` 全程只存在于本机服务的内存和一次性授权码里，**不经过浏览器页面**。

### 其他入口

| 命令 | 场景 |
|---|---|
| `pwish login --no-open` | 不自动开浏览器，只打印授权链接（远程/SSH） |
| `pwish login --port 8765` | 指定回环端口（默认随机） |
| `pwish login --token 'v2,...'` | CI / 无浏览器环境直接给 token |
| `pwish whoami` / `pwish quota` / `pwish logout` | 账号 / 额度 / 退出 |

安全设计：
- 只 `listen` 在 `127.0.0.1`，校验 `Host` 头，防 DNS rebinding；
- `state` 一次性、随机 22 位；二维码、轮询、密码登录三个接口都必须带匹配的 `state`；
- 这三个接口还要求 **`User-Agent` 与打开登录页的浏览器一致**，二维码轮询 800ms 节流；
  `/health` 不回显 `state`；
- **页面不经手 token**：服务端拿到凭据后直接签发授权码，只把跳转地址回给页面。
  这样同机旁路进程即使拿到 `state` 和 UA，也只能把一次登录往前推，拿不到凭据；
  0.34.9 之前存在 `/session` 接口（页面把 token 回传），那时这条防线是弱的，已移除；
- `Content-Security-Policy` 禁止外部脚本、外连、iframe 与表单提交，登录态没有外发通道；
- 授权码一次性、60 秒过期；`token` 走 POST body，登录完成后再以 `Authorization` 头发请求；
- 密码只在一次请求里透传给官方接口，不落盘；
- 凭证存 `~/.config/pwish/config.json`，目录 `0700`、文件 `0600`（先写临时文件再 rename，避免 0644 窗口期；
  `mkdir` 的 mode 只在创建时生效，所以每次写入前会 best effort 再 `chmod 0700`——历史上被别的工具
  建成 0777 的目录也会被纠正，`PWISH_CONFIG_DIR` 指到共享目录时同样会收紧）；
- 结果地址只允许 `*.aliyuncs.com` / `*.aoscdn.com` / `*.picwish.cn` 的 https 链接，
  上传授权域名必须是阿里云 OSS，避免服务端返回的地址把请求带到别处。

### 本机服务的安全边界

登录期间 CLI 会在 `127.0.0.1` 上起一个临时服务。它能挡住的是**浏览器里的第三方站点**：
没有 `Access-Control-Allow-*`，POST 必须是 `application/json`（跨站要先过预检），
`state` 一次性且兑换后置空，二维码/密码接口还额外要求请求 UA 与首次打开登录页的 UA 一致，
POST 总量也有上限（40 次，挡脚本化尝试）。

它挡不住的是**同一台机器上以别的用户身份运行的进程**：loopback 上的连接可以随意伪造
`Origin`、`User-Agent`，`/proc/<pid>/cmdline` 在 Linux 上还是全局可读的，所以含 `state`
的授权 URL 对同机其他用户并不保密。多用户共享的机器（跳板机、CI runner、共用工作站）上，
别用浏览器登录，改用管道把 token 喂进去：

```bash
pwish logout && printf '%s' "$PWISH_TOKEN" | pwish login   # 不经过 argv，不留 URL
```

这是本机 HTTP 方案的固有边界，不是可以加个头关掉掉的洞；写在这里而不是藏起来。

环境变量：

| 变量 | 作用 |
|---|---|
| `PWISH_TOKEN` | 临时覆盖 token |
| `PWISH_OUT` | 默认输出目录 |
| `PWISH_API_BASE` | 覆盖接口域名（默认 `https://aw.aoscdn.com/app/picwish`）；必须是 https，仅本机回环可用 http |
| `PWISH_PASSPORT_BASE` | 覆盖账号登录接口域名 |
| `PWISH_CONFIG_DIR` | 覆盖配置目录 |
| `PWISH_DEBUG` | 出错时打印响应体/堆栈；**已过脱敏**（`credential`/`token`/`signature` 等字段与 `Signature=`、`Bearer …` 这类值会替换成 `***`） |
| `PWISH_QUIET` | 等价于 `--quiet`：只输出结果行 |
| `NO_COLOR` / `FORCE_COLOR` | `NO_COLOR=1` 关颜色（管道里默认也不出转义码）；`FORCE_COLOR=1` 强制彩色 |
