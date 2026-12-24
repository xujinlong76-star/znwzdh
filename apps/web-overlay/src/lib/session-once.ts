/**
 * 「每会话一次」任务的标记顺序（纯逻辑，组件与测试共用）。
 *
 * 标记必须任务成功后再写：先写标记时 import/执行抛错会被调用方外层
 * catch 静默吞掉，本会话永不重试，任务就丢了。标记写失败（隐私模式
 * 等 sessionStorage 不可用）不阻断，退化为下次再跑一遍。
 */
export async function runOnceThenMark(
  alreadyDone: boolean,
  run: () => Promise<void>,
  mark: () => void,
): Promise<boolean> {
  if (alreadyDone) return false
  await run()
  try {
    mark()
  } catch {
    /* 标记写不进时退化为每次应用，不阻断 */
  }
  return true
}
