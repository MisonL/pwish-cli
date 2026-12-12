/**
 * 测试全局隔离：在**任何用例导入业务代码之前**把外部状态切断。
 *
 * 起因：0.34.3 的一条新用例在本地靠开发者 `~/.config/pwish/config.json` 里的真实登录态
 * 跑过了，推上去 CI（干净环境、没有 token）直接 NO_TOKEN 变红。
 * 这类「本地绿、CI 红」不该靠每次记得 `withEnv` 来防——把配置目录指到临时目录、
 * 清掉可能存在的 PWISH_TOKEN，本地跑就等于 CI 跑。
 *
 * 用例需要真实配置目录时自己覆盖 PWISH_CONFIG_DIR（config.test.js 就是这么做的）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * 临时目录也收进本次运行的一个目录里，退出时整棵删掉。
 *
 * 起因：62 处 `mkdtempSync(os.tmpdir(), "pw-xxx-")` 里只有一部分挂了清理，跑得越多
 * 在系统临时目录里堆得越多（本机 9 天堆了 1310 个，共 88 KB）。逐个补清理容易漏，
 * 而且子进程（e2e 会 spawn bin/pwish.js）也会往同一个地方写；把 TMPDIR 指到本次
 * 运行的目录，子进程跟着继承，退出时一起删。`os.tmpdir()` 每次调用都重读环境变量
 * （实测 Node 24），所以在这里设有效。
 */
// 被 SIGKILL（或 `timeout` 升级成 KILL）打断时 exit 钩子不执行，会留下一个空的
// pw-run-* 目录。开机前顺手清掉 1 小时以上、且确实为空的：不碰别人正在用的
const systemTmp = os.tmpdir();
try {
  for (const name of fs.readdirSync(systemTmp)) {
    if (!name.startsWith("pw-run-")) continue;
    const dir = path.join(systemTmp, name);
    try {
      const st = fs.statSync(dir);
      // 1 小时没动过就整棵删（一次测试最多两分钟；前缀是我们的，不会碰到别人的目录）
      if (Date.now() - st.mtimeMs > 60 * 60_000) fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 不是目录 / 已经被别人删了：跳过 */
    }
  }
} catch {
  /* 系统临时目录读不了就算了，不影响测试 */
}

const runTmp = fs.mkdtempSync(path.join(systemTmp, "pw-run-"));
process.env.TMPDIR = runTmp;
process.env.TMP = runTmp;
process.env.TEMP = runTmp;
process.on("exit", () => {
  try {
    fs.rmSync(runTmp, { recursive: true, force: true });
  } catch {
    /* 删不掉就留给系统清，别在退出阶段抛错 */
  }
});

if (!process.env.PWISH_TEST_KEEP_CONFIG) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwish-test-cfg-"));
  process.env.PWISH_CONFIG_DIR = dir;
  process.on("exit", () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 进程退出阶段删不掉也无所谓，临时目录会被系统清 */
    }
  });
}

// 真实 token 会让「未登录」相关断言静默失效：默认清掉，用例自己 set 回去
if (!process.env.PWISH_TEST_KEEP_TOKEN) delete process.env.PWISH_TOKEN;
