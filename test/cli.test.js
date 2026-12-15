import assert from "node:assert/strict";
import test from "node:test";


test("`-o ~` 展开成家目录，不在当前目录建字面 `~`", async (t) => {
  // shell 只在没加引号时展开波浪号；`-o "~/图"` 传进来就是字面的 ~，
  // 以前 path.resolve 会在 cwd 下建出一个叫 ~ 的目录
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { ensureOutDir, expandHome } = await import("../src/cli.js");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pw-home-"));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pw-cwd-"));
  // os.homedir() 在 POSIX 读 HOME、在 Windows 读 USERPROFILE：两个都要设，
  // 否则 Windows 上会往真实的家目录里写（CI 里就是这么红的）
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  const savedCwd = process.cwd();
  t.after(() => {
    process.env.HOME = saved.HOME;
    process.env.USERPROFILE = saved.USERPROFILE;
    process.chdir(savedCwd);
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  });
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.chdir(cwd);

  assert.equal(expandHome("~"), home);
  assert.equal(expandHome("~/图"), path.join(home, "图"));
  assert.equal(expandHome("~someone/x"), "~someone/x", "~user 不展开");

  const abs = ensureOutDir("~/图");
  assert.equal(abs, path.join(home, "图"), `要落到家目录，实际 ${abs}`);
  assert.ok(!fs.existsSync(path.join(cwd, "~")), "不该在 cwd 建出字面 ~ 目录");
});

test("目录里的软链目录不会被静默吞掉：跳过要有提示", async (t) => {
  // 只扫一层时，软链指向的目录里的图会被跳过；用户看到「处理了 1 张」以为全做了
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { collectInputs } = await import("../src/cli.js");
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pw-lnk-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const real = path.join(base, "real");
  fs.mkdirSync(real);
  fs.writeFileSync(path.join(real, "in-link.png"), "x");
  const scan = path.join(base, "scan");
  fs.mkdirSync(scan);
  fs.writeFileSync(path.join(scan, "direct.png"), "x");
  try {
    fs.symlinkSync(real, path.join(scan, "link-dir"), "dir");
  } catch {
    t.skip("该平台不允许建软链");
    return;
  }

  const chunks = [];
  const orig = process.stderr.write.bind(process.stderr);
  process.stderr.write = (c) => {
    chunks.push(String(c));
    return true;
  };
  let files;
  try {
    files = collectInputs([scan]);
  } finally {
    process.stderr.write = orig;
  }
  assert.deepEqual(
    files.map((f) => path.basename(f)),
    ["direct.png"],
    "软链目录里的图不在本批里（不自动跟进）",
  );
  const text = chunks.join("");
  assert.match(text, /跳过软链目录/, `必须明说跳过了什么，实际输出：${text}`);
  assert.match(text, /link-dir/);
});

