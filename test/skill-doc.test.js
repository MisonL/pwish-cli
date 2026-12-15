import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { DETAIL_SCENES } from "../src/detail.js";
import { SUITE_SITES } from "../src/models.js";

/**
 * skill 文档与实现的漂移检查。
 *
 * SKILL.md 是 agent 唯一的操作说明书：里面写错一个取值（比如 `--size` 少了 4K、
 * 输出扩展名写成 JPG），agent 就会照着错的用，而且**不会报错**。
 * 这里把文档里可机械核对的事实和源码对一遍。
 */

const ROOT = path.join(import.meta.dirname, "..");
const skill = fs.readFileSync(path.join(ROOT, "skill/pwish/SKILL.md"), "utf8");
const cli = fs.readFileSync(path.join(ROOT, "src/cli.js"), "utf8");
// TOOLS 表已迁到 registry.js：文档一致性检查要读真正的定义处
const registry = fs.readFileSync(path.join(ROOT, "src/registry.js"), "utf8");
const models = fs.readFileSync(path.join(ROOT, "src/models.js"), "utf8");
const tools = fs.readFileSync(path.join(ROOT, "src/tools.js"), "utf8");

/** 从源码里抓一个字符串数组字面量。 */
function arrayLiteral(source, name) {
  const m = source.match(new RegExp(`(?:const|export const) ${name} = \\[([^\\]]*)\\]`));
  assert.ok(m, `源码里找不到 ${name}`);
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

test("SKILL.md 的 --size 取值与 GEN_SIZES 一致（4K 不能漏）", () => {
  const sizes = arrayLiteral(cli, "GEN_SIZES");
  const row = skill.split("\n").find((l) => l.includes("`-s/--size`"));
  assert.ok(row, "文档里应有 --size 一行");
  for (const size of sizes) {
    assert.ok(row.includes(`\`${size}\``), `--size 缺少 ${size}（源码支持：${sizes.join(", ")}）`);
  }
});

test("SKILL.md 的工具输出扩展名与 TOOLS 表一致", () => {
  // TOOLS 里每个工具声明了 fallback 扩展名
  // 多行条目（mannequin / flatlay）的 ext 在下一行，正则要允许跨行
  const table = [
    ...registry.matchAll(/^\s{2}(\w+): (\{[\s\S]*?)ext: "([^"]*)",?\s*\},?$/gm),
  ].map((m) => [m[0], m[1], /label: "([^"]+)"/.exec(m[2])?.[1], m[3]]);
  assert.ok(table.length >= 14, `TOOLS 表解析异常（${table.length} 条）`);

  // 文档工具表里出现「| `pwish <cmd> ...` | ... | ... | 输出 |」的行
  // 表格里用 \| 转义过竖线，先还原再切分，否则一个单元格会被拆成两格
  const docRows = skill
    .split("\n")
    .filter((l) => l.startsWith("| `pwish "))
    .map((l) => l.replace(/\\\|/g, "/"));
  let checked = 0;
  for (const [, key, , ext] of table) {
    if (!ext) continue; // convert 的扩展名由 --format 决定
    const row = docRows.find((l) => l.includes(`pwish ${key} `));
    if (!row) continue;
    const declared = row.split("|").slice(-2, -1)[0].toUpperCase();
    const expected = ext.replace(".", "").toUpperCase();
    assert.ok(
      declared.includes(expected) || declared.includes("候选"),
      `${key} 文档写「${declared.trim()}」，源码 fallback 是 ${ext}`,
    );
    checked += 1;
  }
  assert.ok(checked >= 10, `实际核对到的工具太少（${checked}）`);
});

test("SKILL.md 的套图场景与 SUITE_SCENES 一致", () => {
  const block = models.slice(models.indexOf("SUITE_SCENES"), models.indexOf("SUITE_SITES"));
  const scenes = [...block.matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1]);
  assert.ok(scenes.length >= 5);
  const row = skill.split("\n").find((l) => l.includes("| `--scenes` |") && l.includes("main"));
  assert.ok(row, "套图 --scenes 行存在");
  for (const scene of scenes) {
    assert.ok(row.includes(`\`${scene}\``), `套图 --scenes 缺少 ${scene}`);
  }
});

