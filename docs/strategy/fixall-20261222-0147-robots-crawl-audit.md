# fixall 2026-12-22 01:47 CST 周期报告：robots.txt 抓取指令与 noindex/sitemap 一致性深查（#844）

SEO/流量第一优先（Issue #844 认领评论 7921349226）。本轮切片：线上 robots.txt 逐条规则、noindex 页与 robots 冲突、参数 URL canonical 归一、尾斜杠口径，及 main 代码对照；与 01:17 OG/JSON-LD（#1197）、01:28 首页载荷（#1198）、战略135（#1199）不重复。结论：main 口径已正确，线上差异为旧部署分叉，无未覆盖漏网项，不新开重复代码切片。

## 实测状态（2026-12-22 01:47–01:56 CST）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 274（draft 10）、open issue 4（#844/#752/#720/#202）；dependabot 告警 0、CodeQL open 11。
- runner 4/4 online 空闲；近 30 个 workflow run 23 success/6 failure/1 queued（queued 不算通过，继承红簇无新类型）。#1019 仍 open、mergeable_state=clean、head `6d91ec2890e9a9fa3ba56c4dba9be07bb3811f31`，居验收队首未合入。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www，/api/health 200（status ok），/api/hub/sites 200/112541B。流量/收录无数据源，标无。main 与线上分叉未裁决，禁止互覆。

## robots 与一致性实测（线上旧部署，单次抓取）
- www /robots.txt 200/200B：`Allow: /`，Disallow `/admin`、`/api/`、`/s/`、`/search`、`/videos?*`；Sitemap 两条均为 www 绝对 URL（主 sitemap + videos sitemap）。apex /robots.txt 301→www 同路径，口径一致。无 AI 爬虫专属规则（GPTBot 等随 `*` 放行，与 llms.txt 200/3753B 并存，属现行 GEO 口径，不重开 llms.txt 专项）。
- 冲突项（线上）：/search 同时被 robots Disallow 且页面 meta `noindex, follow`——禁抓使爬虫读不到 noindex，若有外链仍可能以裸 URL 进索引。/search?q=chatgpt 同为 noindex 且 canonical 归一到 /search，参数面本身正确。
- main 对照（`apps/web-overlay/src/app/robots.ts`，经 API 读 main 原文）：Disallow 只剩 `/admin`、`/api/`、`/s/`，/search 与 /videos?* 已移除，文件注释明确分工原则（私密页走页面级 noindex、刻意不 Disallow，防 noindex 读不到）。即线上冲突已在 main 修复，待验收→部署后自然消除；#860（open/blocked）另有 /search 索引口径守卫在途，不重复开单。
- noindex 页抽测：/me、/offline、/pack、/ask 均 200 + meta `noindex, follow` 且未被 robots 禁抓，口径正确；/login 308、/admin 307（重定向，/admin 另有 robots 禁抓双保险）；无 X-Robots-Tag，与 meta 口径不冲突。
- 参数/归一：首页 `/?utm_source=test` 200 且 canonical 自指无参 www 首页，UTM 不产生重复索引面；/tags/ 308→无尾斜杠口径，/tags canonical 自指；/TAGS 404 + meta noindex，大写路径不产生软重复。
- sitemap 一致性：主 sitemap 895331B、loc 7642，videos sitemap 7020466B、loc 6063；两表 loc 100% www 绝对 URL，无 /search、/admin、/api/、/s/、/login、/pack、/ask、/offline 及带 `?` 参数的 URL 混入（/me 命中 5 条均为 /category/me* 分类页误报，已逐条核）。

## 判定与用户项（不变）
- 本轮无新代码：唯一冲突（线上 /search 双禁）main 已修复、在途 #860 守卫覆盖，部署后按本报告同口径复测 robots 应只剩三条 Disallow。
- 验收队首 #1019（合后盯 regen 并给 github-actions 开 bypass）；#1109 宜 12-23 促销价 stale 线前验收；#854/#871 A/B 裁决宜早于 2027-01-01。
- 只能用户做：P0-CD-0 只读证据回传、生产台账 CSV、部署三门解锁（production secrets、BASELINE 两变量、required reviewer）、CRON_SECRET 对齐、IndexNow secret、AUTH_SECRET 轮换、站长验证与 sitemap 提交、llms.txt 裁决。瓶颈仍在验收→部署→收录回路，SEO 代码面饱和。

## 下周期
main 若合入 #1019 立即盯 regen job 并滚动解锁 dirty 单；否则增量实测（main/PR/CI/runner/线上），无新红不重复开单。

八态：研究/方案完成（robots/noindex/sitemap 三方一致性实测）；开发无新代码（审计型周期，如实标注）；测试以线上抓取/API 实测替代，queued/skipped 不算通过；已创建 PR（本单，纯 md 1 文件，预期门禁接线+CI 整体红为机制性继承红）；独立复核即本轮工作；用户验收待。
