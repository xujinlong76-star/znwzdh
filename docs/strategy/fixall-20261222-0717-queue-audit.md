# fixall 2026-12-22 07:17 周期——全队列状态审计（#844）

采集时间：2026-12-22 07:17–07:35 CST。流量数字无数据源，标无。

## 实测状态
- main `a231a70d58e02e335696d20b3c29a6f503d257f8`（未变）；open PR 296、open issue 4、dependabot open 0、CodeQL open 11、runner 4/4 online。
- 线上：www 首页 200（TTFB 2.43s、813,911B）；apex 301→www；/api/health 200 build `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`；/api/hub/sites 200。线上仍为与 main 分叉的旧部署，main 不等于线上。
- SEO 抽查：robots.txt 含 Sitemap 双条（主+videos）；主 sitemap 7,642 loc 全唯一、全 www、无 query、lastmod 6,006；videos sitemap 6,063 loc 全唯一、lastmod 0（#1183 已深查）；/search noindex,follow + canonical /search；404 真 404 + noindex；首页 canonical/og:url 为 `https://www.58q8.com`（无尾斜杠），sitemap loc 与 JSON-LD url 带尾斜杠（#1200/#1206 已覆盖该面）。

## 296 PR 全量 mergeable 分布（逐单 GET 实测）
- blocked 278（非 draft、base main）；clean 4（main 基 1 单 = #1019，head `6d91ec2890e9a9fa3ba56c4dba9be07bb3811f31`；非 main 基堆叠 3 单）。
- dirty 13：非 draft 仅停登记 #553（DO NOT MERGE）、#826/#1020（巨型 live-sync 出口）、#887（口径冲突）；draft 9 单（#503/#759/#760/#763/#768/#770/#970/#979/#980）。无可滚动解锁的新 dirty 单。

## 共同红簇覆盖核查（近 8 PR：#1210/#1212/#1215/#1216/#1217/#1219/#1220/#1221）
- 每单约 10 项共同红：门禁接线、前端门禁、SQLite 测试 3 分片、E2E 分片、覆盖率、CI 整体。main 本身同簇红（check-runs 36 failure / 10 success / 2 skipped / 1 cancelled，含 scheduled probe/harvest）。
- 门禁接线根因（#1220 日志）：file-line-ratchet 8 文件超基线合计 +46 行（继承债，修复单 #1097 在途）；file-index/docs-index/generated-consistency 为该单新增 2 文件未重生成三件套（FILE_INDEX total 12,106 vs git ls-files 12,108）。
- SQLite 分片 1/3 共 6 失败：a11y-contrast、drama-unified-page、url-hygiene、silent-catch（signin:58）→ #1141；seo-index-loop 基线 15→16 → #1165；fullscan-l G4/G5 → #878。无漏网。
- raw-palette → #1221（07:17 新开，CI 进行中）；CodeQL 11 条 → #831/#829/#1085/#1102 等在途单覆盖（抽查 #349/#351/#352 均在 #1085）。

## 结论与用户项（不变）
- 本轮无新高置信度漏网问题，不新开功能切片；瓶颈仍在验收→部署→收录回路。
- 用户项：#1019 验收合入（队首 clean 全绿，合后盯 regen + bypass）；#1109 宜 12-23 前（促销价 stale）；P0-CD-0 生产只读取证回传、迁移台账 CSV、部署三门解锁、CRON_SECRET 对齐、AUTH_SECRET 轮换、站长平台验证/sitemap 提交、IndexNow secret、llms.txt 去留、#854/#871 A/B、#826/#1020/#887 关单裁决。
- 下周期第一动作：复测 #1221 CI 终局与 #1019 状态；若 main 变化，先滚动复测 dirty 分布再认领切片。

> 注：本报告经 GitHub API 推送，未本地重生成生成物三件套（克隆内容执行风险检查未放行运行生成脚本），门禁接线预计因此判红，与既有 docs 单同因；#1019 合入后 regen job 统一刷新。