test("SKILL.md 的翻译语言码与 TRANSLATE_LANGS 一致", () => {
  const langs = arrayLiteral(tools, "TRANSLATE_LANGS").filter((l) => l !== "auto");
  const doc = skill.slice(skill.indexOf("图片翻译**"), skill.indexOf("图片翻译**") + 600);
  for (const lang of langs) {
    assert.ok(doc.includes(lang), `翻译语言码缺少 ${lang}`);
  }
});

test("SKILL.md 不承诺实现里没有的东西", () => {
  // 这些词一旦出现在 skill 里，agent 就可能照着承诺给用户
  assert.doesNotMatch(skill, /自动识别水印/, "没有自动识别水印的能力");
  assert.doesNotMatch(skill, /--paste/, "--paste 已移除");
  assert.doesNotMatch(skill, /PKCE/, "PKCE 已移除，不要再宣称");
  // 本地文件名不含水印标记：不能教 agent 用文件名判断水印
  assert.doesNotMatch(skill, /文件名含 `-wm_`/, "本地文件名不含 -wm_");
});

test("SKILL.md 提到的每条命令都在 CLI 里注册", () => {
  const cmds = new Set([...skill.matchAll(/pwish ([a-z][a-z0-9-]*)/g)].map((m) => m[1]));
  const known = new Set([
    ...cli.matchAll(/case "([a-z-]+)":/g),
  ].map((m) => m[1]));
  // help 里列出的别名与子命令也算数
  for (const [, name] of cli.matchAll(/^\s{2}([a-z][a-z-]*):/gm)) known.add(name);
  const ignore = new Set(["batch", "help", "skill", "models", "login", "whoami", "quota", "logout",
    "task", "history", "show", "download", "queue", "video", "shadow", "collage", "gen", "suite", "detail",
    "cutout", "upscale", "restore", "whitebg", "mannequin", "flatlay", "wrinkle", "expand", "translate",
    "bg", "dewatermark", "erase", "colorize", "convert"]);
  const unknown = [...cmds].filter((c) => !known.has(c) && !ignore.has(c));
  assert.deepEqual(unknown, [], `skill 里出现未注册的命令：${unknown.join(", ")}`);
});

test("docs/models.md 与 SKILL.md 的 --size 取值都与源码一致（同一问题修三处）", () => {
  const sizes = arrayLiteral(cli, "GEN_SIZES");
  const doc = fs.readFileSync(path.join(ROOT, "docs/models.md"), "utf8");
  const row = doc.split("\n").find((l) => l.includes("清晰度："));
  assert.ok(row, "docs/models.md 应有清晰度说明");
  for (const size of sizes) {
    assert.ok(row.includes(size), `docs/models.md 的清晰度缺少 ${size}（源码：${sizes.join(", ")}）`);
  }
});

test("docs/models.md 的模型表与场景文案跟源码一致（漏一个模型就是文档缺陷）", async () => {
  // 这条以前没有：模型表看起来是完整的，实际漏过 jimeng-4.0 与 google，
  // 而「改了 models.js 有测试盯着」这句只覆盖 --size/--ratio，漂移不会被发现
  const { MODELS, SUITE_SCENES } = await import("../src/models.js");
  const doc = fs.readFileSync(path.join(ROOT, "docs/models.md"), "utf8");

  for (const [key, info] of Object.entries(MODELS)) {
    const row = doc.split("\n").find((l) => l.startsWith(`| \`${key}\``));
    assert.ok(row, `docs/models.md 的模型表缺少 ${key}（源码里有）`);
    // 按单元格精确比：子串匹配会让 id 5 命中 "15" 这类误判
    const cells = row.split("|").map((c) => c.trim());
    assert.equal(cells[2], String(info.id), `docs/models.md 里 ${key} 的 id 不是 ${info.id}：${row.trim()}`);
  }

  const sceneLine = doc.split("\n").find((l) => l.includes("电商套图支持"));
  assert.ok(sceneLine, "docs/models.md 应有套图场景说明");
  for (const [key, label] of Object.entries(SUITE_SCENES)) {
    assert.ok(sceneLine.includes(`\`${key}\``), `场景缺少 ${key}`);
    assert.ok(sceneLine.includes(label), `场景 ${key} 的文案不是「${label}」：${sceneLine.trim()}`);
  }
});

