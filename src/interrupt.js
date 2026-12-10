/**
 * 中断钩子：让 bin/pwish.js 的信号处理能在退出前把「已经算成功的东西」落盘。
 *
 * 信号处理是同步的（写完就 process.exit），没法在那边 await 什么，所以由命令自己
 * 注册一个「现在就落盘」的回调，信号来的时候调它。没有注册时什么也不做。
 */

let hook = null;

export function setInterruptHook(fn) {
  hook = typeof fn === "function" ? fn : null;
}

/** 调用注册的回调；任何异常都吞掉——中断路径本身不该因为落盘失败而变差。 */
export function runInterruptHook() {
  if (!hook) return;
  try {
    hook();
  } catch {
    /* 落盘失败不能挡住退出 */
  }
}
