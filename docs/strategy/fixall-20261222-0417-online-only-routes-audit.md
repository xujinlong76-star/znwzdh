# fixall 2026-12-22 04:17 周期：线上独有路由收录资产盘点（重部署丢页风险量化）

- 周期：znwzdh-fixall-30m，2026-12-22 04:17 CST 起；SEO/流量第一优先，Issue #844 认领评论 7925311859。
- 开工实测：main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 282（draft 10）、open issue 4、CodeQL 11、dependabot 0、runner 4/4 online；#1019 仍 open/clean 未合入；线上旧部署 b3c421dc，www 首页 200、apex 301→www、/api/hub/sites 200。流量/收录无数据源，不编造。

## 方法

1. 线上两份 sitemap 全量抓取：主 sitemap 895,331B / 7,642 条 loc（零重复），视频 sitemap 7,020,466B / 6,063 条 loc（零重复）；按一级路径前缀计数。
2. main 路由树：Git tree（a231a70d，12,507 条目，未截断）中 `apps/*/src/app/**/page.tsx` 共 110 个（web-overlay 108 + web 2），一级段 31 个（含根）。
3. 对照：sitemap 前缀不在 main 一级段集合者 = 线上独有；逐条回访线上状态/title/canonical/robots；GitHub code search 查 main 承接；open PR search 查在途覆盖。

## 结果：9 条线上独有收录页（主 sitemap 7,642 条的 0.12%，但含 P0 承接页）

视频 sitemap 6,063 条全部 /videos/*，零独有。主 sitemap 前缀分布：site 6,770 / tags 472 / category 255 / marketplace 79 / scenes 25 / collections 16 / similar 6 / workspace 4 / topic 4 / 其余单页 11。独有 9 条全部线上 200、自指 canonical、无 robots meta 阻挡（可索引）：

| URL | 线上 title（截） | 体量 | main 承接 |
|---|---|---|---|
| /topic/cn-direct-ai | 国内直连 AI 工具精选（2026年 60 款实录） | 690,763B | 无；近似承接 /cn-direct 在 #854/#871 在途（不同 URL） |
| /topic/free-ai-tools | 免费与免费增值 AI 工具合集（2026年 60 款实录） | 642,263B | 无 |
| /topic/open-source-ai | 免费开源 AI 工具与大模型项目（2026年 60 款实录） | 715,832B | 无（collections/open-source-alternatives 语义相近，非同页） |
| /topic/efficiency-office | 效率办公与协作文档工具精选（2026年 60 款实录） | 640,248B | 无（collections/office-boost 语义相近） |
| /workspace/efficiency | 效率创作工作台 · 效率办公与 AI 写作工具导航 | 523,470B | 无 |
| /workspace/dev | 研发全栈工作台 · 编程开发与云计算工具导航 | 451,271B | 无（collections/ai-coding 相近） |
| /workspace/design | UI 设计与创意工作台 · AI 绘画与灵感素材导航 | 515,236B | 无（collections/design-toolkit 相近） |
| /workspace/ai | AI 智能实验室工作台 · 大模型与智能体生态导航 | 527,848B | 无 |
| /changelog | 更新日志 - 山羊胡导航 | 1,435,554B | 无路由（main 仅 CHANGELOG.md 与 docs/RELEASE.md 提及） |

证据：code search `cn-direct-ai`、`workspace/efficiency` 在 main 零命中；`topic/` 仅 3 处文档/描述文件；open PR 中提及 topic/workspace 路由的只有本线 docs 报告单（#1192/#1206 等），无恢复路由的代码单；changelog 相关 open PR 仅 dependabot 与 docs 提及。

## 判定与建议（去留裁决归用户，本报告只给证据与默认建议）

- 风险定性：重部署 main 后这 9 页直接 404。其中 /topic/cn-direct-ai、/topic/free-ai-tools 正是 P0 词簇（国内直连/免费额度）的现网承接页，丢页 = P0 收录资产清零重来；量级小（9 页）但权重高。
- 默认建议（部署前二选一，勿裸部署）：A) 301 映射到 main 最近承接页——cn-direct-ai→/cn-direct（待 #854/#871 验收合入）、open-source-ai→/collections/open-source-alternatives、efficiency-office→/collections/office-boost、workspace/dev→/collections/ai-coding、workspace/design→/collections/design-toolkit，其余 4 条（free-ai-tools、workspace/efficiency、workspace/ai、changelog）无近似页，需新建承接或接受 404；B) 把 topic/workspace/changelog 三族路由移植进 main（工作量大于 A，且 topic 60 款实录口径与 tool-facts 核验口径冲突，移植须先过核验门）。
- 本周期不擅自开重定向代码单：映射目标依赖 #854/#871 裁决与用户去留拍板，先登记为部署前置清单项（与 P0-CD-0、部署三门并列），用户拍板后一单落地。

## 本周期其余状态

- 未运行专项如实标：六专项中本轮只跑了 Agent0 协调 + 流量SEO 深查（本盘点）；代码认知/竞品/AI技术/产品方案/质量安全未单独运行（main 未前进、CI 红簇与在途覆盖面昨夜已全覆盖核查，无新信号）。
- 生成物三件套未重生成（本单纯 docs、走 Git Data API，未在本地克隆运行仓库脚本）；CI 未终局不冒充通过。
- 下周期第一动作：查 main 是否前进 / #1019 是否合入；若未变，续查内链锚文本与孤儿页（SEO 优先级 3）或 9 页 301 映射预研（等用户去留拍板则只做预研不落地）。
