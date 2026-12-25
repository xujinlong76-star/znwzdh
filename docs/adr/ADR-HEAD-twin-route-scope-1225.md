# ADR-0014 · HEAD 孪生路由 scope 继承决策（网关路由策略表不显式登记 HEAD）

> 作者：架构师 ｜ 状态：**Proposed** ｜ 日期：2026-12-25 ｜ 关联工单：W895 / W917 / W928
> 实施基线：`github/main = 898b606c44315106f16eafa3007243bb60aba5d5`；W895 落地提交：`6609b11223e5e9f23c76d225c6dafc5220420870`（`fix/dsh-gateway-policy-1225`，已推未合并、未部署）。
> 命名说明：文件名按 W917/W928 工单字面指定 `ADR-HEAD-twin-route-scope-1225.md`；编号与索引按 `docs/adr/README.md:24-26` 递增为 0014，待总管裁定是否统一改名为 `0014-head-twin-route-scope.md`。

---

## 1. 背景与问题

`/api/hub/*` 网关的授权判决来自 `apps/web-overlay/src/lib/hub-route-policy.generated.ts` 的 `HUB_ROUTES`（由 `scripts/gen-hub-route-policy.mjs` 从 `apps/api/src/routes/*.ts` 的 `config.scope` 声明提取，436 条）；`apps/web-overlay/src/lib/hub-route-policy.ts` 的 `decideHubRequest` 对清单外路径默认拒绝。

Fastify 会为每条 `GET` 路由**自动生成一条 `HEAD` 孪生路由并继承 GET 的 `config.scope`**（`apps/api/src/server.ts:235` 注释明确：“HEAD 是 Fastify 按 GET 自动生成的孪生路由（继承 GET 的 scope 声明）”）。但 `gen-hub-route-policy.mjs:22,47,68` 只解析显式注册的 `get|post|put|patch|delete` 与 `app.route({ method })`，因此 `HUB_ROUTES` 中 `HEAD` 条目为 **0**，而运行时 `app.routeInventory` 中 `HEAD` 有 **201 条**（与 `HUB_ROUTES` 中 `GET` 201 条一一对应）。

W895 只读审计实测核心数字：**HEAD 201 条、public 125 条、误拦 19 条**（修复前），W895 head `6609b11223e5e9f23c76d225c6dafc5220420870`。明细与命令原文见 §6：

| 指标 | 实测值 | 来源 |
|---|---|---|
| `routeInventory` / `extracted` / `hubGenerated` | 633 / 436 / 436 | `node --experimental-strip-types %TEMP%\w895-audit.mjs` exit 0 |
| 非 HEAD 路由漏登记 | **0**（`GET,POST,PUT,PATCH,DELETE /api/auth/*` 按设计展开为 5 条；scope diff 0） | 同上 |
| `HEAD` 孪生路由总数 / 其中 public | **201 / 125** | `node --experimental-strip-types %TEMP%\w895-head-audit.mjs` exit 0 |
| 修复前 public HEAD 被误判为 `admin` | **19 条** | 同上 |
| 修复后误判数 | **0**（`ALL_HEAD=201 PUBLIC_HEAD=125 WRONGLY_DENIED=0` 等价结论由 11/11 守卫覆盖） | W895 定向 vitest 11 passed |

**故障机理**：`decideHubRequest` 原先先按 `(method, path)` 精确匹配；HEAD 未命中后落入“方法不命中但路径存在→按该路径上最严格声明处理”（`hub-route-policy.ts:91-100`）。当同一路径同时注册了 public GET 与 write/admin 的 POST/PATCH/DELETE 时（例如 `GET /api/sites/:id` public 与 `DELETE /api/sites/:id` admin），公开 HEAD 被按 admin 拦截，与上游 Fastify 继承 GET scope 的行为背离。19 条受影响路径示例：`/api/sites/:id`、`/api/categories`、`/api/categories/counts`、`/api/collections`、`/api/plugins/search`、`/api/plugins/:slug`、`/api/submissions/feedback`、`/api/sites/duplicates` 等。

