# 战略轮次57（2026-12-18）P0 词簇承接页覆盖审计

## 周期与状态实测
- 周期 strategy-dev-hourly，2026-12-18 16:28 CST 起，SEO/流量第一优先，先读 Issue #844 认领（评论 7834993604）。
- main `04a43300fa2d9e82efbfe6c5141e4b87cf54fab0`；open PR 149（draft 7，B 线扫描时点 150）。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www，www 首页 200/813907B/TTFB 2.06s，health ok，hub 200/112634B（16:29 CST curl 实测）。流量无数据源，标无。
- round55 排队（weather/submit，前置 #866/#903/#856）、round56 真空地带（#847/#885 Yandex/头条 compose 透传）均仍 open 未合入，继续排队。

## 审计方法
A 线同行+官方深研（采集 2026-12-18）；B 线 Contents API 读 main 原文（顶层路由、sitemap STATIC_PATHS、tool-facts 统计）+ 在途 PR 标题归簇。只读，未克隆执行。

## 五簇覆盖判定（事实，main 实测）
事实层：`packages/core/src/tool-facts.ts` 27 条；cnAvailability direct 已核 7 条；freeQuota 已核 22 条；commercialUse 有值 23 条（allowed 5 / paid_only 14 / separate_license 4）。

| 词簇 | main 主页面 | sitemap | 在途覆盖 | 判定 |
|---|---|---|---|---|
| 国内直连/可用 | 无（无 cn-direct 路由） | 无 | #854 建 /cn-direct、#871 整合 30 条/10 direct、#864 扩容、#845 证据守卫 | 缺口在途已覆盖，等验收 |
| 平替 | /similar 枢纽（客户端渲染、无 canonical、?q= 无 noindex）+ /similar/[domain] | 枢纽未进 STATIC_PATHS | #903 进 sitemap、#884 canonical+noindex+SSR 内链、#863/#870/#937 | 半成品，在途基本覆盖 |
| 免费额度/商用 | 无（无 free 路由） | 无 | 仅 #877 轮次40 深研规格，无建页 PR | 真空缺，但建页被 #871 快照机制门控（见裁决） |
| 对比 | /compare 为私人工具页（noindex,nofollow、客户端渲染、无 canonical） | 不进（注释明示） | #898 修口径、#928 /pub/compare 分享页 | 非 SEO 承接页；公开对比落地页仍缺 |
| 场景工作流 | /scenes + /scenes/[id]（SSR、canonical 齐） | 进 STATIC_PATHS + sceneEntries | #915 导航入口、#881/#924/#930 | 覆盖最完整，仅导航入口待 #915 |

## 深研证据（采集 2026-12-18）
- 同行新实例（只学方法）：机场单 jichangdan.com/ai-tools（直连/需梯子分列+核对日期+停服单列）；GoodToolkit 平替页（先讲原工具不可用原因再按任务选平替）；掘金免费额度盘点（逐条回源、过期不列、按刷新周期分类）；DataCamp 中文（免费与可商用分字段）；华为云社区/Vizologi 场景页（按任务链分段配工具+交接）。各同行流量无官方数据，标无，不宣称超越。
- 官方一手：Google Search Central Spam Policies——doorway abuse（为相似查询批量建中间页）与 scaled content abuse（大量页面主目的为操纵排名）均可降权/不收录。百度聚合页打击为二手转述（2013 公告），如实标注。
- 共同坑：五簇若用同一列表换 title/H1 只加标签筛选，同时命中 doorway/scaled 与百度聚合形态。每簇主页面须有独有判断层（直连三要素核验/替代映射取舍/额度商用到期/统一维度场景结论/任务链交接），且从站内可浏览到达，近义变体一页承接不批量建页。

## 价值门裁决
- **本轮不开新代码 PR**：①②⑤缺口已被在途单覆盖；③免费额度/商用虽为真空缺，但轮次40（#877）已定门控——建页依赖 #871 的 tool-facts 快照机制，main 无快照时另起生成器会双源漂移并与 #854/#871/#856 冲突；allowed 仅 5 条，页面定位只能是「免费额度与商用条件对照」。④公开对比落地页需与私人 /compare 分开新建，事实覆盖 27 条下 vs 页组合有 scaled content 风险，维持延后（触发=事实层头部覆盖+收录信号，见台账轮次26/49 口径）。
- 149 单队列下再叠单合并成本高于收益；本轮交付为覆盖审计+验收优先级建议。

## 验收优先级建议（用户拍板，本轮未合并任何 PR）
1. 先解共享基线红与 dirty 单（#866/#903/#856 等），否则 SEO 切片无法串行落地（weather/submit 排队规格见 round55）。
2. P0 承接链按依赖验收：#871（tool-facts 快照，解锁③建页）→ #854/#864（/cn-direct+direct 扩容）→ #884/#903（/similar 口径+sitemap）→ #915（/scenes 导航入口）。
3. #847 验收时追加 Yandex/头条两行 compose 透传（round56 真空地带）。

## 八态与用户项
研究/方案完成；开发/测试/代码 PR 无新增（缺口已被在途单覆盖或被既定门控）；本报告 PR 已创建未合并等用户验收；独立复核/部署/收录读数未完成。
用户项：验收合并在途 PR（149 单）；生产基线裁决后重部署（线上仍 b3c421dc）；服务器 env 填值与站长平台验证/sitemap 提交；IndexNow/GA 配置核对；密钥对齐 #752。runner 已 4/4 online（fixall 15:17 实测）。
下一轮第一动作：先读 #844 最新认领防重复，查 #871/#866/#903 是否合入；#871 合入则按轮次40规格建 /free-commercial，#866 合入则实施 weather noindex 排队规格。
