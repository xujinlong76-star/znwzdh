# 线上独有旧页承接（2026-12-24）

背景：旧部署（b3c421dc）独有 9 页，2026-12-23 真部署追平 main 后
/topic、/workspace 状态未复测。本轮实测（2026-12-24 00:05–00:15 CST，
main `4bfe8e9872e6540de4f3a4114d2e88a77db0003d`，线上=main）：

| 旧页 | 线上状态 | sitemap | 首页内链 | 处置 |
|---|---|---|---|---|
| /topic/cn-direct-ai | 404 | 无 | 无 | 308 → /cn-direct |
| /topic/open-source-ai | 404 | 无 | 无 | 308 → /tags/开源 |
| /topic/free-ai-tools | 404 | 无 | 无 | 308 → /tags/免费额度 |
| /topic/efficiency-office | 404 | 无 | 无 | 308 → /category/ai-writing-office |
| /workspace/efficiency | 404 | 无 | 无 | 308 → /scenes |
| /workspace/dev | 404 | 无 | 无 | 308 → /category/developer-resources |
| /workspace/design | 404 | 无 | 无 | 308 → /category/design-and-creative |
| /workspace/ai | 404（首测一次 502，复测三次均 404） | 无 | 无 | 308 → /category/ai-tools |
| /changelog | 200 | 有 | 有 | 已承接，无动作（见下风险） |

依据：8 个目标页逐一实测均 200；sitemap 本轮 7,626 条（23:56 曾测
6,788 条，条数波动原因另线在查），其中旧页仅 /changelog 1 条；
首页 HTML 无 /topic/、/workspace/ 内链。

处置原则：有语义等价枢纽页走永久跳转（Next permanent=true 为 308，
搜索引擎按永久迁移处理，百度 canonical/301 口径同理），不往首页
倾倒、不交百度死链（死链工具仅认 404，跳转后不再是死链，交了
反而可能误删权重）。实现沿既有双层口径：next.config.js redirects
+ proxy 运行时 lib/public-alias-redirects.ts，守卫
test/public-alias-redirects.test.ts 两边同盯，含近似误命中负例。

风险登记（不在本 PR 修）：
- /changelog 虽 200，但实测 2,296,021B、整页 25.0s/38.7s 两测，
  是全站最慢最肥页之一，百度闪电算法与抓取预算双杀；瘦身另立切片。
- /topic、/workspace 裸路径同为 404，盘点清单无此二页（未证曾收录），
  本轮不发明映射；若站长平台查到收录再补。
- 跳转生效需合入后部署（用户手动批准、target=both）；部署后复测
  8 页应回 308 且 Location 为上表目标，再在百度/Google 站长观察
  旧 URL 索引迁移。
