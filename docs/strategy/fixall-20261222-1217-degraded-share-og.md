# fixall 2026-12-22 12:17 周期报告（#844）

## 1 编号与起止
znwzdh-fixall-30m，2026-12-22 12:17 CST 起。主题：SEO/流量第一优先——降级分支分享卡补齐。

## 2 六专项实际运行
- Agent1 代码认知：运行（动态路由 metadata/降级分支审计）。
- Agent2 竞品：未运行（本周期 SEO 切片优先）。
- Agent3 流量SEO：运行（线上实测 + 切片）。
- Agent4 AI技术：未运行。
- Agent5 产品方案：未运行。
- Agent6 质量安全：运行（在途 PR 防重复核对 + 守卫测试）。

## 3 实测状态（2026-12-22 12:17–12:19 CST）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；打开 PR 328（draft 10）、issue 4（#844/#752/#720/#202）。
- dependabot 打开告警 0；CodeQL 打开告警 11（存量，均有修复 PR 在途）；runner 4/4 online 空闲。
- main HEAD check-runs：success 10 / failure 38 / skipped 2 / cancelled 1——main CI 仍红（继承红，skipped/cancelled 不算通过）。
- 线上仍旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`（/api/health 200）；apex 301→www；www 首页 200、canonical `https://www.58q8.com`、Google/Bing/百度/360 站长验证 meta 齐；robots.txt/sitemap.xml（7,642 loc、无重复）/llms.txt/indexnow-key.txt 均 200；/search noindex,follow 且 robots Disallow 并存。
- 首页 HTML 未压缩 813,911 B，TTFB 粗测 1.23–1.83s（含代理）；/videos/sitemap.xml 7,923,144 B、6,063 loc 无重复，下载慢。流量无数据源，标无。

## 4 修复与 PR
审计发现：根布局 openGraph 无 url/title，四页 generateMetadata 降级分支未走 pageShareMetadata 工厂，降级时分享 og:url 缺失、卡片退回站点级：
- `apps/web-overlay/src/app/brief/page.tsx` 过期/双空降级分支补工厂调用。
- `apps/web-overlay/src/app/scenes/page.tsx` 中枢不可达降级分支补工厂调用。
- `apps/web-overlay/src/app/scenes/[id]/page.tsx` 取数失败分支补工厂调用（不指动态卡，默认品牌卡）。
- `apps/web-overlay/src/app/pub/compare/[slug]/page.tsx` failed 降级分支补工厂调用（原注释明说降级态不在此前切片范围，本轮补齐并更新注释）。
- 新增守卫 `apps/web-overlay/test/degraded-share-og.test.ts`（4 tests）。
防重复：#866（drama/weather canonical/og）、#914（noindex 页 og）、#1247（compare og）、#869（collections/marketplace/scenes 详情降级 noindex）、#1249/#1253（offset 钳制）均已覆盖相邻面，本切片不重复改 robots/offset。
验证：vitest `test/degraded-share-og.test.ts test/og-metadata.test.ts` 2 files / 9 tests passed，exit 0。PR 编号与 head 见 #844 回链评论；未合并等用户逐单验收（禁自动合并）。

## 5 新增证据/成果与台账同步
本报告 + 守卫测试；生成物三件套（docs/CODEBASE_FILE_INDEX.md、docs/docs-index.json、docs/metrics.json）重生成并核一致性。本地 maintenance 台账（~/workspace/znwzdh-repo-analysis/maintenance/）停在 2026-12-17，仓内无 maintenance/ 目录，实际防重复靠 #844 认领评论——台账同步缺口登记待补。

## 6 SHA 基线变化
main 基线不变 `a231a70d58e02e335696d20b3c29a6f503d257f8`；线上基线不变 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`。本切片分支基于 main。

## 7 所有权变化
认领已评论 #844（切片+分支 fix/fixall-20261222-1217-degraded-share-og）。文件所有权：上述 4 页 + 1 测试 + 本报告 + 三件套。

## 8 阻塞、矛盾与用户项（未变）
#1019 仍 clean 全绿居验收队首未合入（regen 未触发）；#1109 促销价 2026-12-23 起 stale，宜此前验收；#854/#871 裁决；CRON_SECRET 对齐；P0-CD-0 + 生产台账 CSV → 生产基线裁决 → 重部署；llms.txt 裁决。生产部署/密钥/runner 恢复为用户项，未代做。

## 9 风险变化
降级分享卡缺口关闭（合并部署后生效）；无新增风险。main CI 继承红未变，PR CI 红不等于本切片红，须看目标测试。

## 10 下周期计划
继续 SEO/流量优先：P0 词簇承接页与内链/孤儿页复测、首页载荷与 videos sitemap 体积治理评估（#963 在途先核对）、滚动解锁 dirty 单（只推原分支不合并）。
