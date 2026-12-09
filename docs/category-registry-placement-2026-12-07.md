# 分类注册表 47 叶安置表（2026-12-07，19 根 → 14 根）

> 执行：PR `fix/category-registry-242-1207`（用户 2026-12-07 08:56 点选 G 组“按推荐推进”，方案 A）。
> 目标态：**14 根 / 242 叶 / 256 条目**（测试口径 T1；见下文“口径裁决”）。
> 依据：`docs/SITE-CATEGORY-TREE-2026-12-02.md` §1.3 搬运规则（整根搬运，唯 `ai-safety-and-alignment` 例外挂 AI 工具）。

## 1. 安置表（47 叶逐叶）

| # | 叶 slug | 现父级 | 目标父级 | 依据 |
|---|---|---|---|---|
| 1 | gateway-and-traffic | devops-and-security | backend-and-cloud | §1.3：运维 9 叶 → 后端与云 |
| 2 | observability-and-monitoring | devops-and-security | backend-and-cloud | 同上 |
| 3 | ci-cd-and-releases | devops-and-security | backend-and-cloud | 同上 |
| 4 | app-and-key-security | devops-and-security | backend-and-cloud | 同上 |
| 5 | ai-safety-and-alignment | devops-and-security | ai-tools | §1.3 明文例外：AI 安全与对齐 → AI 工具 |
| 6 | testing-and-load | devops-and-security | backend-and-cloud | §1.3：运维 9 叶 → 后端与云 |
| 7 | network-and-speedtest | devops-and-security | backend-and-cloud | 同上 |
| 8 | backup-and-recovery | devops-and-security | backend-and-cloud | 同上 |
| 9 | passwords-and-privacy | devops-and-security | backend-and-cloud | 同上 |
| 10 | sre-and-postmortem | devops-and-security | backend-and-cloud | 同上 |
| 11 | bi-and-reporting | data-and-analytics | backend-and-cloud | §1.3：数据 6 叶 → 后端与云 |
| 12 | data-visualization | data-and-analytics | backend-and-cloud | 同上 |
| 13 | product-analytics | data-and-analytics | backend-and-cloud | 同上 |
| 14 | data-collection | data-and-analytics | backend-and-cloud | 同上 |
| 15 | data-integration-etl | data-and-analytics | backend-and-cloud | 同上 |
| 16 | seo-and-growth | data-and-analytics | backend-and-cloud | 同上 |
| 17 | literature-search | academic-research | learning-growth | §1.3：学术 7 叶 → 学习成长 |
| 18 | fact-checking | academic-research | learning-growth | 同上 |
| 19 | paper-writing | academic-research | learning-growth | 同上 |
| 20 | academic-community | academic-research | learning-growth | 同上 |
| 21 | research-management | academic-research | learning-growth | 同上 |
| 22 | open-access | academic-research | learning-growth | 同上 |
| 23 | academic-conferences | academic-research | learning-growth | 同上 |
| 24 | game-platforms | gaming-and-esports | entertainment | §1.3：游戏 11 叶 → 影音娱乐 |
| 25 | console-and-cloud-gaming | gaming-and-esports | entertainment | 同上 |
| 26 | mobile-game-channels | gaming-and-esports | entertainment | 同上 |
| 27 | esports-events | gaming-and-esports | entertainment | 同上 |
| 28 | gaming-media | gaming-and-esports | entertainment | 同上 |
| 29 | game-wikis-and-data | gaming-and-esports | entertainment | 同上 |
| 30 | gaming-community | gaming-and-esports | entertainment | 同上 |
| 31 | engines-and-tools | gaming-and-esports | entertainment | 同上 |
| 32 | game-art-assets | gaming-and-esports | entertainment | 同上 |
| 33 | indie-games | gaming-and-esports | entertainment | 同上 |
| 34 | game-conventions | gaming-and-esports | entertainment | 同上 |
| 35 | government-affairs | public-services | consumer-life | §1.3：公共服务 13 叶 → 消费生活 |
| 36 | weather-and-environment | public-services | consumer-life | 同上 |
| 37 | justice-and-law | public-services | consumer-life | 同上 |
| 38 | healthcare | public-services | consumer-life | 同上 |
| 39 | social-security-and-housing-fund | public-services | consumer-life | 同上 |
| 40 | household-and-entry-exit | public-services | consumer-life | 同上 |
| 41 | market-regulation | public-services | consumer-life | 同上 |
| 42 | mental-health | public-services | consumer-life | 同上 |
| 43 | elderly-care | public-services | consumer-life | 同上 |
| 44 | end-of-life-care | public-services | consumer-life | 同上 |
| 45 | agriculture-and-rural | public-services | consumer-life | 同上 |
| 46 | education-and-civic-services | public-services | consumer-life | 同上 |
| 47 | charity-and-volunteering | public-services | consumer-life | 同上 |

合并后根叶数（逐根实数，≤32 守卫全过，最大 31）：AI 工具 21、后端与云 28、开发者资源 10、
前端开发 14、设计与创意 13、效率办公 17、学习成长 22、资讯媒体 13、职业招聘 14、
影音娱乐 28、内容创作 14、消费生活 31、金融财经 14、短剧 3。合计 14 根、242 叶、256 条目。
47 片旧根叶与合并根现叶零标题冲突（DP-03 已验），搬迁无需去重；被并根名经合并根
`altLabels` 继续解析（运维与安全/数据与分析 → 后端与云，学术科研 → 学习成长，
游戏电竞 → 影音娱乐，公共服务 → 消费生活；另将被并根原有 altLabel 一并带走：
运维/DevOps/开发运维/开发工具/数据分析、科研/学术、游戏、政务/民生）。

