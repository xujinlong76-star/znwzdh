# W160 · W128 八段提交「逐段验证命令清单」（2026-11-30）

> 产出：运维工程师。只读研究 + 产出仅本文件（deliverables/）。未改代码、未 commit/push。
> 目标：把每段提交前要跑的验证命令做成可照做的清单，确保每段独立可验证、不会红。

## 0. 局限（如实声明，不替他人做提交决策）

1. **W128 的「8 段提交方案」原文在本会话可见范围不可得**：`grep -rni "W128|8 段提交|八段" docs deliverables` 只命中 W150/W156 两份同主题报告；`read_own_chat query="W128 8 段 提交 切分 依赖"` 只命中工作单本身。前序 W150/W156 已同样声明。
2. 因此下表段号**沿用 W150/W156 按工作树实际类别推导的 8 类批次**（并经本轮 75 项在途文件复核，类别仍适用），**不是 W128 原文逐段复述**。分段边界以 W128 原文为准；每段的「文件清单 / 验证命令 / 依赖闭包」独立成立。
3. 本清单只给验证命令与期望结果，**不决定谁提交、何时提交、按什么顺序提交**；文件清单是「该段候选」，最终切分由总管裁定。

## 1. 本轮实测证据（命令原文 + exit code + 输出）

现场：`git rev-parse --short HEAD` → `d8bf8eaf`；`git status --porcelain` → **75 项**（M 与 ?? 合计，比 W150 时的 65 项又增 10 项，并行会话持续落盘）。

放行门禁七项实测：

| 命令 | exit | 关键输出 |
|---|---|---|
| `node scripts/typecheck.mjs` | 0 | `[typecheck] 通过：5 个包（88.9s，TypeScript 7.0.2 native）` |
| `node scripts/check-web-overlay.mjs` | 0 | `[check] OK：2310 个覆盖层文件与 apps/web 一致（反向候选 334 个，仅告警）` |
| `node scripts/check-generated-all.mjs` | 0 | `全部生成链一致（4/4）` |
| `node scripts/generate-rest-contract-types.mjs --check` + `node scripts/check-rest-contract-coverage.mjs` | 0 / 0 | `[rest-contracts] OK ...`；`[rest-contracts] OK 契约覆盖率达标` |
| `node scripts/gen-docs-metrics.mjs --check` | 0 | `[docs-metrics] ✅ 数字在容差内：51190 行 api / 389 路由 / 2016 测试文件`（提示规模增长：docsMd 129→138 等） |
| `node scripts/gen-docs-index.mjs --check` | 0 | `docs/ 下 138 份 .md 全部已登记`；**stderr 软告警**：`check-*.mjs 登记 51，实物 53`（缺 check-pseudo-guards.mjs / check-pg-suite.mjs 的登记） |
| `node scripts/check-gates-registry.mjs` | 0 | `pre-commit 16 枚、pre-push 外层 2 + 内层 10、CI 13 作业` |
| `node scripts/check-ci-gate.mjs` | 0 | `解析 12 作业，ci-passed 聚合 11，撤防账 9 作业 / 35 道门禁` |

**全量测试当前数字（本轮实测）**：

```
$ node node_modules/vitest/vitest.mjs run --reporter=dot
 Test Files  1251 passed | 2 skipped (1253)
      Tests  15718 passed | 35 skipped | 4 todo (15757)
   Start at  13:47:29
   Duration  2172.52s (tests 56%, import 43%, worker 1%)
[exit code: 1]
```

**失败明细（复核任务 pwsh-14f3d33ce3054a0c 实测，已回报）**：

```
 FAIL  apps/web/test/a11y-token-contrast.test.ts > 危险文字配方（text-destructive-text + bg-destructive/15） > 冷区源码错误条底色不再用 bg-destructive/10（提档 /15）
 Test Files  1 failed | 1250 passed | 2 skipped (1253)
      Tests  1 failed | 15719 passed | 35 skipped | 4 todo (15759)
   Duration  1753.67s
[exit code: 1]
```

