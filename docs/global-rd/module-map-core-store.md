# 模块地图 · Core + Store

> 基线 main `99f86ad48e16daab112792909302aabdb664d995`，2026-12-17。证据：ls-tree 全量清单（core src 124、store src 116）+ 深读两包 index.ts 全文、driver/migrate/schema-migrations 头、migration-source-manifest、schema 表声明 grep。覆盖：文件名全量、导出面以 index 汇出为准；逐文件符号索引待滚动。

## 1. packages/core（@navhub/core）— 纯算法与契约，零 IO

deps 仅 zod + pinyin-pro；exports `.`/`./html-metadata`/`./html-text`。index.ts 汇出约 70 个模块。src 构成：根 80、rest-responses 20、speculative-intent 11、diy-layout 9、display-mode 3、contracts 1。test 93，覆盖 floor lines 91.65%（全仓最高区）。

按域索引（根文件）：

| 域 | 模块 | 职责/核心 |
|---|---|---|
| 契约/类型 | types、rest-responses(+20 子文件)、contracts/telemetry、mcp-schemas（MCP 工具输入单一事实源）、mcp-host、json-schema、job-payloads、route-policy、authz、plugin-manifest（插件清单源头）、copilot-frame、canonical-json、backup-envelope | 前后端/MCP 共同契约；改动触发契约/策略/清单三条生成链 |
| 搜索/排序 | fusion（多路融合）、ranking、ctr-prior、profile、query-intent、query-correction、site-aliases、search-limits、search-eval、facets、relations、similar-sites(+helpers)、semantic-clustering、federated-recommendation、linucb（bandit）、hyperbolic、speculative-intent(+11)、cjk、pinyin(+syllables)、client-vector-search | 检索算法层，无 IO 可单测；search-eval 供 eval:search |
| 工具选型（战略面） | tool-facts（官网核验事实）、pricing(+overrides.json 6,042 行)、comparison、site-comparison、ecosystem、architecture-recipe、dynamic-tool-synthesizer、knowledge-graph | 决策卡/对比页数据契约；tool-facts 字段改动影响前端徽章与对比维 |
| 分类治理 | category-registry、taxonomy-governance、taxonomy-rules | 分类树注册表与治理规则，store/api 共用 |
| 健康/探活 | health-sentinel、health-state、probe-policy、probe-cache、probe-metrics、autonomous-healing、url-deep-diagnose、wayback-resolver、deterministic-favicon、visual-fingerprint | 探活判定纯逻辑，执行在 api/store |
| 布局/同步 | modular、diy-layout(+9)、display-mode(types/resolver/migrate)、layout-sync、crdt-sync、p2p-mesh-sync、prefetch、speculative-prerender、keyboard-nav | DIY 工作台与同步协议；前端镜像副本源头 |
| 安全/隐私 | vault（E2EE 契约）、password、ssrf-ports（端口/判定纯逻辑，出站执行在 ai/ssrf）、url-host、audit-queue、file-store（IO 注入缝） | vault/ssrf 改动 high；file-store 保证 core 不依赖 node:fs |
| 导入导出/杂项 | bookmark-parser、bookmark-exporter、batch-operations、quicklink、channels、html-metadata、html-text、llm-utils、webmcp-bridge | 书签导入、频道、HTML 解析纯函数 |

风险：core 是全仓依赖根，导出面大（index 全量 export *），改签名波及 api/store/ai/mcp/web 镜像五处；纯函数定位使单测便宜，改算法先补 core/test 再动调用方。pricing-overrides.json 大数据文件入仓。TODO 标记 1 处。

## 2. packages/store（@navhub/store）— 双适配存储与仓储

deps core + drizzle-orm + better-sqlite3 + sqlite-vec + pg。src 116：repository 69、根 25、migrations 16、vector 6。test 143（含 PG e2e），覆盖 floor lines 89.91%。

### 2.1 驱动与迁移（high 路径，详见 overview §6）

