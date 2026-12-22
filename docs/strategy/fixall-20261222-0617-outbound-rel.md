# fixall 2026-12-22 06:17 周期：外链 rel 面深查——/brief 聚合外链补 nofollow

SEO/流量第一优先（Issue #844 认领 comment 7928504883）。近轮已覆盖内链健康（#1216）、title/desc/H1（#1215）、安全响应头（#1213）、图片面（#1211）；本轮补外链面：出站链接 dofollow/nofollow 分布、target=_blank 的 noopener 覆盖、与站内统一口径（`externalLinkRelAttr`）的一致性。

## 实测状态（2026-12-22 06:17 CST）

- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 291、open issue 4、CodeQL open 11、dependabot open 0、runner 4/4 online。
- #1019 仍 open/clean 未合入（队首，CI/gate 类不进自动合并）。
- 线上旧部署 b3c421dc：www 首页 200、apex 301→www、/api/health 200、/api/hub/sites 200。流量/收录无数据源，标无，不编造。

## 线上八页型外链实测（旧部署，HTML 全量解析）

| 页面 | 锚点 | 外链 | 外链 rel 分布 | _blank 缺 noopener |
|---|---|---|---|---|
| / | 315 | 31 | nofollow 24 / dofollow 7 | 0 |
| /brief | 521 | 256 | **dofollow 256** | 0 |
| /site/<详情> | 39 | 8 | nofollow 8 | 0 |
| /marketplace /hot /collections /tags /scenes | — | 0 | — | 0 |

- noopener 面全站健康：八页型 _blank 外链缺 noopener 为 0；main 侧 `SiteOutboundLink` 默认 rel=noopener noreferrer 且有 W494 守卫测试（site-outbound-rel-guard.test.ts）钉住调用点不丢保护词。
- 首页 7 条 dofollow 为精选 AI 入口（NotebookLM/Kimi/豆包/Cursor/Copilot 等编辑精选位），与 24 条目录卡 nofollow 并存，属编辑背书位，不动。
- 详情页官网直达 8 条全 nofollow，与统一口径一致。

## 漏网：/brief 256 条聚合外链全 dofollow

- /brief 外链 256 条（唯一 233、10 个域名）：s.weibo.com 78、toutiao 36、douyin 36、m.baidu 35、search.bilibili 35、zhihu 31 等；其中 147 条指向搜索结果页 URL（微博 ?q=、百度/B站搜索），是机器聚合热榜的标题直达链，不是编辑背书。
- 站内统一口径：`externalLinkRelAttr`（apps/web-overlay/src/lib/site-settings.ts）默认档即 `nofollow noopener noreferrer`，只有后台显式设 dofollow 才放行——目录收录站尚且默认 nofollow，聚合热榜却硬编码 `rel="noopener noreferrer"` 绕过口径，每日轮换的 256 条外链持续给搜索结果页与聚合源传权重。
- main 代码三处同病：`brief/page.tsx`（热榜标题/完整榜单/空态/官方榜单/未覆盖平台共 6 处）、`brief/brief-watch.tsx`（2 处播放直达）、`brief/brief-timeline.tsx`（1 处历史简报外链）。在途 PR 中 brief+nofollow 只有 #1216（站内搜链接，不同锚点），无重复。

## 修复（本 PR）

- brief 三文件全部外链 rel 改为 `nofollow noopener noreferrer`（与 `externalLinkRelAttr` 默认档同串），共 9 处；不改 href/target/样式/上报行为。
- 新增守卫测试 `apps/web-overlay/test/brief-outbound-rel-guard.test.ts`：文本结构断言 brief 三文件所有 target=_blank 锚点 rel 同时含 nofollow+noopener+noreferrer，且至少 9 处（防扫描面缩水静默全绿），与 W494 同口径。
- 未动：首页精选位 dofollow（编辑背书）、admin/用户自有收藏等登录面外链（noindex 面，非本轮范围）、sponsored/ugc（站内无付费/UGC 外链位，code search sponsored 仅文档提及，不硬加）。

## 纪律标注

- 生成物三件套未重生成（本单走 Git Data API 基于 main 构造，未在本地克隆运行仓库脚本；与 #1216 同口径标注）。CI 未终局不冒充通过；未合并等逐单验收。
- 六专项：本轮只跑 Agent0 协调 + 流量SEO 深查修复；代码认知/竞品/AI技术/产品方案/质量安全未单独运行（main 未前进、SEO 第一优先、队列饱和不凑切片）。
- 下周期第一动作：复测本单与 #1216/#1215 CI 终局；查 main/#1019 是否前进；未变则选未覆盖面（先读 #844 最新认领避让并发线）。#1109 促销价 2026-12-23 起 stale，宜 12-23 前验收（既有用户项，不变）。
