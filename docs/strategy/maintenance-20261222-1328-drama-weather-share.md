# 每小时维护 2026-12-22 13:28 CST——/drama + /weather 分享卡/canonical（#844）

SEO/流量第一优先第 3 项（内链/分享卡一致性）：可索引枢纽页分享卡补齐。
采集 2026-12-22 13:28–13:40 CST；流量/收录无数据源标无。

## 实测状态
- main `bf6edba69440be3d1ec2f87b6c35f6e55fb53639`（#1019 合入点）；
  open PR 330、open issue 4；dependabot 0；CodeQL open 11（均已有
  修复 PR 在途）。
- Linux runner 3/3 offline、仅 Windows online（13:31 实测，与
  fixall 13:17 记录 4/4 online 不同；runner 恢复为用户项）。
- main CI run 50972283531 未终局：4 failure / 4 cancelled /
  7 queued / 3 in_progress（queued 不算通过）；Regen run
  50972283462 failure（一致性漂移，修复单 #1255 在途等验收）；
  Deploy success 仅 plan job、真部署 skipped，不认定部署。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`，apex
  301→www，www 首页 200/813,911B，/api/health ok、hub 200。
  main 与线上分叉未裁决，禁止互覆。
- 最近更新 30 个 open PR：blocked 30 / clean 0 / dirty 0。

## 缺口（逐页核对）
sitemap `STATIC_PATHS` 16 条中，`/drama` 是唯一缺
`alternates.canonical` + `pageShareMetadata` 的可索引枢纽页
（`drama/page.tsx` generateMetadata 只回 title/description，
无 layout 补位；文件头自称骨架照抄 /videos，但其
canonical/分享卡口径没抄过来）。后果：参数变体不收敛，分享卡
只继承根布局默认 OG（无页面级 og:url/og:title/og:description）。
`/weather` 同型（不在 STATIC_PATHS，顺带同切片）。
近期 PR 未覆盖：#1254 四文件、#1253/#1251/#1250/#1247 均无关；
#1230 OG 守卫自动发现只覆盖已接入文件，抓不到未接入的 drama。

## 本轮修复（本 PR）
- `drama/page.tsx`：description 提常量，加 canonical `/drama`
  与 `pageShareMetadata`（照 /hot 写法），不动取数与渲染。
- `weather/page.tsx`：同法补 canonical `/weather` + 分享卡。
- `test/og-metadata.test.ts`：MIGRATED 登记 drama/weather 两行
  （与 #1230 的 MIGRATED 扩围需 rebase 协调，属预期信号）。
- 不带生成物三件套（遵守 #1019 PR 侧闸）。

## 验证
- 源码亲验：两页原 generateMetadata、/hot 工厂用法、
  STATIC_PATHS 16 条逐页核对（审计子线 + 主线复核）。
- 本地未跑全仓测试（无干净克隆执行条件，如实标注）；以本 PR
  CI 为准，CI 未终局不算通过；系统性继承红（E2E/SQLite/覆盖率/
  前端/门禁接线）非本单引入，见 fixall 12:47/13:17 映射。

八态：研究/方案/开发完成；测试待 CI；已创建 PR（本单）；
独立复核待 CI；批准实施/用户验收待用户逐单验收。
用户项：#1255 优先验收（regen 自洽）+ github-actions bypass；
Linux runner 恢复；#1109 宜 12-23 stale 线前验收；
P0-CD-0 取证/部署三门/CRON_SECRET/llms.txt 裁决不变。
下一轮：复测 main CI 与本 PR CI 终局、runner 是否恢复。
