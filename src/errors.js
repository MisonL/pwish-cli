/**
 * CLI 对外错误码总表。
 *
 * `--json` 模式下所有错误都是 `{"error":{code,message}}`，`code` 是脚本 / agent
 * 分支判断的稳定契约——所以每个能抛出来的码都必须在这里登记（含义 + 该怎么做），
 * `test/error-codes.test.js` 会扫描源码强制：新增一个码却没登记，直接红。
 *
 * text = 人话解释；fix = 拿到这个码之后该做什么（决定「重试」还是「改参数」）。
 */
export const ERROR_CODES = {
  // ---------------------------- 登录 / token ----------------------------
  NO_TOKEN: { text: "没有可用的登录态", fix: "pwish login，或设置 PWISH_TOKEN" },
  BAD_TOKEN: { text: "token 格式不对", fix: "重新复制完整 token（形如 v2,<user_id>,482,<32 位十六进制>）" },
  UNAUTHORIZED: { text: "登录态失效或被服务端拒绝", fix: "重新 pwish login；不要重试原命令" },
  OAUTH_FAILED: { text: "本机授权流程失败（拒绝授权 / 回调参数不匹配）", fix: "重跑 pwish login；仍失败就改用 --token" },
  OAUTH_TIMEOUT: { text: "等待浏览器登录超时", fix: "重跑 pwish login 并调大 --timeout；或改用 --token" },
  NO_TTY: { text: "非交互环境里跑了需要浏览器的登录", fix: "改用 pwish login --token '…' 或 echo $TOKEN | pwish login" },
  AUTH_SERVER_FAILED: { text: "本机授权服务起不来（端口占用等）", fix: "换端口 pwish login --port 19000" },

  // ---------------------------- 输入 / 参数 ----------------------------
  UNKNOWN_COMMAND: { text: "命令不存在", fix: "pwish help 看命令表；CLI 会给近似建议" },
  UNKNOWN_FLAG: { text: "选项不存在或拼错", fix: "pwish help <命令> 看该命令支持的选项" },
  UNSUPPORTED_FLAG: {
    text: "选项不属于这个工具（选项本身是存在的，只是该工具不认）",
    fix: "按报错列出的可用选项改；换工具多半是你要的（如加蒙版用 erase 而不是 cutout）",
  },
  UNKNOWN_TOOL: { text: "工具名不存在", fix: "pwish help 看工具表；batch 也可用 pwish batch <工具>" },
  BAD_ENUM: { text: "枚举取值不在允许范围", fix: "按报错里列出的可选值改" },
  BAD_RATIO: { text: "比例取值不支持", fix: "用 pwish models 列出的比例，或 auto" },
  BAD_MODEL: { text: "模型名不支持", fix: "pwish models 查可用模型" },
  UNSUPPORTED_MODEL: { text: "该模型不支持当前操作", fix: "换模型，或改用对应命令" },
  BAD_LANG: { text: "翻译语言不支持", fix: "用报错里列出的语言代码（CHS / ENG / JPN …）" },
  BAD_NUMBER: { text: "数字参数不合法（越界 / 非整数）", fix: "按报错里给的范围改" },
  BAD_COUNT: { text: "张数不合法", fix: "-n 取 1–10 的整数" },
  BAD_INPUT_COUNT: { text: "输入张数不符合服务端要求", fix: "按报错里的张数要求传（如 whitebg 必须正好 2 张）" },
  BAD_ID: { text: "id 格式不像任务 / 会话 id", fix: "从 pwish history 或输出里重新复制完整 uuid" },
  BAD_INPUT: { text: "输入文件不可用", fix: "按报错里点名的文件处理（不存在 / 空 / 超 20MB / 不是文件）" },
  NO_INPUT: { text: "没有找到可处理的输入", fix: "检查路径与扩展名（报错里列了支持的扩展名）" },
  NO_FILE: { text: "文件不存在或不可读", fix: "检查路径，用 ls 确认文件在" },
  FILE_TOO_LARGE: { text: "文件超过 20MB 上限", fix: "先压缩或裁剪再上传" },
  NO_MASK: { text: "erase 缺少蒙版图", fix: "--mask 传一张白色=要擦除区域的蒙版" },
  NO_PROMPT: { text: "缺少提示词或背景描述", fix: "补上提示词 / --prompt" },
  NO_SELLING: { text: "套图 / 详情图缺少卖点", fix: '补 --selling "产品名 + 卖点"' },
  PROMPT_MISMATCH: { text: "--prompt-file 行数与图片数不一致", fix: "让两者数量一致，或去掉 --prompt-file" },
  BAD_OUT_DIR: { text: "输出目录不可用", fix: "换一个可写目录（-o ~/Downloads）" },
  BAD_CONFIG: { text: "配置文件损坏", fix: "删掉报错里的配置文件后重新 pwish login" },
  STDIN_ERROR: { text: "从标准输入读取失败", fix: "改用 --token 直接传" },

  // ---------------------------- 额度 ----------------------------
  QUOTA_EXCEEDED: { text: "本地额度预检未通过", fix: "pwish quota 看余额；确认仍有权益可加 --force" },
  CREDIT_NOT_ENOUGH: { text: "算粒不足", fix: "换便宜模型或升级会员；不要盲目重试" },
  DAILY_LIMIT_EXCEEDED: { text: "今日免费额度已用完", fix: "换模型或等次日；是否回补以站点为准" },
  FREE_PREVIEW_LIMIT_EXCEEDED: { text: "免费预览次数已用完", fix: "升级会员后可继续" },

  // ---------------------------- 任务 / 生成 ----------------------------
  GENERATION_FAILED: { text: "生成失败或等待超时", fix: "先 pwish task <id> 确认是否其实已出图；消息里有已提交的 task id" },
  NO_RESULT: { text: "任务结束但没有返回图片", fix: "pwish task <id> 复查；仍无则重跑（额度已扣）" },
  NO_IMAGES: { text: "会话 / 任务存在但没有可下载图片", fix: "pwish show <id> 看它有哪些请求；确属过期只能重跑" },
  NOT_FOUND: { text: "按 id 找不到任务或会话", fix: "任务详情只保留 1 小时；用 pwish history 找会话" },
  TASK_NOT_FOUND: { text: "服务端不认识这个任务 id", fix: "同上；确认 id 完整" },
  TASK_EXPIRED: { text: "任务已过期（超过 1 小时）", fix: "用 pwish history 找会话重新取图" },
  TASK_FAILED: { text: "任务失败（服务端未给更具体原因）", fix: "换参数或稍后重试" },
  TASK_CREATION_FAIL: { text: "任务创建失败（排队或限流）", fix: "稍后重试；不要连发" },
  INVALID_PARAM: { text: "服务端认为参数不合法", fix: "检查 scene / size / model 取值" },
  BATCH_UNSUPPORTED: { text: "该工具不支持目录批量", fix: "用 for 循环逐张调用" },

  // ---------------------------- 内容安全 ----------------------------
  SENSITIVE_IMAGE: { text: "参考图被判定为敏感图片", fix: "换一张图；重试无效" },
  IMAGE_POLICY_VIOLATION: { text: "提示词或图片触发图片安全策略", fix: "改提示词 / 换图；重试无效" },
  INVALID_WORDS: { text: "提示词包含违禁词", fix: "改写提示词；重试无效" },
  INVALID_IMAGE_FILE: { text: "图片文件不可用（太小或不是有效图片）", fix: "换一张 ≥100KB 的 JPEG/PNG" },

  // ---------------------------- 网络 / 服务端 ----------------------------
  NETWORK_ERROR: { text: "网络请求失败", fix: "检查网络 / 代理后重试一次；再失败当环境问题" },
  TIMEOUT: { text: "请求超时", fix: "重试一次；仍超时就调大 --timeout 或稍后再来" },
  BAD_RESPONSE: { text: "响应不是合法 JSON / 体积异常", fix: "多见于网关故障，稍后重试" },
  SERVER_ERROR: { text: "服务端处理失败（站点侧）", fix: "重试通常无效；稍后再试或改用其他工具" },
  // 未映射的业务码会以 `API_<数字>` 形式出现（动态生成，不在本表穷举）
  API_400: { text: "接口返回 400（未映射的业务码）", fix: "看 message 里的原始描述；多半要改参数" },
  API_429: { text: "请求被限流", fix: "按 Retry-After 等一会儿再试" },
  API_500: { text: "服务端 5xx", fix: "稍后重试" },

  // ---------------------------- skill / 其他 ----------------------------
  // 兜底码：UserError 没显式给 code 时的默认值
  USER_ERROR: { text: "通用用法 / 运行错误", fix: "看 message 里的具体说明" },
  LOGIN_FAILED: { text: "登录接口拒绝了这次登录", fix: "核对账号密码；或改用微信扫码 / --token" },
  SKILL_SYMLINK: {
    text: "skill 安装目标是符号链接，已拒绝写入",
    fix: "换一个 --dir，或先删掉那个软链再装",
  },
  INTERRUPTED: {
    text: "被 Ctrl-C 中断（退出码 130，不是错误码而是中断信号）",
    fix: "已建任务在 taskIds 里，稍后用 pwish task <id> 取回；重跑会再次扣额度",
  },
  BAD_API_BASE: {
    text: "接口地址不合法或不是 https",
    fix: "PWISH_API_BASE 必须是 https 地址（本机回环可用 http）",
  },
  BAD_URL: { text: "结果地址不合法或被重定向到白名单外", fix: "多为站点异常；稍后重跑，不要手动拼 URL" },
  TOO_LARGE: { text: "结果文件超过下载上限（50MB）", fix: "文件异常偏大，通常说明服务端返回了错误内容；稍后重跑" },
  UNEXPECTED_REDIRECT: {
    text: "接口返回了重定向，已拒绝跟随（防止被带到白名单外的主机）",
    fix: "多为网关或站点变更；先确认能正常联网，必要时重跑",
  },
  NOT_IMAGE: { text: "下载内容不是图片（可能是签名过期的错误体）", fix: "稍后重跑该任务" },
  ERROR: { text: "分页 / 子步骤失败（保留原始 code）", fix: "按 message 判断；history 翻页失败可用 --page 重试" },

  NO_SKILL: { text: "当前安装里没有 skill 文件", fix: "重装 pwish-cli" },
  SKILL_EXISTS: { text: "目标 skill 已存在且内容不同", fix: "确认要覆盖就加 --force（会备份 .bak）" },
};

