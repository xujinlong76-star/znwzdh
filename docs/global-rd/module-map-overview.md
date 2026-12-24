# 山羊胡 znwzdh 模块地图 · 总览（A线）

> 基线：`xujinlong76-star/znwzdh` main `99f86ad48e16daab112792909302aabdb664d995`（2026-12-17 18:05 CST 后复测：`git rev-parse origin/main` 一致；直连 helper `ghapi.py GET /repos/.../pulls?state=open&per_page=100` 实测打开 PR 33 = ready 25 / draft 8，与任务基线一致）。
> 日期：2026-12-17。证据方式：只读 `git ls-tree -r origin/main`、`git show origin/main:<path>`、`git grep origin/main` 于本地克隆 `~/workspace/znwzdh-dev-20261217`，未改克隆工作区、未跑全量测试。深读入口：根 `package.json`/`pnpm-workspace.yaml`/`AGENTS.md`、各包 `package.json`、`docs/CODEBASE_OVERVIEW.md`、`docs/CODEBASE_FILE_INDEX.md`、`docs/INDEX.md`、`docs/metrics.json`、`coverage-thresholds.json`、`vitest.config.ts`、vendor/mirror/check-generated 脚本头、`apps/api/src/{main,index,server,context,config,auth}.ts`、各包 `src/index.ts`、`packages/store/src/{driver,migrate}.ts`、`migrations/schema-migrations.ts`、`migration-source-manifest.json`、前端 hub 两件。
> 覆盖口径（诚实标注）：本轮为**模块级地图 + 核心文件级记录**。后端各包 src 文件名已全量盘点入册（api 233 / core 124 / store 116 / ai 19 / mcp 15+4）；前端 src 1278、scripts 381 为分组盘点；逐文件深读约 45 个入口/核心文件。逐文件全量（文本文件 5306 个，见下）留 30 分钟周期滚动补齐，剩余队列见各册末尾。

## 1. 规模实测（命令：`git ls-tree -r --name-only origin/main | wc -l` 等）

| 口径 | 数值 | 来源 |
|---|---:|---|
| 已跟踪文件总数 | 11,974 | ls-tree 实测；与 `docs/CODEBASE_FILE_INDEX.md` 生成时合计一致 |
| 其中 apps/web-overlay | 9,640（public 7,527，含 png 6,519 / svg 961；src 1,278；test 814；scripts 13） | ls-tree 分组计数 |
| apps/api / apps/web（git 内）/ apps/mcp | 637 / 22 / 7 | 同上。apps/web 22 个只是未 vendor 的骨架，见 §4 |
| packages store/core/ai/mcp | 264 / 220 / 54 / 34 | 同上 |
| scripts / docs / deliverables / e2e / extension / docker / .github | 381 / 236（含引号转义名 10）/ 325 / 71 / 10 / 8 / 20 | 同上 |
| 文本逐条列出 / 二进制仅计数 | 5,306 / 6,667 | CODEBASE_FILE_INDEX 生成口径 |
| 源码行数（metrics.json，2026-12-17T08:43Z 生成） | web-overlay/src 314,922 行/1,252 文件；api/src 69,379/230；store/src 43,973/116；core/src 31,740/123；ai/src 6,258/19；mcp/src 2,447/15；scripts 78,777/340 | `docs/metrics.json`。与 ls-tree 文件数差 1–26：metrics 口径排除部分 json/非 ts 文件，引用时注明口径，勿混用 |
| REST 路由 / BFF 路由 / 页面 / 表 / MCP 工具 / 测试文件 / e2e spec | 426 / 64 / 105 / 96（Drizzle 声明 63）/ 42（read29/write12/admin1）/ 1,678 / 58 | metrics.json；测试文件数经 ls-tree `.test./.spec.` 计数复核一致 |
| CI | ci.yml 15 jobs / 155 steps / 1,504 行（metrics）；workflows 共 13 个文件 | ls-tree + metrics |

