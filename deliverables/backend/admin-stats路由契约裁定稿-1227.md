# `/api/admin/stats` 真缺路由只读契约裁定稿（W1081 · 2026-12-27）

- **裁定结论：不建议新增 `/api/admin/stats`；保持 fail-closed 403 `HUB_ROUTE_UNCLASSIFIED`（代理）/ 401（web 层）现状，调用方迁移至既有等价端点。** 本稿只读，不实施路由、不生成策略表、不改生产。
- 基 `898b606c44315106f16eafa3007243bb60aba5d5`；分支 `docs/dsh-admin-stats-contract-1227`；上游证据 `deliverables/backend/19条API404逐条核对-1226.md:19`（W1073）。

## 一、源码与策略表证据

- `apps/api/src/routes/**` 无任何 `app.get("/api/admin/stats", ...)`（NO_DECL；`node decl2-1226.mjs` 18 路径核中仅 `/api/admin/stats` 与 `/api/openapi.json`·`/api/docs` NO_DECL，后两者在 `server.ts:624,627` 声明）。
- `apps/web-overlay/src/lib/hub-route-policy.generated.ts` 无 `path: "/api/admin/stats"`（0 命中）；策略默认拒绝见 `apps/web-overlay/src/lib/hub-route-policy.ts:123-134`（`SCOPE_RANK` + 未登记 → `HUB_ROUTE_UNCLASSIFIED` 403）。
- 现网只读 GET 原文（2026-12-27 10:17 +08，node fetch，12s 超时）：
  - `GET https://www.58q8.com/api/hub/api/admin/stats` → **HTTP 403 / 204 B / 3.211s**，body `{"error":"接口未在网关策略中登记，已拒绝","code":"HUB_ROUTE_UNCLASSIFIED","detail":"未在枢纽路由清单中（GET /api/admin/stats），请运行 node scripts/gen-hub-route-policy.mjs"}`
  - `GET https://www.58q8.com/api/admin/stats` → **HTTP 401 / 24 B / 0.464s**，body `{"error":"Unauthorized"}`（web 层 `api/[[...path]]/route.ts` 对非登记路径统一鉴权拦截）

## 二、与现有统计能力 / `/metrics` 的关系（已有等价端点，无需新路由）

| 端点 | 源码声明 | 策略登记 | 能力 | 关系 |
|---|---|---|---|---|
| `/api/stats` | `apps/api/src/routes/telemetry.ts:22` | `generated.ts:395` GET `read` | `cachedSiteStats(ctx)`（sites/categories/tags/broken/pending/trashed 6 COUNT，TTL 5s） | 轻量站点统计；`/api/admin/stats` 若为站点数诉求，直接用此 |
| `/api/admin/dashboard/overview` | `apps/api/src/routes/stats.ts:29` | `:68` GET `read` | `cachedDashboardOverview(ctx)` + `categorySiteDistribution(8)` + `getHttpMetricsSummary()` | 运营看板 20+ COUNT 重查询（30s 缓存）；管理台统计统一入口 |
| `/api/admin/dashboard/stream` | `apps/api/src/routes/stats.ts` SSE | `read` | `cachedSiteStats` + runtime + linucb 实时推送 | 实时看板 |
| `/api/metrics` | `apps/api/src/routes/health.ts:136` | `:250` GET `read` | Prometheus 文本（`renderMetrics(ctx)`） | 机器可读指标，非 JSON 管理统计 |
| `/api/health` | `health.ts:33` | `public` | `ok`/`db.ok`/`stats`/`warnings`/`navSnapshot` | 存活探针，非管理统计 |

**裁定依据**：管理统计能力已由 `/api/admin/dashboard/overview`（JSON）与 `/api/stats`（轻量 JSON）、`/api/metrics`（Prometheus）三端覆盖；`/api/admin/stats` 是 W1073 19 条中唯一无声明、无策略登记、无消费方的猜测路径，新增会增加路由面与 20+ COUNT 重查询风险，且触发 `gen-hub-route-policy.mjs` 生成物重出（撞 main 合并流水线在途文件）。fail-closed 403 是安全设计而非缺陷。

## 三、若产品确需新增的最小契约（须架构师+总管双签后另单）

- **scope**：`read`（与 `/api/admin/dashboard/overview`、`/api/stats` 一致；禁止 `public`/`admin` 扩大或过严）。
- **响应字段契约**（超集复用 `cachedDashboardOverview`，统一错误包络 `apps/api/src/error-envelope.ts:98-110`）：`{ ok:true, stats: SiteStats, overview: DashboardOverview, runtime: HttpMetricsSummary, generatedAt: number }`；错误 `{ ok:false, error: CODE, code: CODE, message, requestId, retryable }`。
- **缓存/限流**：`cache: { maxAge: 5 }` + `cachedDashboardOverview` 30s 进程内缓存；复用 `read` 档限流，不新增无界 COUNT。
- **最小实现步骤**：① `apps/api/src/routes/stats.ts` 增 `app.get("/api/admin/stats", { config: { scope: "read", cache: { maxAge: 5 } } }, ...)` 转调 `cachedDashboardOverview`；② 官方 `node scripts/gen-hub-route-policy.mjs` 重出策略表（禁手改）；③ 补 `route-policy.test.ts` / 定向契约测试；④ 双签 + PR/CI/审批流水线。

## 四、AC 与可执行验收命令

| AC | 判据 |
|---|---|
| AC-1 保持不新增 | `GET /api/hub/api/admin/stats` 仍 403 `HUB_ROUTE_UNCLASSIFIED`；`GET /api/admin/stats` 仍 401；策略表 0 命中、源码 NO_DECL |
| AC-2 迁移可用 | `GET /api/hub/api/stats`（带 read 令牌）200 且 `sites` 为数字；`GET /api/hub/api/admin/dashboard/overview` 200 且含 `overview`/`categoryDistribution`/`runtime` |
| AC-3 若新增（双签后） | 策略表含 `{ method:"GET", path:"/api/admin/stats", scope:"read" }`；匿名 401/403，read 令牌 200；`node scripts/gen-hub-route-policy.mjs --check` EXIT=0；定向 vitest 全绿 |

```
node --input-type=module -e 'for(const u of ["https://www.58q8.com/api/hub/api/admin/stats","https://www.58q8.com/api/admin/stats"]){const r=await fetch(u);console.log(u,r.status,(await r.text()).slice(0,220))}'  # EXIT=0
Select-String -Path apps/web-overlay/src/lib/hub-route-policy.generated.ts -Pattern 'path: "/api/admin/stats"'  # EXIT=0，0 命中
Select-String -Path apps/api/src/routes/*.ts -Pattern '"/api/admin/stats"'  # EXIT=0，0 命中
node scripts/gen-hub-route-policy.mjs --check  # EXIT=0（现有策略表一致，未新增路由）
```
