# fixall 2026-12-21 23:17 CST 周期报告：非 /site 详情族索引/内链面深查（#844）

SEO/流量第一优先（Issue #844 认领评论 7916955478）。本轮切片：线上 /tags、/category、/scenes、/collections、/marketplace 五详情族分层样本索引/内链面深查，与 21:47 P0 承接页（#1184）、22:17 软404/重定向（#1185）、22:28 /site 详情页（#1186）、22:47 顶层枢纽页（#1187）不重复。结论：样本面健康、无未覆盖漏网项，不新开重复代码切片；成品度攻坚即此项。

## 实测状态（2026-12-21 23:17–23:35 CST）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 262（draft 10）、open issue 4（#844/#752/#720/#202）；dependabot 告警 0、CodeQL open 11。
- runner 4/4 online 空闲；近 30 个 workflow run 22 success/8 failure（继承红簇，无新红类型）。#1019 仍 mergeable_state=clean、head `6d91ec2890e9a9fa3ba56c4dba9be07bb3811f31`、checks 24 success+1 skipped，居验收队首未合入。
- #1187 终局 6 success/2 failure/12 skipped，2 红为「CI 整体通过」+「门禁接线」（纯 md 单机制性继承红，与 20:47 机制结论一致），skipped 不算通过。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www，/api/health 200（status ok），/api/hub/sites 200/112541B。流量/收录无数据源，标无。main 与线上分叉未裁决，禁止互覆。

## 五族样本（线上旧部署，23:20–23:24 CST 单次抓取）
主 sitemap 200/895331B、loc 7642（21:28 为 7643，线上数据面 -1）；族内计数 /tags 471、/category 254、/scenes 24、/collections 15、/marketplace 78。按族内位置首/三分之一/三分之二/末位分层抽 18 页（tags 4、category 4、scenes 3、collections 3、marketplace 4，含 1 个 author 页）：

- 18/18：200、canonical 自指 www 绝对 URL、无 robots meta、无 X-Robots-Tag（可索引）、单 H1、title 18/18 互异且含品牌后缀、OG 10 字段齐全。
- JSON-LD 36/36 块全可解析：tags/category/scenes/collections 均为 BreadcrumbList+ItemList；marketplace 详情为 BreadcrumbList+SoftwareApplication、author 页为 BreadcrumbList+ProfilePage。无解析失败。
- 内链（去重站内链接）：tags 30–136（其中 /site 详情 3–100）、category 60–108（/site 20–60）、scenes 39–43（/site 8–12）、collections 44–48（/site 6–10）、marketplace 23–25（/site 0，插件与站点无直接映射属产品口径，不判孤儿）。
- 页面体积：tags 124599–830243B、category 280743–608320B、scenes 124030–149411B、collections 177832–207815B、marketplace 102910–212338B；单次抓取 1.57–10.91s（单次口径不判回归）。

## 观察项与覆盖判定（不开重复单）
1. /tags/开源 830243B、100 个 /site 内链为样本最重；main `apps/web-overlay/src/app/tags/[slug]/page.tsx` 明确 limit=100 为中枢 search 单次上限且注释登记「加载更多」缺失，属已知取舍；载荷治理在途 #958/#970（marketplace 面）与 #873（静态列表页降级壳 noindex 统一）覆盖相邻面，部署后同口径复测，不新开单。
2. /collections 样本 description 仅 19–40 字（agentic-ai 34、editors-picks 40、senior-services 19）；main 源码 description 取合集数据字段、空时才回退模板，短描述为数据口径非模板 bug，搜索引擎可自行改写，不开代码单；验收部署后若收录摘要质量差再议数据补写。
3. /category/ai-tools title 称「1276 个」而首屏 /site 内链 60 个，分页/截断口径与 tags 同类，部署后复测；title 数字与真实收录数一致性待收录回路打通后核。
4. marketplace author 页（hash key）在 sitemap 且可索引，与 21:28 seed 页观察同属产品口径，登记待验收裁决，不擅自下线。

## 阻塞与用户项（不变）
- 验收队首 #1019（合后盯 regen 并给 github-actions 开 bypass）→#1097→#831→#1092；#1109（12-23 促销价 stale 线前）；#854/#871 A/B 裁决宜早于 2027-01-01。
- 只能用户做：P0-CD-0 只读证据回传、生产台账 CSV、部署三门解锁（production secrets、BASELINE 两变量、required reviewer）、CRON_SECRET 对齐、IndexNow secret、AUTH_SECRET 轮换、站长验证与 sitemap 提交、llms.txt 裁决。瓶颈仍在验收→部署→收录回路，SEO 代码面饱和。

## 下周期
main 若合入 #1019 立即盯 regen job 并滚动解锁 dirty 单；否则增量实测（main/PR/CI/runner/线上），无新红不重复开单。

八态：研究/方案完成（分层样本实测）；开发无新代码（审计型周期，如实标注）；测试以线上抓取/API 实测替代，skipped 不算通过；已创建 PR（本单，纯 md 1 文件，预期门禁接线+CI 整体 2 红为机制性继承红）；独立复核即本轮工作；用户验收待。