**归因**：唯一失败用例是 a11y 冷区配方断言（`bg-destructive/10` 提档 `/15`），对应**段5「字号治理 / 设计 token」**（`apps/web-overlay/src/styles/globals.css` + `docs/design/feedback-report-spec-2026-11-29.md` 在途）。这不是 flake，是段5 的源码改动与门禁断言不同步——**段5 提交前必须先解决这 1 条失败**（由对应角色按契约判定是改配色还是改断言，本清单不替其决策）。

派单背景的 `1233 passed / 15551 passed` 是上游回执、非本轮实测，不作为证据。放行判定：全量测试当前 **不可判绿**（exit 1，1 failed），段8 完成判定须在该用例修复并复跑后下结论。

依赖闭包实测（`node scripts/check-commit-closure.mjs -- <files>`）：

| 候选组 | exit | 输出 |
|---|---|---|
| `schema-migrations.ts` + `events-replay.ts` | 0 | `✓ 闭包完整：2 个文件参与遍历，未发现缺口` |
| 仅 `schema-migrations.ts`（反证） | 1 | `✗ 闭包不完整（1 条）：schema-migrations.ts → events-replay.ts：不在 HEAD，必须加入本次提交集` |
| 5 真缺陷组（site-reports API + client + admin 页 + 契约 2 件） | 0 | `✓ 闭包完整：5 个文件参与遍历` |
| 搜索收藏小批（search-palette + site-card + telemetry 契约） | 0 | `✓ 闭包完整：3 个文件参与遍历` |
| 伪守卫门禁组（check-pseudo-guards.mjs + .test.mjs + ratchet.json） | 0 | `✓ 闭包完整：3 个文件参与遍历` |

定向测试实测：
- `node node_modules/vitest/vitest.mjs run apps/api/test/site-reports.test.ts apps/web-overlay/test/site-peek-report.test.ts` → exit 0，`1 passed / 16 passed`（注：第二个文件未被收集，见下）
- `node node_modules/vitest/vitest.mjs run packages/store/test/taxonomy-migration-safety.test.ts` → exit 0，`1 passed / 6 passed`
- `node scripts/check-pseudo-guards.mjs` → exit 0，`扫描 509 个文件：C1 候选 34（高危 18 / DOM顺序 10 / 待判 6），C2 0，C3 0 / OK 伪守卫棘轮未恶化`
- **坑**：`check-pseudo-guards.test.mjs` 是**自执行 node 脚本**（自带 13 pass 输出），用 vitest 跑会报 `No test suite found` exit 1 —— 该段的验证命令必须是 `node scripts/check-pseudo-guards.test.mjs`，不能用 vitest。

## 2. 逐段验证清单（段号 | 文件清单 | 提交前验证命令 | 期望结果）

> 阶段：①前置（段1-2）②收藏可达性小批（段3）③结构活（段4-6）④收口（段7-8）。
> 每段命令须 exit 0 才能进入下一段；「依赖闭包」列是**必须同批**的文件。