driver.ts（Db/Dialect sqlite|pg|libsql、幂等 DDL、openDb）、migrate.ts（补列与一族 migrate* 数据迁移）、migrations/schema-migrations.ts（38 版本台账、静态 checksum、deferred 语义）、migration-source-manifest.json（29 源文件 sha256，改迁移必同步）、jobs-schema/plugin-taps-schema/plugin-taps-table（手写 DDL 表）、schema.ts（63 张 Drizzle 表：categories/sites/tags/tag_aliases/site_tags/site_facets/site_relations/collections/collection_items/public_pages/comparison_snapshots(+shares)/site_prices/users/sessions/revoked_users/auth_tokens/notifications/wanted_searches/crawl_sources…全表 96 含手写 DDL 与 FTS/向量表）。

### 2.2 Repository（69 文件 + repository.ts 2,810 行门面）

`Repository extends JobsDelegations`（repository.ts:199）为统一门面，criticalFiles floor lines 93.34%。子仓储按域：

- 目录：sites、sites-batch、site-tags-facets、site-relations、site-prices、categories、category-registry/align/sort、tags、collections、public-pages、custom-sites、compare-snapshots/shares。
- 用户：users、identity、sessions、auth-tokens、tokens、favorites（BOLA 信号 FavoriteFolderNotOwnedError）、history、profiles、notifications、watchlist、wanted-searches、user-data/user-data-import、workspace-blobs、vault。
- 插件：plugins（3,164 行，全仓最大逻辑文件之一）、plugin-helpers、plugin-taps（normalizeTapUrl 等）。
- 采集：crawl-tasks、crawl-sources、crawl-ai-moderation、discovery-candidates（候选队列+双人金标）。
- AI/额度：embeddings、favorite-ask-embeddings、llm-config、llm-prices、llm-quota（预留 handle 类型）、llm-usage。
- 运营/系统：jobs、events（copilot/scene 汇总读）、analytics、dashboard、stats、health、healing-proposals、maintenance、system、settings、safety、records、io、dialect（占位转换）、transaction、nav-version、popularity、search-ctr、behavior、hotlist、drama-check、videos、screenshots、submission-reviews、taxonomy-governance、backup-platform。

index.ts 选择性汇出：schema/driver/migrate/fts/search/vector/repository 全量 + 若干具名类型（BetterAuthUser、LlmQuota*、HealingProposal 等）——新仓储函数默认不进公共面，按需具名导出是既有约定，勿改成全量 export *。

### 2.3 搜索与向量

search.ts（SearchEngine、trigramEligible/ftsPhrase/pinyinMatchable，四路混合检索执行层）、fts.ts（SQLite FTS）/fts-pg.ts（PG）、vector/{codec,types,memory,sqlite-vec,pgvector,index}（双向量后端+内存回退，ADR-0009 rehydrate）、keyset.ts（游标分页）、sql-in/sql-like/sql-statement（SQL 拼装安全件）、sync-protocol.ts、retention.ts/rollup.ts（events/audit 保留聚合，api data-retention 与 scripts 共用）、data-inventory/backup-inventory/click-reconcile、site-dedupe(+rules)（去重 v4 迁移源）、plugin-ops.ts、db-access.ts（写闸门观测 dbWriteGateSnapshot）。

安全边界：所有 SQL 经参数化/占位转换（dialect.ts），sql-like 转义防 LIKE 注入；写闸门串行化写路径（单写者 ADR-0006）；vault 仓储只存密文；tokens 只存 hash（auth 层）。

### 2.4 测试

store/test 143：仓储单测、迁移（含 PG 伪造 checksum）、FTS 双适配、PG e2e 命名件（pg-dialect/llm-quota-reservation-pg/pg-vector-rehydrate/rollup-pg/pg-null-site-idempotency 的 .e2e.test.ts + pg-suite-entry 守卫）。PG 套件入口见 overview §8；本地 PG 环境已补齐可实测。

## 3. 风险汇总

- high：driver/migrate/schema-migrations/manifest、schema.ts、repository.ts 门面、dialect/transaction、vault 仓储、search 排序执行。
- 大文件：plugins 仓储 3,164 行、repository.ts 2,810 行——拆分须保持门面 API 不变。
- core export * 全量汇出：新增模块即扩大公共面，命名冲突风险；html-metadata/html-text 独立子路径是为前端按需引入的先例。
- TODO 标记 core 1 / store 0。

## 4. 剩余队列

core 80 根文件导出符号表 → repository 69 方法/表读写矩阵 → schema 96 表全清单与索引 → search 四路权重/通道时序图 → migrations 38 版本逐条回滚/幂等标注。
