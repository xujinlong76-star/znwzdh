# fixall 2026-12-21 18:47 周期报告（SEO/流量第一优先，#844）

## 结论先行
- 维护 18:28 登记的「tags-sites-p 两用例确定性红、应单独立项」**已被在途单 #1159 覆盖且目标分片实测转绿**，本轮不重复开修复单；该登记口径在此纠正。
- SEO 代码面饱和判定维持（多轮一致）：瓶颈在验收→部署→收录，无未覆盖新 P0 SEO 切片，强开只增冲突。

## 实测状态（2026-12-21 18:49–18:56 CST）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 247、issue 4；dependabot 0、CodeQL open 11（high 7/medium 4）；runner 4/4 online idle。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www（TTFB 0.90s）、www 200/813911B（TTFB 1.64s）、/api/health ok、/api/hub/sites 200/112707B、robots 200、sitemap 200/895462B。流量/收录无数据源，标无。
- #1019 仍 open、mergeable_state=clean、head `6d91ec2890e9a9fa3ba56c4dba9be07bb3811f31`，唯一 clean 全绿队首；最近更新 15 个非 draft PR 全 blocked、dirty 0。

## tags-sites-p 归因（证据）
- 红形态：`e2e/tags-sites-p.spec.ts:112` 与 `:128`，desktop 分片 3/8、mobile 分片 8/8，跨 #1166/#1169/#1170/#1171/#1172 全红（注解实测），确定性非 flaky。
- 根因与修复：#1159《标签云 slug 保留 DB 真实值》——`dedupeTagCloudRows` 此前按展示名重算 slug（`E2E标签云标签`→`e2e-标签云标签`，DB 为 `e2e标签云标签`），详情页精确匹配 0 命中 404；#1159 保留 DB slug 并加单测锁。
- 转绿证据：#1159 head `5cb1ee79ef991b92414cd57589ec0b793eaaf061` 的 E2E 分片 3/8 与 8/8 均为 success（21 success/9 failure/1 skipped，余红为共同继承簇）。即目标红已清，只等验收合入；#1019 合入后该红仍在 main 上出现属预期（#1159 未合），不应再立新项。
- 同簇抽验：plugin-market:365 mobile 红已被 #1166 覆盖（其分片 7/8 success）；auth-flow:56 红已被 #1153 覆盖（其分片 1/8 success）。E2E 确定性红三簇均有目标转绿在途单。

## 验收序建议（供用户逐单验收参考，不代合）
1. #1019（clean 全绿，合后盯 regen + 分支保护 bypass）；
2. #1159 / #1166 / #1153（E2E 三簇目标已转绿，合入即消 main 继承红大头）；
3. #1109（12-23 前促销价 stale 线）及其余按既有队列。
共同继承簇（SQLite 三分片、coverage、web 门禁、门禁接线）按 #1169 审计已有在途单覆盖，本轮未发现未覆盖新红种。

## 用户项（不变）
逐单验收（#1019 首）；CRON_SECRET 对齐后 dispatch 验证；P0-CD-0/生产台账 CSV→基线裁决→重部署→站长平台/IndexNow/GA；#887、llms.txt（#860）、#854/#871 裁决（宜早于 2027-01-01）。

## 下周期
main 合入 #1019 则盯 regen + 滚动解锁；否则复测共同簇终局与 #1159/#1166/#1153 状态，不新开 SEO 切片。
