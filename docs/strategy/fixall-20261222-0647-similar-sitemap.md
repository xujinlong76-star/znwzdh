# fixall 2026-12-22 06:47 周期：sitemap 平替详情页种子恢复 + 线上 sitemap 抖动态登记

SEO/流量第一优先（Issue #844 认领 comment 7929436289）。近轮已覆盖内链（#1216）、外链 rel（#1217）、title/desc/H1（#1215）、安全响应头（#1213）、图片面（#1211）；本轮查 sitemap 质量与收录回路。

## 实测基线（06:47–06:57 CST）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未前进；open PR 294、issue 4、dependabot 0、CodeQL 11、runner 4/4 online idle。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`；apex 301→www；www 首页 200/813,911B/TTFB 2.01s；/api/health 200；/api/hub/sites 200/112,541B；robots 含两条 Sitemap 行；/search noindex,follow；llms.txt 200（裁决待用户）。
- 流量无数据源，标无。

## 新证据：线上主 sitemap 两态抖动
同一 URL 在本轮抓取中出现两态：
- 完整态：895,331B、7,642 条（/site/ 6,770、tags 472、category 255、marketplace 79、scenes 25、collections 16、similar 6、workspace 4、topic 4 等），零重复、全 www+https、lastmod 6,006 条；
- 截断态：6,715B、69 条（仅静态/场景/合集/平替精选/workspace/topic），/site/、tags、category 全缺。
06:47 首抓完整态，随后连续三次截断态，06:54 起连续六次完整态。旧部署上游取数失败时静默返回截断清单且 HTTP 200——爬虫若在截断窗口抓取，会收到「全站只剩 69 页」的错误信号。main 已有完整性守卫（活跃站点清单失败抛错保旧快照，`sitemap-active-inventory.test.ts`）且 #910 在途覆盖部分失败口径，本轮不重复开同类切片；部署解锁前该风险只能靠部署消除，登记用户项不变。

## 真缺口与修复
完整态 similar 族 6 条 = 枢纽 `/similar` + 5 条详情 `/similar/{cursor.com,midjourney.com,notion.so,chatgpt.com,deepseek.com}`。main 的 `sitemap-entries.ts` 只保留枢纽（STATIC_PATHS），5 条已提交详情页种子丢失；`/similar/[domain]` 在 main 可索引、自指 canonical、零命中 noindex，部署后将失去 sitemap 发现通道（内链面 #1112 已补）。
修复：`sitemap-entries.ts` 新增 `SIMILAR_SEED_DOMAINS`（与线上已提交口径一致，不扩围）+ `similarEntries` 纯函数（去重、大小写归一、域名形状校验拒绝 scheme/路径/端口），`sitemap.ts` 接线，新增守卫测试 `test/similar-sitemap-entries.test.ts`（种子口径、过滤规则、接线防写好不用）。
不扩围理由：任意域名可拼 `/similar/{domain}`，批量提交全部站点域名等于数千张机器平替薄页；扩围须先有命中数/质量门数据。

## 验证
- 本地 node strip-types 直跑源码纯函数（stub 相对依赖）：种子口径、去重、非法域名过滤断言全过，exit 0。
- vitest 正式运行待 CI vendor；生成物三件套未本地重生成（与 #1216/#1217 同口径标注）。
- 未合并，等用户逐单验收；CI 未终局不冒充通过。

## 登记
- 线上 /topic/*（4 条）、/workspace/*（4 条）在 main 无对应路由，部署后将 404 且 sitemap 自动不再提交——属生产基线分叉，待基线裁决时一并处置（重定向或恢复页面），本轮不擅自定口径。
- 用户项不变：#1019 队首验收（合后 regen bypass）、#1109 宜 12-23 前验收、P0-CD-0/迁移台账、部署三门、CRON_SECRET 对齐、IndexNow/GA/站长验证、llms.txt 裁决。
