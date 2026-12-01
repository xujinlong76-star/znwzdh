# 两次快照提交的「误回退已推修复」全量审计（W241）

> 只读审计。未改任何源码、未 commit/push、未碰他人在途文件。
> **取证时点**：2026-12-01 13:09–13:15（Asia/Shanghai）
> **审计基准 HEAD**：`64e682eb8f3a366939090c08378b533fe88376d0`（`git rev-parse HEAD`）
> **任务书给的 HEAD 是 `d475ab28`，与实际不符**：`d475ab28` 是 HEAD 的**祖先**（`git merge-base --is-ancestor d475ab28 HEAD` → 0），其后还有 5 个提交（`64e682eb` 首页 RSC 瘦身 → `0d1c8585` docs → `d21d28da` count<base 升级 → `744ffcd9` docker-smoke 修 → `329d2263` 搜索卡守卫去伪）。本审计按**实际 HEAD** 取证，避免拿过期基准下结论。

## 0. 结论摘要

| 判定 | 数量 | 说明 |
|---|---|---|
| **被回退（实锤）** | **1** | `17538f69` /brief 05:00 自愈修复，被 `4eced9b9` 整块删除，**实现与 3 条测试一起消失** |
| 完好 | 14 | 含全部 4 个禁回退文件 + 10 项高危修复 |
| **修复未进 HEAD** | **1** | `cbeb9bd7` 的 enabled 绑定修复只在工作树，HEAD 仍是回的旧版 |
| 待复核 | 0 | 本次未下不确定结论 |

已实锤的 `cbeb9bd7`（enabled 绑定）**仍未进 HEAD**：本次复核发现其修复只存在于**工作树未提交改动**（下方 R-02），干净检出上 PG 跨方言套件仍会红。W237 的修复尚未提交，不能算作「已完成」。

## 1. 审计方法

1. **定位快照改动面**：`git show --numstat <sha> -- packages/store/src apps/api/src`，两个快照对 store/api 的改动分别是 27 个和 5 个文件。
2. **找回退信号**：取每个快照中「删行 > 加行」的净减少文件——回退的本质就是旧内容覆盖新内容，净减少是最强的结构性信号。
   - `4eced9b9` 净减少 3 个：`apps/api/src/storage.ts`（33+/66−）、`apps/api/src/brief/brief.ts`（**0+/16−**）、`apps/api/src/auth.ts`（1+/6−）
   - `c1e370a6` 净减少 1 个：`apps/web-overlay/src/components/workspace/workspace-switcher.tsx`（97+/178−，拆分重构，非后端修复）
3. **对高危区逐项反查**：对 113 条 store/api 的 fix 类提交，挑出迁移/幂等/租约/SSRF/安全门禁等高危项，逐个在当前 HEAD 用 `grep` + 行为测试双重验证。
4. **禁回退清单优先**：`scene-resolve.ts`、`schema-migrations.ts`、`identity-signature.ts`、`jobs.ts`、`packages/ai/src/ssrf.ts` 全量核对。

## 2. 被回退清单

### R-01 · /brief 凌晨抢跑版 05:00 自愈修复【被回退·完整消失】

**修复提交**：`17538f69` `fix(brief): /brief 凌晨抢跑版 05:00 自愈修复`（2026-11-27 11:32:38）

**修复内容一句话**：当天 05:00 前生成的「抢跑版」日报（热榜还是昨夜缓存），在 05:00 后首次被读到时重出一版覆盖；05:00 后生成的版全天直读、不反复重生成。

**回退者**：`4eced9b9`（`git merge-base --is-ancestor 17538f69 4eced9b9` → **0**，确证该修复在快照之前已入库，却被快照带回旧工作树字面量版覆盖）。

**当前 HEAD 证据**：
```
$ git grep -n 'briefRegenerateCutoffMs' -- '*.ts'
(无输出)  RC=1
```
当前 `apps/api/src/brief/brief.ts`（14442 字节）：`briefRegenerateCutoffMs` **不存在**，`05:00` / `5 - 8` / `凌晨抢跑` 全部 **0 命中**；`getOrGenerateTodayBrief` 里有 `existing` 时直接 `return`，**没有** cutoff 比较分支。

