# W154 · 真孤儿端点删除闭包（2026-11-30，只读研究）

> 承接 W133。本轮**只读**，不改代码、不 commit/push。所有结论均本次 grep/read 实测。
> 交付：每条端点的删除清单（文件:行号）+ 再生命令 + 删除后验证命令 + 依赖闭包判断。

## 0. 结论摘要（先更正条数）

W133 说"6 条"，实测是 **8 个「方法+路径」注册对 = 7 个唯一路径**（moderation-model-evaluations 同路径有 GET+POST 两个方法）。全部满足"前端零调用 + apps/api/test 零引用 + scripts 零引用 + REST/core 契约零绑定"。

| 桶 | 数量 | 处置 |
|---|---|---|
| A. 真孤儿（本次闭包对象） | **8 注册对 / 7 唯一路径** | 可删handler，但**导出的纯函数 helper 必须保留**（见 §2） |
| B. 保留项 | 4（`/api/me/diagnostics`、`/api/jobs/:id/retry`、`/api/admin/plugin-reviews/:id`、`/api/plugins/:slug/versions/:version`） | 不动，W133 已证实有调用 |
| C. 被替代 | 0 确证 | `/api/rank/alternatives` 有真实调用，不是被替代 |

## 1. 8 个孤儿注册点（事实表）

证据命令：`grep -n "moderation-model-evaluations|sample-from-candidates|from-candidate|moderation-gold-cases/claim|moderation-gold-assignments/metrics" apps/api/src/routes/crawl-operations.ts` → 8 命中：

| # | 方法 路径 | 注册行（apps/api/src/routes/crawl-operations.ts） | hub-route-policy 登记行 | 前端调用 | 测试/脚本引用 |
|---|---|---|---|---|---|
| 1 | POST `/api/admin/crawl/moderation-gold-cases/sample-from-candidates` | :357 | `apps/web-overlay/src/lib/hub-route-policy.generated.ts:55` | 0 | 0 |
| 2 | POST `/api/admin/crawl/moderation-gold-cases/from-candidate/:id` | :428 | :54 | 0 | 0 |
| 3 | GET `/api/admin/crawl/moderation-gold-assignments/metrics` | :509 | :47 | 0 | 0 |
| 4 | POST `/api/admin/crawl/moderation-gold-cases/claim` | :518 | :53 | 0 | 0 |
| 5 | GET `/api/admin/crawl/moderation-model-evaluations` | :651 | :58 | 0 | 0 |
| 6 | GET `/api/admin/crawl/moderation-model-evaluations/providers` | :657 | :61 | 0 | 0 |
| 7 | POST `/api/admin/crawl/moderation-model-evaluations/auto` | :665 | :60 | 0 | 0 |
| 8 | POST `/api/admin/crawl/moderation-model-evaluations` | :768 | :59 | 0 | 0 |

零引用证据（本次实测原文）：
```
grep -n <上述 pattern> apps/api/test/  --include=*.ts   → No matches found
grep -n <上述 pattern> scripts/        --include=*.ts   → No matches found
grep -n <上述 pattern> apps/web-overlay/src/lib/rest-contracts.generated.ts → No matches found
grep -n <上述 pattern> packages/core/src/rest-responses.ts                  → No matches found
```
前端调用证据：`apps/web-overlay/src/app/admin/crawl-ops/page.tsx:73-173` 共 19 个 hub 调用，含 moderation-gold-cases / annotations / adjudicate / gold-export，**不含**上述 8 个（grep pattern 在该文件 0 命中）。

## 2. 删除闭包（关键：helper 与表必须保留）

### 2.1 必须保留的导出纯函数（被测试直接引用，删了测试红）
`apps/api/test/crawl-operations.test.ts:2` 一次性 import 了 6 个从 `crawl-operations.ts` 导出的函数，其中 4 个只服务这批孤儿 handler：

| 函数 | 定义行 | 测试引用 | 结论 |
|---|---|---|---|
| `selectGoldEvaluationSample` | :23 | test:64,65,68,75,80 | **保留**（虽只被孤儿 #7 调用） |
| `moderationVerdictToPrediction` | :63 | test:83-85 | **保留**（被孤儿 #8 :723 调用） |
| `summarizeModerationEvaluationUsage` | :71 | test:114,119 | **保留**（被孤儿 #8 :733 调用） |
| `buildModerationErrorAnalysis` | :81 | test:90,105 | **保留**（被孤儿 #8 :758, :810 调用） |

