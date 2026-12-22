# fixall 2026-12-22 00:17 周期——语言信号面深查（lang/hreflang/og:locale/inLanguage，#844）

SEO/流量第一优先（Issue #844 认领评论 7918786382）。本周期主题：语言信号面——此前各轮覆盖索引/内链/sitemap/软404/资源交付/出站 rel，语言信号（html lang、hreflang、og:locale、JSON-LD inLanguage）未成面查过（PR 标题检索 hreflang 0 条）。

## 实测状态（2026-12-22 00:17–00:30 CST）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 267（draft 10）、open issue 4、dependabot 0、CodeQL open 11、runner 4/4 online 不忙。
- #1019 仍 open、mergeable clean、head `6d91ec2890e9a9fa3ba56c4dba9be07bb3811f31`、检查 24 success + 1 skipped（skipped 不算通过），居验收队首未合入。
- main 定时红仍在：video-harvest failure（2026-12-21T15:22Z，CRON_SECRET 不一致已知用户项）、health-probe failure、响应式夜间 failure；CodeQL/IndexNow success。均为已知项，本轮无新增。
- 线上旧部署 `b3c421dc` 分叉不变；流量/收录无数据源，标无。

## 线上样本（浏览器只读实测，8 页）
首页、/search、/site/nav-38116079bb94、/category/reg-ai-tools（重定向至 /category/ai-tools）、/submit、/tags、不存在路径（显示 404 页）、apex https://58q8.com/（跳转至 www，状态码浏览器未显示）——8 页均可达、title 正常。
- sitemap.xml 全文无 hreflang/xhtml 条目；manifest.webmanifest `"lang":"zh-CN"`（文本抓取复核一致）。
- **未验项（如实标）**：本轮浏览器无法打开 view-source/DevTools，8 页 head 字段（html lang、hreflang link、og:locale、canonical、JSON-LD inLanguage/@type）线上实际值未直接验到，不把「看不到」写成「没有」。下轮若有可读 head 的路线再补线上直验；在此之前结论以 main 代码口径 + sitemap/manifest 旁证为准。

## main 代码口径（GitHub 代码检索 + 文件直读）
- `<html lang="zh-CN">`：根布局 `apps/web-overlay/src/app/layout.tsx:291`、global-error、not-found-html 三处一致，无第二口径。
- og:locale：`zh_CN` 两处（layout.tsx:129、lib/seo/metadata.ts:133），与 lang 同语种、格式差异为 OG 规范（下划线）本身要求，非不一致。
- JSON-LD inLanguage：`zh-CN` 仅 WebSite（json-ld.ts:79）与 ProfilePage（:293）两处；BreadcrumbList/ItemList/SoftwareApplication/Organization 构建器不带 inLanguage——schema.org 中 inLanguage 非必填，缺省不构成错误信号，属可选补齐项，不单独立项。
- hreflang：代码零实现（检索命中全为 docs/deliverables 规划文本）；`alternates.languages` 零使用，x-default 零命中；sitemap 无 alternate 条目与代码一致。
- manifest lang `zh-CN`（app/manifest.ts）与线上一致。

## 判定
- 单语种（zh-CN）站点无语言变体页，hreflang 的用途是声明语言/地区变体互链；无变体时不加 hreflang 是正确口径，硬加自引用 hreflang 无收录增益、反而引入维护面。**不开发**，与已判不做项不冲突；将来若上英文版/繁体版，hreflang + alternates.languages + sitemap alternate 须同批落地，届时再开切片。
- 语言信号四面（lang/og:locale/inLanguage/manifest）在 main 口径一致，无分裂、无漏网项；唯一保留为线上 head 未直验（见上），不据此宣称线上已验。
- 本轮纯 docs 1 文件，不为可选 inLanguage 补齐再添代码队列（队列瓶颈在验收，边际收益接近零）。

## 八态与下周期
研究/方案完成；无开发项；PR 已创建待用户验收（报告完成≠任务完成）。下周期第一动作：复测 #1019 与验收队首状态，另选未覆盖面（或补线上 head 直验若路线可用）。