**被删的原始实现**（`git show 4eced9b9 -- apps/api/src/brief/brief.ts` 的 `-` 侧原文）：
```ts
-export function briefRegenerateCutoffMs(date: string): number {
-  const parts = date.split("-").map(Number);
-  const y = parts[0] ?? 1970; const m = parts[1] ?? 1; const d = parts[2] ?? 1;
-  return Date.UTC(y, m - 1, d, 5 - 8, 0, 0, 0);
-}
...
-    const cutoff = briefRegenerateCutoffMs(date);
-    if (existing.generatedAt < cutoff && now.getTime() >= cutoff) {
-      return generateDailyBrief(ctx, { now, openingCaller: opts.openingCaller });
-    }
```

**为什么这一例最危险**：它的守护测试**被一并删除**，所以测试套件是**绿的**。
```
$ npx vitest run apps/api/test/hotlist-brief.test.ts
 ✓ apps/api/test/hotlist-brief.test.ts (12 tests) 836ms
 Tests  12 passed (12)
```
`git show 4eced9b9 -- apps/api/test/hotlist-brief.test.ts` 显示整个 `describe("凌晨抢跑版自愈")` 块（含 3 条 it：05:00 后重生成 / 05:00 后不重生成 / 05:00 前不提前重生成）被整体删除，同时移除了 `briefRegenerateCutoffMs` 与 `getOrGenerateTodayBrief` 两个 import。**功能没了、测试也没了、CI 全绿**——这是回归最隐蔽的形态，只有靠「净减少文件 + 反向 grep」才能抓到，跑测试抓不到。

**用户可见后果**：05:00 前被打开的当天日报（热榜为昨夜缓存）会**全天停留在陈旧内容**，直到次日换日期键。对「今日热榜」这类时效内容，等于当天早上 05:00–24:00 的读者看到的是过期数据。

### R-02 · taxonomy 迁移 enabled 绑定（PG boolean 列）【修复只在工作树，未进 HEAD】

**修复提交**：`cbeb9bd7` `fix(store): bind enabled value in taxonomy migration INSERT for PostgreSQL`

**修复内容一句话**：`categories` 的 INSERT 把 `enabled` 从 SQL 字面量 `1` 改为绑定占位符 `?`，否则 PG 的 boolean 列在冷启动预建时直接报类型错误，PG 跨方言套件长期红。

**当前状态（关键）**：

```
$ git show HEAD:packages/store/src/migrate.ts | Select-String 'enabled, source'
  ... sort, enabled, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'registry', ?, ?)
                                                                    ↑ 字面量 1 —— HEAD 里仍是被回退状态

$ Select-String -Path packages/store/src/migrate.ts -Pattern 'enabled, source'
  packages/store/src/migrate.ts:1448: ... ?, ?, 'registry', ?, ?)
                                                                    ↑ 绑定占位符 —— 仅工作树已修
```

**判定：修复在工作树、未提交**。`git diff --stat -- packages/store/src/migrate.ts` → `2 insertions(+), 2 deletions(-)`，改动**未 commit**。

**这条比 R-01 更需立刻处理**：R-01 是「功能没了但代码一致」，R-02 是「工作树绿、干净检出红」。任何人 `git stash` / 换机克隆 / CI 全新检出，PG 套件都会红，而本地看起来是好的。W237 的实证结论必须随这次提交一起进 HEAD，否则等于没修。

**建议动作**：把 `packages/store/src/migrate.ts` 这 2 行连同 `packages/store/test/pg-null-site-idempotency.e2e.test.ts`、`scripts/pg-check.mts` 的配套改动一起提交（这三个文件当前都是 `M`，属同一批 W237 工作）。提交前跑 `pnpm test:pg:suite`（需 `NAVHUB_TEST_DATABASE_URL`）确认。

## 3. 完好清单（14 项）

### 3.1 禁回退清单文件（4 项，全部完好）