| 段 | 文件清单（候选） | 依赖闭包（必须同批） | 提交前验证命令 | 期望结果 |
|---|---|---|---|---|
| 1 · typecheck 阻塞前置 + 脚本治理 | `scripts/gen-job-kind-matrix.mjs`(??)、`scripts/verify.mjs`(+4 行 W149 接线)、`scripts/gen-docs-index.mjs`、`scripts/gates.json`、`scripts/prepush-gates.mjs` + `.test.ts`、`scripts/check-pg-suite.mjs` + `.test.ts` | gen-job-kind-matrix 与 verify 接线同批（verify 引用该脚本，缺则干净检出 MODULE_NOT_FOUND） | `node scripts/typecheck.mjs`；`node scripts/gen-job-kind-matrix.mjs --check`；`node scripts/check-gates-registry.mjs`；`node scripts/check-ci-gate.mjs` | 全 exit 0；typecheck 5 包；job-kind 19/19/0；registry 16/2+10/13；ci-gate 12 作业/35 道 |
| 2 · 5 条真缺陷（假反馈 / 伪守卫×2 / 来源标签错归类 / seed-data 断链） | `apps/api/src/routes/site-reports.ts`、`apps/api/test/site-reports.test.ts`、`apps/web-overlay/src/lib/site-report.ts`、`apps/web-overlay/src/app/admin/site-reports/page.tsx`、`packages/core/src/rest-responses.ts`、`apps/web-overlay/src/lib/rest-contracts.generated.ts`、`scripts/check-pseudo-guards.mjs` + `.test.mjs` + `scripts/fixtures/pseudo-guard-ratchet.json` | **site-reports API + client + admin 页 + 契约两件必须同批**（闭包实测 5 文件 exit 0）；**伪守卫三件必须同批**（闭包 exit 0） | `node scripts/check-commit-closure.mjs -- <本段文件>`；`node scripts/generate-rest-contract-types.mjs --check && node scripts/check-rest-contract-coverage.mjs`；`node scripts/check-pseudo-guards.mjs`；`node node_modules/vitest/vitest.mjs run apps/api/test/site-reports.test.ts` | 全 exit 0；闭包无缺口；契约 OK；伪守卫 509 文件/C1 34 未恶化；site-reports 16 passed |
| 3 · PG 迁移闭包（单独提交会红的那组） | `packages/store/src/migrations/schema-migrations.ts`、`packages/store/src/migrations/events-replay.ts`、`deliverables/pg-replay-index-verification.md` | **schema-migrations.ts 必须与 events-replay.ts 同提交**：单独提交闭包 exit 1 并点名后者不在 HEAD | `node scripts/check-commit-closure.mjs -- packages/store/src/migrations/schema-migrations.ts packages/store/src/migrations/events-replay.ts`；`node node_modules/vitest/vitest.mjs run packages/store/test/taxonomy-migration-safety.test.ts` | 全 exit 0；闭包完整 2 文件；迁移测试 6 passed |
| 4 · 收藏可达性小批（搜索卡一键收藏 + /ask 入口 + 首访埋点） | `apps/web-overlay/src/components/search-palette.tsx`、`site-card.tsx`、`site-peek-dialog.tsx`、`apps/web-overlay/test/search-palette-syntax-hint.test.ts`、`site-card.test.ts`、`site-peek-report.test.ts`、`docs/contracts/first-visit-navigation-telemetry-2026-11-30.md`、`docs/seo/ASK-ENTRY-SEO-PLAN-2026-11-30.md` | 组件 + 对应测试必须同批（新行为 + 旧断言会红）：闭包实测 search-palette + site-card + telemetry 契约 3 文件 exit 0 | `node scripts/check-commit-closure.mjs -- <本段文件>`；`node node_modules/vitest/vitest.mjs run apps/web-overlay/test/search-palette-syntax-hint.test.ts apps/web-overlay/test/site-card.test.ts apps/web-overlay/test/site-peek-report.test.ts`；若新增 `page.tsx` 则追加 `node scripts/gen-docs-metrics.mjs --check` | 全 exit 0；闭包无缺口；三个测试文件被收集且 passed；metrics 结构字段 pages 变化则当批重出 |
| 5 · 结构活 A：字号治理 / 设计 token | `apps/web-overlay/src/styles/globals.css`、`docs/DESIGN-SYSTEM.md`、`docs/design/feedback-report-spec-2026-11-29.md`、`docs/specs/SPEC-字号治理-2026-11-30.md`、`docs/specs/CHECK-字号治理-2026-11-30.md`、`deliverables/evidence/font-size-*.mjs` | 无跨段符号依赖；新增 docs/**/*.md → docs-index.json 必须当批重出 | `node node_modules/vitest/vitest.mjs run apps/web/test/a11y-token-contrast.test.ts`（**当前失败 1 条，必须先修**）；`node scripts/gen-docs-index.mjs`；`node scripts/gen-docs-index.mjs --check`；`node scripts/check-no-raw-palette.mjs` | 全 exit 0；a11y 冷区配方断言通过；索引登记全部新增 .md；raw palette 不回增 |
| 6 · 结构活 B：零引用清理 / 契约收敛 B13 | `apps/web-overlay/src/lib/rest-contracts.generated.ts`（若段2未含）、`docs/adr/ADR-PG-VECTOR-REHYDRATE.md`、`deliverables/orphan-endpoints-deletion-closure-2026-11-30.md` | 契约生成物由架构师授权后 `pnpm gen:rest-contracts` 重出，禁止手改；ADR 归架构师 | `pnpm gen:rest-contracts`（授权后）；`node scripts/check-rest-contract-coverage.mjs`；`node scripts/gen-docs-index.mjs --check` | exit 0；契约覆盖率达标；索引无未登记 .md |
| 7 · SEO 现行口径 + 缺口台账 | `docs/seo/CURRENT.md`、`docs/seo/SEO-DEEP-RESEARCH-PLAN-2026-11-30.md`、`docs/seo/ASK-ENTRY-SEO-PLAN-2026-11-30.md`、`docs/seo/tag-descriptions-draft.md`、`.github/workflows/indexnow.yml`(??) | 新增 docs/**/*.md → docs-index.json 当批重出；indexnow.yml 不进 ci-passed.needs（已核 0 命中） | `node scripts/gen-docs-index.mjs`；`node scripts/gen-docs-index.mjs --check`；`node scripts/check-gates-registry.mjs` | exit 0；索引登记；门禁清单未被新 workflow 破坏 |
| 8 · 最后一批：生成物刷新 + 收口 | `docs/metrics.json`、`docs/docs-index.json`（两者禁止手改，只跑生成器）；`deliverables/w150-*.md`、`w156-*.md`、本报告 | 结构性字段（pages/bffRoutes/tables/ci.jobs）若在前段变化，metrics 当批重出不能等末批；本清单实测结构未变、`--check` exit 0 | `node scripts/gen-docs-metrics.mjs && node scripts/gen-docs-index.mjs`；`node scripts/gen-docs-metrics.mjs --check && node scripts/gen-docs-index.mjs --check`；`node scripts/verify.mjs`；全量测试取数命令（第 1 节） | 全 exit 0；metrics/index 基线刷新；verify 三态汇总；全量测试统计行贴出 |

