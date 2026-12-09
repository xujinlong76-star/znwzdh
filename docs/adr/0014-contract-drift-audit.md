# ADR-0014 · 契约漂移实测（脚本 + 差集对账）

> **状态**：已实测归档（2026-12-08 晚）｜**归属**：架构师
> **边界**：只写 `docs/adr/**`。本 ADR 不修改任何源码/生成物/门禁配置。
> **证据**：脚本 `docs/adr/tools/contract-drift-scan.mjs` + 差集输出 `docs/adr/tools/contract-drift-diff.json`。

---

## 1. 背景与目标

本轮研究课题「契约漂移实测」：把 `apps/api/src/routes` 下的注册路由，与两份生成物
`rest-contracts.generated.ts`（REST 响应契约）和 `hub-route-policy.generated.ts`（Hub 网关路由策略）
做三集合差集对账，判定是否存在漂移、漂移方向、影响面。

## 2. 口径（与仓库既有门禁同源）

| 集合 | 来源 | 键形态 |
|---|---|---|
| **A · 静态路由注册** | `apps/api/src/routes/**` + `apps/api/src/server.ts` 顶层 `.ts` 的 `app.<method>(` / `app.route({`（规则同 `gen-hub-route-policy.mjs`） | `METHOD /api/path/:id`（冒号参数） |
| **B · REST 契约** | `apps/web-overlay/src/lib/rest-contracts.generated.ts` 的 `RestContractRoutes` 路由键 | `METHOD /api/path/{id}`（花括号参数） |
| **C · Hub 策略** | `apps/web-overlay/src/lib/hub-route-policy.generated.ts` 的 `HUB_ROUTES` 条目 | `METHOD /api/path/:id`（冒号参数） |

对账前先把冒号参数统一归一为花括号参数（与 `rest-responses.ts` 绑定表同源），避免把
`/api/sites/:id` 与 `/api/sites/{id}` 误判为两个不同路由。

## 3. 实测命令与原始输出

```text
$ node scripts/check-rest-contract-coverage.mjs
[rest-contracts] 写路由绑定：180/234（77%，allowlist 54）
[rest-contracts] 公开读绑定：56/241（Top 20：20/20）
[rest-contracts] 管理读绑定：12/76（读路由棘轮兜底）
[rest-contracts] OK 契约覆盖率达标
rest-coverage exit=0

$ node scripts/gen-hub-route-policy.mjs --check
[gen-hub-route-policy] OK（434 条路由）
hub-policy exit=0

$ node docs/adr/tools/contract-drift-scan.mjs
静态路由注册(A)：434 条
REST 契约生成物(B)：251 条
Hub 策略生成物(C)：434 条

【A vs B】REST 契约与静态路由注册   共集：251
  REST 有而静态无（契约残留）：无
  静态有而 REST 无（契约未绑定）：183 条

【A vs C】Hub 策略与静态路由注册   共集：434
  Hub 有而静态无（提取器盲区/残留）：无
  静态有而 Hub 无（网关会 deny）：无

【B vs C】REST 契约与 Hub 策略     共集：251
  仅在 REST、Hub 无：无
  仅在 Hub、REST 无：183 条

【scope 一致性】静态声明 vs Hub 策略：无 scope 不一致
```

## 4. 结论：当前无契约漂移

三集合是**严格包含关系**，不存在双向差集：

- **A ⊇ C 且 A = C**（均为 434）：`hub-route-policy.generated.ts` 与源码注册逐条一致，
  双向差集 0、scope 0 不一致。网关策略表无提取器盲区、无已删路由残留。
- **B ⊂ A = C**（B=251，A=C=434）：REST 契约是 Hub/源码的**真子集**。
  - `onlyB=183` 是「源码有、REST 无绑定」的读/写路由；
  - `onlyA=0`：REST 契约**无残留条目**（没有已删路由还留在契约里的情况）。

**漂移方向**：`A→B` 单向，即「源码/网关登记了路由，但 REST 响应契约未绑定」。这是
REST 契约覆盖率门禁的**设计内覆盖差**，不是故障：

| 未绑定的 183 条去向 | 数量 | 依据 |
|---|---|---|
| 写路由（POST/PUT/PATCH/DELETE）已入 allowlist | 54 | `apps/api/test/fixtures/unbound-write-routes.txt` |
| 写路由已绑定 | 180/234 | `check-rest-contract-coverage.mjs` |
| 公开读绑定 | 56/241（**Top 20 全绑 20/20**） | 同上 |
| 管理读绑定 | 12/76 | 读路由棘轮兜底 `apps/api/test/response-contracts.test.ts` |
| 其余读路由 | 未绑 | 覆盖门禁允许（读路由棘轮覆盖关键面） |

门禁 `check:rest-contracts` 与 `check:hub-policy` 双双 exit 0，即生成物与源码同源一致，
`apps/api/test/hub-route-coverage.test.ts` 的「生成物 ⊆ 真实路由全集」也通过。

## 5. 影响面说明

1. **网关功能影响**：无。Hub 策略与真实路由全集一致，任何已注册路由在网关侧都有能力判决，
   不会出现「源码有路由但网关 deny（403）」。
2. **前端类型影响**：无故障。REST 契约绑定 251 条，前端对已绑定端点取类型；未绑定端点由
   前端自写类型或走读路由棘轮。`onlyA=0` 说明契约没有「前端已在用但服务端已删」的悬空类型。
3. **存在改进空间**：`public read` 里 Top 20 之外的读路由多数未绑定（56/241）。新增公开读
   路由不登记契约不红（只保 Top 20），这是有意缩小门禁面，但若想前端类型面全覆盖可后续收紧。

## 6. 任务口径澄清：「364 条」与实测「434 条」

本轮任务写「364 条注册路由」，实测 `routeInventory` / `hub-route-policy.generated.ts` /
静态提取三者一致为 **434 条**。差异来源：2026-12-08 成品级战报（`deliverables/chief/成品级战报-2026-12-08.md:46`
「364 路由（GET 167）」）与前端可用性报告（`deliverables/frontend/Web可用性修复-2026-12-08.md:20`）的
**364 = API 健康体检的已抓取/可达端点计数**（177 端点抽样，非完整路由表）。完整路由表按
`gen-hub-route-policy.mjs` 与 `routeInventory` 口径为 **434 条**（GET 194 / POST 165 / PUT 10 / PATCH 23 / DELETE 40）。
本 ADR 以 434 为对账基准，脚本中 `staticRoutesCount` 可直接复现。

## 7. 归档

- 脚本：`docs/adr/tools/contract-drift-scan.mjs`（`node docs/adr/tools/contract-drift-scan.mjs` 复跑）
- 差集 JSON：`docs/adr/tools/contract-drift-diff.json`
- 相关门禁：`scripts/gen-hub-route-policy.mjs --check`、`scripts/check-rest-contract-coverage.mjs`、
  `apps/api/test/hub-route-coverage.test.ts`
