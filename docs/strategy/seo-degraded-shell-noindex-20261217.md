# 战略轮次39：六类详情页降级壳 noindex（#844）

日期：2026-12-17 22:28 CST 起。基线 main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba`。
线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`（apex/www 双 200 无 301、
health/hub 200，样本 3.77s/4.23s）。流量无数据源，标无，不编造。

## 切片与价值门（过）

#863 登记的未认领候选②：collections / pub / pub-compare / marketplace /
marketplace-author / scenes 六类详情页，中枢取数失败（probe=failed）时
generateMetadata 返回通用标题降级壳，但**没有 robots 标记**，可被收录。

价值证据（仓内实测先例）：site/[id] 已记录——中枢抖动时降级壳会被当作
正常 ISR 快照落盘，一轮审计 997 个详情页有 551 个是降级壳，带全站共用
通用标题、正文靠客户端补，爬虫拿到可索引空页；解法是给坏快照盖章
`noindex, follow`，正常快照覆盖回来后标记一起消失。六类页与 site 页
同一 ISR 机制、同一三态 probe（miss 真 404 由 proxy 存在性闸承担），
唯独漏盖章。本轮把同一口径补齐，正常分支不变。

已知取舍：临时故障会让该快照短期 noindex（与 site 先例一致）。替代方案
「渲染最后一份完整 SSR」需要数据层持久缓存改造，超出最小切片；ISR
revalidate 周期内自愈，且避免软 404 空壳进索引的收益明确。登记为后续
观察项：部署后在站长平台看已排除/软 404 计数变化，无读数不宣称改善。

## 同行与 SEO 深研（采集 2026-12-17，估算标等级）

- Futurepedia：sitemap_tools 仅 2,491 个工具 URL（B 级第三方实测
  2026-11-26），sitemap 是精选子集非全量倾倒；下线页真 404 不留 200 空壳。
  来源 saascity.io/futurepedia-alternatives。
- Toolify：详情完整度影响站内排序，半空条目降权；程序化平替页把薄条目
  补厚承接长尾。目录约 31,318–31,566（B 级，2026-11-26/30 第三方计数）。
- There's An AI For That：11,000+ 任务页承接搜索，单工具页非 SEO 主力，
  索引预算花在聚合意图页（B 级）。
- ai-bot.cn：人工撰写介绍做编辑质量门，从源头避免空壳；月访约 154.5 万
  为 C 级低可信估算（HypeStat，2026-12-17 采集），站方未公布官方访客数。
- 通用处置：内容消失→404/410；有用但不该进搜索→noindex 且保持可抓取
  （勿叠加 robots.txt Disallow，否则爬虫看不到 noindex）；sitemap 只放
  200+可索引+自指 canonical。降级空壳 200+可索引是三者都没做的形态，
  正是本轮修复对象。补厚优先于长期 noindex：noindex 是隔离带非终点。

## 落地

- 六页降级分支加 `robots: { index: false, follow: true }`（marketplace
  为 probe!==ok 分支，miss 由存在性闸给真 404，标记无害）。
- 新增守卫 `apps/web-overlay/test/degraded-shell-noindex.test.ts`（7 条，
  含 site 先例锚点），镜像同步 apps/web。
- 本地验证：vitest 4 文件 41 passed（新守卫 7 + indexation-policy 3 +
  canonical-coverage 13 + seo-invariants 18），exit 0。CI 以 PR checks
  实测为准，queued 不算通过（runner offline）。

## 八态与用户项

研究/方案/开发/本地测试/PR 已创建；独立复核、用户验收、部署、收录读数
待解锁。PR 不合并等用户验收。用户项不变：重部署当前 main、apex→www 301、
NAVHUB_SITE_URL=https://www.58q8.com、站长验证填值与 sitemap 提交、
IndexNow/GA 配置、runner 恢复、密钥对齐。下一轮候选：免费额度/商用词簇
（先仲裁 #861/#864 tool-facts 取数口径）或场景词簇承接页。

## 一手规范补记（采集 2026-12-17）

Google Search Central：200+空壳/错误文案=soft 404 被排除出搜索，数据库
连接损坏是其列明的常见成因（troubleshoot-crawling-errors）；noindex 页
必须可抓取、不得同时 robots.txt Disallow（robots-meta-tag）；sitemap
只放希望出现在搜索结果中的 canonical URL（build-sitemap）；状态码已
锁定 200 后才发现降级时，noindex,follow 为兜底，恢复后须移除
（http-status-codes）。本轮六页正是「ISR 快照已落盘」形态，兜底口径
与一手规范一致。百度官方原文未取得，不以二手冒充，部署后站长平台复核。
