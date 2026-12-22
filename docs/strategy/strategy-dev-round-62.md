# 战略轮次62（2026-12-18 22:28 CST）P0 收录回路 dirty 单解锁第三批

## 实测状态（22:28–22:35 CST）
- main `e99045dcb63f8a2aa6be0af4bac8f40a790278c0`；open PR 172、issue 4（#844/#752/#720/#202）。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www，www 首页/health/hub 均 200。流量无数据源，标无。
- 认领评论 7843400595（#844）。并发避让：fixall 22:17 第二批、维护轮切片均无重叠。

## 深研证据（采集 2026-12-18 22:3x CST，只学方法不抄内容）
- 同行 myaizhinan.com 榜单页：首屏以「国内可直接访问数 + 免费额度数」作筛选口径、标注更新日期、价格额度以官网为准。方法印证：国内直连/免费额度簇承接页须口径公开+日期真实，我方 tool-facts 路线一致；流量无官方数据，标无（D 级），不宣称超越。
- 官方口径二手核对（B 级）：dateModified 与可见日期须一致、sitemap lastmod 仅在持续可验证准确时被 Google 采用、IndexNow 只通知参与引擎（Bing/Yandex 等，Google 不参与）。印证 #901（真实 dateModified）、#925（sitemap lastmod 归一）、#907（IndexNow keyLocation 统一）三单价值；假新鲜度为反模式，不做。

## 价值门裁决
过门（解锁而非新叠）：172 单队列下 P0 收录回路已被在途单覆盖，瓶颈是 dirty 阻断逐单验收；本批 6 单均为收录回路关键件（dateModified/IndexNow/sitemap/别名 308/404 承接/发现入口），解锁直接服务验收与部署后收录读数。不开新功能 PR。

## 落地切片（6/6 解锁，未合并等用户逐单验收）
逐单本地真合并 main→原分支，冲突仅生成物三件套（CODEBASE_FILE_INDEX/docs-index/metrics），真实生成器按 gen-docs-index→gen-docs-metrics→gen-file-index 重生成（exit 0）；经 Git Data API 推回原分支非强推，远端 tree 与本地合并 tree 逐一一致（assert 通过）。

| PR | 新 head | 文件(vs main) |
|---|---|---|
| #901 详情 WebPage+dateModified | `f4245da0922fe263e281e8bcad735edb352ca4ca` | 8 |
| #907 IndexNow keyLocation 统一 | `20721cfee498dd7f134d798ba75ed0100a40574f` | 5 |
| #925 插件 sitemap 保留字/lastmod | `ba95e62ef20101f7af3c6fddd8685a001725f4df` | 5 |
| #924 单数别名 308 收口 | `2a386d1a0c12f3c165125128e2be16d1dc62c477` | 7 |
| #899 404 恢复 P0 入口 | `56f455222c8af5e06100429d280b382d2dcd28a9` | 7 |
| #895 发现入口口径统一 | `547911f998405435bc443975c0d59b09abc88802` | 6 |

checks 以 CI 为准（queued 不算通过）；runner 此前实测 offline，恢复为用户项。

## 八态
研究/方案/开发（解锁）/测试（生成器 exit 0 + tree 一致性）完成；已创建 PR（本报告单）未合并；独立复核、用户验收、部署、收录读数未完成。

## 用户项
1. 逐单验收本批 6 单（以新 head CI 为准）。
2. 生产基线裁决后重部署（线上仍 b3c421dc）；env 填值 NAVHUB_SITE_URL=https://www.58q8.com、站长验证、IndexNow/GA；站长平台验证与 sitemap 提交。
3. runner 恢复、密钥对齐 #752。

下一轮：先读 #844 最新认领防重复，继续解锁剩余 dirty SEO 单（ItemList 族 #931/#934/#935/#938/#948/#950 等）或按验收反馈处理。