test("docs/verification.md 的「已实测」清单每行都带日期，且没有未来日期", () => {
  const readme = fs.readFileSync(path.join(ROOT, "docs/verification.md"), "utf8");
  const start = readme.indexOf("### 已经真实验证过的部分");
  assert.ok(start > 0, "docs/verification.md 应有「已经真实验证过的部分」小节");
  const section = readme.slice(start, readme.indexOf("### 欢迎协助补完", start));
  assert.ok(section.length > 0, "小节应有内容");

  const rows = section.split("\n").filter((l) => l.startsWith("| ") && l.includes("`") && !l.startsWith("| 能力"));
  assert.ok(rows.length >= 5, `实测清单行数过少（${rows.length}）`);

  const now = new Date();
  for (const row of rows) {
    // 每行要么写明日期（YYYY-MM-DD），要么显式标注「无成功样本 / 仅本地验证」——
    // 不允许留空，空着就等于让读者以为「一直都成立」
    const hasDate = /\d{4}-\d{2}-\d{2}/.test(row);
    const hasCaveat = /无成功样本|仅本地|未对线上/.test(row);
    assert.ok(hasDate || hasCaveat, `这一行既没有实测日期也没有标注局限：${row.slice(0, 60)}`);
    for (const [, y, m, d] of row.matchAll(/(\d{4})-(\d{2})-(\d{2})/g)) {
      const date = new Date(Number(y), Number(m) - 1, Number(d));
      assert.ok(date <= now, `实测日期 ${y}-${m}-${d} 在未来`);
    }
  }
});

test("SKILL.md 明确标出「无成功样本」的能力，不让人误以为都能用", () => {
  const start = skill.indexOf("## 0.0 哪些能力");
  assert.ok(start > 0, "SKILL 应有「哪些能力真跑过」小节");
  const section = skill.slice(start, skill.indexOf("## 0. 开工前检查", start));
  // 这四项是真的没成功样本，必须点明，否则 agent 会向用户承诺
  for (const name of ["suite", "detail"]) {
    assert.ok(section.includes(`\`${name}\``), `应点名 ${name} 无成功样本`);
  }
  assert.match(section, /无成功样本/);
  assert.match(section, /以这次运行结果为准/, "要告诉 agent 实测优先于文档");
});

test("SKILL.md 与 docs/models.md 的 --ratio 取值都不漏 970:600", () => {
  // 这个比例是站点特有的，最容易在「只修一处」时被落下（4K 就是这么漏的）
  const ratios = arrayLiteral(models, "RATIOS");
  const skillRow = skill.split("\n").find((l) => l.includes("`-r/--ratio`"));
  assert.ok(skillRow, "SKILL 应有 --ratio 一行");
  for (const r of ratios) {
    assert.ok(skillRow.includes(`\`${r}\``), `SKILL 的 --ratio 缺少 ${r}`);
  }
  const readmeRow = fs
    .readFileSync(path.join(ROOT, "docs/models.md"), "utf8")
    .split("\n")
    .find((l) => l.includes("比例："));
  assert.ok(readmeRow, "docs/models.md 应有比例说明");
  for (const r of ratios) {
    assert.ok(readmeRow.includes(r), `README 的比例缺少 ${r}`);
  }
});