## 2. 决策（冻结）

**采纳方案 C：网关判决层把 HEAD 映射为 GET 匹配；无 GET 登记则直接 deny；不把 HEAD 显式写入 `HUB_ROUTES`。**

1. `apps/web-overlay/src/lib/hub-route-policy.ts` 的 `decideHubRequest` 中，`const effective = upper === 'HEAD' ? 'GET' : upper`，字面量匹配与参数化匹配均使用 `effective`（W895 修复行）。
2. 当 `upper === 'HEAD'` 且没有任何 GET 路由匹配时，直接返回 `{ access: 'deny', route: null }`，**不得**落入同路径最严 scope 兜底，也不得因同路径存在 public POST 而放行（上游对无 GET 孪生的 HEAD 返回 404）。
3. `scripts/gen-hub-route-policy.mjs` 与 `HUB_ROUTES` 生成物**保持不变**（仍只登记显式注册的方法），避免把框架自动生成的孪生路由当业务契约持久化。
4. 守卫测试 `apps/web-overlay/test/hub-route-policy.test.ts` 新增 2 条结构断言：① 所有 GET 的 HEAD 孪生继承 GET scope；② 无 GET 登记的路径不凭空放行 HEAD（按 GET 正则语义排除同形参数路径覆盖）。

## 3. 备选方案与否决理由

| 方案 | 做法 | 利 | 弊 | 结论 |
|---|---|---|---|---|
| A · 生成器显式登记 HEAD | `gen-hub-route-policy.mjs` 为每条 GET 追加一条 `HEAD` 记录，生成物 436→637 条 | 策略表自描述，审计时可直接枚举 HEAD；`decideHubRequest` 无需特判 | 把 Fastify 框架行为固化为业务契约；生成物膨胀 46%；`gen-hub-route-policy.mjs` 与生成物双改，牵动 `docs/metrics.json` / `check-generated-consistency.mjs` 与所有并行分支的生成物三方冲突；HEAD 与 GET 的 scope 语义被重复表达，未来任一处漏同步即产生策略分叉 | **否决**（收益低于耦合成本） |
| B · 保持现状（同路径最严 scope 兜底） | 不改 `decideHubRequest` | 零改动 | 19 条 public HEAD 误拦 admin；网关与上游 Fastify 行为背离，属真实回归 | **否决**（已证伪） |
| C · 判决层继承 GET scope | HEAD → GET 匹配；无 GET 直接 deny | 改动 2 文件 +55/−2，与上游 Fastify 语义一致；生成物、生成器、CI 阈值零改动；守卫可两向变异证伪 | `HUB_ROUTES` 表本身不含 HEAD，读者需读 `hub-route-policy.ts` 才知道 HEAD 映射 | **采纳** |

## 4. 后果与影响面

**正面**：19 条 public HEAD 误拦清零；无 GET 孪生的 HEAD 仍默认拒绝（不引入匿名写/读面）；HEAD 行为与上游 Fastify 完全一致；不触碰公共契约生成物，避免与并行 PR 的生成物冲突。
**代价**：`HUB_ROUTES` 与运行时 633 条 `routeInventory` 的 201 条差额需由本 ADR 解释（生成表 436 条显式方法 vs 运行时 633 条含 HEAD 孪生），故在 `hub-route-policy.ts` 与 `gen-hub-route-policy.mjs` 注释中补足语义指向本 ADR 属后续可选改进（不在 W895/W917 范围）。
**影响面**：仅 `apps/web-overlay/src/lib/hub-route-policy.ts` 与 `apps/web-overlay/test/hub-route-policy.test.ts`（镜像由 `scripts/generate-web-mirror.mjs` 生成）；`apps/api`、`scripts/`、`.github/workflows/`、`docs/docs-index.json`、`docs/metrics.json` 零改动。
**回滚方案**：回退 W895 提交 `6609b1122`（`git revert` 两个文件）即回到方案 B 的误拦语义；该回滚不触生成物、不影响其他分支。若未来上游 Fastify 改变 HEAD 继承语义（如不再自动生成 HEAD），须同步修订本 ADR 与两条守卫。