test("文件名里有换行/制表符时，进度行不会被拆开", async () => {
  const fs = await import("node:fs");
  const { displayName } = await import("../src/output.js");
  assert.equal(displayName("a\nb.png"), "a b.png");
  assert.equal(displayName("a\tb\r\nc.png"), "a b c.png");

  // 批量的 --dry-run 也要先建 client（未登录直接退 3），所以这里用源码形状守卫：
  // 进度行与计划行必须过 displayName，否则换个地方忘了洗就又会被拆开
  const src = fs.readFileSync(new URL("../src/cli.js", import.meta.url), "utf8");
  for (const anchor of ["[${index + 1}/${inputs.length}]", "[${index + 1}/${workInputs.length}]", "action: `${tool.label"]) {
    const at = src.indexOf(anchor);
    assert.notEqual(at, -1, `找不到锚点 ${anchor}`);
    const line = src.slice(at, src.indexOf("\n", at));
    assert.match(line, /displayName\(/, `这处打印没洗控制字符：${line.trim()}`);
  }
});

test("批内同名文件：输出名带来源提示，避免分不清是哪张", async () => {
  const { batchNameHints } = await import("../src/cli.js");
  // 不同子目录同名 → 用父目录名
  const m1 = batchNameHints(["/x/sub1/a.png", "/x/sub2/a.png", "/x/sub1/b.png"]);
  assert.equal(m1.get("/x/sub1/a.png"), "sub1");
  assert.equal(m1.get("/x/sub2/a.png"), "sub2");
  assert.equal(m1.get("/x/sub1/b.png"), undefined, "没撞名的不加提示");
  // 父目录名也相同 → 再补 4 位哈希，且互不相同
  const m2 = batchNameHints(["/x/a.png", "/y/a.png"]);
  assert.equal(m2.size, 2);
  // 完全同名但父目录不同 → 父目录名
  const m3 = batchNameHints(["/x/a.png", "/x/sub/a.png"]);
  assert.equal(m3.get("/x/a.png"), "x");
  assert.equal(m3.get("/x/sub/a.png"), "sub");
});

test("来源提示有长度预算，且长目录名不会把原文件名挤掉", async () => {
  const { batchNameHints } = await import("../src/cli.js");
  const longDir = "很长".repeat(40); // 80 个汉字
  const m = batchNameHints([`/root/${longDir}/a.png`, `/root/${longDir}b/a.png`]);
  for (const hint of m.values()) {
    assert.ok(hint.length <= 29, `提示太长会把原文件名挤掉：${hint.length}`);
  }
});

test("skill --json 输出纯 JSON（不能把帮助文本打到 stdout）", async (t) => {
  // 硬约束：--json 时 stdout 只能是 JSON。以前默认分支直接 say 帮助，脚本 JSON.parse 会炸
  const { main } = await import("../src/cli.js");
  const chunks = [];
  const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = (c) => {
    chunks.push(String(c));
    return true;
  };
  let code;
  try {
    code = await main(["skill", "--json"]);
  } finally {
    process.stdout.write = orig;
  }
  assert.equal(code, 0);
  const parsed = JSON.parse(chunks.join(""));
  assert.equal(parsed.name, "pwish");
  assert.ok(parsed.builtin.endsWith("SKILL.md"));
  assert.ok(parsed.installTarget.endsWith("SKILL.md"));
  assert.equal(typeof parsed.installed, "boolean");
});

test("history 的时间格式化：秒/毫秒/ISO 都认，认不出就不显示", async () => {
  const { formatWhen } = await import("../src/output.js");
  // 秒级时间戳（站点给的就是这个）
  assert.match(formatWhen(1734300000), /2024/);
  assert.match(formatWhen("1734300000"), /2024/, "字符串数字也要认");
  // ISO 字符串：以前 `"2026-…" * 1000` 是 NaN，会显示成 Invalid Date
  assert.match(formatWhen("2026-12-15T10:00:00Z"), /2026/);
  // 毫秒级不会被当成秒再乘一次
  assert.match(formatWhen(1734300000000), /2024/);
  // 认不出来就空着，绝不把 "Invalid Date" 打到用户面前
  for (const bad of ["abc", "", null, undefined, NaN, {}]) {
    assert.equal(formatWhen(bad), "", `值 ${String(bad)} 应当返回空串`);
  }
});

test("选项用错工具要报 2，不能静默忽略（--mask 给 cutout 是无意义的）", async () => {
  // 这些选项本身存在，解析层不拦；传给不认它的工具时曾静默忽略，
  // 用户以为生效了、额度已扣
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { TOOLS } = await import("../src/registry.js");
  const { assertToolFlags } = await import("../src/cli.js");
  const { toolFlagKeys } = await import("../src/help.js");
  const { main } = await import("../src/cli.js");

  // 不认的选项：报错并点名
  for (const [tool, flag] of [
    ["cutout", "mask"],
    ["cutout", "prompt"],
    ["upscale", "mask"],
    ["erase", "scale"],
    ["cutout", "lang"],
  ]) {
    assert.throws(
      () => assertToolFlags(tool, { flags: { [flag]: "x" } }),
      (err) => err.code === "UNSUPPORTED_FLAG" && err.message.includes(`--${flag}`),
      `${tool} 应当拒绝 --${flag}`,
    );
  }

  // 自己声明的选项 + 全局选项：一律放行
  assert.doesNotThrow(() => assertToolFlags("erase", { flags: { mask: "m.png", strength: "3", json: true, out: "o", force: true } }));
  assert.doesNotThrow(() => assertToolFlags("upscale", { flags: { type: "2", scale: "4" } }));
  assert.doesNotThrow(() => assertToolFlags("restore", { flags: { type: "2" } }));

  // 每个工具用它自己声明的全部选项都不该被拦（防止误报）
  for (const name of Object.keys(TOOLS)) {
    const flags = Object.fromEntries(toolFlagKeys(name).map((k) => [k, "1"]));
    assert.doesNotThrow(() => assertToolFlags(name, { flags }), `${name} 的自有选项被误拦：${Object.keys(flags).join(",")}`);
  }

  // 关键：上面的循环用 toolFlagKeys 自证，**代码读了却没声明**的选项永远不会红。
  // 这里直接从 src/cli.js 的 toolOptions 里抽出每个分支实际读了哪些 args.flags。
  const ALIAS = { m: "model", r: "ratio", s: "size", f: "format", o: "out", i: "image", p: "prompt" };
  const src = fs.readFileSync(path.join(import.meta.dirname, "..", "src", "cli.js"), "utf8");
  const from = src.indexOf("function toolOptions(");
  const tail = src.indexOf("\n  return opts;\n}", from);
  assert.ok(from > 0 && tail > from, "找不到 toolOptions 函数体");
  const body = src.slice(from, tail);
  // `if (name === "mannequin" || name === "flatlay")` 这种双分支要拆成两个工具
  const marks = [...body.matchAll(/if \(name === "([a-z]+)"(?: \|\| name === "([a-z]+)")?/g)];
  assert.ok(marks.length >= 5, `toolOptions 里应当有多个工具分支，实际 ${marks.length}`);
  for (const [i, m] of marks.entries()) {
    const seg = body.slice(m.index, i + 1 < marks.length ? marks[i + 1].index : body.length);
    const read = new Set([...seg.matchAll(/args\.flags\.([a-zA-Z-]+)/g)].map((x) => ALIAS[x[1]] || x[1]));
    for (const tool of [m[1], m[2]].filter(Boolean)) {
      for (const flag of read) {
        assert.ok(
          toolFlagKeys(tool).includes(flag),
          `${tool} 在代码里读了 --${flag}，但 toolFlags 没声明：新校验会把它拒掉（退出码 2）`,
        );
      }
    }
  }

  // 走真实命令路径：只测函数的话「cmdTool 忘了调用」测不出来
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pw-uf-"));
  const img = path.join(dir, "a.png");
  fs.writeFileSync(img, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]));
  try {
    await assert.rejects(
      () => main(["cutout", img, "--mask", img, "--dry-run"]),
      (err) => err.code === "UNSUPPORTED_FLAG",
      "命令路径上必须拦下 --mask 给 cutout",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
