# W939 · `/api/search` 与 `/api/facets` 限流缓存守卫清单与收紧建议（2026-12-25）

**结论：PASS** — 守卫测试锁定 W887 §三关键口径且变异证明非伪；本单**只新增守卫测试与本清单，未改任何线上阈值、未改生产 nginx、未改业务源码**。

- 分支：`test/dsh-search-cache-guard-1225`（基 `github/main` `898b606c44315106f16eafa3007243bb60aba5d5`）
- Worktree：`C:\Users\88\Desktop\web\wt-dsh-search-cache-guard-1225`
- 依据：`deliverables/security/分面洪峰限流参数复核-1225.md`（W887 §二/§三）、`deliverables/security/country分面API安全复核-1221.md`（W763）、`deliverables/chief/W898-metrics生成物裁定-1225.md`

---

## 一、守卫测试锁定的现网口径（`apps/api/test/search-cache-guard-1225.test.ts`）

| 路由 | 现网口径 | 源码定位 | 运行时响应证据 |
|---|---|---|---|
| `GET /api/search` | `rateLimit: 600/min`；`cache: { maxAge: 20, etag: true, vary: SEARCH_VARY }`；`SEARCH_VARY = [x-navhub-anon-id, x-navhub-user-id, authorization, cookie]` | `apps/api/src/routes/search.ts:26,151` | `x-ratelimit-limit: 600`、`Cache-Control: private, max-age=20`、`ETag` 存在、`Vary` 含 4 身份头 + CORS `Origin` |
| `POST /api/search` | `rateLimit: 120/min`；无 GET 缓存头 | `apps/api/src/routes/search.ts:162` | `x-ratelimit-limit: 120`，`Cache-Control` 不含 `max-age=20` |
| `GET /api/facets` | 无路由级 `rateLimit` → 继承全局 `NAVHUB_RATE_LIMIT_MAX`（非 test 默认 `300/min`）；`cache: { maxAge: 60, etag: true }`；进程内 `facetsCache` 64 键/30s TTL/键 `categoryId\|tag` | `apps/api/src/routes/facets.ts:18-21,28,42`、`apps/api/src/config.ts:864`、`apps/api/src/server.ts:375-401` | 以 `NAVHUB_RATE_LIMIT_MAX=300` 建实例实测 `x-ratelimit-limit: 300`、`Cache-Control: private, max-age=60`、`ETag` 存在、`definitions` 存在；test 环境默认 `10_000` 时实测严格等于 `ctx.config.rateLimitMax`（证无路由级覆盖） |

测试全部基于真实 `buildServer` + `app.inject` 的实际响应头（不钉源码行号、不钉无关字面量）。

---

## 二、变异证明（非伪守卫）

自包含脚本 `%TEMP%\w939-mutation-proof.mjs`（`spawnSync` + `finally` 还原），被测 `apps/api/src/routes/search.ts` 仓内 sha256 前后一致：

| 阶段 | `apps/api/src/routes/search.ts` sha256 | 测试命令结果 |
|---|---|---|
| 基线 GREEN | `d61271447f9e1d743f58b35910957955385ece655b83d36ce9d291b257bdfd89` | `node node_modules/vitest/vitest.mjs run apps/api/test/search-cache-guard-1225.test.ts` → **exit 0，3/3 passed** |
| M1 去掉 `vary: SEARCH_VARY` | `6ecce35897d518574c0d9b1bd6da20eddd8827c78e5a4cd7ae92a788d87b6736` | **exit 1，1 failed / 2 passed**：`× GET 声明 SEARCH_VARY 同口径 4 个身份头…` |
| 还原后 | `d61271447f9e1d743f58b35910957955385ece655b83d36ce9d291b257bdfd89` | **exit 0，3/3 passed** |
| M2 `GET rateLimit.max 600→300` | `27c489a54c8d11d8e93e7d63f57aac6e258303457628643f97584edb4ef5606f` | **exit 1，1 failed / 2 passed**：`× GET 限流额度 600/min，POST 限流额度 120/min…` |
| 还原后 | `d61271447f9e1d743f58b35910957955385ece655b83d36ce9d291b257bdfd89` | **exit 0，3/3 passed**；`MUTATION_PROOF_PASS` |

---