结论：仓库体积主要不是代码——public 品牌图标 7.5k 文件 + deliverables 审计产物 325 文件。真正的自研源码约 2,100 个 src 文件、约 47 万行（metrics 六区合计）+ scripts 7.9 万行。工程脚本（381 文件）本身是一个与 api 同量级的子系统，见 crawl-ops 册。

## 2. 顶层结构

```
apps/api          @navhub/api     Fastify 中枢（REST 426 路由、jobs、种子）
apps/web-overlay  navsphere(事实源) Next.js 16 前端自研层，非 workspace 包
apps/web          navsphere(镜像)  上游底座 + overlay 回放的生成/运行目录
apps/mcp          @navhub/mcp-app MCP stdio/HTTP 传输入口（4 src 文件）
packages/core     @navhub/core    纯算法/契约/类型，零 IO（deps: zod, pinyin-pro）
packages/store    @navhub/store   双适配存储（SQLite/PG/libsql）、仓储、搜索、迁移
packages/ai       @navhub/ai      embedding、LLM、SSRF 出站、富化、审核、邮件
packages/mcp      @navhub/mcp     MCP 工具定义与 handlers（42 工具）
scripts/          381 文件：check-* 104（顶层前缀计数）、gen/sync/vendor/verify/备份/SEO/压测
docs/             236 文件：现行/历史/提案三分（INDEX.md 约定）；adr 14、strategy 35、seo 20、wiki 13、arch 12
e2e/              Playwright 58 spec + fixtures 10
extension/        浏览器扩展 10 文件（manifest/background/popup/options/newtab/shared）
docker/ + 根 Dockerfile/docker-compose.yml   api/web 镜像与编排
deliverables/     历史审计/验收产物 325 文件（非运行时）
data/dist/        剧集等数据产物 3 文件
```

根配置：`pnpm-workspace.yaml`、`turbo.json`、`tsconfig.base.json`、`vitest.config.ts`、`playwright(.vm).config.ts`、`coverage-thresholds.json`、`quarantine.json`、`.env.example`（680 行，环境面本身需治理，scripts 有 check-env-surface）。

## 3. pnpm workspace 与包依赖（读各 package.json 实测）

workspace 成员：`packages/*` + `apps/*`，**显式排除 `!apps/web-overlay`**（其 package.json 描述最终 apps/web 清单，同名 navsphere，不排除会让 `--filter navsphere` 双命中）。pnpm 11.7.0（packageManager 锁定）、Node ≥24（原生 strip-types 跑 TS，ADR-0002）。`verifyDepsBeforeRun: false`；allowBuilds 白名单（esbuild/onnxruntime/sharp 等，better-sqlite3/msw/workerd 为 false）；overrides 安全钉版台账在 pnpm-workspace.yaml 内，复核到期多为 2026-12-31（临近，见风险）。

依赖方向（内部包）：

```
core ──← store ──← api ──← apps/mcp
  ↑       ↑  ↖     ↑ ↖        ↑
  └── ai ─┘   └── mcp(pkg) ──┘（mcp pkg devDep api，运行时经 host-context 注入）
web-overlay ──devDep──→ core（运行时多为镜像副本，见 §4/§5）
```

- `@navhub/core`：仅 zod + pinyin-pro；exports `.`、`./html-metadata`、`./html-text`。零 IO 是硬边界（file-store 为注入缝）。
- `@navhub/store`：core + drizzle-orm + better-sqlite3 + sqlite-vec + pg。
- `@navhub/ai`：core + @huggingface/transformers（本地 embedding）+ nodemailer + zod。
- `@navhub/api`：ai + core + store + fastify + @fastify/cors/rate-limit + better-auth + better-sqlite3/sqlite-vec（直连原生件）+ zod。exports 仅 `.`（index.ts 汇出 config/context/server/storage/auth/index-site/index-plugin/plugins-search/llm-config），供 MCP 共用装配。
- `@navhub/mcp`：sdk + core + store + ai；exports `.`(tools)、`./handlers`、`./mcp-server`；devDep api（防环：工具 schema 下沉 core/mcp-schemas.ts）。
- `@navhub/mcp-app`：api + mcp + sdk。
- `navsphere`（web/overlay 同清单）：next 16.5.1 / react 19.3.1（file-index 注记）、radix 全家、better-auth、swr、recharts、react-grid-layout、zod v4（全仓统一）；devDep core。
- 根 scripts 约 90 条：build/dev/test/coverage/vendor:web/mirror:web/check:generated/check:overlay/test:pg(:suite)/verify(:full/:web/:all)/seo:*/backup/rehearse:db/eval:search 等。`seed` 必须在仓库根 CWD 跑（sqlite 路径 cwd 相对，package.json 注释有血泪说明）。

