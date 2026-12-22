# fixall 2026-12-22 10:47 周期：crawl 脏 JSON 降级 + offset 上界收口（#844）

## 实测（10:47–10:52 CST）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 323、issue 4、CodeQL 11、dependabot 0、runner 4/4 online。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`；apex 301→www，www/health/hub 200。流量/收录无数据源，标无。
- main 最近 runs：video-harvest/health-probe failure（CRON_SECRET 不一致存量，用户项）。
- 认领评论 7934863580；上轮候选在途标题搜索无覆盖（crawl-operations 0）。

## 缺陷与修复
1. **crawl-operations 裸 JSON.parse 脏行整表 500**（5 处）：moderation-decisions 的 risks/reasons、moderation-model-evaluations 列表 metrics、auto/manual 两处 previous metrics。新增 `parseStoredJsonArray`/`parseStoredJsonObject` 降级（数组→[]、对象→null，非预期形态同降级；warn 只记 field 不打印脏内容，null/空缺省不 warn）；helper 已移出巨型文件至 `apps/api/src/routes/crawl-stored-json.ts`，`crawl-operations.ts` 回落 1013 行（棘轮基线 1014 内，未抬基线）；evidence_json 两处原已有 try/catch 不动。
2. **offset 无上界其余 4 处**：link-health（钳 100_000）、videos（zod max 100_000，超界 400）、me visits/notifications（transform 钳 100_000，与既有 limit 钳制口径一致）。#1247 已修四处小数面不重复。

## 验证
- 新增回归现 8 条：首批 3 条（脏 risks/reasons→[]、脏 metrics→null、videos offset=100001→400）+ 复核补 5 条（offset 超上界钳 100000、previous 脏 metrics 降级、降级打 warn 可观测）。
- 全文件跑：crawl-operations-routes 8 failed 与 clean main 本地基线完全一致（stash 对照实测，存量环境红，金标面），videos/link-health 全绿；CI 为终局，不算已通过。
- 生成物三件套（CODEBASE_FILE_INDEX.md / docs-index.json / metrics.json）已从本 PR 剥离，不在 diff 内。

## 状态
未合并等逐单验收（PR 合并唯一规则）。用户项不变：#1019 验收→#1109（12-23 前）、部署三门、CRON_SECRET 对齐、P0-CD-0 取证+台账 CSV、llms.txt 裁决、站长验证。
下周期候选：/similar/[domain] canonical 归一化（中置信度，先核 #863/#1225 覆盖面）、其余裸 JSON.parse 全仓扫描。