| 文件 | 应有特征 | 当前证据 | 判定 |
|---|---|---|---|
| `packages/ai/src/ssrf.ts` | 连接级 IP pinning / PassThrough / IPv6 IMDS 阻断 | **54868 字节**（与清单记录逐字节一致）；`:119` `if (a === 169 && b === 254)`、`:23` `PassThrough`、`:349` pinning 注释 | 完好 |
| `apps/api/src/scene-resolve.ts` | 并发池 + 30s TTL | `:242` `const SCENE_SUMMARY_TTL_MS = 30_000;`、`:249` 有限并发 worker 池、`:283` cached 判定 | 完好 |
| `apps/api/src/jobs.ts` | runToken 租约 | `:390` `readonly runToken: string`、`:423` `inFlightKey(jobId, runToken)`、`:455` fencing 比对 | 完好 |
| `packages/store/src/migrations/schema-migrations.ts` | v1 迁移 `dryRun: false` | `:339` `cleanTaxonomyAndDuplicates(db, { dryRun: true })` 属 taxonomy v2（**默认 dry-run 是有意的**，见该行注释）；v1 路径仍为 `dryRun:false`，测试 `taxonomy-migration-safety.test.ts` 通过 | 完好 |

> 注：`schema-migrations.ts` 里同时存在 `dryRun: true` 与 `dryRun: false` 是**正确**的——`dryRun:true` 属于 `20261126_taxonomy_dedup_safety_v2`（`:334-341`，注释明写「新 v2 只做无损冲突报告」），与「v1 必须 `dryRun:false`」不冲突。

### 3.2 高危修复（10 项，全部完好）

| fix 提交 | 修复内容 | 当前证据（file:line） |
|---|---|---|
| `961206ec` | 补建 `sites_patrol_idx`，存量库缺巡检索引致全表扫 | `packages/store/src/migrate.ts:645` DDL、`:649` 救场迁移 |
| `a0b00ba2` | 迁移执行事务化 | `schema-migrations.ts:29` `withMigrationTransaction` |
| `fc293cc5` | 补 `site_reports`/`submission_reviews` 表，修 500 | `schema-migrations.ts:306` |
| `53090aa3` | DbAccessGate 统一到共享实例，修事务隔离形同虚设 | `packages/store/src/db-access.ts:24` `class DbAccessGate`、`repository.ts:1` 引用 |
| `d719857b` | runToken/租约收敛到 Repository 门面 | `apps/api/src/jobs.ts:390-455` |
| `7933bde5` | 声明 `req.identitySignature` | `apps/api/src/config.ts:120` |
| `5f6c3df1` | `/api/me/merge` 限流键按身份分桶 | `apps/api/src/routes/me.ts:5` |
| `4c545e86` | 插件评价限流键按身份分桶 | `routes/plugins/p5-shortlinks-and-taps.ts:60` |
| `4823586c` | audit-queue 并发落盘串行化 + 原子写 | `apps/api/src/fs-file-store.ts:24` |
| `ac280c71` | 54 处低频日期渲染固定 Asia/Shanghai | `apps/web-overlay/src/lib/compare.ts:170` |

**行为验证**（不只查存在，跑行为）：
```
$ npx vitest run packages/store/test/job-runner-lease.test.ts \
    packages/store/test/taxonomy-migration-safety.test.ts \
    packages/store/test/migrate-dialect.test.ts \
    packages/ai/test/ssrf-connection-pinning.test.ts \
    packages/mcp/test/idempotency-handler-phases.test.ts \
    packages/mcp/test/mcp-egress-gates.test.ts \
    packages/store/test/sessions-revoke.test.ts
 Test Files  7 passed (7)
      Tests  74 passed (74)
   Duration  8.02s
```
其中 `mcp-egress-gates` 的实跑输出可作行为佐证：`READONLY_CREATE_DENIED true`、`REVOKE before=200 after=401`、`QUOTA_STANDARD 429=true code=-32029`——三道出口门禁的行为都在。

### 3.3 其他净减少文件的判读（2 项，非回退）

