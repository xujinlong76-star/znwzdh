# ADR：PG 向量库 rehydrate 自愈补齐方案（W146 · P0）

- 状态：提案（只读研究，未改代码）
- 基线：HEAD `d8bf8eaf`
- 作者：存储算法师
- 边界：本文只给方案。落地时不得改 `packages/store/src/migrations/schema-migrations.ts` 与 `packages/store/src/driver.ts`（禁回退文件）。

## 1. 问题与证据

PG（standard 模式）在换 embedding 模型或跨进程写向量后，向量库不自愈；SQLite（lite 模式）有完整自愈链。

| 事实 | 证据 |
|---|---|
| SQLite 自愈三件套：`migrateSchema`（维度/列不符 DROP 重建）、`rehydrateIndex`（计数不一致判定）、`rebuildVectors`（按持久层全量重灌） | `packages/store/src/vector/sqlite-vec.ts:73-95, 180-226` |
| 计数口径：vec0 表条数 vs 持久层「同 model+dim、非 NULL vector」行数，不一致才重灌（避免每次启动 O(N×dim) 读盘） | `sqlite-vec.ts:185-192`；`packages/store/src/repository/embeddings.ts:103-119` |
| 持久层是唯一事实源：`embeddings(site_id, model, dim, vector BYTEA, updated_at)`，`savedEmbeddings/savedEmbeddingIndex` 按 model+dim 过滤 | `repository/embeddings.ts:64-92, 103-119`；`driver.ts:1158-1161`（PG DDL） |
| PG 侧 `PgVectorStore` 只有 `init/upsert/remove/search/count/clear`，**无** rehydrate 三件套 | `packages/store/src/vector/pgvector.ts:42-109`；`grep rehydrateIndex\|rebuildVectors pgvector.ts` 零命中 |
| 生产装配：lite 分支有计数校验+重灌，standard 分支只 `init()` | `apps/api/src/context.ts:92-100` vs `:138-143` |
| 换模型的真实危害注释：维度相同但旧模型向量混入 KNN 污染结果；维度不同则计数永远对不上、每次启动全量重建 | `repository/embeddings.ts:60-62` |
| 稳定主键：`hashSiteId` = FNV-1a 取正避开 0，与 PG `site_key integer` 同构，重灌 key 不变 | `vector/types.ts:64-84`；`pgvector.ts:46-51` |
| CI PG 入口只跑 3 个 e2e 文件，新测试必须登记否则「本地 skip、CI 也不跑」 | `scripts/run-pg-suite.mjs:182-184` |
| PG 真库本机未验证：无 `NAVHUB_TEST_DATABASE_URL` | `scripts/run-pg-suite.mjs:34-49` |

## 2. 方案

### 2.1 接口形状（关键：per-request 身份，禁止实例级单值）

W127 已确认：SearchEngine 是进程级单例，实例级身份会把 A 的反馈落库成 B 的身份、把某用户历史灌进全局模型。本方案**不引入任何实例级身份字段**，向量自愈本身也不需要身份（它是库级的），但相关反馈/回放接口必须保持 per-request：

- 落库：`recordFeedback(..., { identity })` 由调用方按当前请求显式传入；无 identity 不落库（`search.ts:recordFeedback` 现状保持）。
- 回放：`await search.replayFeedbackEvents(identity)` 显式调用，且 `feedbackCount !== 0` 时拒绝（守卫已实现）。
- 向量自愈：`rehydrateIndex/rebuildVectors` 与身份无关，只在装配期由**服务端可信配置**（`config.embedding.model/dim`，非用户身份）驱动，不接收任何请求级参数。

因此 PgVectorStore 新增方法的签名**不带 identity**：

```ts
/** 只取轻量索引（key/siteId），返回是否需要在之后 rebuildVectors */
rehydrateIndex(entries: Array<{ key: number; siteId: string }>): Promise<boolean>;
/** 以持久层为唯一事实源全量重灌（无条件清空） */
rebuildVectors(records: VectorRecord[]): Promise<void>;
/** 一次性重灌，保留给已有全量向量的调用方/测试 */
rehydrate(records: VectorRecord[]): Promise<void>;
```

与 sqlite-vec.ts:180-226 同语义、同口径（计数一致则跳过向量读取）。`VectorStore` 接口（types.ts:43-62）可选新增这三个方法，或由装配方用 `instanceof`/`in` 窄化——推荐加可选方法，避免破坏 `MemoryVectorStore`。

### 2.2 实现要点（PgVectorStore）