边界守卫：`scripts/check-import-boundaries.mjs`（check:boundaries）+ 各包 exports 面收窄。改依赖方向前先跑它。

## 4. web-overlay ↔ web 生成镜像关系（核心认知，改前端前必读）

- **事实源 = `apps/web-overlay/`**（自研层，ADR-0005）；**`apps/web/` 是生成产物** = 上游 NavSphere 底座（`tianyaxiang/NavSphere`，pinned commit `6ba74fab…`，记于 overlay/UPSTREAM.md）+ overlay 覆盖回放。git 内 apps/web 只有 22 个文件（骨架 + 7 个 test + 少量 src），完整树靠 vendor 生成，不入库。
- `pnpm vendor:web`（scripts/vendor-web.mjs）：拉 pinned 上游 tarball → 铺底座 → 应用 overlay → 生成 apps/web；Docker 同走此脚本。离线/限流时 pinned sha 可自证。
- `pnpm mirror:web`（generate-web-mirror.mjs）：overlay → web **合并式**拷贝（只覆盖 overlay 管的文件、不删上游文件、幂等、byte-identical）。排除规则与 check 共用 `scripts/lib/overlay-drift.mjs` 的 isExcluded。
- `pnpm check:overlay`（check-web-overlay.mjs）：**纯校验不自愈**；正向 overlay→web 严格判红，反向 web 多出文件只告警（需 sync-web-overlay 联网确诊 owned 集合）。`--staged` 供 pre-commit、`--fix` 定点修复（方向 overlay 胜出，手改 web 侧会被盖——AGENTS.md 铁律：双份同批同步、逐字节一致，测试运行时读镜像）。
- 测试镜像同理：vitest 只收集 `apps/web/test/**`（overlay/test 814 文件不直接跑，因 overlay 无 node_modules），新增 overlay 测试必须同批提交镜像，否则 check 拦。metrics 注记 vitest 收集近似 1,611。
- 覆盖率同理：vitest.config 枚举 overlay src 映射到 web 镜像路径计覆盖，上游底座不计。

风险：新 worktree 未 vendor 时 apps/web 是空壳，check:generated 会报 unassembled（本地不判红、CI/--strict 判红）；「本地绿/镜像红」是本仓头号假绿源，六条生成链见 §5。

## 5. 生成文件清单（六条链 + 文档三件套）

聚合入口 `pnpm check:generated`（scripts/check-generated-all.mjs，纯校验、状态分 ok/drift/missing-generated/unassembled/crashed）：

| # | 链 | 源 → 生成物 | 生成/修复 | 校验 |
|---|---|---|---|---|
| 1 | core 镜像 | packages/core 纯算法 → 前端运行时副本（清单 scripts/core-mirrors.json） | sync-core-mirrors.mjs | --check / check-core-mirrors |
| 2 | 路由策略 | apps/api 路由声明 → `web-overlay/src/lib/hub-route-policy.generated.ts`（4,480 行级） | gen-hub-route-policy.mjs | check:hub-policy |
| 3 | REST 契约 | 后端路由 → `web-overlay/src/lib/rest-contracts.generated.ts` | generate-rest-contract-types.mjs | check:rest-contracts（+覆盖率 check） |
| 4 | overlay→web | web-overlay → apps/web | mirror:web / vendor:web | check:overlay |
| 5 | 同构副本 | vendored 清单登记三处副本 | sync-vendored.mjs | check:vendored |
| 6 | 插件清单 | core/plugin-manifest.ts → overlay + web 两处 plugin-manifest.ts | sync-manifest-parity.mjs | check:manifest-parity |

