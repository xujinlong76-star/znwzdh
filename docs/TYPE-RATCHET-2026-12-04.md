# 类型棘轮扩面 · 2026-12-04

深度研究代码质量 P1（`~/workspace/verify-logs/deep-research-1203/part-code-health.md` §3 提案 3-P3）的落地记录。
分支 `refactor/type-ratchet-expand-1203`。本文件同时是推进顺序表：后续批次按表推进，不必重新盘点。

## 1. any 棘轮

守卫：`scripts/check-no-explicit-any.mjs`（AST 计数，基线 `scripts/no-explicit-any-baseline.json`，只降不升）。
扩面前只扫 `apps/web-overlay/src`；本批扩为 7 个源码面：

`apps/web-overlay/src`、`apps/api/src`、`apps/mcp/src`、`packages/ai/src`、`packages/core/src`、`packages/mcp/src`、`packages/store/src`（staged 模式同步扩面）。

R7 红绿证据（扩面真实旧错回放）：扩面前向 `packages/mcp/src/handlers/state-sync.ts` 加一个 any，守卫 exit=0 放行；扩面后同一动作全量 exit=1「回增 1→2」，staged 模式对 `apps/api/src/storage.ts` 亦 exit=1。日志：`~/workspace/verify-logs/type-ratchet-1203/r7-{before-gap,after-red,staged-red}.log`。

### 基线（AST 口径，文件数 / 处数）

| 源码面 | 扩面时实测 | 本批清理后 |
|---|---|---|
| apps/web-overlay/src | 226 | 224 |
| apps/api/src | 67 | 67 |
| packages/store/src | 126 | **0** |
| packages/core/src | 35 | 22 |
| packages/ai/src | 9 | **0** |
| packages/mcp/src | 1 | **0** |
| apps/mcp/src | 0 | 0 |
| **合计** | **464**（119 文件） | **313**（100 文件） |

### 本批清掉的 any 形态（低成本、零行为变化优先）

- **store（126→0）**：26 处内联 `{dialect; sqlite?: any; pg?: any}` 收敛为 `MigrationDb`；7 簇重复 read/write 助手收敛为共享 `readRows/writeRow`；`Record<string, any>` 全换 `DbRow = Record<string, unknown>` 并逐个收窄消费点；`repo.raw()` 返回 `DbRow[]`，19 个 `rowTo*` 映射器改 DbRow 入参 + `strOrNull/numOrNull` 按列收窄（PG BIGINT 字符串一并归一为 number）；`Db.orm: any` 改 drizzle 实例联合类型（`repository.drizzleOrm` 一处显式收窄，运行时同引用）；better-sqlite3 动态导入去 `as any`。
- **ai（9→0）**：embedding worker 协议类型化（`EmbeddingWorkerRequest/Response`），去掉 `tf: any` 改用 transformers 真实类型。
- **core（35→22）**：bookmark-exporter/parser 的 `(x as any)` 改直读/结构化类型；diy-layout merge 抽 `DIYCustomCategory`；crdt-sync 的 `(payload as any)?.seq` 改 `payloadSeq()` 安全收窄（非数字 seq 旧写法会把 `Math.max` 毒成 NaN，新写法走本地时钟兜底）。
- **api**：site-reports 的 `raw()` 整表断言改 `toSiteReportRow` 逐列收窄（未计入 any 计数，但消除一处整表 `as` 断言）。

### 剩余 any 与后续顺序

1. **apps/api 67 处**：下一批优先（多为路由层 `as any` 与 zod 前的宽松入参，逐文件清）。
2. **packages/core 22 处**：含 crdt-sync 的 3 处 `T = any` 泛型默认值（改 unknown 需评估调用方推断，单独评估）。
3. **apps/web-overlay 224 处**：量最大，按文件分片推进；与 overlay 旗标推进（§2）同批做更划算。
4. **测试目录 any**（守卫范围外，grep 粗计）：apps/api/test 175、packages/mcp/test 66、apps/web/test 66、packages/store/test 8、packages/core/test 7。测试 any 多为 mock 形状，治理价值低于生产代码，后置；如需纳入守卫，先给测试单独基线再扩面。

## 2. strict 家族旗标

`tsconfig.base.json` 现状：`strict`、`noUncheckedIndexedAccess`（原有）+ 本批开启 `exactOptionalPropertyTypes`、`noImplicitOverride`、`noFallthroughCasesInSwitch`、`noUncheckedSideEffectImports`。

### exactOptionalPropertyTypes（五包全开，2026-12-04）

