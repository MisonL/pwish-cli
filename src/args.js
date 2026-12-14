import { UserError } from "./config.js";

/** 需要跟一个值的选项（长名与短名都在这里维护）。 */
const VALUE_FLAGS = new Set([
  "model", "m", "ratio", "r", "size", "s", "mode", "format", "f", "n", "out", "o",
  "image", "i", "conv", "conversation", "timeout", "poll", "token", "selling", "site",
  "country", "lang", "scenes", "prompt-file", "limit", "page", "port", "dir",
  "prompt", "p", "mask", "strength", "scale", "type", "to", "from", "left", "right", "top", "bottom",
  "concurrency",
  // 预留功能（video/shadow/collage）的用法里出现的参数：解析层必须先认，
  // 才能走到「尚未实现」的退出码 4，而不是报「未知选项」的 2
  "color", "layout", "duration", "aspect",
]);

/** 纯开关（不需要值）。 */
const BOOLEAN_FLAGS = new Set([
  "json", "no-download", "help", "h", "no-plan", "all",
  "no-open", "version", "v", "skill", "install", "print", "showpath", "force", "quiet", "dry-run",
  "skip-existing",
]);

/** 短名 → 长名归一化：让 `-m` 与 `--model` 落到同一个 flag 上。 */
const ALIASES = {
  m: "model",
  r: "ratio",
  s: "size",
  f: "format",
  o: "out",
  i: "image",
  p: "prompt",
};

function canonical(key) {
  return ALIASES[key] || key;
}

/**
 * 解析 argv。返回 { _: 位置参数, flags: 选项表 }。
 * 支持 `--key value`、`--key=value`、`-k value`；`-i` 可重复出现（收集为数组）。
 */
/** 布尔值归一：--force=false / --force=0 视为关闭，避免字符串 "false" 被当成真。 */
function toBool(raw) {
  const v = String(raw).trim().toLowerCase();
  if (["false", "0", "no", "off"].includes(v)) return false;
  if (["true", "1", "yes", "on"].includes(v)) return true;
  throw new UserError(`开关选项只接受 true/false，收到：${raw}`);
}

/** -i/--image 可重复：统一收成数组，且不会把已有字符串拆成字符。 */
function pushImage(flags, value) {
  const prev = flags.image;
  if (prev === undefined) flags.image = [value];
  else if (Array.isArray(prev)) flags.image = [...prev, value];
  else flags.image = [prev, value];
}

export function parseArgs(argv) {
  // repeated：同一个取值选项给了多次（只有最后一次生效），命令行层据此提示一句
  const args = { _: [], flags: {}, repeated: [] };

  const takeValue = (key, inlineValue, idx) => {
    if (inlineValue !== undefined) return { value: inlineValue, consumed: 0 };
    const next = argv[idx + 1];
    if (next === undefined) {
      throw new UserError(`--${key} 需要一个值`);
    }
    // 以 - 开头也可能是值（负数外扩比例、以破折号开头的文案）；
    // 只有像 --foo 这种「长选项」才认为用户忘了给值
    const looksLikeOption = /^--?[a-zA-Z][\w-]*$/.test(next) && !/^-?\d/.test(next);
    if (looksLikeOption && next !== "-") {
      throw new UserError(`--${key} 需要一个值（如果值本身以 - 开头，用 --${key}=值）`);
    }
    return { value: next, consumed: 1 };
  };

  for (let idx = 0; idx < argv.length; idx += 1) {
    const arg = argv[idx];

    if (arg === "--") {
      args._.push(...argv.slice(idx + 1));
      break;
    }

    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const rawKey = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      const inline = eq === -1 ? undefined : arg.slice(eq + 1);
      const key = canonical(rawKey.trim());
      if (inline !== undefined && BOOLEAN_FLAGS.has(key)) {
        if (args.flags[key] !== undefined) args.repeated.push(key);
        args.flags[key] = toBool(inline);
      } else if (inline !== undefined) {
        // `--dryrun=true` 这类拼错的选项以前会被静默收下：用户以为在预演，实际会真跑
        if (!VALUE_FLAGS.has(key)) {
          throw new UserError(`未知选项 --${rawKey}。用 pwish help 查看支持的选项`, "UNKNOWN_FLAG");
        }
        if (key === "image") pushImage(args.flags, inline);
        else {
          if (args.flags[key] !== undefined) args.repeated.push(key);
          args.flags[key] = inline;
        }
      } else if (BOOLEAN_FLAGS.has(key)) {
        if (args.flags[key] !== undefined) args.repeated.push(key);
        args.flags[key] = true;
      } else if (VALUE_FLAGS.has(key)) {
        const { value, consumed } = takeValue(key, undefined, idx);
        if (key === "image") pushImage(args.flags, value);
        else {
          if (args.flags[key] !== undefined) args.repeated.push(key);
          args.flags[key] = value;
        }
        idx += consumed;
      } else {
        // 拼错的选项必须报错：否则 --dryrun 会静默变成真跑，可能白扣额度
        throw new UserError(`未知选项 --${rawKey}。用 pwish help 查看支持的选项`, "UNKNOWN_FLAG");
      }
      continue;
    }

    if (arg.startsWith("-") && arg.length > 1) {
      // 短选项也要认 `-i=图.jpg`：长选项支持 `=`，短选项不支持只是历史遗留，
      // 用户照着 `--image=…` 的写法类推就会撞上「未知选项」。
      const eq = arg.indexOf("=");
      const rawKey = eq === -1 ? arg.slice(1) : arg.slice(1, eq);
      const inline = eq === -1 ? undefined : arg.slice(eq + 1);
      const key = canonical(rawKey.trim());
      if (inline !== undefined && BOOLEAN_FLAGS.has(key)) {
        // 短选项带 = 的布尔分支（`-v=0 -v`）和长选项一样要能发现重复
        if (args.flags[key] !== undefined) args.repeated.push(key);
        args.flags[key] = toBool(inline);
      } else if (VALUE_FLAGS.has(key)) {
        const { value, consumed } = takeValue(key, inline, idx);
        if (key === "image") pushImage(args.flags, value);
        else {
          if (args.flags[key] !== undefined) args.repeated.push(key);
          args.flags[key] = value;
        }
        idx += consumed;
      } else if (BOOLEAN_FLAGS.has(key)) {
        if (args.flags[key] !== undefined) args.repeated.push(key);
        args.flags[key] = true;
      } else {
        throw new UserError(`未知选项 -${arg.slice(1)}。用 pwish help 查看支持的选项`, "UNKNOWN_FLAG");
      }
      continue;
    }

    args._.push(arg);
  }

  args.repeated = [...new Set(args.repeated)];
  return args;
}

/** 从 stdin 读取全部内容（非 TTY 时）。 */
export function readStdin() {
  if (process.stdin.isTTY) return Promise.resolve("");
  return new Promise((resolve, reject) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => resolve(data.trim()));
    // 没有 error 处理时 stdin 出错这个 Promise 永不 settle，命令会静默挂住
    process.stdin.on("error", (err) => reject(new UserError(`读取标准输入失败：${err.message}`, "STDIN_ERROR")));
  });
}
