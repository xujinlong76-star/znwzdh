# fixall 2026-12-23 00:47 CST：线上收录面实测（#844）

## 实测状态（2026-12-23 00:47–01:05 CST）
- main `b6f4bfbb0f921c5fc61a551adde61eff763a098e`（merge-all 清仓推进中，轮内前移以实测为准）；open PR 60（draft 10）、open issue 4；CodeQL open 11、dependabot 告警 0；runner 1/4 online（3 台 Linux offline，main CI/CodeQL/Regen/Deploy pending 无成功终局，不算通过）。
- 线上仍旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`（/api/health 实测）；流量/收录无数据源，标无，不编造。

## 线上收录面证据
- 首页 200/814,296B，TTFB 2.05–3.13s、总耗时最高 18.25s；title/description/canonical（https://www.58q8.com）/og:url/og:image（/og-default.png 200/134,185B）齐全，JSON-LD 6 处，内链 290 条（unique 239）。apex 301→www。
- 主 sitemap 200/895,069B、7,640 URL、0 重复、0 非 www、0 query；构成：/site 6,768、/tags 472、/category 255、/marketplace 79、/scenes 25、/collections 16、/similar 6、/workspace 4、/topic 4、静态 11。lastmod 6,004/7,640（/tags 472 全无、静态全无、/site 1,129 无）；changefreq/priority 各 14（旧部署残留）。
- 随机抽样 12 个 /site URL：10 个首测 200 且 canonical 自指，2 个首测连接被关、复测均 200（125,957B/133,237B）——间歇断连非死链。
- /category/ai-tools（sitemap 内）：两次空响应后复测 200/608,320B，TTFB 2.62s 与 12.67s；/category 200/202,258B TTFB 2.13–9.01s；/tags/开源 200/830,243B TTFB 3.24–10.51s。分类/标签页载荷与 TTFB 是当前收录面最弱项，但属旧部署运行态。
- /search?q=ai 200、canonical /search、robots noindex,follow（口径正确）；/similar 200/80,606B canonical 自指；/cn-direct 线上 404（main 侧 #854/#871 未合未部署，已知）；/marketplace 200/1,168,550B、/brief 200/903,691B（载荷超预算已知项）；/hot 200/490,214B。
- 视频 sitemap 200/7,923,144B、6,063 URL、0 重复，video 标签齐全（thumbnail/title/description/duration/publication_date），未超 50,000 URL/50MB 上限；总耗时 24.85s 偏慢（#963 缓存单在途）。
- robots.txt 200：Disallow /admin、/api/、/s/、/search、/videos?*，双 sitemap 声明 www 口径正确；llms.txt、indexnow-key.txt 均 200（llms 去留待用户裁决，不重开专项）。

## 对照 main 的判定（不重复开代码单）
- main `apps/web-overlay/src/lib/seo/sitemap-entries.ts` 已明确不写 changeFrequency/priority（注释附实测字节占比）、静态页不写 lastModified、tagEntries 无 updatedAt 来源故不写 lastmod——线上 changefreq/priority 残留与 lastmod 缺口是旧部署未上线新版，不是 main 代码缺口。
- sitemap 部分失败保旧版 #910、视频 sitemap 缓存 #963、broken 详情 #1298、apex 残留 #1297 均在途；本轮未发现未被现有 open PR 覆盖的新高置信度 SEO 代码缺口，故 docs-only 取证，不凑代码单（价值门：瓶颈在合入→部署→收录回路）。
- 风险登记：分类/标签/首页 TTFB 秒级抖动与间歇空响应会直接伤爬虫抓取预算；部署新版后须按五路由（/、/category/ai-tools、/tags/开源、/marketplace、/brief）复测 TTFB/载荷，仍超再开 flight 瘦身（不调高预算）。

## 用户项（不变）
runner 恢复、部署解锁/P0-CD-0 生产取证、CRON_SECRET 对齐、IndexNow/GA secret、站长平台提交与收录读数、llms.txt 去留裁决。

## 下周期第一动作
复测 main/open PR 与线上 health；若部署已解锁，优先五路由 TTFB/载荷复测与站长平台收录回路核对；否则继续深挖未覆盖区（A–L 轮换），不重复本轮取证。
