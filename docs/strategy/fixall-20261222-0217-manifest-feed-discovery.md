# fixall 2026-12-22 02:17 周期——PWA manifest / RSS feed / .well-known 发现面深查（#844）

认领评论：#844 issuecomment-7922248232。main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；线上 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f` 旧部署（health 实测）；打开 PR 275 / issue 4 / CodeQL 11 / dependabot 0 / runner 4/4 online（2026-12-22 02:18 CST 实测）。

## 实测结论

- manifest：`/manifest.webmanifest` 200，name/short_name/lang zh-CN/start_url/scope 齐全；icons 192/512/maskable-512 实测 PNG 尺寸与声明一致，apple-touch-icon 180×180，favicon.ico 200；shortcuts /hot /tags /favorites /offline 均 200；首页与子页均注入 manifest link。theme-color 双档（light #ffffff / dark #090d16）与 manifest theme_color #378ADD 不一致属既有设计口径（viewport 双档优先），不改。
- feed：`/feed.xml` 200 application/rss+xml，50 item，link 50/50 www、atom self www、guid isPermaLink=false 稳定 id；最新 item 2026-12-17、lastBuildDate 2026-12-21——新收录停滞与 harvest/CRON_SECRET 用户项同源，不重复开单。`/feed`、`/rss` 线上 404，main 已有别名 308（#924 已合入 main），属部署分叉，部署后复测。
- .well-known/security.txt：200，但 Contact/Canonical 仍 apex 域名——已由在途 #1110（apex 残留全改 www）覆盖，不重复开单。
- **真漏网（本单修复）**：RSS 自动发现只在首页 `alternates.types` 声明；实测 /hot、/marketplace、/tags 均无 `application/rss+xml` alternate，聚合器/浏览器扩展从子页落地发现不了 feed。无在途 PR 覆盖（autodiscovery/alternates.types/RSS 自动发现三查均 0）。

## 修复

Next 元数据浅合并：子页 `alternates:{canonical}`（全仓 42 处）会整替根布局 `alternates`，故根布局加 `alternates.types` 仍被冲掉。改走根布局显式 `<link rel="alternate" type="application/rss+xml" href="/feed.xml">`（React 提升到 head，同 apple-touch-icon 先例），全站恰一份；首页删 `types` 防重复输出。守卫更新 `apps/web-overlay/test/feed.test.ts`：断言根布局 link 存在且首页不再声明 types。

## 未运行 / 用户项

未跑全量构建与 E2E（目标测试见 PR）；部署、CRON_SECRET 对齐、#1019 验收、生产基线 CSV 仍为用户项。流量数字无数据源，不编造。
