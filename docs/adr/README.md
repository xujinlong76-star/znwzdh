# 架构决策记录（ADR）

> 本目录记录 NavHub 的架构决策与取舍。状态机：proposed / accepted / superseded。新增 ADR 用递增编号，历史 ADR 不回写。

| 编号 | 主题 | 状态 | 日期 |
|---|---|---|---|
| [0001](0001-lite-single-instance-constraint.md) | lite 模式明确单进程约束（多实例语义决策） | proposed | 2026-11-06 |
| [0002](0002-strip-types-production-runtime.md) | 生产以 Node 24 strip-types 直跑源码 | accepted | 2026-11-06 |
| [0003](0003-coverage-threshold-single-source.md) | 覆盖率阈值单一事实源与 W1→W9 ratchet | accepted | 2026-11-06 |
| [0004](0004-hub-gateway-path-whitelist-vs-ssrf-guard.md) | hub 网关：路径白名单与 SSRF guard 不等价，且不应等价 | accepted | 2026-11-27 |
| [0005](0005-web-overlay-source-of-truth-and-mirror-boundary.md) | apps/web-overlay 是唯一事实源，apps/web 是生成镜像 | accepted | 2026-11-27 |
| [0006](0006-job-runner-single-writer-convergence.md) | 定时任务单写者不变量：租约 + runToken fencing 已闭环 | accepted | 2026-11-27 |
| [0007](0007-local-web-build-completeness.md) | 本地前端构建的完整性判据与 origin 双路径 | proposed | 2026-11-28 |
| [0008](0008-favorite-reachability-contract-freeze.md) | 收藏可达性小批契约冻结：不新增端点 + 单 kind `first_visit_navigation` + `sessionId`（幂等走选项 3：`site_id IS NULL` 部分唯一索引） | accepted | 2026-11-30 |
| [0009](0009-pg-vector-rehydrate.md) | PG 向量库 rehydrate 自愈补齐方案（W146 · P0，提案） | proposed | 2026-11-30 |
| [0010](0010-request-body-contract-single-source.md) | 请求体契约无单一事实源（114 处内联 zod 散在 34 文件）：只立项不实施 | proposed | 2026-12-01 |
| [0011](0011-category-paged-route-and-index-tiering.md) | 分类页分层路由与不可索引层：`/category/{slug}` + `/category/{slug}/p/{n}`，分页 noindex 自指、sitemap 只收第 1 页 | accepted | 2026-12-02 |
| [0012](0012-auth-stack-migration-nextauth-to-better-auth.md) | 认证栈迁移：next-auth@5.0.0-beta.32 → better-auth（一次性切换，不做双栈并行） | accepted | 2026-12-02 |
| [0013](0013-open-mode-scope-grant.md) | 开放模式 Scope 授予不变式：只在 server.ts onRequest 由 OPEN_MODE_SCOPES 显式授予，handler 只读不判部署模式 | accepted | 2026-12-05 |
| [0014](0014-generated-artifacts-regen-job.md) | 文档生成物冲突根治：PR 禁带（A 已落地）+ main 合并后统一 regen job（B 规格，只立项不实施，待 William 授权写 main） | proposed | 2026-12-16 |

**对应方案条目**：0001 → P-5 / B-13（多实例语义无 ADR）；0002 → A-4；0003 → T-1；0004 → 架构/BFF 白名单等价性工单；0005 → overlay 边界工单；0006 → 定时任务双跑工单。

---

## 提交纪律（收口期强制）

1. **命名**：本目录文件一律 `NNNN-kebab-case.md`，编号递增、与本文表格一一对应；新增 ADR 同时在本表补一行（含状态与日期）。
2. **新增 docs/**/*.md 必须同批重出 `docs/docs-index.json`**：
   `gen-docs-index.mjs:400-405` 会把「磁盘上存在但未登记的 .md」判红（exit 1）。
   因此**每个新增 .md 的提交批次**都要跑：
   ```bash
   node scripts/gen-docs-index.mjs
   node scripts/gen-docs-index.mjs --check   # 必须 exit 0
   ```
   禁止手改 `docs/docs-index.json` 数字；只由生成器产出。把索引重出推到"最后一批"会让中间批次 CI 持续红。
3. **metrics.json**：结构性字段（`tables` / `ci.jobs` / `pages` / `bffRoutes`，见 `scripts/gen-docs-metrics.mjs:179-184`）
   任一变化的提交当批重出；纯规模增长（`testFiles` / `docsMd` / 行数）随最后一批重出刷新基线。
   重出命令：`node scripts/gen-docs-metrics.mjs`，随后 `node scripts/gen-docs-metrics.mjs --check` 须 exit 0。
   禁止手改 `docs/metrics.json` 数字。
4. **提交粒度**：只提交自己验证过的文件，禁止整文件 `git add` 带入他人在途改动；用 `node scripts/safe-commit.mjs --dry-run -- <paths>` 先核对路径集。