/** 按 code 查表；没有登记就返回 null（不编造说明）。 */
export function describeErrorCode(code) {
  return ERROR_CODES[code] || null;
}

/**
 * 错误 → 进程退出码。**唯一实现**：以前 bin/pwish.js 里有两份 inline 映射，
 * 新增一个错误码忘了改，就会静默落到「参数错误 2」。
 *
 * 码表（与 `help.js` 的 EXIT_CODES 对应）：
 *   0 成功 / 1 任务或接口失败 / 2 参数或用法错误 / 3 未登录或登录态失效
 *   4 功能预留未实现 / 5 额度不足 / 7 部分成功 / 130 中断 / 143 终止
 */
export function exitCodeForError(err) {
  const code = String(err?.code || "");
  // 未登录与登录态失效是两回事，但对脚本是同一类处理：先登录
  if (code === "NO_TOKEN" || code === "UNAUTHORIZED") return 3;
  // 额度不足不是用法错误：参数没问题，是账号里没有次数/算粒，改参数重试也不会好
  if (code === "QUOTA_EXCEEDED" || code === "CREDIT_NOT_ENOUGH" || code === "DAILY_LIMIT_EXCEEDED") return 5;
  // 任务层面失败：找不到、没结果
  if (code === "NOT_FOUND" || code === "NO_RESULT") return 1;
  // UserError 默认是参数/用法问题；ApiError 默认是接口失败
  // 用构造函数名判断，避免为了这一处把两个类互相 import
  const isApi = err?.constructor?.name === "ApiError";
  return isApi ? 1 : 2;
}
