# SEO 战略轮次43：百度普通收录主动推送（#844 收录数据回路）

日期：2026-12-18（CST）。基线 main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba`，线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`。流量/收录无数据源，标无，不编造。

## 实测状态（2026-12-18 02:28–02:40 CST）

- open PR 74、issue 4（#844/#752/#720/#202）、dependabot 0、CodeQL 9、4 台 runner 全 offline（CI queued/failure 不算通过）。
- apex 301→www 已上线；www 首页 200/812,992B，health/hub/robots/sitemap/llms 200。
- 矛盾登记：#887/#888 同改 `/brief` 收录口径，验收时仲裁其一（本轮不碰）。

## 深研证据（采集 2026-12-18 02:30 CST 前后）

- Google 一手：提交 sitemap 只是 hint，不保证抓取/收录；验收回路 = Sitemaps 报告 → Page Indexing → URL Inspection 抽样 → Performance 读数，无读数只能标「已提交待抓取」。
- IndexNow 官方：单次上限 10,000 URL，200 仅表示收到；Google、百度不在参与名单——IndexNow 不能替代 GSC 与百度推送。
- 百度普通收录（二手引用站长平台工具文案，账号内实显为准）：API `data.zz.baidu.com/urls?site=…&token=…` POST 纯文本逐行 URL，单次上限 2,000 条，返回 `success/remain/not_same_site/not_valid`；`remain` 是当日剩余配额唯一可信读数，文档配额与实际常背离（按站点质量动态调整，低质/未实名站曾被回收至个位数/天），重复推送旧链接可能降配额。
- 同行只学方法：Futurepedia 按内容类型拆 sitemap；ai-bot.cn 类目/专题结构（一簇一主页面），其付费收录与我方已判不做的「付费卖排名」冲突，不学。
- 软 404（Google 一手）：内容提示不存在却返回 200 会被排除出 Search 并持续耗抓取预算；非法参数/空结果应真 404。本仓 `/vm/[mode]` 非法 mode 正是此形态（Suspense 流式壳先刷 200），登记为下一候选：detail-gate 加 vm 分支在 proxy 渲染前判定（#863 只补 canonical 未修状态码）。

## 价值门结论：过

缺口是真的：仓库有 IndexNow 双脚本+workflow、seo-audit，但无百度推送（scripts 内 baidu 命中均为站点数据，仅 `BAIDU_SITE_VERIFICATION` 验证变量）。中文内容创作者/小微企业用户的搜索入口以百度为重，百度发现此前只能手动交 sitemap，收录回路缺一环。最小切片只加脚本+纯函数库+测试，零在途 PR 文件重叠，不碰 workflows/.env/high 路径；token 只走环境变量，用户验证后填值即可用。反方已吸收：推送不保证收录、配额以 remain 为准、默认 dry-run 防误推、全量重推烧配额故支持 `--urls-file` 增量。

## 落地切片

- `scripts/lib/baidu-push.mjs`：纯函数（sitemap loc 解析、同 host 过滤计数、2000 分批、推送 URL、token 打码、响应归一化、remain=0/失败即停判定）。
- `scripts/baidu-push.mjs`：CLI，默认 dry-run（无需 token，只读 sitemap 对账）；`--push` 真推须 `NAVHUB_BAIDU_PUSH_TOKEN`；`--urls-file` 增量；逐批记录 success/remain/not_same_site/not_valid。
- `scripts/baidu-push.test.ts`：守卫测试钉口径（跨 host 计数、2000 分批、token 打码、remain=0 即停）。

## 验证证据

- 本机仓库代码执行被安全检查拦截（fetch 后执行风险提示），未运行仓库测试/生成器；生成物三件套按增量手工同步，以 CI 为准，如实标注。
- 新脚本自身实跑（仓库外 staging）：纯函数断言全过；dry-run 对线上 sitemap 实测 `/sitemap.xml` 7,652 条 + `/videos/sitemap.xml` 6,063 条 = 待推 13,715 条、跨 host/非法/重复均为 0、分 7 批，exit 0，未发推送请求。
- 假端点真推实测：2,500 条分 2 批，首批 success=2000/remain=0 后立即停、第二批未发，日志无 token 原文，exit 0。

## 用户解锁项（不变）

重部署当前 main；`NAVHUB_SITE_URL=https://www.58q8.com`；站长平台验证（五变量）+ 提交 sitemap；百度普通收录准入密钥填 `NAVHUB_BAIDU_PUSH_TOKEN` 后先 dry-run 再 `--push`；IndexNow/GA 配置核对；runner 恢复；CRON_SECRET 对齐。apex 301 已完成。

## 下一轮候选

1. `/vm/[mode]` 非法 mode 真 404（detail-gate vm 分支）+ seo-audit 探针扩面。
2. `/submit` 入 sitemap、sitemap 截断告警（等 #881 落地）。
3. 部署后收录读数回路（等部署与站长验证）。
