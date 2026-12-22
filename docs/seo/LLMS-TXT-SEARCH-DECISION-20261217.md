# llms.txt 与 /search 索引口径处置（#844，2026-12-17 21:17 周期）

基线：main `efbe93c27fafa18742fdfc9793c41099c393589e`；线上旧部署
`b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`（据 #844 基线，本周期未复测 SHA）。

## 实测（2026-12-17 21:20–21:23 CST，curl）

- `https://58q8.com/` 200（3.36s）、`https://www.58q8.com/` 200（4.25s），
  双入口无 301（nginx 用户项，未变）。
- 线上 `/llms.txt` 200、3,753 B：含动态收录计数（「在架活跃收录 6780」）
  与 `/topic/cn-direct-ai`、`/workspace/efficiency` 等链接；main 无
  `topic`/`workspace` 路由、无 llms 路由——照当前 main 重部署后
  `/llms.txt` 无声 404，照搬旧内容则产死链。
- 线上 robots.txt：`Disallow: /search`、sitemap 为 www 口径；
  线上 `/search` 页本身已是 `noindex, follow` + www 自指 canonical。
- main `robots.ts` 已只 Disallow `/admin`、`/api/`、`/s/`；
  `search/page.tsx` 为 `robots: { index: false, follow: true }` +
  自指 canonical；`STATIC_PATHS` 不含 `/search`。即 main 口径已自洽，
  与线上的差异纯属未部署。

## 拍板（自主决定，#844 授权）

1. **llms.txt 保留、内容重写**：新增 `apps/web-overlay/src/app/llms.txt/route.ts`
   + 纯函数 `src/lib/seo/llms-txt.ts`。只链 main 实有路由（单测逐条核对
   page.tsx 存在），不写易过期收录计数，origin 走 `siteOrigin()` 唯一来源
   （与 canonical/sitemap/robots 同口径，规范域名 www 仲裁见 #857）。
   origin 不可得返回 404，不硬编码域名。此为防回归保留，非 llms.txt
   专项/GEO 噱头（已判不做项不重开）。
2. **/search 口径确认有意、代码不改**：noindex,follow + robots 不
   Disallow + 不进 sitemap。理由：禁抓会让爬虫读不到 noindex，已进
   索引的 URL 删不掉；follow 保留内链权重传递。新增守卫断言锁住三点，
   任一漂移先判红再重新拍板。部署后线上 robots 的 `Disallow: /search`
   随新版自动消失，无需用户额外操作。

## 验证

- `node scripts/generate-web-mirror.mjs` exit 0（9628 文件）；
  镜像暴露 main 既有 5 文件漂移（apps/web 侧），未卷入本 PR。
- `vitest run apps/web/test/seo-llms-txt.test.ts apps/web/test/seo-index-loop.test.ts`
  exit 0，10/10 passed（新守卫 6 条）。
- CI 以 PR checks 实测为准；runner offline 时 queued 不算通过。
- PR 不自动合并，等用户验收（2026-12-17 18:22 唯一规则）。

## 用户项（不变）

重部署当前 main、apex→www 301、`NAVHUB_SITE_URL=https://www.58q8.com`、
站长平台验证与 sitemap 提交、IndexNow/GA 配置、runner 恢复。
部署后复测：`/llms.txt` 200 且链接全 www、robots 无 `Disallow: /search`。