1. `init()` 增加维度/索引校验：查 `pg_indexes` 或 `information_schema` 比对 `vector(${dim})` 与 `indexType`；旧表维度不符时按下方迁移安全策略处理。
2. `rehydrateIndex(entries)`：`SELECT COUNT(*) FROM ${table}` 与 `entries.length` 比较；`await this.init()` 后执行，返回 `needsRebuild`。
3. `rebuildVectors(records)`：单事务内 `TRUNCATE/DELETE ${table}` 再批量 `INSERT ... ON CONFLICT (site_key) DO UPDATE`；复用 `toPostgresParam(normalize(...))`（pgvector.ts:69-73），保证与 upsert 同口径。
4. `rehydrate(records)`：`if (await this.rehydrateIndex(records)) await this.rebuildVectors(records)`。
5. 装配方（context.ts standard 分支）照 lite 分支补：
   ```
   const vf = { model: config.embedding.model, dim: config.embedding.dim };
   if (await store.rehydrateIndex(await repo.savedEmbeddingIndex(vf)))
     await store.rebuildVectors(await repo.savedEmbeddings(vf));
   ```
   pluginStore 同理用 `savedPluginEmbeddingIndex/savedPluginEmbeddings`。**这一步属 apps/api，需后端工程师执行，本 ADR 不越界改。**

### 2.3 迁移安全

- 不动禁回退文件：`driver.ts`（仅注释）、`schema-migrations.ts`（v1 `dryRun:false` 保持）。`embeddings` 表 DDL 在 driver.ts:1158-1161 已含 model/dim/vector，无需新列。
- 若必须改向量表结构（换维度/索引类型），**不直接 ALTER**：按 sqlite-vec 的「DROP 重建 + 从持久层重灌」语义，用独立版本迁移（放 `packages/store/src/migrations/`），先建新表/新索引、校验成功再切名，回滚 = 保留旧表/旧索引。纯索引变更提供 `DROP INDEX IF EXISTS` 回滚。
- 重灌以 `embeddings` 表为唯一事实源；`savedEmbeddingIndex` 与 `savedEmbeddings` 行集口径必须一致（同 model+dim、同跳过 NULL vector），否则计数校验永远不匹配（embeddings.ts:98-101 已明确此约束）。
- 全量重灌前先确认 `records` 非空或确实需要清空：sqlite-vec.ts:196-204 已证明「持久层 0 条但 vec0 有残留」时必须无条件清空，不能因 `length > 0` 跳过。

### 2.4 真库验证步骤（本机无 NAVHUB_TEST_DATABASE_URL，必须在 CI 验）

本机（无连接串）：`scripts/run-pg-suite.mjs:34-49` 直接 exit 1 拒绝执行，本机只做静态与 SQLite 侧验证，**明确标注「未验证 PG 真库」**。

CI 步骤（需设置 `NAVHUB_TEST_DATABASE_URL`）：
1. `export NAVHUB_TEST_DATABASE_URL=postgres://.../navhub_test`，`pnpm test:pg:suite`。入口会先 `ensureColdStartSchema`（run-pg-suite.mjs:148-162）预建 DDL/迁移，避免并发建表撞键。
2. 新增 e2e 文件 `packages/store/test/pg-vector-rehydrate.e2e.test.ts`，**并登记到 `scripts/run-pg-suite.mjs:182-184` 的清单**（不登记=不跑）。
3. 用例：
   - 冷库 `PgVectorStore.init()` → `count()===0`；
   - `savedEmbeddingIndex` 口径一致性：写入 N 条同 model/dim 向量 + 1 条异 model → `rehydrateIndex(index)` 返回 false（计数一致）；
   - 制造残留：直接 `DELETE FROM sites_vec WHERE ...` 一条 → `count()===N-1`，`rehydrateIndex(index)` 返回 true → `rebuildVectors(savedEmbeddings(vf))` → `count()===N`；
   - 换模型：写 `model=old` 的向量后以 `model=new` 过滤 → `index` 为空 → 重灌后 `count()===0`（旧模型向量不混入）；
   - EXPLAIN：`EXPLAIN (FORMAT TEXT) SELECT site_id, embedding <=> $1::vector AS d FROM sites_vec ORDER BY d LIMIT $2` 必须 `USING <index> / Index Scan`（HNSW），非 `Seq Scan`；索引名与 pgvector.ts:55 的 `${table}_embedding_idx` 对齐。
   - 相似度口径：断言 `similarity = clampSimilarity(1 - distance)`（pgvector.ts:95），确认与 sqlite-vec 换算到同一把尺子。

## 3. 优先级与风险

- P0：装配方接线（context.ts standard 分支）——不接线则 self-heal 永不触发，与 W127「测了实现没测调用方」同类风险。
- P0：CI 登记 e2e 文件——不登记则本地 skip、CI 也不跑，伪绿。
- P1：`rehydrateIndex/rebuildVectors` 方法本身；维度不符 DROP 重建的幂等与回滚。
- P1：`CREATE EXTENSION vector`（pgvector.ts:44）在无扩展权限的托管库失败→降级 MemoryVectorStore（context.ts:145-149），需健康状态如实上报（`degraded`，types.ts:54-61）。

## 4. 复杂度

- `rehydrateIndex`：O(1) 一次 COUNT（走 PG 统计，非行数扫描）。
- `rebuildVectors`：O(N) 条 INSERT × O(d) 向量归一化，N=向量数、d=维度（512）；单事务，失败整体回滚。
- 空间：无额外常驻结构；重灌期间峰值 O(N×d) 仅在 `savedEmbeddings` 读盘时产生，与 lite 分支同口径。
