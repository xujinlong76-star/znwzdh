/**
 * 回访坞空态指引文案（桌面坞 tab 与移动端「快捷坞」弹窗共用）：
 * 只讲机制、不编数据、不补推荐；speed 组无文案（空时整坞不渲染）。
 *
 * 措辞与 1222 轮桌面分支 fix/dock-empty-state-2026-11-30 的
 * dockEmptyStateCopy 同款；该分支合入/变基后应改为 import 本模块，
 * 消除两处副本。纯函数：仓库 vitest 是 node 环境、无 jsdom，
 * 组件挂载测不了，文案放纯函数里单测。
 */
export function dockEmptyStateCopy(tab: 'speed' | 'frequent' | 'recent'): string | undefined {
  if (tab === 'frequent') return '还没有常用站点 — 常点的站会出现在这里'
  if (tab === 'recent') return '还没有最近访问 — 点开的站会出现在这里，仅保存在本机'
  return undefined
}
