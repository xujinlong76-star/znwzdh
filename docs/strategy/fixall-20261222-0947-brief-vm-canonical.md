# fixall 2026-12-22 09:47 周期报告

## 实测状态（09:47–09:52 CST）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 311、open issue 4、dependabot 0、CodeQL 11、runner 4/4 online。
- 线上 build `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`（与 main 分叉旧部署）；apex 301→www、www 首页/health/hub 200；sitemap 200/895331B/7642 条，全 www、无 /search 与 /admin 混入。流量无数据源，标无。
- main check-runs：success 10 / failure 38 / skipped 2 / cancelled 1（存量红，含 harvest/probe 因 CRON_SECRET 不一致等用户项；不算通过）。
- #1019 open、mergeable、非 draft，未合并等用户验收（CI/门禁类，不进自动合并）。

## 本周期两切片（双线只读扫描各命中 1 个高置信度缺陷，均亲验）
1. **往期简报 payload 损坏裸抛 500**：`apps/api/src/routes/hotlist.ts` 往期分支裸 `JSON.parse(stored.payload)`，与同文件历史时间线（try/catch 空摘要）、今日分支（损坏自愈）口径不一致；损坏行（半写/手工改库）该日期永久 500，`null`/`{}` 形状损坏同样 500 或破坏契约。修复：parse+形状校验，失败降级空摘要并 warn；不重组伪造历史。回归测试覆盖坏 JSON/null/缺字段三例，本地 vitest `-t 往期` 2 passed。
2. **/vm/[mode] 10 个首页变体无 canonical**（SEO 第一优先）：变体页 generateMetadata 只留 title/description，剥掉首页 canonical('/')/og/twitter；10 个预渲染变体 URL 可直达、无归并信号，与首页竞争同一批关键词。修复：透传 `alternates/openGraph/twitter`（只 canonical 归并，不叠 noindex）；canonical-coverage 守卫加断言。本地 check:overlay 因 fresh worktree 未 vendor（9685 缺失，存量环境态）无法全绿；守卫断言三 snippet 已 grep 实测命中，终局以 CI 为准。

## 队列与用户项（不变）
- PR 默认不自动合并等逐单验收；部署三门、CRON_SECRET 对齐、P0-CD-0 取证、生产台账 CSV、站长验证/sitemap 提交、llms.txt 裁决均为用户项，只登记不代做。
- 下周期候选：/drama、/weather 缺 canonical（drama 在 sitemap 静态清单内）。
