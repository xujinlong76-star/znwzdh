# SEO sitemap 空合集/零召回场景过滤（fixall 2026-12-18 00:17 周期，#844）

基线 main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba`。线上实测（2026-12-18 00:17–00:23 CST）：仍旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`，但 apex 已 301 跳 www（此前双 200，用户解锁项一项完成）；www 首页 200/812,992B/TTFB 3.07s，health/hub/robots/sitemap/llms.txt 均 200。流量无数据源，标无。

## 本切片

- `collectionEntries` 接 `/api/collections` 契约已有 `siteCount`：明确为 0（成员全失效的空合集）不进 sitemap；字段缺失保持收录，防旧接口整批误杀。
- `sceneEntries` 接场景摘要 `siteCount`：明确为 0（零召回、只剩步骤文案）不进 sitemap；字段缺失保持收录。
- 详情页空态 noindex 与 #869 同文件（collections/[slug]、scenes/[id]），本轮不碰，待 #869 合入后补。

## 同周期审计登记（未实施）

- `/marketplace/categories` 当前不在 sitemap（STATIC_PATHS 15 条无此路径）；拍板：暂不进 sitemap，全空时条件 noindex 为后续候选。
- `/drama` 降级口径健康不需 noindex（canonical 已由 #866 覆盖面处理）；`/graph` SSR 零站点链接，静态链接段为后续候选（先核 #863 边界）。
- 首页载荷切片 A 规格已细化：partial 补取现不存在须新建（loadCategory 早返回/loadAll missing/assemble 优先级三处必改）；种子口径前 3 分类 JSON 310,291B→N=12 截断 85,182B（省 72.5%，分母为 initialItems 本身）；SSR 渲染链接 95→83，真实内链损失 12 条。env `NAVHUB_HOME_INITIAL_ITEMS_PER_SUBCATEGORY=0` 回退。列为下周期主切片候选。
