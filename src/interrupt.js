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

/**
 * 当前有没有注册钩子。
 * 只给测试用：命令走异常/早退路径时必须把单槽钩子摘干净，否则同进程的下一次执行
 * 会拿上一条命令的清单去刷盘。没有这个探查器，测试只能靠副作用间接猜。
 */
export function hasInterruptHook() {
  return typeof hook === "function";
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