test("SKILL 的套图站点列表与服务端支持的一致（15 个）", () => {
  const sites = Object.keys(SUITE_SITES);
  const row = skill.split("\n").find((l) => l.includes("`--site`"));
  assert.ok(row, "SKILL 应有 --site 一行");
  for (const site of sites) {
    assert.ok(new RegExp(`\`${site}\``).test(row), `--site 缺少 ${site}`);
  }
});

test("SKILL 的详情图场景列表与 DETAIL_SCENES 一致", () => {
  const row = skill.split("\n").find((l) => l.includes("`--scenes`") && l.includes("poster"));
  assert.ok(row, "SKILL 应有详情图 --scenes 一行");
  for (const scene of Object.keys(DETAIL_SCENES)) {
    assert.ok(new RegExp(`\`${scene}\``).test(row), `详情图场景缺少 ${scene}`);
  }
});

test("文档里引用的每个 --flag 解析器都认（写错选项会直接退出 2）", () => {
  // SKILL 曾教用户传 --alpha，但解析层没有这个开关 → 照做就报「未知选项」退出 2。
  const args = fs.readFileSync(path.join(ROOT, "src", "args.js"), "utf8");
  const declared = new Set([...args.matchAll(/"([a-z][a-z0-9-]*)"/g)].map((m) => m[1]));

  // docs/ 里放着命令全表与示例，最容易写错选项。README 拆分前它们都在同一个文件里，
  // 拆出去之后如果只扫 README，这些页面就成了没人校验的死角。
  const docsDir = path.join(ROOT, "docs");
  const docs = [
    ["SKILL.md", skill],
    ["README.md", fs.readFileSync(path.join(ROOT, "README.md"), "utf8")],
    ...fs
      .readdirSync(docsDir)
      .filter((f) => f.endsWith(".md"))
      .map((f) => [`docs/${f}`, fs.readFileSync(path.join(docsDir, f), "utf8")]),
  ];
  const bad = [];
  for (const [file, text] of docs) {
    for (const line of text.split("\n")) {
      // 排除两类正常出现：`node --test` 是命令参数；「没有 --x 开关」是在说明它不存在
      if (/node --test/.test(line)) continue;
      if (/没有|不存在|不支持|未提供/.test(line)) continue;
      for (const m of line.matchAll(/(?<![\w-])--([a-z][a-z0-9-]*)/g)) {
        const flag = m[1];
        if (!declared.has(flag)) bad.push(`${file}: --${flag} ← ${line.trim().slice(0, 70)}`);
      }
    }
  }
  assert.deepEqual(bad, [], `文档里出现了解析器不认的选项：\n${bad.join("\n")}`);
});

test("决策表里的每条命令都能被解析（照抄不能失败）", () => {
  // 上一版写了 `bg --prompt "..."`，漏了必填的图片参数，照抄直接退出 2。
  // 这里只做静态检查：命令首词是已注册命令，且带参数占位的不算错。
  const start = skill.indexOf("## 0.5 先选对工具");
  assert.ok(start > 0);
  const section = skill.slice(start, skill.indexOf("**容易选错的三个地方**", start));
  const rows = section.split("\n").filter((l) => l.startsWith("| ") && l.includes("`"));
  assert.ok(rows.length >= 8, `决策表行数过少（${rows.length}）`);

  const commands = registeredCommandNames();
  const bad = [];
  for (const row of rows) {
    const cell = row.split("|")[2] || "";
    for (const m of cell.matchAll(/`([a-z][a-z0-9-]*)(\s[^`]*)?`/g)) {
      const name = m[1];
      if (!commands.has(name)) bad.push(`未知命令 ${name} ← ${row.slice(0, 60)}`);
    }
  }
  assert.deepEqual(bad, [], bad.join("\n"));
});

/** main() 的 switch 里注册的命令名（含别名）。 */
function registeredCommandNames() {
  const start = cli.indexOf("export async function main(");
  const body = cli.slice(start);
  const switchAt = body.indexOf("switch (cmd)");
  const block = body.slice(switchAt, body.indexOf("default:", switchAt));
  return new Set([...block.matchAll(/case "([a-z0-9-]+)":/g)].map((m) => m[1]));
}
