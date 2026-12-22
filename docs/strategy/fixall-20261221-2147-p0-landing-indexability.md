# fixall 2026-12-21 21:47 CST 周期报告：P0 承接页索引面实测（#844）

## 实测状态（2026-12-21 21:47–21:58 CST）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 258（draft 10）、open issue 4、dependabot open 0、CodeQL open 11；runner 4/4 online、queued/in_progress 0。
- #1019 仍 clean 全绿（24 success + 1 skipped）居验收队首，未合入；#1183（21:28 sitemap 深查，带生成物三件套）终局红 10 项，为 main 继承面（E2E/SQLite/覆盖率/前端/门禁接线），非报告内容引入。
- 部署三门未变：production 环境 secrets/variables 均为 0，仓库变量仅 `NAVHUB_SITE_URL=https://www.58q8.com`、`HEALTH_PROBE_URL=https://www.58q8.com/api/health`，`BASELINE_CONFIRMED`/`DEPLOY_BASE_SHA` 未设；仓库 secrets 名单仅 `CRON_SECRET`（值不读、不记）。流量/收录无数据源，标无。

## P0 承接页索引面（线上旧部署 b3c421dc，21:50–21:52 CST 单次抓取）
| 路由 | 状态 | 字节 | 耗时 | canonical | robots meta | H1 | JSON-LD |
|---|---|---|---|---|---|---|---|
| / | 200 | 813911 | 6.64s | https://www.58q8.com | 无（可索引） | 1 | WebSite/Organization，可解析 |
| /similar | 200 | 83340 | 2.65s | 自指 www | 无 | 1 | BreadcrumbList，可解析 |
| /scenes | 200 | 217089 | 5.07s | 自指 www | 无 | 1 | BreadcrumbList/ItemList，可解析 |
| /collections | 200 | 161631 | 8.49s | 自指 www | 无 | 1 | BreadcrumbList，可解析 |
| /marketplace | 200 | 1564307 | 16.21s | 自指 www | 无 | 1 | 无 |
| /marketplace/categories | 200 | 114989 | 2.38s | 自指 www | 无 | 1 | BreadcrumbList，可解析 |
| /tags | 200 | 677665 | 3.63s | 自指 www | 无 | 1 | BreadcrumbList，可解析 |
| /category | 200 | 202258 | 1.45s | 自指 www | 无 | 1 | BreadcrumbList，可解析 |
| /hot | 200 | 558211 | 2.66s | 自指 www | 无 | 1 | BreadcrumbList，可解析 |
| /search?q=AI | 200 | 454494 | 1.94s | https://www.58q8.com/search | noindex, follow | 1 | 无 |

- apex `https://58q8.com/` 301→www；/api/health 200（build `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`）；/api/hub/sites 200/112707B。
- 标题十页互不重复、均含品牌后缀；无 X-Robots-Tag 误挡；索引面无漏网项。

## 观察项与覆盖判定（不开重复单）
1. `/marketplace` 线上 1.56MB、单次抓取 16.21s，为十页最重。main 该页服务端取数已分页（`MARKET_LIST_PAGE_SIZE` + featured/popular/rating/new 各 limit 5–6，hubGet 60s 缓存）；载荷治理已有在途单 #958（卡片按需下发，blocked，红 9）与 #970（首屏体积/内链回归 CI，dirty，红 5），本轮不重复开单，验收时建议 #958 先于 #970。
2. 线上 robots.txt 仍 `Disallow: /search` 且含 `/videos?*`，与 /search 页 `noindex, follow` 口径冲突（禁抓则爬虫读不到 noindex）。main `apps/web-overlay/src/app/robots.ts` 已只 disallow `/admin`、`/api/`、`/s/`，/search 走页面级 noindex 且刻意不 disallow；#860 另有 /search 索引口径守卫在途。属旧部署口径，部署后按 #900 脚本复测，不新开单。
3. 首页 canonical 无尾斜杠（`https://www.58q8.com`）与 sitemap 首页 loc 带斜杠不一致，21:17 周期已登记，待重部署统一。
4. llms.txt 线上仍 200，保留/下线裁决待用户（#860 推荐保留防 404）。

## 结论与用户项
SEO 代码面继续饱和，瓶颈仍在验收→部署→收录回路。本轮无新代码切片，只交报告同步仓库。用户项不变：#1019 验收合入（合后给 regen job 开 bypass）→#1097→#831→#1092；P0-CD-0 只读证据回传与生产台账 CSV；部署三门解锁（production secrets、BASELINE 两变量、required reviewer）；CRON_SECRET 同值核对、IndexNow secret、AUTH_SECRET 轮换；站长平台验证与 sitemap 提交；llms.txt 一句话裁决。

## 下周期
main 若合入 #1019 立即盯 regen job 并滚动解锁 dirty 单；否则复测 #958/#970 终局与线上承接页耗时（同口径单次抓取，防把波动当回归）。
