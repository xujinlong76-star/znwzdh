# 每小时维护 2026-12-22 11:28 CST：/similar/[domain] 逐页 OG 分享卡

认领：Issue #844 评论 7935879074。基线 main `a231a70d58e02e335696d20b3c29a6f503d257f8`。

## 实测（2026-12-22 11:28–11:37 CST）

- main 未变；open PR 325、issue 4、dependabot 0、CodeQL open 11、runner 4/4 online。
- #1019 open/clean 居验收队首未合入；#1109 open/blocked（促销价续核，宜 12-23 前验收）。
- 线上旧部署 `b3c421dc`：apex 301→www，www 首页 200（TTFB 2.23s，旧部署），
  /api/health ok，/api/hub/sites 200/112541B，/feed.xml 200/50 条。
- 流量/收录无数据源，标无。瓶颈仍在验收（#1019）→部署→收录回路。

## 切片（SEO 第一优先：P0 平替簇分享面）

核查结论：category/collections/marketplace/scenes/site/tags 六族动态详情页
均有 `opengraph-image.tsx` 逐页分享卡，`/similar/[domain]`（P0 平替簇承接页）
只有通用品牌卡——`generateMetadata` 调 `pageShareMetadata` 未传 `imageUrl`，
分享出去看不出目标站与命中数。在途标题搜索 og/alt/feed 无覆盖；
#1250 只改 canonical 归一化，不动 OG 图（两单同文件不同 hunk，合并时注意）。

改动：

1. 新增 `apps/web-overlay/src/app/similar/[domain]/opengraph-image.tsx`：
   1200×630 统一构图（ogShareCard，section `SIMILAR SITES`）；取数只走中枢
   `/api/similar/lookup` 直连（3600s，与页面 ISR 同档），不触发本地快照/
   站外 safeFetch 回退——分享卡是高频爬虫请求；中枢无响应出通用文案，
   不写假命中数。主标题「目标站名 → 请求域名」ASCII 回退（Satori 无 CJK）。
2. `page.tsx` generateMetadata：有真实命中（count>0）时传
   `imageUrl: ogImageUrl(canonical)` + imageAlt；零命中薄壳不指图
   （与 tags 降级口径一致，避免假数字卡）。
3. 守卫 `test/og-share-image.test.ts`：ROUTES/PAGES 各加 similar 一族，
   锁「图路由存在 + imageUrl 恰一处」。

## 验证（本地实跑）

- vitest 定向：`og-share-image` + `og-metadata` 2 文件 32 tests passed。
- `node scripts/generate-web-mirror.mjs` exit 0（镜像含新图路由；
  3 个存量漂移文件 navigation-content/github/html-metadata-context
  非本轮改动，已还原不卷入）。
- 生成物三件套重生成 + 一致性校验：见 PR 说明（提交前实跑）。

## 未做/用户项（不变）

#1019→#1109 逐单验收、#854/#871 裁决、CRON_SECRET 对齐、
P0-CD-0 取证+迁移台账→基线裁决→重部署→站长/IndexNow/GA、llms.txt 裁决。
本单未合并等逐单验收，CI 未终局不算通过。