## 2. 口径裁决（6 个待裁定点，执行者按 2026-12-07 00:31 裁决标准裁决）

标准：语义正确优先 / 与 main 契约一致优先 / 改动面小优先 / 安全取严。

| 待裁定点 | 裁决 | 理由 |
|---|---|---|
| 总量：规格称 238 叶 vs 注册表现 242 叶（差 4） | **242 叶为准** | 合并只搬叶不删叶，叶数必守恒 242；238 只出现在规格 §6 与迁移头注释两处，无任何文件点名 4 叶是谁、是删是并；换基线也算不出 238（235+4=239）。两处 238 随本 PR 更正为 242。 |
| 分根：规格 §3 称学习成长 24、影音娱乐 27、消费生活 30 | **按 §1.3 规则逐叶验算：22 / 28 / 31** | §1.3 的搬运规则是可执行指令，§3 的数字是摘要且与规则自相矛盾（四根合计同为 109，分布差 2 叶）；全仓无任何文件点名 2 叶另有去向。唯一语义上可疑的候选（教育民生服务 → 学习成长）没有对应的游戏侧第二叶，硬凑会违反“语义正确优先”。§3 数字与测试文件头注释随本 PR 更正。测试只断言每根 ≤32，两种分布都过，不影响 CI。 |
| 其余 4 个总量差 | 与上两行同一裁决覆盖 | 所谓“4 叶总量差”即 238/242 的 4 叶之差，无独立叶级来源；同上。 |

## 3. 随行修复（否则迁移永远到不了 14 根，DP-05）

- **迁移** `packages/store/src/migrations/category-tree-restructure.ts`：在删根之前加第 3 步
  `moveLeavesToMergedRoots`（数据见 `category-tree-restructure-data.ts` 新增
  `CATEGORY_TREE_LEAF_MOVES`，即本表 §1 的机器版）：47 叶改 `parent_id` + `anchor`
  前缀一并改，sort 不动（由 category-sort-backfill 统一回填）。守卫：叶子不存在 /
  目标根不在库里 / 已在目标根下 / 父级不是安置表的 from 根，四种情况一律跳过不强搬。
- **播种** `packages/store/src/repository/category-registry.ts`：`seedCategoryRegistry`
  末尾加 `convergeRemovedRoots`——只收敛“注册表已经不要”的行：父级已不在注册表里的
  registry 来源叶按注册表父级搬（`repo.moveCategory`）；source='registry'、无父级、
  slug 不在注册表里的空根行按迁移同款守卫（0 子类、0 站点引用、0 related/remap 引用）删除。
  父级仍在注册表里的行一律不动（规格 §5 登记的实况差异，如 `inference-and-deployment`、
  `web-novels-reading`、短剧两叶的父级差异，不在本线动）。
- **快照** `apps/web-overlay/src/lib/category-registry-snapshot.ts`：跑
  `node scripts/generate-category-registry-snapshot.mjs` 重生成（256 条、14 根）。
- **导航基线** `apps/web-overlay/src/navsphere/content/navigation.json`：4 个被并根节点删除，
  其 12 个子类目改父级（网关与流量/可观测与监控 → 后端与云；文献检索/事实核查/论文写作/
  学术社区/科研管理 → 学习成长；政务办事/气象与环境/司法法律/医疗健康 → 消费生活；
  游戏平台 → 影音娱乐）；补 3 个 ai-tools 叶（MCP 生态、AI PPT、AI 硬件与具身，空 items）。
  站点条目数守恒 1636。`data-and-analytics` 在该文件里本就无节点。
- **测试联动**：`packages/store/test/schema-migrations.test.ts`——gaming 守卫用例改由表外子类
  `academic-research/custom-leaf` 承担，另断言 `game-platforms` 搬到影音娱乐且 anchor
  同步改写；`apps/web-overlay/test/category-section-link.test.ts`——薄根剩
  `reg-finance-and-investing:3` 一项（游戏电竞根随合并消失，其 2 站随 game-platforms 搬走）；
  `packages/core/test/category-registry.test.ts`——仅文件头与 ≤32 注释里的分根数 30/27/24 → 31/28/22，
  断言本身不动。

## 4. 未动事项（留待以后单独决策）

- 3 个计划外叶（DP-04：`ui-assets`、`job-hunting`、`video-platforms`）保留现状；
  `job-hunting` 与 `jobs-and-career` 根的语义重叠未在本 PR 处理。
- 规格 §5 登记的实况库父级差异（资讯媒体/推理与端侧/网络小说/短剧两叶）不动。
- 导航基线仍滞后于注册表 130 叶（基线 112 子 vs 注册表 242 叶，基线断言单向，只守卫“基线 ⊆ 注册表”）。

## 5. 验证

- 本地（node 24 类型剥离，`pinyin-pro` 桩——注册表项均有 ASCII titleEn，桩路径不命中）：
  复刻 `category-registry.test.ts` 全部断言 + 快照一致性断言，**1486 项全过**；
  快照生成器经“旧注册表 → 与现快照逐字节相同”校验后重生成。
- PR 自身 CI：以分片 2/3 的 `category-registry ×3` 转绿为准（另有 docs-truth/rate-limit
  红项不属本组，整仓全绿不是本 PR 的条件）。
