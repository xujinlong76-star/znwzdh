# SEO：404 恢复链接补 P0 承接入口（/scenes 场景 + /similar 平替）

- 日期：2026-12-18（fixall 03:47 周期，Issue #844）
- 基线：main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba`
- 状态：已开发 + 本地验证，开 PR 未合并，等用户验收（不自动合并）

## 问题

`apps/web-overlay/src/lib/recovery-links.ts` 的 `RECOVERY_LINKS` 是 404
恢复出口的单一来源：框架 404 页（`components/not-found-view.tsx`）与
proxy 存在性闸的真 404 自包含 HTML（`lib/not-found-html.ts`）共用同一份
数据。改动前 8 条出口为 `/`、`/category`、`/hot`、`/marketplace`、
`/tags`、`/collections`、`/graph`、`/favorites`。

P0 词簇承接页不在其中：

- `/scenes`（场景词）：已进 sitemap `STATIC_PATHS`，是场景工作流索引页；
- `/similar`（平替词）：平替枢纽页，但站内入口只有工具栏、搜索对话框等
  客户端岛，服务端 HTML 里没有指向它的常驻内链。

404 是导航站最高频的失败面（外链失效、收藏存旧 id、手输打错）。死链
落地时用户最需要「换个入口继续找」，爬虫也只认服务端 HTML 里的链接；
两个 P0 承接页缺席恢复出口，等于这批落地流量与抓取信号都接不住。

## 避让核实（本周期审计结论登记）

两条只读审计线提出的候选经 82 个在途 PR 全文件集逐文件核对，全部已被
覆盖，故不重复做：

- `/weather`、`/about`·`/privacy`·`/terms` 缺 canonical/OG → #866；
- `/marketplace/[slug]`、`/marketplace/author/[key]` 降级壳缺 noindex
  → #869 / #879；
- `/videos` 中心页缺 ItemList、`/videos/v/[id]` 缺 origin 时 JSON-LD
  回退假域名 → #876 / #868；
- `/marketplace/categories` 不进 sitemap → #882 已按 noindex 口径处理。

本切片涉及文件（`lib/recovery-links.ts`、`components/not-found-view.tsx`、
`test/not-found.test.ts`）与全部在途 PR 零重叠。

## 改动

1. `RECOVERY_LINKS` 新增两条，排在 `/marketplace` 之后、`/tags` 之前，
   锚文本用任务词：
   - `/scenes`「场景工作流」——按场景找能办完一件事的网站流程，照着步骤走；
   - `/similar`「找平替」——输入网址或工具名，找最相似的替代网站。
   新增图标键 `scenes` / `similar`。
2. `not-found-view.tsx` 图标映射补 `scenes: Workflow`、
   `similar: ArrowLeftRight`（类型 `Record<RecoveryIcon, LucideIcon>`
   保证不漏）。
3. `test/not-found.test.ts` 新增守卫：两条 P0 出口必须存在、锚文本含
   「场景」/「平替」、且 href 在真实路由表里（既有死链校验自动覆盖新条目）。
4. proxy 真 404 HTML 无需改代码：它 map 同一份 `RECOVERY_LINKS`，
   自动带上两条新出口。

## 验证（本地实测）

- `node scripts/vendor-web.mjs` exit 0；三文件 overlay 与 `apps/web`
  镜像逐字节一致（`cmp`）；vendor 带出的既有漂移 6 文件未卷入本 PR。
- `vitest run apps/web/test/not-found.test.ts`：12/12 通过。
- 变异：锚文本「找平替」改「找替代」（overlay + 镜像双改）→ 1 红；
  恢复后 12/12 全绿。
- 文档三件套重生成 + consistency 校验见 PR 说明。

## 不做 / 后续

- 不往恢复出口塞更多入口（/videos、/brief、/drama 等）：404 出口贵在
  通用与克制，本轮只补 P0 词簇两个承接页；其余待有落地数据再议。
- 流量数字无数据源，标无；效果待部署后看站长平台收录与 404 落地读数。