文档/台账生成物（勿手改，--check 进 verify/CI）：`docs/CODEBASE_FILE_INDEX.md`（gen-file-index.mjs）、`docs/metrics.json`（gen-docs-metrics.mjs）、`docs/docs-index.json`（gen-docs-index.mjs）、`packages/store/migration-source-manifest.json`（迁移源码 sha256 清单，29 个 sourceFiles + 38 个 migrationVersions，见 §6）、`apps/web-overlay/upstream-baseline.json`（上游文件登记，gen-overlay-baseline）、`scripts/file-line-ratchet-baseline.json`、job-kind matrix（gen-job-kind-matrix）、category-registry snapshot、gatus config、nav baseline（gen-nav-baseline.mts）。另有手维护但强约束的契约：core/rest-responses（20 文件）、core/contracts/telemetry、web lib/telemetry-contract.ts。

既有文档复用与过时点：CODEBASE_OVERVIEW 的 §1 表格是 2026-10-18 历史快照（已自标注、数字以 metrics.json 为准），其拓扑/数据流/安全叙述仍可复用但模块计数已翻倍，引用须回 metrics；CODEBASE_FILE_INDEX 生成于 2026-12-17T08:43Z、与本基线文件数吻合，是逐文件行数的现行事实源；docs/INDEX.md 的现行/历史/提案三分仍有效。本套 module-map 不替代三者：file-index 答「文件在哪」、overview 答「为什么这样」、本套答「改哪儿、风险多大、测试在哪」。

## 6. DB 迁移体系（SQLite/PG 双适配）

- 入口：`packages/store/src/driver.ts` 的 openDb（Db 接口：dialect sqlite|pg|libsql、drizzle orm、sqlite/pg runner、close）。lite=better-sqlite3，standard=node-postgres；方言差异收敛在 driver + vector/ + fts.ts/fts-pg.ts + repository/dialect.ts（?→$n 占位转换）。
- DDL 策略：不用 drizzle-kit 生成双套迁移；driver 内手写幂等 `CREATE TABLE IF NOT EXISTS`（方言无关基础列型），drizzle-kit 仅类型/离线校验。schema.ts 声明 63 张 Drizzle 表（metrics 总表 96，差额为 jobs/plugin_taps/better-auth/FTS/向量等手写 DDL 表）。
- 列演进：`migrate.ts` 启动时查 PRAGMA/information_schema 补列（migrateColumns 等一族 migrate* 函数），双方言共用列清单。
- 版本化台账：`migrations/schema-migrations.ts` 的 `_schema_migrations`（version/name/applied_at/checksum），38 个已登记版本（20261001_column_alters … 20261214_pg_epoch_ms_bigint，清单在 migration-source-manifest.json）。checksum 为**静态串**（2026-12-16 根治：旧 up.toString() 指纹跨转译器漂移致拒启）；完整源码闭包由 manifest sha256 + CI 校验保护——**改任一迁移源文件必须同步 manifest，否则 CI 红**（P0-34-A 即此链，#827 已合入本基线）。deferred 语义：守卫未放行不记账、下次重试。历史 16 位 hex 仅精确重算/白名单才升级，未知不豁免。
- 迁移文件：migrations/ 16 文件（category 审计/树重构含 data 文件、crawl-tasks-indexes、drop-useless-20261211、events 两件、jobs-indexes、legacy-token-expiry、plugin-taps、scene 三件、site-healing-proposals、schema-migrations 本体）。
- 向量：vector/{codec,types,memory,sqlite-vec,pgvector,index}.ts 双实现 + 内存回退；ADR-0009 PG 向量 rehydrate。FTS：fts.ts（SQLite）/ fts-pg.ts（PG）+ core cjk/pinyin 查询侧。
- 校验：`pnpm check:schema-parity`、`check:manifest-parity`（插件清单，勿与迁移 manifest 混）、PG 套件 `pnpm test:pg:suite`（未设 NAVHUB_TEST_DATABASE_URL 直接失败，防假 skip）。

