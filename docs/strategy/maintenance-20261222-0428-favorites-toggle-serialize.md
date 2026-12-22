# 每小时维护 2026-12-22 04:28 CST：收藏连点云端写串行化（台账 E6）

## 实测（04:28–04:31 CST）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 283（draft 10）；CodeQL 11；dependabot 0；runner 4/4 online idle。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www、www 200、/api/health ok。流量/收录无数据源，标无。
- SEO 面近轮已饱和（URL 规范化/性能传输/线上独有路由/收录配置/robots-sitemap/OG/title 四件套均已深查，#1200–#1208），本轮转成品度攻坚；避让战略轮138 与 fixall 04:17。

## 问题
`toggleFavoriteSite` 与 `useFavorites().toggle` 本地态同步翻转（顺序正确），但云端 add/remove 是独立请求：连点两次（收藏→取消）时后发的 DELETE 可能先于 POST 落地，云端留下一行本地已取消的收藏，下次同步复活。台账 E6 长期未清。

## 修复
`apps/web-overlay/src/hooks/useFavorites.ts` 新增 `enqueueCloudToggle`：同一 canonicalId 的云端写排成串行链，前一个 settle 后才发下一个；不同站点互不阻塞；链尾自动清理。两条 toggle 路径（命令式 + hook）的 add/remove 全部经链。本地态仍同步翻转，星标即时反馈不变。

## 验证（本地 worktree @ main，overlay 镜像同步后跑）
- 新守卫 `favorites-toggle-serialize.test.ts` 2/2：POST 挂起时连点取消，DELETE 不抢先、顺序与点击一致；不同站点互不阻塞。
- 变异验证：镜像去掉串行化（`prev.then(op,op)`→`op()`）后 1 红 1 绿，守卫有效；还原后复绿。
- 相关回归：toggle-serialize + sync-canonical + shared-state + batch-fingerprint-dedup 共 40/40。
- 生成物三件套未重生成（本轮未改生成物源；apply-overlay 暴露的 3 个既有镜像漂移文件未卷入、已还原）。

## 状态
研究/方案/开发/测试完成；PR 已创建、未合并等逐单验收（CI 未终局不冒充通过）。用户项不变：#1019 合入方式、P0-CD-0 生产只读取证、部署三门、CRON_SECRET 对齐、IndexNow secret。
