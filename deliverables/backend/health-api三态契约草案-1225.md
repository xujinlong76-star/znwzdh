# `/api/health` API 层三态契约草案（W919/W930 · 2026-12-25）

- **结论：PASS（契约守卫已落盘并实测 RED，激活条件明确）**；本单只新增契约测试与三态草案，未改 `apps/api/src/routes/health.ts` 线上响应契约、未改 Web 层 `apps/web-overlay/src/app/api/health/route.ts`（W898 已落地）、未部署、未合并。
- 依据：`deliverables/backend/health-degraded根因核查-1225.md`（W886）§四 R1、§五 H6–H9；`deliverables/docs/R2版本对账证据包-1223.md`（W839）§3.2 H1–H5。
- 基 `github/main` `898b606c44315106f16eafa3007243bb60aba5d5`；分支 `test/dsh-health-api-1225`；守护文件 `apps/api/test/health-contract-1225.test.ts`。

## 一、当前 API 层事实（只读实读，基线 RED 的成因）

- `apps/api/src/routes/health.ts:36-43`：`let dbOk = true; try { stats = await cachedSiteStats(ctx); } catch { dbOk = false; }`；缓存策略 `stats-cache.ts:22,53,97-142`（TTL 5s、负缓存 1s、陈旧值回退）。
- `apps/api/src/routes/health.ts:71-81`：硬编码 `ok: true`，无 `status`、无 `degraded` 字段；`db: { ok: dbOk }` 是唯一 DB 故障信号。
- `apps/api/src/routes/health.ts:92-128`：`/api/ready` 以 2s 超时 `SELECT 1 AS ok` 判定就绪，失败 `reply.code(503)` + `ok:false`（已 fail-closed）。
- `apps/web-overlay/src/app/api/health/route.ts`（W898 已落地）读取 `hub.db`，`db.ok:false` 时匿名 `status:"degraded"`、`strict=1` 答 503；但 API 层自身仍 fail-open，故本单锁定 API 层契约。

## 二、三态契约草案（H6–H9，供架构师/总管裁定后另单实施）

### 2.1 三态定义与字段

| 状态 | 语义 | HTTP | `ok` | `status` | `degradedReasons` | 建议触发条件 |
|---|---|---|---|---|---|---|
| `ok` | 进程存活且核心依赖满足 | 200 | `true` | `"ok"` | `[]` | `db.ok === true` 且无阻断性降级 |
| `degraded` | 进程存活但依赖降级 | 200（存活语义不变） | `true` | `"degraded"` | 非空原因码数组 | `db.ok === false`（本单锁定）、`triggersMissing>0`、`vectorDegraded=true`、空库等可配置策略 |
| `unavailable` | 就绪失败 | 503 | `false` | `"unavailable"` | 非空原因码数组 | 对应 `/api/ready` 的 `SELECT 1` 超时/失败 |

**兼容策略**：保留现有 `ok` / `build` / `mode` / `capabilities` / `db` / `stats` / `warnings` / `navSnapshot` / `embedding` 全部字段与语义；新增 `status?: "ok" | "degraded" | "unavailable"` 与 `degradedReasons?: string[]` 为**附加字段**，不破坏现有匿名/内部消费方。匿名面只增 `status` 与 `degradedReasons`，不泄露明细。

### 2.2 验收判据

| 判据 | 检查方式 | 通过条件 | 拒绝条件 |
|---|---|---|---|
| **H6 三态分层** | 同时 GET `/api/health` 与 `/api/ready` | `ok` 三态分层明确；`db.ok:false` 时 `/api/health` 至少 `status:"degraded"` 或 `ok:false`；`/api/ready` 503 且 `ok:false` | `db.ok:false` 却返回 `ok:true` 且无 `status`/原因码 → **拒绝**（当前基线状态） |
| **H7 Web 层传递** | W898 已落地：匿名 `/api/health` 与 `?strict=1` | `hub.ok===false` 或 `hub.db===false` → `status:"degraded"`；`strict=1`→503 | 中枢 200 但 `db.ok:false` 时 Web 仍 `status:"ok"` → **拒绝** |
| **H8 缺失 vs 冲突拒绝** | 校验 `build.sha` / `capabilities` / `navSnapshot` / `vectorDegraded` | 缺失显式 `null`/`unknown`、冲突 fail-closed；W839 H1–H5 生效 | `?? 0` / 旧缓存 / `ok:true` 冒充实时值或掩盖冲突 → **拒绝** |
| **H9 可观测性** | 检查匿名面与内部明细面、缓存窗口、超时 | 缓存窗口有界（API HTTP 15s、stats 5s、Web 15s），探针超时有界（`/api/ready` 2s、Web→Hub 3s），`navhub_snapshot_degraded_reads_total` 与 `navhub_job_queue_readable` 可解释 | 只有 `ok:true` 无原因、缓存无界或把「读不到」渲染成 0 → **拒绝** |

### 2.3 激活条件与实施边界

1. **本单守卫状态**：`apps/api/test/health-contract-1225.test.ts` 中 3 例——2 例基线通过（健康态 `/api/health`、DB ping 失败 `/api/ready` 503），1 例「待契约生效的 RED 守卫」按工单如实保持 RED（当前基线 `health.ts:72` 恒 `ok:true` 且无 `status`）。
2. **激活条件**：待另单按本草案修改 `apps/api/src/routes/health.ts`（允许新增 `status` + `degradedReasons` 字段，或让 `db.ok:false` 直接 `ok:false`），该 RED 用例自然转绿，无需改断言。
3. **禁止事项**：本单不许改断言凑绿、不许改 `health.ts` 线上响应契约、不许改 Web 层 `route.ts`；守卫为「锁定未来契约」的显式 RED，不伪报 PASS 为「全部测试绿」。

## 三、证据摘要

- 命令：`node node_modules/vitest/vitest.mjs run apps/api/test/health-contract-1225.test.ts` → `EXIT=1`，`Test Files 1 failed (1)` / `Tests 1 failed | 2 passed (3)`，失败原文 `AssertionError: expected false to be true`（`apps/api/test/health-contract-1225.test.ts:89`），精确对应 `db.ok:false` 时 `body.ok===false || body.status==='degraded' || body.status==='unavailable'` 不成立。
- `node scripts/typecheck.mjs` 与 pre-commit/pre-push 结果见回执；若唯一红灯为 main 基线 `docs/metrics.json bffRoutes 69→71`，按 `deliverables/chief/W898-metrics生成物裁定-1225.md` 统一口径执行，不带生成物、不改断言。
