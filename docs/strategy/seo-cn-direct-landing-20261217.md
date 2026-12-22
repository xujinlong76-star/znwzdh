# SEO B 线「国内直连 / 国内可用」承接页（2026-12-17，Issue #844）

## 状态实测（开工 checkpoint）
- main 实测 `efbe93c27fafa18742fdfc9793c41099c393589e`，与任务给定一致。
- tool-facts（`packages/core/src/tool-facts.ts` CURATED_TOOL_FACTS）实测 **27 条**，
  其中 cnAvailability=direct 且 verified **7 条**，pending **20 条**。
  7 条 direct 全部核验于 2026-12-17、全部带证据范围 note 与 https 官网来源：
  可灵AI（中国区 App Store 上架+国内站人民币会员）、即梦AI（同口径）、
  必剪（中国区 App Store+官网 .cn/ICP 备案）、度加创作工具（协议适用中国法律+
  百度账号）、智谱清影（协议主体北京智谱华章+国内站）、通义万相百炼API
  （官网点名 China (Beijing) 地域定价）、剪映国内版（素材许可限中国大陆+
  国内主体）。20 条 pending 均为「官网未声明可用地区，不推断直连」口径。
- #845（cnAvailability 证据范围守卫）开工时未合并、base 为轮次35 分支，
  main 上无守卫代码。本页筛选在页面侧复核同一口径（verified direct 必须
  有证据范围 note 才入选），**不依赖 #845 合并**；#845 合入后口径一致、无冲突。
- 旧部署有 /topic 国内直连页，main 无此路由；本页新建 /cn-direct，不照抄旧页。

## 价值门拍板：建页（证据够，非薄页）
理由：
1. 7 条 direct 各有不同证据层级与范围，可逐条呈现证据原文、核验日期、
   付费模式/免费额度/起步价/商用/中文等已核验字段——独有核验内容，
   不是目录换标题，不撞 scaled content。
2. 20 条 pending 的「未声明≠不能用」口径说明本身是用户决策信息，
   且能纠正竞品式裸「国内可用」标签的误导。
3. 判定方法论（什么算证据、境外探活/中文界面不算、国际站与国内站分开）
   是可被引用的独有资产，与站点「核查与发现层」定位一致。
反证与吸收：
- 样本只有 27 款创作工具，标题/描述/首段全部带样本范围，不写「大全/最全」。
- 证据 30 天过期：过期自动降级、新鲜 direct <5 自动 noindex 且 sitemap
  同步摘除，不拿旧结论撑收录；复核节奏须在 2027-01-16 前完成下一轮核验。
- 流量不编造：本页收益以部署后站长平台/站内数据为准，此处不预估。

## 本轮交付
- `scripts/generate-cn-direct-snapshot.mjs` + 生成快照
  `apps/web-overlay/src/lib/cn-direct-snapshot.ts`（web 镜像不含
  packages/core，沿 category-registry-snapshot 既有口径；漂移守卫在测试）。
- `apps/web-overlay/src/lib/cn-direct.ts`：筛选四条件、过期降级、
  收录门槛、title/description/首段直答合成（数字全来自选择结果）。
- `apps/web-overlay/src/app/cn-direct/page.tsx`：SSR 直答首段、
  canonical/meta/OG、ItemList 结构化数据（无评分）、证据卡、
  方法论、待核验区、FAQ、内链（场景/对比/目录/首页/站内搜索）。
- sitemap 条件收录（`cnDirectEntries`，与页面 noindex 同频，
  lastModified=最晚核验日期）；页脚「国内直连工具」与场景索引页内链。
- 测试 `apps/web-overlay/test/cn-direct.test.ts`（快照漂移+筛选+门槛+
  sitemap+页面守卫）。

## 停损与后续
- 2027-01-16 前未复核 direct 证据：页面自动 noindex、sitemap 自动摘除，
  属预期降级而非故障；复核后重跑快照生成脚本即恢复。
- 扩核验优先序：pending 中官网有 supported countries/地区清单页的海外工具，
  以及国内版独立入口（如海螺AI国内版）单独立条目核验，不混国际站口径。
- PR 保持未合并等用户验收（#844 回链）；部署与站长平台提交为用户事项。

## 整合更新（2026-12-17，基于 main 9a295695d）
- 整合 #864 国内三项（海螺AI国内版、Vidu国内版、腾讯混元）：
  tool-facts 27→30 条（30 为复核产能上限）、direct 7→10、pending 20。
  三项商用均为 pending；海螺免费额度、Vidu 额度/起价/水印、混元
  API 起步价 pending，不写成事实、不借国际站/第三方口径。
- 整合 #861 日期真实性/TTL 逻辑：严格日历日期校验（拒绝
  2026-02-31）、verified 日期缺失/非法按 stale、TTL 恰好到期即降级。
  不叠加 #861 的 ElevenLabs/Suno/Canva 全球三项，维持 30 条上限。
- cn-direct 快照重生成为 30 条/10 direct；页面 title/description/
  直答数字由选择结果合成，自动更新为 10 款/30 款样本。noindex 与
  sitemap 条件同频不变（新鲜 direct <5 降级）。