风险等级：**high**（维护规范口径）。改 driver/migrate/schema-migrations/manifest 任一 = 全部署启动路径，须双适配实测（SQLite + PG 套件）+ manifest 同步。

## 7. 前后端接线（web 如何调 api、hub 路由）

三条通道，勿混：

1. **浏览器 → `/api/hub/*` 网关代理**：`web-overlay/src/app/api/hub/[...path]/route.ts` 转发中枢；准入由生成策略表 `lib/hub-route-policy(.generated).ts` 判决（未登记路由 deny，ADR-0004 白名单 vs SSRF guard）。浏览器侧客户端 `lib/navhub-api/`（16 文件：core/catalog/search/favorites/plugins/ai/vault/workspaces/governance/health/history/collections/ecosystem/similar/admin-ai/types），BASE=`/api/hub`。正确出口是 `/api/hub/sites` 而非 `/api/sites`（历史坑）。
2. **服务端直连中枢**：`lib/server/hub.ts`（仅 RSC/Route Handler）直连 `NAVHUB_STORAGE_BASE_URL ?? NAVHUB_API_URL ?? NEXT_PUBLIC_API_URL ?? http://localhost:8787`，带 identity-signature 头、可选 internal-token 限流豁免（**浏览器代理严禁附带**，有守卫测试钉住）、10s 默认超时、响应字节上限（hub-proxy）。lib/server/ 共 18 文件（categories/search/scenes/sites-catalog/site-decision/brief/me-overview/plugin-* 等页面取数层）+ hub-cache（ISR tag）。
3. **web 层 BFF 自有路由**：`src/app/api/` 61 文件（metrics BFF 64）：navigation CRUD、sites、search、videos（含 bili-parse/stream、harvest、cron）、auth（better-auth/nextauth 残留目录）、favicon/resource/media proxy、weather、rss、csrf-token、csp-report、revalidate、未知 /api/* 的 JSON 404 兜底 `[[...path]]`。rewrites 仅代理 /api/auth/*。

中枢侧：Fastify `buildServer(ctx)`（server.ts 注册 71 个路由插件，file-index 注记；实测 register 行 1181–1253 共约 70 个 + cors/rate-limit + openapi.json/docs）。路由 scope 声明（public/read/write/admin，auth.ts KNOWN_ROUTE_SCOPES）是 hub 策略表与 OpenAPI 的共同源头——**新增/改路由必须同批重跑 gen-hub-route-policy + gen-rest-contracts**，否则前端网关 deny 或契约漂移。

部署拓扑：docker-compose api（8787，仅绑 127.0.0.1，/api/ready 健康检查）+ web（3000，NAVHUB_STORAGE_BASE_URL=`http://navhub-api:8787`）。开放模式下直连 8787 可绕网关，故端口回环绑定是安全边界不是配置偏好。

## 8. 测试盘点（实测计数，命令：ls-tree + `.test./.spec.` 过滤）

| 区域 | 测试文件 | 说明 |
|---|---:|---|
| apps/web-overlay/test | 825 | 镜像源；vitest 实际跑 apps/web/test 镜像（git 内仅 7，vendor 后齐） |
| apps/api/test | 383 | 含全链路集成 api.test.ts 等；后端 lint gate 也在此 |
| packages/store/test | 143 | 含 PG e2e 命名 5+（pg-dialect/llm-quota/pg-vector/rollup/null-site-idempotency 的 .e2e.test.ts） |
| scripts | 120（顶层+lib12+test3+perf2） | 守卫脚本自测，check-* 多配对 .test |
| packages/core/test | 93 | 纯算法单测为主 |
| e2e | 58 spec | Playwright；另 diy/responsive 专项 workflow |
| packages/ai/test | 32 | SSRF/embedding/llm |
| packages/mcp/test | 16 | 工具 scope/审计 |
| apps/mcp/test | 1 | egress-gates |
| 合计 | 1,678 | 与 metrics.testFiles 一致；vitest 收集近似 1,611（overlay 双份去重口径） |

- vitest include：packages/**/test、apps/api/test、apps/mcp/test、apps/web/test、web-overlay/scripts、scripts/**/*.test.{ts,mjs}；排除 live-harvest 实网测试（RUN_LIVE_HARVEST=1 才跑）与 node:test 风格 adaptDramas。pool=forks、worker/堆按机器预算（scripts/worker-budget.ts，上限 3 是稳定红线）、isolate 维持关闭（有据，勿随手开）。
- PG 套件：`pnpm test:pg`（pg-check.mts）+ `test:pg:suite`（run-pg-suite.mjs，未设库 URL 硬失败）；CI test-postgres job；本地 PG 已补齐（见记忆，navhub_test）。文件名含 pg 的测试 20 个（含误报 upgrade）。
- 覆盖率门禁：`pnpm coverage` = vitest --coverage（v8）+ scripts/check-coverage.mjs --thresholds coverage-thresholds.json --max-age 60。阈值单一事实源 coverage-thresholds.json（stage W5）：global lines 86.6/functions 86.47/branches 72.04（api+packages 口径）；分区域 floor core 91.65、store 89.91、ai 89.9、mcp 86.9、api 82.25、web(overlay) 32.49；criticalFiles = 5 个安全/数据文件 + 全部路由文件逐文件 floor（只升不降）；patch 覆盖 + 新增文件拦截。**注意基线陈旧**：百分比为 2026-12-03 全量实测，12-08 仅重钉 files 数，floor/zeroFiles 仍旧快照——web 662 个零覆盖文件是存量欠账清单（见 P1）。
- CI jobs（ci.yml 实测）：changes/test-sqlite/test-postgres/test-web/check-isr-live/check-web-overlay/docker-smoke/audit/seo-audit-prod/coverage/test-responsive-pr/mcp-http-smoke/verify-gates/ci-passed；另 12 个专项 workflow（codeql/health-probe/indexnow/links×2/responsive-nightly/seo-weekly/video×2/diy-e2e/bundle-diagnose/pr-labeler）。

