# W964 网关 HEAD 孪生核验脚本变异证明（W973 · 2026-12-25）

> 自包含临时副本变异（`spawnSync + finally 还原`），证明 W895 `apps/web-overlay/src/lib/hub-route-policy.ts` 的 HEAD 孪生逻辑改坏一行必红。
> 工作树：`C:\Users\88\Desktop\web\wt-dsh-head-twin-guard-mutation-1225`，分支 `test/dsh-head-twin-guard-mutation-1225`，基 `github/main 898b606c44315106f16eafa3007243bb60aba5d5`；含 W964 cherry-pick `4a0693857`（原 `891c17b44 docs(qa): 网关 HEAD 孪生路由回归验收清单与只读核验脚本`）。
> 边界：未改 `hub-route-policy.ts`、`scripts/verify-head-twin-scope.mjs` 与 W895/W964 已推分支；未碰干净树；未调 compress/acp_status。

## 1. 变异方法与两层守卫

- 变异对象：W895 blob `6609b1122:apps/web-overlay/src/lib/hub-route-policy.ts`（SHA256 `295d4261c82896c6e552bdb22bac148e9070cbda4bd274c068fca48c0927bf45`）。
- 两层守卫：
  1. **W964 只读核验脚本** `node --experimental-strip-types scripts/verify-head-twin-scope.mjs --ref=<temp-commit>`（19 条 public HEAD 判定，GREEN `TOTAL=19 PASS=19 MISBLOCKED=0 EXIT=0`）；
  2. **W895 结构守卫** `apps/web-overlay/test/hub-route-policy.test.ts` 的两条用例（在 `apps/web/test/` 临时镜像副本下由 vitest 执行）：「HEAD 孪生路由继承 GET 的 scope」与「无 GET 登记的路径不凭空放行 HEAD」。
- 自包含脚本：`%TEMP%\w973-mutation.mjs`（跑完删除；变异通过临时 git blob/commit 与工作树临时副本注入，`finally` 按字节还原全部文件并删临时目录）。
- 命令原文：`node C:\Users\88\AppData\Local\Temp\w973-mutation.mjs`；完整输出 `C:\Users\88\Desktop\web\.w973-mutation-out.txt`。

## 2. 三枚 SHA256 与 RED/GREEN 原文

**基线（改前，W895 blob）**：`SHA_BEFORE=295d4261c82896c6e552bdb22bac148e9070cbda4bd274c068fca48c0927bf45`
**还原后（两例均为，W895 blob）**：`SHA_RESTORED=295d4261c82896c6e552bdb22bac148e9070cbda4bd274c068fca48c0927bf45`
**脚本自身 SHA 全程一致**：`137fa7b56e23177ac318390dca63c34fea16cbdd25f89c7800d8be1b339af440`
**最终工作树还原**：`FINAL_SHA=d66edf087204c84c59823bce0fe111a56219db4e61e3cfd50eda92416e018cef`（即基 `898b606c4` 的原始 `hub-route-policy.ts`，与注入前逐字节一致；临时注入的 W895 源码与测试文件已全部还原/删除，`git status --short` 仅余本报告）

| 变异 | 锚点命中 | 改后 SHA256 | W964 判定 | W895 结构守卫 | 还原后 GREEN |
|---|---:|---|---|---|---|
| **M1** HEAD→GET 继承逻辑 `const effective = upper === 'HEAD' ? 'GET' : upper` → `'NEVER_HEAD'` | 1 | `88d0a138558546349d7a54fd97d97fb0bf3d1471b2c58063d0e9a8ebd9bee03a` | **RED EXIT=1**：`TOTAL=19 PASS=0 MISBLOCKED=19`，`FAIL \| HEAD /api/sites/:id \| actual=deny \| HEAD 孪生路由没有对应的 GET 登记` | **RED EXIT=1**（`HEAD 孪生路由继承 GET 的 scope` 失败） | W964 19/19 EXIT=0 + vitest EXIT=0 |
| **M2** 无 GET 登记直接 deny 守卫 `if (upper === 'HEAD') {` → `if (upper === 'NEVER_HEAD') {` | 1 | `d2fd49ad285fb119c3f9544a6b043a84b0aac740baba9fb079fb09fbb4750cb2` | **GREEN EXIT=0**（19 条回归均有 GET 孪生，不覆盖此守卫——见 §3 覆盖缺口） | **RED EXIT=1**（`无 GET 登记的路径不凭空放行 HEAD` 精准失败） | W964 19/19 EXIT=0 + vitest EXIT=0 |

## 3. 覆盖缺口如实标注

- W964 的 19 条 `REGRESSION_PATHS` 全部是「存在 GET 孪生」的 public HEAD；因此 **M2（无 GET 登记不凭空放行 HEAD）不在 W964 19 条回归的捕获范围内**，仅由 W895 结构守卫 `无 GET 登记的路径不凭空放行 HEAD` 捕获。工单「两次变异各 RED」在两层守卫合并口径下成立；单看 W964 脚本为 1/2 捕获。
- 不因此改 W964 脚本的 `REGRESSION_PATHS` 或放宽断言（边界禁改脚本），登记为下一单可补「无 GET 登记 HEAD 必须 deny」探针的覆盖建议。

## 4. 证据与边界

- 命令原文与 exit code：基线 `node --experimental-strip-types scripts/verify-head-twin-scope.mjs --ref=6609b1122` → EXIT=0（`TOTAL=19 PASS=19 MISBLOCKED=0`）；`node node_modules/vitest/vitest.mjs run apps/web/test/hub-route-policy.test.ts -t <用例名>` → 基线 EXIT=0，M1/M2 对应用例各 RED EXIT=1。
- 报告文件：本文件唯一新增；`git status --short` 空（worktree 干净）；`TMP_REMOVED=true`；临时注入的 `apps/web/test/hub-route-policy.test.ts` 与源码副本已按字节还原/删除。
