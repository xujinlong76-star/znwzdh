# /similar 平替枢纽页收录口径修复（2026-12-18 fixall 00:47 周期，#844）

## 实测基线（00:47 CST）
- main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba`；open PR 67、issue 4（#844/#752/#720/#202）；dependabot 0、CodeQL 9；4 台 runner 全 offline，CI queued 不算通过。
- 线上旧部署：apex 301→www，www 首页 200/812,992B/TTFB 2.66s，health/hub/robots/sitemap 200。流量无数据源，标无。

## 缺口（源码核实）
`/similar` 是 P0 平替词簇承接页，可索引，但：
1. `?q=` 变体无 canonical 归一、无 robots 限制，og:url 带查询串——无限查询组合薄页（结果全在客户端岛，SSR 无内容）可进索引；
2. `pageShareMetadata` 是 async 工厂，本页漏 `await`，展开 Promise 导致 og/twitter 整组丢失（全仓唯一一处）；
3. SSR 正文只有面包屑 + 客户端岛骨架，无 H1、无站内内链；
4. 不在 sitemap STATIC_PATHS（该文件被 #856/#881 占用，本切片不碰，登记待合入后跟进一行）。

## 口径与改动
- 无 q 枢纽页：可索引，canonical 自指 `/similar`，og:url 归一 `/similar`；
- `?q=` 变体：`noindex,follow` + canonical 归一 `/similar`（同 `/search` 口径）；「X 平替」长尾由服务端渲染的 `/similar/[domain]` 承接；
- 补 `await pageShareMetadata(...)`；
- SSR 新增 H1 + 说明 + 任务锚文本内链枢纽（/scenes、/category、/sites、/graph、/hot，均为真实路由）；
- 新增守卫测试 `apps/web-overlay/test/seo-similar-hub.test.ts` 锁上述口径。

## 验证
- vendor:web 后 vitest：seo-similar-hub 4/4 + indexation-policy 3/3 + seo-index-loop 4/4，exit 0；
- 生成物三件套重生成 + 一致性检查 exit 0（见 PR 描述）；
- 未合并，等用户验收（PR 合并唯一规则）。

## 登记待办
- `/similar` 进 STATIC_PATHS：待 #856/#881 合入后一行跟进；
- 站长验证五变量 compose 透传已在 #847（high，等用户验收），是部署解锁 P0；
- Footer 内链再分配（/category、/collections、/scenes、/similar 无页脚入口，noindex 页占位）与 about/privacy/terms/drama canonical+OG、/weather 定性，为后续候选切片；
- 用户项不变：重部署当前 main、站长平台验证/提交 sitemap、runner 恢复、密钥对齐。
