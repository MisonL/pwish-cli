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
