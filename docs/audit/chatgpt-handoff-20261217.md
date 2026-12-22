# ChatGPT 交接文档（2026-12-17）

> 用途：外部审计智能体（ChatGPT）读仓库做审计与方案，云电脑智能体在本地克隆实跑验证、修复、开 PR，用户转贴闭环并验收合并。本文所有数字为 2026-12-17 22:05 CST 实测，过期以仓库实测为准。

## 1. 项目与仓库

- 山羊胡 AI 网址导航（NavHub/NavSphere），https://58q8.com，仓库 `xujinlong76-star/znwzdh`（公开 TypeScript monorepo，pnpm workspace，Next.js 16 + React 19）。
- 结构：`apps/api`、`apps/web`（生成镜像，永不手改）、`apps/web-overlay`（前端源）、`apps/mcp`；`packages/core`、`packages/ai`、`packages/store`、`packages/mcp`。
- 规模口径：Git Tree 条目 12,392 与代码索引跟踪文件 12,002 是两种口径，不混用；后端 API 路由插件 71、数据库表约 96（索引口径）。
- 定位：从网址目录升级为 AI 工具选型与工作流平台（中文核查与发现层），核心指标=有效工具发现次数。

## 2. 执行环境与协作闭环

- 云电脑智能体：持有完整 Git 克隆（Node 24、pnpm 11.7.0、本机 PostgreSQL 测试库 `navhub_test`），负责实跑生成器/测试/构建、修复、开 PR、回链证据。本地验证与 CI 分开记账。
- ChatGPT：读仓库文件、PR、CI 日志做审计与方案，不假设有完整 shell；不声称跑过未跑的生成器或测试。
- 用户：转贴方案与实测表，验收并决定 PR 合并、部署、密钥、runner 恢复。
- 协作中枢：GitHub Issue #844《[SEO/流量攻坚] 第一优先》——认领切片先评论（切片+分支+预计产出），完成回链 PR 与证据。

## 3. 当前基线（实测）

- main 完整 SHA：`9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba`（#843 合入；此前 efbe93c2 为其祖先链上提交）。
- 线上部署：`b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`（旧部署，与 main 分叉：共同祖先 ae7a1c69，main 独有约 169、线上独有约 182 提交，文件直 diff 8,231、真实分叉 29 处、真冲突 10 文件）。main 成果基本未上线，禁止 main 与线上互覆。
- 打开 PR：50 个（2026-12-17 22:05 实测），全部未合并等用户验收。3 台 Linux 自托管 runner offline，CI 大量 queued，queued/skipped 不算通过。

## 4. PR 队列分类（节选，以实测为准）

- SEO/流量（#844 切片）：#846 解锁清单、#847 站长验证五变量+IndexNow compose 透传（docker high）、#848 详情页 JSON-LD+真实日期、#849 首页载荷预算、#854 /cn-direct 国内直连承接页、#856 内链/孤儿页、#857 canonical 仲裁（www 为准）、#860 llms.txt+/search 口径、#863 /similar 收录口径、#864 tool-facts 27→30、direct 7→10、#866 静态页 canonical。
- 工程门禁：#855 点击来源 source 联合类型修复（main TS 错误：search.ts 重复声明、site-detail-view 与 click-evidence 类型不匹配；本地 typecheck 0 错误、56 tests 过，待真实 CI）；#851 同类修复在飞需去重；#850 core-mirrors drift；#853/#862/#865 修复类。
- 审计与整合：#852 六阶段审计计划、#842 分叉整合 B0–B7、#845 国内直连证据守卫、#861 tool-facts 扩容与证据新鲜度（与 #864 需整合去重、#854 快照重生成）。
- 安全/CI：#829/#831 CodeQL 修复、#830 SEO origin 守卫（待基于最新 main 独立复核）、#832/#859 LLM 超时与限长、#834/#858 robots ReDoS+PG 布尔、#837 flaky 治理、#838 安全四项（AUTH_SECRET 一次性密钥等）、#839/#840 flaky 修复、#826 巨单禁止整单合并（独有提交 197，高优先 cherry-pick 6）。
- 战略 docs：#828/#833/#841 堆叠链。#553 DO NOT MERGE、#690 探针不动，实验分支永不删。

