# 每小时维护 2026-12-25 08:28 CST：search-results 棘轮拆分

- 实测：main `898b606c44315106f16eafa3007243bb60aba5d5`；open PR 154（draft 21）、open issue 4（CD 回滚告警）；CodeQL open 3、dependabot 0；runner 1 online / 3 Linux offline；线上首页 200/529057B、health degraded 自报 `7ba899c0`、/sitemap.xml 500。流量无数据源标无。
- CI 基线红定位（PR #1598 run 51689435933 日志）：文件行数棘轮 19 项违规合计 +367 行；palette 基线可收紧已有 #1469、迁移 manifest 漂移已有 #1557，均不重复。
- 本轮切片：`search-results.tsx` 1271 行（基线 1236，+35）提取 Highlight 与 PluginSection/PLUGIN_KIND_LABELS 至同目录 `search-results-support.tsx`，原文件 1179 行，基线收紧 1236→1179。守卫断言同步改读 support 文件（highlight.test.ts、fullscan-l-residuals.test.ts 各一处，断言强度不变）。
- 验证：本地克隆内容未过执行风险检查，未本地运行仓库代码；变换脚本断言锚点与引用面（Store 仍在原文件使用、pluginDetailHref/highlightParts/Fragment 导入随迁），最终以 PR CI 为准。未合并、未部署，等逐单验收。
