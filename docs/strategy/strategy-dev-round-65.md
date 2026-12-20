# 战略轮次65：/about 主要入口补 P0 枢纽内链（2026-12-19 01:28 CST）

## 实测状态（01:28–01:35 CST）
- main `df7c95e463b28ceab868ad6abd2415464c98a420` 未前进；open PR 176、issue 4（#844/#752/#720/#202）；dependabot 0、CodeQL 9。
- runner 仅 Windows online、3 台 Linux offline；CI queued 不算通过（轮次64 已定位托管队列积压，本轮不扩批量解锁）。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www、www 首页 200、/api/health ok、/api/hub/sites 200。流量无数据源，标无。
- 并发避让：fixall 01:17 已认领 #991/#993 覆盖率修复；本轮接 fixall 00:17 登记的储备切片次选「/about 主要入口缺 P0 枢纽」，认领评论 #844/7848256544。

## 深研证据（采集 2026-12-19）
- 同行：There's An AI For That 靠任务意图 URL 词簇（/s/<task>/）承接长尾，第三方估算约 4.83M–4.9M visits/月（2026-11，第三方估算非官方）；Futurepedia 分类枢纽页=编辑导语+透明排序，第三方估算约 439.7K–716K visits/月（多源不一致）；AI工具集（ai-bot.cn）中文场景分类+任务专题双入口，流量第三方估算低可信。跨同行共性：任务/场景枢纽页+工具详情页承接自然搜索，薄页膨胀是负资产。不宣称超越同行。
- 官方：Google Search Essentials 内链规范——链接须可抓取（真实 `<a href>`）、锚文本描述目标页；sitemap 只放 canonical 可索引 URL、提交只是 hint（developers.google.com/search/docs）。百度 sitemap 限制为二手交叉（单文件 <10MB、不支持索引文件提交），以平台界面为准；IndexNow 不覆盖 Google/百度，中文收录非主线。

## 价值门：过
/about 是 sitemap 静态页且为信任页（收录/排序/付费隔离规则），主要入口却只有分类/热榜/简报/合集/短剧/插件市场，P0 承接枢纽 /scenes（场景词簇）与 /similar（平替词簇）不可达。补两条描述性锚文本内链成本极小、本地可验、不碰已判不做项；与 #965/#866（改 about 顶部 metadata hunk）不同区块。

## 落地切片
- 分支 `seo/about-p0-hub-links-20261219`，基线 main df7c95e4。
- `apps/web-overlay/src/app/about/page.tsx` 主要入口新增：/scenes「按场景找工具」、/similar「找相似站与平替」；镜像 apps/web 经 generate-web-mirror.mjs 同步（生成目录不手改，4 个无关既有漂移文件已还原不卷入）。
- 守卫：扩既有真渲染测试 about-privacy-terms.test.ts，断两枢纽 href 与锚文本。
- 验证：vitest 定向 5/5 passed（exit 0）；变异改坏 /scenes href 后 1 failed（exit 1），恢复后镜像一致。生成物三件套重生成并 --check（见 PR 说明）。

## 八态
研究/方案/开发/测试完成；独立复核/批准实施（用户验收）/部署/收录读数未完成。PR 不合并，等用户逐单验收。

## 用户项（不变）
生产部署与基线裁决、密钥对齐（CRON_SECRET/AUTH_SECRET）、站长平台验证与 sitemap 提交、IndexNow/GA 配置、Linux runner 恢复、逐单验收（clean 全绿 #989/#987 可先验）。

## 下一轮
先查 fixall #991/#993 覆盖率修复与 CI 队列回落；队列未回落前只做零/低重叠小切片或验收就绪复核，不批量解锁。