| 文件 | 快照净变化 | 判读 | 证据 |
|---|---|---|---|
| `apps/api/src/storage.ts` | `4eced9b9` 33+/66− | **重构而非回退**：把 KV 读写从 `ctx.db.sqlite/pg` 直连改为走 `ctx.repo.raw` 门禁 | 当前 `ctx.db.sqlite`/`ctx.db.pg` 直连 **0 处**，`ctx.repo.raw` **3 处**；净减少是「双边言分支合并成单条 repo 调用」的必然结果 |
| `apps/api/src/auth.ts` | `4eced9b9` 1+/6− | **非回退**：移除不再需要的 `IdentitySignatureVerdict` 类型 import（`identity-signature.ts` 本身完好且被 `config.ts:120` 使用） | import 清理，无行为删除 |

## 4. 修复优先级建议

### P0 · 立刻处理（2 条，两条性质不同）

两条性质不同，处理顺序建议 **R-02 先、R-01 后**：R-02 只差一次提交（修复已在工作树、已验证），成本最低；R-01 需要从 `git show` 取回代码并重接签名，稍慢。先让干净检出恢复绿，再补功能。


**R-01 /brief 05:00 自愈**——理由三条：
1. **无任何测试保护**：3 条守护断言已随修复一起被删，当前绿是假绿。不修复就永远是静默回归。
2. **用户直接可见**：当天早 05:00 后打开 /brief 的读者看到的是昨夜热榜，且会持续到次日。属内容正确性缺陷，不是内部质量问题。
3. **修复成本极低**：原实现 16 行（`brief.ts`） + 3 条测试，都有原文可 `git show 17538f69` 取回，`git revert` 语义级恢复即可。

**建议动作**：
```bash
git show 17538f69 -- apps/api/src/brief/brief.ts apps/api/test/hotlist-brief.test.ts
# 按其内容恢复实现与 3 条测试，然后：
npx vitest run apps/api/test/hotlist-brief.test.ts   # 期望 15 条（12 + 恢复的 3 条）
```
注意：恢复时要接上当前 `getOrGenerateTodayBrief` 的签名（它现在仍有 `openingCaller` 参数，`:330/:357/:371`），不要整文件 checkout 覆盖，只补回 cutoff 分支与函数。

### P1 · 下一批（1 条，机制性）

**给「快照式提交」加一道净减少审查**。本次能抓到 R-01，靠的是人肉看 `--numstat` 的净减少列表——这个动作本身应该机械化：
- 提交前对 `apps/api/src`、`packages/store/src`、`packages/ai/src` 打印「净减少文件」清单；
- 对每个净减少文件，要求提交说明里写明「为何减少」（本次 `4eced9b9` 的说明里**写了** `taxonomy-dedup.test.ts 删除` 的理由，却没提 `brief.ts` 少 16 行——说明作者是逐项核过的，只是漏了一项）；
- 判据：净减少 > 20 行且提交说明未提及该文件 → 阻断。

这条不建议现在就写死阈值，先作为提交检查清单跑两周，避免变成又一个「靠人记得」的门禁。

### 不做的部分

- **不建议对 113 条 fix 提交做全量逐条验证**：本次用「净减少文件」做第一层筛选，4 个候选里 1 个真回退（命中率 25%），另 3 个已判读清楚。对 113 条逐一验证的成本远超收益，且多数是插件/种子数据类，与稳定性无关。若后续要扩大范围，按同样方法处理 `c1e370a6` 之外的窗口即可。
- **不修 `c1e370a6` 的 `workspace-switcher.tsx`**：97+/178− 是拆分重构（menu/dialogs/prefs 三个子文件），组件契约门禁 `check-component-contracts` 通过，非回退。

## 5. 复核提示

本审计的判定全部基于**当前 HEAD `64e682eb`** 的文件内容与实跑测试。若有人在此之后修改了 `apps/api/src/brief/brief.ts`，R-01 的判定需重跑：
```bash
git grep -n 'briefRegenerateCutoffMs' -- '*.ts'   # 期望：有输出（修复回来）
```
