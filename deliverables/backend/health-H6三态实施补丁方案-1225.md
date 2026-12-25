# API 层 `/api/health` H6 三态实施补丁方案（W1032 · 2026-12-25，只读方案）

- **性质：只读方案与 unified diff 预览，不实施补丁、不改线上响应契约**；需架构师 + 总管双签后另单实施。
- 基 `898b606c44315106f16eafa3007243bb60aba5d5`；分支 `docs/dsh-health-h6-plan-1225`；依据 W886 §五 H6–H9、W934 三态草案、W1022 残余差异清单、W898 已落地 Web 修复 `427cf8fc1`。
- 当前事实：`apps/api/src/routes/health.ts:36-43` DB 失败仅置 `dbOk=false`；`:72` 恒 `ok:true`、无 `status`/`degradedReasons`；W934 守卫 `apps/api/test/health-contract-1225.test.ts:89` 保持 RED。

## 一、最小补丁 unified diff 预览（仅追加字段，不改既有字段值）

```diff
--- a/apps/api/src/routes/health.ts
+++ b/apps/api/src/routes/health.ts
@@ -69,13 +69,20 @@ export const healthRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
     } catch {
       navSnapshot = undefined;
     }
+    // H6 三态：ok=true 仍表示「进程存活」，db.ok:false 不再被匿名视为健康；
+    // status / degradedReasons 为附加字段，既有字段形状与值不变。
+    const degradedReasons: string[] = [];
+    if (!dbOk) degradedReasons.push("db_unavailable");
+    const status = degradedReasons.length > 0 ? "degraded" : "ok";
     return {
       ok: true,
+      status,
+      degradedReasons,
       build: buildInfo(),
       mode: ctx.config.mode,
       capabilities: { ...ctx.capabilities, semantic: Boolean(ctx.embedding && ctx.vectors && ctx.embedding.ready()) },
```

**为什么不加 `unavailable` / `ok:false`**：HTTP 503 存活语义由 `/api/ready`（`:92-128`，2s `SELECT 1`）承担；`/api/health` 保持 200 + `ok:true`（容器不因 DB 故障反复重启），仅用 `status:"degraded"` + `degradedReasons:["db_unavailable"]` 让匿名面与监控能分辨。W934 守卫三条件（`ok===false || status==='degraded' || status==='unavailable'`）命中第二项转绿，无需改断言。

## 二、与 W898 Web `viewFromProbe` 兼容矩阵

| 场景 | API 新产出 | W898 Web 消费（`route.ts:115-140`） | Web 结果 | 兼容 |
|---|---|---|---|---|
| DB 正常 | `ok:true, status:"ok", degradedReasons:[], db.ok:true` | `db=true`, `dbDown=false` | `hub.ok:true`, `status:"ok"`, 200 | ✅ |
| DB 故障 | `ok:true, status:"degraded", degradedReasons:["db_unavailable"], db.ok:false` | `db=false`, `dbDown=true`, `hub.ok=false`, `reason:'中枢数据库不可用…'` | 匿名 `status:"degraded"` 200；`strict=1` 503 | ✅ 双端一致 |
| 探针失败/超时 | 无响应（3s） | `probe.status='failed'`, `hub.ok=false` | 匿名 `status:"degraded"`；`strict=1` 503 | ✅ 不变 |
| `db` 字段缺失 | —（API 必给布尔） | `db=null`, `dbDown=false` | `status:"ok"`（未知不判 degraded） | ✅ 不变 |
| 匿名响应形状 | `{ok:true,status,degradedReasons,build}` | Web 匿名 `{ok:true,status,build}` | Web 不透传 `degradedReasons`（明细面亦不透传） | ✅ 无契约破坏 |

W898 不读取 API `status`/`degradedReasons`（只消费 `db.ok`），因此该补丁对 Web 完全向后兼容；若后续要让匿名面带原因码，需另单会签 Web 匿名面收敛策略。

## 三、验收判据、激活条件与可执行验证命令

- **W934 RED 守卫激活**：实施上述补丁后，`node <pnpm store>/vitest/vitest.mjs run apps/api/test/health-contract-1225.test.ts` 预期由 `1 failed | 2 passed (3)` 转 `3 passed (3)`，EXIT=0；不得改断言。
- **匿名响应兼容**：GET `/api/health` 仍 HTTP 200、`ok:true`、`build` 同形；新增两字段为超集；现有 `health-empty-db.test.ts` 与 `route-policy.test.ts` 不应回归。
- **H1 `buildInfo` fail-open 处置建议（不随本补丁实施）**：`health.ts:19-25` 与 Web `:53-59` 对非法/缺失 SHA 给 `null` 仍 `ok:true`，与 W839 H1「拒绝」冲突。建议部署门禁层（而非健康探针本身）读取 `build.sha` 并验 H1–H5，探针继续只报事实；若要在探针内 fail-closed，须架构师 + 总管双签变更公共响应契约。
- **可执行验证命令**（补丁实施后由实施单执行）：
  ```
  git diff -- apps/api/src/routes/health.ts
  node scripts/typecheck.mjs
  node <pnpm store>/vitest/vitest.mjs run apps/api/test/health-contract-1225.test.ts apps/api/test/health-empty-db.test.ts apps/api/test/route-policy.test.ts
  ```
  预期：`typecheck` 6/6 EXIT=0（须校正共享 node_modules 链接，见 W951）；定向 vitest 全部 passed EXIT=0。

## 四、缓存/超时与回滚步骤

- **缓存/超时不变**：API HTTP `maxAge:15`（`:33`）、`stats-cache.ts` TTL 5s / 负缓存 1s、`/api/ready` 2s、Web 3s/15s；补丁不引入新 I/O 或等待，探针延迟不变。
- **回滚**：单文件精确逆向 hunk（删 `status`、`degradedReasons` 与 `degradedReasons` 构造 4 行），恢复 `health.ts:71-81` 原状；跑上述验证命令确认 `health-contract-1225.test.ts` 回到预期 RED 1/3、其余全绿；无需回滚 W898 Web 层。

## 五、证据与边界

只读命令：`git rev-parse HEAD`→0（`898b606c4`）；`git branch -a --list "*health-h6-plan*"`→0（空）；`Get-Content wt-dsh-health-api-1225/apps/api/test/health-contract-1225.test.ts`→0（`:89` 断言原文）。未改 `apps/api/src/routes/health.ts`、`apps/web-overlay/src/app/api/health/route.ts`、W898/W934 已推分支与生产；未实施补丁；未调用 compress/acp_status。