按「错误数可控、叶子包先行」逐包推进，实测错误数（开启时）：

| 包 | 错误数 | 状态 |
|---|---|---|
| packages/core | 32 | 已开（`1be4ea44d`） |
| packages/ai | 19 | 已开（`6f5ed0d9c`） |
| packages/mcp | 18 | 已开（`d99625c28`，与 store 同批） |
| packages/store | 49 | 已开（`d99625c28`） |
| apps/api | 165 | 已开（`215981bc2`） |

五包修净后统一进 `tsconfig.base.json`（`e993d29ce`），各包覆盖行删除。

**修复惯例**（全批一致，零 ts-ignore）：

- 生产侧确实显式写 `undefined` 的可选字段，类型拓宽为 `| undefined`（运行时零变化，类型如实反映「显式 undefined 与缺省等价」的既有语义）。
- 能在构造期省略的改构造期省略（如 `inputSchema.required` 条件展开、GET/HEAD `delete requestInit.body`、`ResponseInit.headers` 条件构造）。
- `Partial<T>` 补丁形态改映射类型 `{ [K in keyof T]?: T[K] | undefined }`（`SitePatch`、`UserSettingsPatch`、updateCategory 补丁），语义不变。
- 类字段赋值 undefined 的（`LlmError.status` 等）字段拓宽 `| undefined`。

### 三个零错旗标（已锁定）

`noImplicitOverride`、`noFallthroughCasesInSwitch`、`noUncheckedSideEffectImports`：五包量测 0 错后一次性写入 base（`e993d29ce`），typecheck 5/5 复验绿。

### 未开旗标的量测与顺序

| 旗标 × 范围 | 实测错误数 | 建议 |
|---|---|---|
| exactOptionalPropertyTypes × apps/web（overlay 程序） | ≈700（711 含 11 个 next-auth vendor 残留基线错） | overlay 下一批主线；与 overlay any 清理同批 |
| noUncheckedIndexedAccess × apps/web | ≈1297（1308 含基线错） | exactOptional 之后；下标访问密集，先按目录分片 |
| noPropertyAccessFromIndexSignature × packages/mcp | 6 | 可随手开（mcp 包） |
| noPropertyAccessFromIndexSignature × packages/core | 96 | 次批候选 |
| noPropertyAccessFromIndexSignature × packages/ai | 120 | 次批候选 |
| noPropertyAccessFromIndexSignature × apps/api | 947 | 后置 |
| noPropertyAccessFromIndexSignature × packages/store | 1431 | **不建议开**：DbRow 行访问全面改括号写法， churn 大、收益低（行类型已由 DbRow+逐列收窄兜住）；如开，先给 DbRow 做列名联合类型再评估 |

注：NPA 量测为各包自有文件错误数（2026-12-04 本批清理后实测，探针日志 `~/workspace/verify-logs/type-ratchet-1203/npa-*.log`）；overlay 量测日志 `web-{exact,nuia}-probe.log`。

## 3. 验证证据（本批）

- typecheck：`node scripts/typecheck.mjs` 5/5 绿（每小步复验，最终 `typecheck-all-exact2.log`）。
- 前端 tsc：`node scripts/check-frontend-typecheck.mjs` 11 错 = main 基线（next-auth vendor 残留），delta=0（`frontend-tsc-3.log`）。
- vitest（仓库根、`--configLoader native`）：store 定向 9 文件 120/120；core/ai/mcp/api 定向 12 文件 181/181；守卫测试 19/19。
- 守卫：全量 exit=0（100 文件 / 313 处未超基线）；R7 红绿见 §1。
- 镜像：`sync-core-mirrors.mjs --check` OK（18 镜像逐字节一致）；`check-web-overlay.mjs` OK。

## 4. 提交清单（本分支）

1. `d821bd489` any 棘轮扩面到 7 个源码面 + 基线重生成
2. `1be4ea44d` core exactOptional（32 修复 + core any 清理 + 镜像）
3. `c84639171` ai/mcp 低成本 any 清理（embedding 协议类型化）
4. `0e5af75e5` store 句柄与行类型全面类型化（any 126→0）
5. `6f5ed0d9c` ai exactOptional（19）
6. `d99625c28` mcp+store exactOptional（18+49）
7. `215981bc2` api exactOptional（165）
8. `e993d29ce` exactOptional 进 base + 三个零错旗标锁定
9. `669dfbf7d` any 基线收紧 464→313
10. `f7732b88e` rowToVideoItem 改 DbRow 入参（前端 delta 归零）