## 3. 跨段硬约束（摘录，供总管裁定参考）

1. **docs-index.json 不能只在末批重出**：任何新增 `docs/**/*.md` 的段（5/6/7）都应同批重出；当前 `--check` exit 0 但 stderr 软告警「登记 51 / 实物 53」是另一个缺口（check-pseudo-guards / check-pg-suite 未登记进 CHECK_SCRIPTS），属段1脚本治理范畴。
2. **metrics.json 结构性字段当批重出**：pages / bffRoutes / tables / ci.jobs 任一变化（`gen-docs-metrics.mjs:179-184`）必须当批重出；纯规模增长（docsMd/testFiles/lines）可随末批。
3. **测试文件手工列入提交集**：`check-commit-closure.mjs` 只沿 import 走、会漏测试（工具文件头 :24 自述局限）；段3/4 的新测试必须手工同批。
4. **契约与 ADR 归属**：`rest-responses.ts` / `rest-contracts.generated.ts` / `docs/adr/**` 属架构师，改前须 @ 架构师与总管仲裁（文件所有权锁）。
5. **不替他人做提交决策**：本清单只给「该段候选 + 验证命令」，不裁定实际提交顺序与归属。

## 4. 完成判定

- 每段「提交前验证命令」全部 exit 0 才进入下一段；
- 段8 后连跑 metrics/index 双 `--check` + `node scripts/verify.mjs` + 全量测试，均按第 1 节命令贴原始统计行；
- 全程禁止手改 `metrics.json` / `docs-index.json` / `rest-contracts.generated.ts`。