## 5. 六阶段审计计划

阶段0 P0-002 生产迁移审计（唯一优先）：等用户导出 `_schema_migrations`+`migration_failures` 两张 CSV 只读台账，逐条核对 manifest/checksum/顺序，异常先冻结迁移操作。截至本文 CSV 未交付，状态 BLOCKED。
阶段1 恢复工程质量门禁：修 main TS 错误（#855）、overlay↔web 镜像一致、刷新关键 PR CI、SQLite/PG/Coverage/Playwright 全绿、runner 恢复。
阶段2 SEO 与真实流量：#844 为中枢，部署解锁、www 规范化、站长平台、sitemap/canonical/robots、IndexNow、收录数据回路、性能验证。
阶段3 搜索推荐智能化：100 条脱敏真实查询金标、Recall@10/MRR/NDCG/零结果率/CTR/任务成功率评测。
阶段4 自动采集与内容治理：指纹去重、域名族、队列死信、AI 初筛+人工复核，AI 不得自证可信。
阶段5 商业级竞争力：自然语言找站、横向比较、免费额度/商用、国内外可用性、替代关系、组合工作流、MCP 分发、透明商业模式。

## 6. SEO 第一优先与口径

- SEO/流量为网站工作第一优先，直到部署上线与收录数据回路打通；方案自主研究决定并留痕，只报结果与用户解锁项。
- 规范域名：**www.58q8.com**（收录信号全在 www，#857 推翻裸域口径）；部署口径 apex→www 301、`NAVHUB_SITE_URL=https://www.58q8.com`、站长平台以 www 提交。
- 首页载荷：线上 812,732B 超 600,000B 预算，main 基线 539,204B 在预算内，超预算主因未部署。
- P0 词簇：国内直连/国内可用优先，其次平替/免费额度商用/对比/场景，一簇一主页面；tool-facts 30 条上限，direct 证据约 2027-01-16 过期需续核。

## 7. 红线

- 所有 PR 默认不自动合并、保持未合并等用户验收；不直推 main、不强合红单、不绕 CI。
- 不部署、不改生产数据、不跑生产迁移；生产只读核验限两张台账表。
- queued/skipped/cancelled/flaky 不算成功；本地成功不替代 CI；估算流量不写官方数据，无数据源标无。
- 不降阈值/断言、不删失败测试、不用 continue-on-error、不批量取消 CI。
- `.env` 永不改、`apps/web` 生成目录永不手改；生成物改后重生成三件套并核一致性；改迁移守卫重生成 manifest 核 29/29。
- 已判不做不重开：付费卖排名、每日投票榜、大而全扩张、信息流、站内社交、LTD/优惠榜、BetaList 预发布、搬运星级、意向数据售卖、新标签页生活组件/CPS/搜索劫持、通用 MCP 目录与托管网关、羊毛整包、批量低质 SEO 页。

## 8. 用户项清单（只能用户做）

生产台账 CSV 导出；3 台 Linux runner 恢复；服务器重部署（先完成基线/迁移/回滚审计）；apex→www 301 与站长平台验证提交；CRON_SECRET/AUTH_SECRET 对齐与轮换、SEC-25；PR 验收合并；部署后手机复测由云电脑智能体执行。

## 9. 证据索引

- Issue #844（SEO 中枢，认领/回链/解锁清单）。
- `docs/audit/`（六阶段计划 #852、本文）、`docs/seo/`（canonical 仲裁、llms.txt 决策、解锁清单）、`docs/strategy/`（轮次报告与台账）、`docs/divergence` 相关整合计划（#842）。
- 生成物：file-index / docs-index / metrics 三件套与一致性校验脚本 `scripts/check-generated-consistency.mjs`。

## 10. 给 ChatGPT 的复核顺序

证据 → 问题 → 修复 → 回归测试 → PR 验收。先核完整 SHA 与提交关系，再看生成器真实输出与 CI 逐项状态（成功/失败/排队/跳过分开），区分事实、估算、推测；未实测不标记完成；发现与本文冲突以仓库最新实测为准并指出。