⇒ 删除 8 个 handler 时**不要删这 4 个函数**，只删 `app.get/post(...)` 注册块（连同其内联 handler 体）。它们是纯函数、无 I/O，留着不构成孤儿端点，只是测试钉住的算法单元。

### 2.2 数据表不动
`crawl_moderation_model_evaluations` 表与索引在 `packages/store/src/migrate.ts:590-596`，且被**保留的** handler 复用（如 :749、:801 在其它评测写入路径）。删端点 ≠ 删表；本单不涉及 migration。

### 2.3 共享依赖（import 不加不减）
`resolveLlm` / `llmProviderReady`（`crawl-operations.ts:13`）仍被 `apps/api/src/ai-plugin-auditor.ts:30`、`brief/brief.ts:15`、`ai-find.ts:17`、`ask.ts:28` 等大量文件使用；`listCrawlModerationGoldCases`（:8 import）被保留端点 :487、:614 使用。删孤儿 handler 后这些 import **不会变成未使用**，无需清理。

## 3. 实施步骤（交实现方，本轮不执行）

**步骤 1 · 删路由注册块**
`apps/api/src/routes/crawl-operations.ts`：删除 8 处 `app.get/post(...)` 整块（§1 表格行号），注意只删注册与内联 handler，保留 §2.1 的 4 个导出函数与 §2.2 的表访问（保留 handler 仍用）。

**步骤 2 · 重新生成 hub-route-policy（不要手改 generated）**
```
node scripts/gen-hub-route-policy.mjs
```
该脚本（`scripts/gen-hub-route-policy.mjs:18-19`）从 `apps/api/src/routes/**` 真实注册提取，输出到 `apps/web-overlay/src/lib/hub-route-policy.generated.ts`；8 条登记（:47/:53/:54/:55/:58/:59/:60/:61）会自动消失。`apps/web` 镜像需同步（`apps/web/src/lib/hub-route-policy.generated.ts` 同 8 行，为 gitignore 生成面）。

**步骤 3 · 验证命令（实现后逐条跑）**
```
node scripts/gen-hub-route-policy.mjs --check     # 生成物与源码同源，exit 0
node scripts/check-generated-all.mjs              # 4/4 全绿（含 REST 契约 / overlay→web 镜像）
npx vitest run apps/api/test/crawl-operations.test.ts   # 4 个保留 helper 的测试仍全绿
npx vitest run apps/api/test/route-policy.test.ts       # 若它硬钉了这 8 条路径，需同步删除清单项（本次 grep 未命中，预计无需改）
node scripts/typecheck.mjs                              # exit 0（确认无未使用 import 报错）
```

**注意**：`route-policy.test.ts` 本次 grep pattern 0 命中，但它是"路由清单硬钉"型测试，实现方删完路由后必须重跑确认；若它按数量断言（如 389 条路由，`gen-hub-route-policy.mjs` 输出曾显示 389），删 8 条后该数字会变 381，需按门禁规则更新基线而非放宽断言。

## 4. 风险与禁止

- **不动保留项**：`/api/me/diagnostics`（`me.ts:349`，API 测试强依赖）、`/api/jobs/:id/retry`（`jobs.ts:267`，`admin/jobs/page.tsx:434` 真实调用）、`/api/admin/plugin-reviews/:id`（`p1-market-browse.ts:488`，`navhub-api.ts:3060` 调用）、`/api/plugins/:slug/versions/:version`（`p3-versions-and-reviews.ts:86`，`navhub-api.ts:2806` 调用）。本单只动 §1 的 8 条。
- **不删 4 个纯函数**（§2.1）——它们是测试契约，不是端点。
- **不动表结构**（§2.2）——packages/store 归存储算法师。
- **不手改 generated**——必须走生成器（步骤 2）。
- 删除是"低风险但非无风险"：这 8 条 scope 均为 admin，且前端 crawl-ops 页已有 19 个在用端点，删它们不影响现有管理功能；但若将来要做模型自动评测 UI，需要重新加回对应端点（成本：1 路由 + 1 生成器重跑，历史 diff 可 revert）。
