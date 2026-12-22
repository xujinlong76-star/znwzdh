# fixall 2026-12-22 09:17 周期：PWA 离线壳 sw.js 与 lib 白名单漂移修复（#844）

## 实测基线（09:17–09:30 CST）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 307、open issue 4（#844/#752/#720/#202）、dependabot open 0、CodeQL open 11、runner 4/4 online。
- #1019 仍 open/clean（head `6d91ec28`），队首等用户验收，合后盯 regen + bypass 不变。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www；www 首页 200/813,911B/TTFB 2.28s；/api/health 200；/api/hub/sites 200/112,541B。流量无数据源，标无。
- main 最近 run：video-harvest/health-probe failure（CRON_SECRET 不一致已知用户项）、CodeQL success。

## 缺口（本轮新查，PWA/manifest 面）
- manifest 面核查无漏网：图标 192/512/maskable/apple-touch 尺寸与声明一致，shortcuts 五路由在 main 均存在，线上 manifest 200。
- 真漂移：`src/lib/offline-shell.ts` 的 OFFLINE_SHELL_ROUTES 已删 `/algorithms`（8 条，注释称「与 public/sw.js 的 SHELL 里的 HTML 页一致」），`test/offline-shell.test.ts` 亦钉 8 条；但 `public/sw.js` SHELL 仍含 `'/algorithms'`——该路由 2026-12-11 已随算法实验室删除、main 无此路由，部署后 SW 安装将预缓存一个 404 死路由（allSettled 不阻断接管，但每次安装多一次无谓抓取，precacheOfflineAssets 还会再抓一遍；且注释一致性声明为假）。
- `test/pwa-offline.test.ts` 标题仍写「9 条」且未禁 `/algorithms`，漂移无守卫拦截。

## 修复
- `public/sw.js`：SHELL 删除 `'/algorithms'`（缓存名 navhub-v7 不动，避免无谓全量失效；导航 network-first，旧缓存里的该页在线时仍返回真 404）。
- `test/pwa-offline.test.ts`：标题改 8 条、新增禁 `/algorithms` 断言与 SHELL HTML 路由精确集断言（与 lib 白名单逐条一致，防再漂移）。

## 验证
- 本地 worktree 触发执行风险检查，未在本地运行仓库代码/测试；改动经 GitHub API 纯文本替换并断言锚点唯一命中，vitest 待 CI。生成物三件套未本地重生成（与近轮同口径）。
- 未合并，等用户逐单验收；CI 未终局不冒充通过。

## 用户项（不变）
#1019 验收合入（合后 regen bypass）；#1109 宜 12-23 前验收；P0-CD-0 生产只读取证回传、迁移台账 CSV、部署三门解锁、CRON_SECRET 对齐、AUTH_SECRET 轮换、站长平台验证/sitemap 提交、IndexNow secret、llms.txt 去留、#854/#871 A/B、#826/#1020/#887 关单裁决。
