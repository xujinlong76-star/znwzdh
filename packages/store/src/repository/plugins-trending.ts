/**
 * 插件 trending 排序的 7 天窗口聚合 JOIN（自 plugins.ts 拆出，ARCH-07 冻结）。
 *
 * L2：trending 是真 7 天窗口（近 7 天安装/星标/举报事件计数），与用户可见
 * 「7 天飙升榜」同口径；窗口内全零时由调用方 ORDER BY 的次级键回退全生命
 * 周期速度分，避免冷启动期榜单退化成纯时间序。窗口聚合只在 trending
 * 排序时 JOIN，不拖慢其它排序。
 *
 * 时间戳为服务端生成的整数毫秒，直接内联进 SQL（与 plugins.ts 既有
 * order 表达式内联 Date.now() 同口径，无用户输入面）。
 */
export function buildPluginTrendingJoin(now: number): string {
  const since = now - 7 * 86400000;
  return `LEFT JOIN (
           SELECT plugin_id,
             SUM(CASE WHEN src = 'install' THEN 1 ELSE 0 END) AS installs_7d,
             SUM(CASE WHEN src = 'star' THEN 1 ELSE 0 END) AS stars_7d,
             SUM(CASE WHEN src = 'report' THEN 1 ELSE 0 END) AS reports_7d
           FROM (
             SELECT plugin_id, 'install' AS src FROM plugin_installs WHERE installed_at >= ${since}
             UNION ALL
             SELECT plugin_id, 'star' AS src FROM plugin_stars WHERE created_at >= ${since}
             UNION ALL
             SELECT plugin_id, 'report' AS src FROM plugin_reports WHERE created_at >= ${since}
           ) ev GROUP BY plugin_id
         ) t ON t.plugin_id = p.id`;
}
