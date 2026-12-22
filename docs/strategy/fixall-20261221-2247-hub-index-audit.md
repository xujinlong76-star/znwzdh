# fixall 2026-12-21 22:47 周期：顶层枢纽页索引面深查（#844）

认领：Issue #844 评论 7916043927。SEO/流量第一优先；区别于 22:28 /site 详情样本、21:47 P0 承接页、21:28 sitemap 质量。

## 实测状态（2026-12-21 22:47–23:02 CST）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 261、open issue 4、dependabot 0、CodeQL 11、runner 4/4 online。
- #1019 仍 open、clean、全绿（24 success + 1 skipped，skipped 不算通过），居验收队首未合入。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`；apex 301→www、/api/health ok、robots 含双 sitemap。流量/收录无数据源，标无，不编造。
- main 近期定时红：响应式夜间全量 failure、health-probe failure、video-harvest failure（既有归因在途，本轮未复挖）；CodeQL/IndexNow 最近 success（IndexNow 0 提交口径见 #1108）。

## 切片与方法
sitemap（7642 URL）顶层 17 页全量：/、/marketplace、/hot、/brief、/drama、/tags、/collections、/category、/graph、/sites、/videos、/scenes、/about、/privacy、/terms、/changelog、/similar。逐页核状态码、canonical、title/meta description、H1、robots、OG 字段数、JSON-LD 可解析与类型、内链量、HTML 字节数。

## 结果
- 17/17 最终 200（/marketplace 首测 40s 超时、复测 200/1,564,307B/5.06s，属线上响应波动，不定性为故障）；title 17/17 互异、description 17/17 互异且非空（22–106 字）、单 H1 17/17、无 robots 误挡（仅 /videos 显式 index,follow）。
- canonical 自指 13/17；缺失 4 页 /drama、/about、/privacy、/terms（OG 同为 9 字段，缺 og:url）——已被在途 #866《静态页 canonical/og:url 补齐 about/privacy/terms/drama/weather》覆盖（open、blocked），不新开重复单；验收 #866 后部署即清。
- OG 10 字段 12 页；/changelog 仅 3 字段（og:title/description/url，twitter 卡齐全含 image）且无 JSON-LD。main 源码树无 app/changelog（页面在生成/upstream 层，apps/web 生成目录禁手改），且该页 SEO 价值低，不开代码单，登记为已知不一致，待生成层统一 metadata 时顺带收口。
- JSON-LD：除 /about、/privacy、/terms、/changelog、/marketplace 外均有且全部可解析（BreadcrumbList 为主，/sites、/scenes 另有 ItemList，/ 为 WebSite+Organization，/videos 为 BreadcrumbList+CollectionPage）；无解析错误。
- HTML 载荷（字节为实测，耗时受并发影响只作参考）：/marketplace 1.56MB、/changelog 1.52MB、/videos 1.13MB、/brief 0.97MB、/ 0.81MB 为前五；/tags 78KB、/graph 69KB、/about 59KB 最轻。首页载荷已有 #849 量化与 #952 在途，/videos 生成层缓存 #963 在途，本轮不新开重复性能单；部署新版后应按同一口径复测载荷。

## 结论
本切片无未覆盖的高置信漏网项，不新开代码单。剩余动作均为既有在途单验收（#1019 队首、#866 canonical）与用户项（生产基线/部署解锁、密钥对齐、站长平台），不变。

纯 md 1 文件，未合并等用户逐单验收，不自动合并。预期 docs 单门禁机制性继承红（见 20:47 机制结论），skipped 不算通过。
