# W964「无 GET 登记 HEAD 必须 deny」探针与 W1018 缺口补齐（W1027 · 2026-12-25）

> 边界合规：独立 worktree `C:\Users\88\Desktop\web\wt-dsh-head-twin-no-get-deny-1225`，分支 `test/dsh-head-twin-no-get-deny-1225`（基 `github/main 898b606c44315106f16eafa3007243bb60aba5d5`）；只新增本报告与 `%TEMP%\w1027-probe.mjs` 自包含脚本（跑完删除）；**未改** `apps/web-overlay/src/lib/hub-route-policy.ts`、`scripts/verify-head-twin-scope.mjs` 与 W895/W964/W1018 已推分支；未碰干净树；未调 compress/acp_status。

## 1. 缺口与方案

- **W1018 缺口**：W964 `scripts/verify-head-twin-scope.mjs` 的 19 条 `REGRESSION_PATHS` 全为「存在 GET 孪生」的 public HEAD；M2（无 GET 登记直接 deny 守卫改坏）只被 W895 结构守卫捕获，W964 单侧为 1/2。
- **本单补法**：在 `%TEMP%` 自包含脚本中，从 W964 脚本原文构造**临时探针副本**（仅把 `ROOT` 指向本 worktree，并在 `process.exitCode = failed.length === 0 ? 0 : 1;` 前追加 1 条只读探针），不修改仓库脚本：
  ```js
  const NO_GET_DENY_PATHS = ['/api/backup/restore']; // HUB_ROUTES 仅 POST，无 GET 孪生
  for (const p of NO_GET_DENY_PATHS) {
    const d = decideHubRequest(concrete(p), 'HEAD');
    const ok = d.access === 'deny';
    console.log(`${ok ? 'PROBE_PASS' : 'PROBE_FAIL'} | HEAD ${p} | expected=deny actual=${d.access} | ${d.reason}`);
    if (!ok) failed.push(p + ' (no-GET deny probe)');
  }
  ```
- 探针先验 W895 实现判 `deny`（GREEN），再对 W895 `hub-route-policy.ts` 做 M1/M2 两次单行变异（通过临时 git blob/commit 注入，脚本 `--ref=<temp-commit>` 读取），验证**探针副本单侧 2/2 捕获**。

## 2. 命令原文、exit code 与三枚 SHA256

命令：`node C:\Users\88\AppData\Local\Temp\w1027-probe.mjs` → **EXIT=0**（`spawnSync + finally 还原 + TMP_REMOVED=true`；完整输出 `C:\Users\88\Desktop\web\.w1027-probe-run.txt`）。

- 变异对象：W895 blob `6609b1122:apps/web-overlay/src/lib/hub-route-policy.ts`
- **改前 SHA256**：`295d4261c82896c6e552bdb22bac148e9070cbda4bd274c068fca48c0927bf45`
- **还原后 SHA256（两例均为）**：`295d4261c82896c6e552bdb22bac148e9070cbda4bd274c068fca48c0927bf45`
- **最终 SHA256**：`295d4261c82896c6e552bdb22bac148e9070cbda4bd274c068fca48c0927bf45 (before=295d4261...)`
- W964 脚本自身 SHA 全程一致：`137fa7b56e23177ac318390dca63c34fea16cbdd25f89c7800d8be1b339af440`

| 场景 | 变后 SHA256 | 探针副本判定 | exit |
|---|---|---|---:|
| **基线 GREEN** | — | `# SUMMARY REF=6609b1122 TOTAL=19 PASS=19 MISBLOCKED=0` + `PROBE_PASS \| HEAD /api/backup/restore \| expected=deny actual=deny \| HEAD 孪生路由没有对应的 GET 登记` | **0** |
| **M1** `const effective = upper === 'HEAD' ? 'GET' : upper` → `'NEVER_HEAD'`（锚点 1） | `88d0a138558546349d7a54fd97d97fb0bf3d1471b2c58063d0e9a8ebd9bee03a` | `# SUMMARY REF=cf5e85ad... TOTAL=19 PASS=0 MISBLOCKED=19`（19 条全误拦）；`PROBE_PASS` | **1** |
| **M2** `if (upper === 'HEAD') {` → `if (upper === 'NEVER_HEAD') {`（锚点 1） | `d2fd49ad285fb119c3f9544a6b043a84b0aac740baba9fb079fb09fbb4750cb2` | `# SUMMARY REF=6eb5462d... TOTAL=19 PASS=19 MISBLOCKED=0` + **`PROBE_FAIL \| HEAD /api/backup/restore \| expected=deny actual=admin \| 方法未在枢纽注册（同路径按 admin 处理）`** | **1** |
| **还原后 GREEN** | `295d4261...` | `# SUMMARY REF=6609b1122 TOTAL=19 PASS=19 MISBLOCKED=0` + `PROBE_PASS` | **0** |

**结论**：W964 探针副本单侧 **2/2 捕获**（M1 误拦 19 条 RED、M2 误放行无 GET HEAD RED），三枚 sha256 一致、工作树干净，W1018 缺口补齐。

## 3. 边界与后续建议

- 本单未改 `scripts/verify-head-twin-scope.mjs`；探针仅存在于 `%TEMP%` 临时副本，跑完已删。若需把探针永久纳入 W964 脚本，须另立授权单改 `scripts/verify-head-twin-scope.mjs`（本边界明确禁止）。
- `git status --short` 空（仅本报告为新增交付）；`TMP_REMOVED=true`；未改业务源码/生成物、未提交他枝、未合并、未部署。
