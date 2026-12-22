# fixall 2026-12-22 03:17 周期——收录数据回路配置面深查（#844）

认领评论：#844 issuecomment-7923707141。开工实测（03:17 CST）：main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 279（draft 10）、open issue 4（#844/#752/#720/#202）；CodeQL 11、dependabot 0、runner 4/4 online；#1019 仍 clean 未合入（验收队首）；线上旧部署 b3c421dc，apex 301→www、www 首页/health/hub 均 200。流量/收录无数据源，标无。

## 深查结论

### 站长验证：通道与线上标签均已就位，基线文档记载过时（本 PR 修正）
- main 代码：`apps/web-overlay/src/app/page.tsx` `searchEngineVerification()` 输出 7 家验证 meta（Google/Bing `msvalidate.01`/百度/360/搜狗/Yandex/字节），env 名登记于 `.env.example`，空值不输出空标签；`apps/web-overlay/test/seo-observability.test.ts` 与 `feed.test.ts` 有守卫断言。验证只挂首页 metadata（各引擎口径即首页验证），`/hot` 无验证 meta 为预期。
- 线上实测（www 首页 813,911B）：google-site-verification、msvalidate.01、baidu-site-verification、360-site-verification 四家 meta 均存在（值不抄录）；搜狗/Yandex/字节未配，属可选增量，非漏网。
- `docs/global-rd/seo-traffic-baseline.md`（2026-12-17 基线）三处记载已与实测不符：「代码未见验证 meta（layout grep 无）」「首页无验证标签」「GSC/百度未连接（无验证标签）」——根源是当时只 grep 了 layout、验证通道在 page.tsx。本 PR 逐行更正并标注复测日期。
- 仍属用户项：验证标签上线 ≠ 站长后台已认领/已提交 sitemap，后台状态代码与线上均不可见，待用户在 GSC/百度/Bing/360 后台确认。

### IndexNow：生产有 key、仓库缺 secret，周提交空转（用户项，已有 #1108）
- 线上 `GET https://www.58q8.com/indexnow-key.txt` 返回 200、32 位 key（生产 env `NAVHUB_INDEXNOW_KEY` 已配，值不抄录）；apex 同路径 301→www。
- main 路由 `apps/web-overlay/src/app/indexnow-key.txt/route.ts` 运行时读 env（`NAVHUB_INDEXNOW_KEY` 优先、`INDEXNOW_KEY` 别名回退、格式校验、未配 404），与推送端 `video-seo.ts`/`scripts/indexnow*.mjs` 口径一致，有 `indexnow-key-route.test.ts` 守卫。
- 仓库侧实测：Actions secrets 仅 `CRON_SECRET`，无 `NAVHUB_INDEXNOW_KEY`；vars `NAVHUB_SITE_URL=https://www.58q8.com`、`HEALTH_PROBE_URL` 已对齐 www。故 `.github/workflows/indexnow.yml` 周提交仍优雅跳过、0 提交（与既有记录一致）。解锁只需用户把生产同值 key 填入仓库 secret 后手动 dispatch 验证；跳过可见化已有在途单 #1108（blocked，等验收），不重复开单。

### GA/统计：注入位齐、线上未启用（用户项）
- main `apps/web-overlay/src/app/layout.tsx`：`GA_ID` 白名单校验后注入 gtag + 条件 preconnect，CSP 已放行 googletagmanager/google-analytics 域（`csp-policy.ts` 及守卫测试）。
- 线上首页无 gtag/googletagmanager 命中，即生产未配 `GA_ID`。是否启用 GA 或以自有 telemetry+服务端日志建流量分母，为用户决策项，不在本周期擅自开启。

## 本周期处置
- 无代码漏网项，不凑代码切片；交付为本报告 + `seo-traffic-baseline.md` 三处过时记载更正。
- 生成物三件套（docs-index/metrics/FILE_INDEX）未重生成：本机克隆内容未通过执行风险检查，本周期不运行仓库脚本，改走 Git Data API 纯文档提交；三件套一致性待 #1019 合入后 PR 阶段豁免口径或后续可执行环境补生成，如实标注不冒充。
- 未合并等用户逐单验收，不自动合并。CI 结果以 checks 为准，未终局不冒充通过。

## 用户项（不变/新增确认）
1. 仓库 secret `NAVHUB_INDEXNOW_KEY` 填生产同值 → 手动 dispatch IndexNow 验证（#1108 验收后空转可见）。
2. GSC/百度/Bing/360 站长后台认领状态确认 + sitemap 提交（验证标签已就位）。
3. `GA_ID` 是否配置（或自有分母方案拍板）。
4. 既有：#1019 验收（队首 clean）、P0-CD-0 生产只读取证、部署三门、CRON_SECRET 对齐、llms.txt 去留一句话。
