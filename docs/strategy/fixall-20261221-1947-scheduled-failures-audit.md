# fixall 2026-12-21 19:47 CST 周期：main 定时任务失败覆盖核查（#844）

## 实测状态（2026-12-21 19:47–19:58 CST）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 251（draft 10）、open issue 4、dependabot 0、CodeQL open 11、runner 4/4 online、queued 0。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www、www 200、/api/health ok、/api/hub/sites 200。流量/收录无数据源，标无，不编造。main 与线上分叉未裁决，禁止互覆。
- #1019 仍唯一 clean 全绿居验收队首，未合入；合入后须盯 regen job 与分支保护 bypass（用户项）。

## 切片：定时任务最近 failure 逐项归因（run/job 日志实测）
| workflow | 最近 run | 红因（日志实证） | 覆盖/归属 |
|---|---|---|---|
| health-probe | 50754383700 failure（12-21 15:48 CST） | HEALTH_EXIT=0、HARVEST_EXIT=1；告警步 exit 1 为设计行为，已评论 #752；「video-harvest 无成功运行记录」 | 采集新鲜度→CRON_SECRET 用户项（#752） |
| video-harvest | 50737112425 failure（12-21 13:41 CST） | Trigger harvest 步 HTTP 401 `Unauthorized: invalid cron secret`；SITE 已是 https://www.58q8.com，301 问题已消 | 仓库 secret 与服务端 CRON_SECRET 不一致，只能用户对齐后 dispatch 验证 |
| links-weekly | 50686385292 failure（12-20 22:07 UTC 建、12-21 09:37 CST 执行） | lychee sha256 OK 后 `tar: lychee: Not found in archive` exit 2 | 已有修复单 #1148（blocked，等验收；workflows high 路径） |
| video-health-sweep | 50608059645 failure（12-20 17:32 CST） | Validate config：NAVHUB_SITE_URL 必须为 https://www.58q8.com | 变量已于 12-20 22:55 CST 改 www，本轮 API 读回确认（NAVHUB_SITE_URL/HEALTH_PROBE_URL 均 www）；该红为改前旧跑，待下次 schedule/dispatch 验证，另仍受 CRON_SECRET 制约 |
| IndexNow 全站提交 | 50784789847 success（12-21 18:54 CST） | 提交步 skipped，仍 0 提交 | 缺 NAVHUB_INDEXNOW_KEY（用户项），#1108 跳过可见化在途 |
| CodeQL | 50785429618 success | — | open 告警 11 均有修复 PR 在途 |
| 响应式夜间全量验收 | 50793252863 in_progress（19:44 CST 起） | 未终局，不算通过 | 下周期复测 |

## 结论
- 定时任务失败面全部有归属：用户项（CRON_SECRET 对齐、IndexNow key）、在途单（#1148/#1108）、已修复待验证（www 变量）。**无未覆盖新红，本轮不开重复修复单。**
- 观察项（不另开单）：video-harvest 失败升级 summary 文案仍写「最新一次死于 HTTP 301」，与当前实际 401 不符，属 workflows 文案陈旧；队列 251 单下价值门不过，登记待该 workflow 下次改动时顺手修正。
- #1174 终局复测：blocked，6 success/12 skipped/2 failure（CI 整体 + 门禁接线），红为 docs-only 报告未重生成生成物三件套的结构项（#1019 regen 结构覆盖），无新红种。#1175 终局 17/11/1、#1176 未终局（18 success/8 failure/1 in_progress/1 skipped），红面均共同簇。

## 八态与验证
研究/方案/独立复核完成（run/job/annotations/日志原文实测）；开发无代码改动（价值门不过）；测试无代码不跑，如实标注；本报告 PR 未合并等逐单验收，生成物三件套本轮未重生成（门禁接线预期红，#1019 结构项），CI 未终局不冒充通过。

## 用户项（不变）
验收 #1019（合后 regen bypass）→#1109（12-23 前）；CRON_SECRET 对齐后 dispatch video-harvest/health-probe/video-health-sweep；IndexNow key/GA；P0-CD-0 取证+迁移台账 CSV→基线裁决→重部署→站长验证/sitemap；#854/#871 A/B；llms.txt 裁决。

## 下周期
复测响应式夜间全量验收终局与 #1176 终局；main 若合入 #1019 立即盯 regen 并滚动解锁 dirty 单。