## 5. 是否把 HEAD 显式写入 HUB_ROUTES 的后续方案

**当前结论：不需要。** 理由已在 §3 方案 A 列出（框架行为重复表达 + 生成物膨胀 + 并行合并冲突）。
**触发条件（满足任一才重开此议题）**：
1. 上游网关/中枢不再由 Fastify 自动生成 HEAD 孪生，或允许 HEAD 配置与 GET 不同的 `scope`；
2. 出现需要按 HEAD 单独审计/限流/灰度、而策略表无法从 GET 推导的场景；
3. `decideHubRequest` 迁移到不依赖 TS 运行时逻辑的纯数据策略引擎（如 WASM/边缘网关直接消费 `HUB_ROUTES`），届时方案 A 成为必要前提。
**若将来执行方案 A**：先立新 ADR supersede 本记录；`gen-hub-route-policy.mjs` 仅对 `GET` 条目追加 `HEAD` 并保持 `scope` 同源（禁止单独声明 HEAD scope）；同批重出 `hub-route-policy.generated.ts`、`docs/docs-index.json`、`docs/metrics.json` 与守卫快照，禁止手改生成物。

## 6. 验证命令与证据（W895 实跑）

```text
# 静态提取器与生成物一致性
node scripts/gen-hub-route-policy.mjs --check                       → EXIT=0  [gen-hub-route-policy] OK（436 条路由）

# 运行时路由清单 vs 生成表（W895 审计脚本）
node --experimental-strip-types %TEMP%\w895-audit.mjs              → EXIT=0  routeInventory=633 extracted=436 hubGenerated=436
                                                                              MISSING ALL=202 / NON_HEAD=1 / SCOPE DIFF=0 / EXTRACTOR SCOPE DIFF=0
node --experimental-strip-types %TEMP%\w895-head-audit.mjs         → EXIT=0  ALL_HEAD=201 PUBLIC_HEAD=125 WRONGLY_DENIED=19（修复前）

# 守卫先红后绿 + 变异（临时副本 %TEMP%\w895-mut，仅改一行 effective）
node node_modules/vitest/vitest.mjs run apps/web/test/hub-route-policy.test.ts
  修复前 → EXIT=1  Tests 2 failed | 9 passed (11)
  修复后 → EXIT=0  Tests 11 passed (11)
  variant → EXIT=1  Tests 1 failed | 10 passed (11)
  仓库文件 SHA256 前后：295d4261c82896c6e552bdb22bac148e9070cbda4bd274c068fca48c0927bf45

# 相关检查与提交/推送
node scripts/typecheck.mjs                                          → EXIT=0  通过：6 个包（144.4s，TS 7.1.2 native）
node scripts/check-frontend-typecheck.mjs --list                    → EXIT=0  前端 tsc 通过：错误 0 个
node scripts/check-web-overlay.mjs                                  → EXIT=0  9851 个覆盖层文件一致
node node_modules/vitest/vitest.mjs run apps/web/test/hub-route-policy.test.ts packages/core/test/route-policy.test.ts apps/api/test/route-policy.test.ts
                                                                    → EXIT=0  Test Files 3 passed (3) / Tests 41 passed (41)
git -c http.version=TLSv1.2 push -u github fix/dsh-gateway-policy-1225
                                                                    → EXIT=0  远端 head = 6609b11223e5e9f23c76d225c6dafc5220420870
```

## 7. 相关文档

- ADR-0013 · 开放模式 Scope 授予不变式（`docs/adr/0013-open-mode-scope-grant.md`）
- ADR-0004 · hub 网关：路径白名单与 SSRF guard 不等价（`docs/adr/0004-hub-gateway-path-whitelist-vs-ssrf-guard.md`）
- W895 实施分支：`fix/dsh-gateway-policy-1225 @ 6609b11223e5e9f23c76d225c6dafc5220420870`（已推未合并、未部署）