## 9. 发现的问题（本轮只读地图口径）

- P0：无新增。迁移 manifest 链、hub 策略链、overlay 镜像链均有生成+校验闭环且与基线吻合。
- P1-1 覆盖率基线陈旧：coverage-thresholds 百分比停在 12-03、files 停在 12-08，当前树已大变（api src 230+）；floor 可能已与实物脱节（过松掩盖退化或过紧误红）。建议下一轮全量 coverage 实测重钉（独立 PR，遵 §3.3）。
- P1-2 前端覆盖欠账：web 区域 lines floor 32.49%、662 零覆盖文件；与「首页/场景」战略面重叠，补测应优先战略路径而非平均用力。
- P1-3 overrides 复核到期集中 2026-12-31（braces ignoreGhsas、十余条钉版）：两周内到期，须排期复核否则台账变技术债。
- P2：deliverables 325 文件 + 根级 EVIDENCE-w*.md 等历史产物与源码同仓，克隆/索引成本高；CODEBASE_OVERVIEW 历史表易被误引（已自标注）；metrics 与 ls-tree 文件数口径差易致汇报数字打架（本册已注明）；.env.example 680 行环境面膨胀。

## 10. 剩余队列（滚动补齐顺序建议）

1. 前端 lib 根目录 326 文件逐文件索引（按 navhub-api/modular/plugins/seo/server 已分组，根目录待拆主题）。
2. api routes 83 文件逐路由端点表（方法/路径/scope/仓储调用），可由 hub-route-policy.generated 半自动生成后人工标注风险。
3. store repository 69 文件逐文件方法清单 + 表读写矩阵。
4. scripts 381 文件逐个用途/门禁归属（check 104 先行）。
5. core 80 根文件导出符号索引；components 388 按域补齐。
6. extension/docker/e2e fixtures 细目。
