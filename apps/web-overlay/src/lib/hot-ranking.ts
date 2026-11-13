/**
 * /hot 热度榜何时算“积累出真实热度”、可以恢复排名形态。
 *
 * 现状（2026-11-13 实测 /api/rank/trending）：30 条里最高仅 Cursor 4 次，
 * 25 条为 0——名次几乎是默认顺序，把它画成 🥇🥈🥉 榜就是假排名。
 * 门槛：榜首至少 10 次访问，且至少 5 个站点有访问量（排除单个异常值
 * 与满屏 0 值）。上线后真实流量一到会自动恢复，无需人工开关。
 * 本模块是纯函数，/hot 页面与 metadata 共用同一口径。
 */
export const MIN_TOP_VISITS_FOR_RANKING = 10
export const MIN_RANKED_SITES_FOR_RANKING = 5

export function hasAccumulatedHeat(sites: Array<{ visitCount?: number | null }>): boolean {
  const ranked = sites.filter((s) => (s.visitCount ?? 0) > 0)
  const top = sites.reduce((m, s) => Math.max(m, s.visitCount ?? 0), 0)
  return top >= MIN_TOP_VISITS_FOR_RANKING && ranked.length >= MIN_RANKED_SITES_FOR_RANKING
}