## 三、限流参数收紧建议清单（W887 §三，**仅建议，本单不改线上阈值**）

| 项 | 现网 | 建议 | 理由 / 量化收益 |
|---|---|---|---|
| `/api/search` GET `rateLimit.max` | 600/min | **300/min**（与全局一致） | 600 是全局 300 的 2 倍，且该路由是唯一走 `siteIdsWithFacets` 无 `collectionIn` 单参数优化的放大路径（20 键 × 200 值 = 4,020 绑参/请求，100 并发 402,000）；收紧后峰值请求数减半 |
| `/api/search` POST `rateLimit.max` | 120/min | 保持 120/min | 无 GET 缓存、额度低于 GET，已在合理区间 |
| `/api/facets` GET `rateLimit` | 无（全局 300/min） | **加 120/min** | 进程缓存命中便宜，但未命中触发 `listFacetsSummary` 全量聚合，且 `categoryId`/`tag` 无长度校验 |
| `/api/sites` GET `rateLimit` | 无（全局 300/min） | **加 120–180/min**（W920 已补 `SITES_VARY`） | 公开读目录 + 20 并发分面查询，应低于全局 300 |
| `FACET_MAX_KEYS` / `FACET_MAX_VALUES_PER_KEY` | 20 / 200 | **8 / 50** | 7 受控键 + 1 预留；`/api/search` 绑参 4,020 → 408（−89.9%） |
| `FACET_MAX_KEY_LENGTH` / `FACET_MAX_VALUE_LENGTH` | 50 / 100 | **32 / 64** | 真实受控键最长 8 字符、值最长 11 字符；防长键/长值污染与放大 |
| `FACET_MAX_JSON_LENGTH` | 500,000（仅字符串形态） | **64,000 且覆盖对象形态** | 8×50×64 ≈ 30 KB，2× 余量；100 并发入口载荷 50 MB → 6.4 MB（−87%） |
| `clampFacetFilter` 键白名单 | main 已落地 7 键受控白名单（含 `access`/`feature`，`allowUncontrolled` 仅管理特权） | 保持；W899 已补组合爆炸守卫 | 不重复实现；W899 守卫已锁 20×200 折叠与权限边界 |
| nginx `limit_req` / `proxy_cache_key` | 仓内无配置（生产 nginx 未验证） | 运维核生产 `limit_req`；`/` 微缓存须排除 `/api/*`、禁原始 `$http_cookie` 入键 | W858 `:62`、W887 §二；本单未验证生产 nginx |

**建议落地顺序**：① W920 已闭合 `/api/sites` Vary → ② `/api/search` GET 600→300 + `/api/facets`/`/api/sites` 加路由限流 → ③ 分面预算收紧与对象形态 JSON 上限（需前后端/MCP 同步契约）→ ④ 运维核生产 nginx `limit_req`。全部需另行派单、不得在本单改动。

---

## 四、只读核验命令与证据

```powershell
# 定向守卫
node node_modules/vitest/vitest.mjs run apps/api/test/search-cache-guard-1225.test.ts
# → exit 0，Test Files 1 passed (1) / Tests 3 passed (3)

# API 包 typecheck（TS7 7.0.2）
node node_modules/typescript7/bin/tsc --noEmit --incremental false -p apps/api/tsconfig.json
# → exit 0

# 变异证明（自包含脚本，自动还原）
node "$env:TEMP\w939-mutation-proof.mjs"
# → exit 0，MUTATION_PROOF_PASS
```

**环境备注**：本 worktree 的 `node_modules` 由旧树 junction 接出；并行会话改动旧树 `.pnpm` 导致 `@fastify/rate-limit` 的 `fastify` 类型兄弟链接丢失、TS 报 10 条 `FastifyContextConfig.rateLimit` 假红。本单仅在 worktree 内物化 `fastify` 与 `@fastify/rate-limit` 的本地副本恢复自洽（未改旧树、未改仓内源码），api tsc 恢复 exit 0。

**边界确认**：只新增 `apps/api/test/search-cache-guard-1225.test.ts` 与本清单；未改 `apps/api/src/routes/{search,facets,sites}.ts`、W899 守卫文件、生产 nginx、任何生成物；未调阈值凑绿；未合 main、未部署。
