# RegenGeneratedDocs 连环失败处置 runbook（#W922，2026-12-25）

- 基准：`github/main = 898b606c44315106f16eafa3007243bb60aba5d5`；branch `chore/dsh-regen-runbook-1225`；worktree `C:\Users\88\Desktop\web\wt-dsh-regen-runbook-1225`
- 依据：W883 `deliverables/architecture/RegenGeneratedDocs连环失败根因-1225.md` + W892 `deliverables/ops/RegenGeneratedDocs运行面取证-1225.md` + 本单脚本实跑
- 性质：**runbook 与只读诊断脚本**；未调用 `--write-migration-manifest`、未运行生成器写操作、未改 `.github/workflows/*.yml`、未改生产。

## 1. 故障现象与根因

### 1.1 现象（W892 运行面实证）
`.github/workflows/regen-generated-docs.yml` 在 main push 后连续失败（`total_count=491`，最近 100 条 `failure=58 / success=28 / cancelled=14`；最后成功 run `51586800613` @ 12-24 12:39:11 UTC，之后 `51589786304` 起连环红）。每个失败 run 仅 1 个 job `重出文档生成物三件套`，失败步骤恒为 **step 4「两轮真重生成三件套（docs-index → metrics → file-index）」**，step 5「只提交三件套并回推」从未执行；日志原文：
```
[generated-consistency] ✗ 数据库迁移源码闭包 manifest 漂移：迁移实现、依赖文件、版本清单或守卫文件已变化；先审阅变更，再运行 node scripts/check-generated-consistency.mjs --write-migration-manifest 更新。
[generated-consistency] ❌ 跨生成物不一致（各自 --check 仍可能全绿）
##[error]Process completed with exit code 1.
```

### 1.2 根因（W883 + 本单脚本深化）
1. **直接根因**：`packages/store/migration-source-manifest.json` 与迁移源码闭包不一致。本单只读脚本 `scripts/diagnose-regen-drift.mjs --ref=github/main` 实跑（exit 1）精确定位 **2 处漂移**（比 W883 的 1 处更完整）：
   ```
   === DIFFS=2 ===
     [sourceFiles/ADDED] packages/store/src/migrations/hover-seo-copy-1224.json
       expected=<none>
       actual  =63455b2489ae8cd0692ea6cf0d981b6627652d6dfc56c7f5b6b6b2dbd9526ccd
     [sourceFiles/HASH_DIFF] packages/store/src/migrations/hover-seo-fields.ts
       expected=8d3207ee7539b74a51d83986495f8f938d08b53bd9ee08394832da5ec7fc158c
       actual  =15476ae442a2e54bcb3cd1d72d8df6b2b3dab1d9485f4b309bd7c438d5a09495
   === migrationVersions equal=true (41/41) ===
   === fullManifestEqual=false ===
   === check脚本登记 registered=69 live=69 未登记=0 缺失=0 ===
   VERDICT=DRIFT EXIT=1
   ```
   - `hover-seo-fields.ts` 由 `3fb3f7eb8`（#1550）修改，而 manifest 停在 `d13a27f9b`（#1548）；该迁移第 10 行 `import copyJson from "./hover-seo-copy-1224.json" with { type: "json" };`，故闭包新增第 28 个依赖文件 `hover-seo-copy-1224.json`，manifest 仅 27 项、未登记它。
   - 注：W883 报 `sourceFiles DIFFS=1` 且 expected/actual 方向与本脚本相反（`expected=15476ae4...` / `actual=8d3207ee...`）；本脚本按「expected=manifest 记录值，actual=当前源码实算值」输出，并以 `git cat-file blob` 直接读 git 对象，所以两项漂移均被捕获。
2. **结构性根因（断连环待裁定）**：`regen-generated-docs.yml:60` 无条件跑全量 `node scripts/check-generated-consistency.mjs`（含迁移 manifest），把与三件套无关的源侧漂移绑成回推前置；而 `ci.yml:1610-1624` 在 PR 阶段跑 `--source-only`、push main 跑全量，已覆盖源侧 manifest。任意源侧漂移都会锁死三件套回推 → main `ci.yml verify-gates` 三件套 `--check` 持续红 → 下一笔 PR 合并再次 push main → 连环失败。
3. **诊断盲区**：`check-generated-consistency.mjs:381` 的报错文案只提示运行 `--write-migration-manifest`，**不打印漂移文件路径与哈希**，导致同一根因连续 13+ 次失败无人定位。

## 2. 一键只读诊断（本单交付）

```powershell
# 在任一检出 github/main 的目录（Windows 亦可用 --ref）执行
node scripts/diagnose-regen-drift.mjs --ref=github/main
node scripts/diagnose-regen-drift.mjs --ref=github/main --json     # 机器可读
node scripts/diagnose-regen-drift.mjs                             # 诊断当前工作树
```

- 纯只读：不写任何文件、不调用生成器、拒绝 `--write-migration-manifest`（exit 2 并打印拒绝原因，已实跑验证）。
- 算法与 `scripts/check-generated-consistency.mjs:71-79,145-180,254-387` 对齐：从 `MIGRATION_ENTRY` 递归收集相对 import 闭包 + 5 个 `MIGRATION_GUARD_FILES`，SHA-256 与 `packages/store/migration-source-manifest.json` 逐项比对，并核对 `migrationVersions`、`check-*.mjs` 登记（69/69）。
- 退出码：`0=CLEAN`、`1=DRIFT`、`2=参数/读取错误或拒绝写参数`；`--ref` 走 `git cat-file blob`，Windows 下无需 `/proc/self/fd`。

## 3. 恢复步骤（按序，需总管/持权方审批后执行）

### P0 解锁当前 main（唯一立即动作）

1. **先只读诊断并审阅源码变更**：
   ```powershell
   node scripts/diagnose-regen-drift.mjs --ref=github/main --json
   git -C <main检出> show --stat 3fb3f7eb8 -- packages/store/src/migrations/hover-seo-fields.ts packages/store/src/migrations/hover-seo-copy-1224.json
   ```
   确认 `hover-seo-fields.ts` 哈希变更与 `hover-seo-copy-1224.json` 新增均为预期迁移改动（非恶意/误提交）。
2. **在 Linux/WSL 检出 `github/main` 执行官方写入命令刷新 manifest**（Windows 受 `/proc/self/fd` 安全写保护，`writeRepoFileSync` 会失败关闭，见 `check-generated-consistency.mjs:187-191`）：
   ```bash
   # Linux/WSL，cwd = github/main 检出
   node scripts/check-generated-consistency.mjs --write-migration-manifest
   node scripts/check-generated-consistency.mjs            # 预期 exit 0
   node scripts/diagnose-regen-drift.mjs                   # 预期 VERDICT=CLEAN EXIT=0
   ```
3. **提交刷新后的 manifest 并 push main**（需按团队红线审批；只提交 `packages/store/migration-source-manifest.json`，禁 `git add -A`、禁手改 manifest、禁改三件套）：
   ```bash
   git add packages/store/migration-source-manifest.json
   git commit -m "chore(store): 刷新迁移源码闭包 manifest（解锁 RegenGeneratedDocs 回推）"
   git push origin HEAD:main
   ```

### P1 断连环（需 ADR + 总管/架构师裁定，本单不改 workflow）

- 把 `regen-generated-docs.yml:60` 的全量 `check-generated-consistency.mjs` 降级为「只验三件套公共口径」或迁出本 job（源侧 manifest 已由 `ci.yml:1610-1624` 覆盖），使源侧漂移只拦 PR/main CI、不再锁死三件套回推。
- 将漂移具体路径与 expected/actual 哈希纳入原生报错文案（可参考本单 `diagnose-regen-drift.mjs` 输出）。
- 补失败通知/告警，避免同根因连续 13 次无人察觉。

## 4. 回滚

| 场景 | 回滚方式 | 风险 |
|---|---|---|
| P0 刷新 manifest 后 regen 仍红 | `git revert <刷新 manifest 的 commit>` 恢复旧 manifest，再重新审阅源码闭包 | main 回到连环失败态，仅用于刷新引入意外时 |
| P0 刷新成功但 regen 回推三件套异常 | 三件套由 `regen-generated-docs.yml:73-77` 以独立 commit 回推；可 `git revert <regen commit>` 恢复上一版三件套（L63-68 保证回推 commit 只含三件套） | 三件套短暂落后于 main，下一轮 regen 会重出 |
| P1 改 workflow 后异常 | `git revert <workflow 改动 commit>` 即恢复 L60 全量判据 | 回到「源侧漂移锁死回推」旧结构 |

**禁止**：`--force` push、删除 `.github/workflows/regen-generated-docs.yml`、用 `continue-on-error` 掩盖失败（L15-17 注释明确反对）。

## 5. 验证命令（只读）

```powershell
# 1) 本地一键诊断（刷新 manifest 后应 CLEAN / exit 0）
node scripts/diagnose-regen-drift.mjs --ref=github/main
# 2) 官方一致性校验（Linux/WSL）
node scripts/check-generated-consistency.mjs
# 3) 三件套 --check（Linux/WSL）
node scripts/gen-docs-index.mjs --check
node scripts/gen-docs-metrics.mjs --check
node scripts/gen-file-index.mjs --check
# 4) GitHub Actions 只读查最近 regen run
# GET /repos/xujinlong76-star/znwzdh/actions/workflows/regen-generated-docs.yml/runs?per_page=1
# 预期：conclusion=success，且 step5「只提交三件套并回推」=success
# 5) main 上三件套回推提交前进
git log -1 --grep="chore(docs): regen 文档生成物三件套"
```

## 6. 证据（本单实跑）

| 命令 | exit | 关键输出 |
|---|---|---|
| `git -C 源码镜像 -c http.version=TLSv1.2 fetch github main` | 0 | `github/main = 898b606c44315106f16eafa3007243bb60aba5d5` |
| `git worktree add -b chore/dsh-regen-runbook-1225 <wt> github/main` | 0 | `HEAD is now at 898b606c4`，`WT_NM=False` |
| `node scripts/diagnose-regen-drift.mjs --ref=github/main` | **1（DRIFT）** | DIFFS=2：`hover-seo-copy-1224.json` ADDED、`hover-seo-fields.ts` HASH_DIFF；versions 41/41；check 脚本 69/69 |
| `node scripts/diagnose-regen-drift.mjs`（工作树模式） | **1（DRIFT）** | 与 ref 模式一致 |
| `node scripts/diagnose-regen-drift.mjs --ref=github/main --write-migration-manifest` | **2（拒绝）** | `✖ 本脚本纯只读，拒绝 --write-migration-manifest` |
| `git grep -n 'hover-seo-copy-1224' github/main -- packages/store/src/migrations` | 0 | `hover-seo-fields.ts:10: import copyJson from "./hover-seo-copy-1224.json" with { type: "json" };` |
| `git show github/main:packages/store/migration-source-manifest.json` | 0 | `sourceFiles` 27 项、`guardFiles` 5 项、`migrationVersions` 41 条；`hover-seo-fields.ts` = `8d3207ee...` |

**红线确认**：只读诊断脚本与 runbook；未调用 `--write-migration-manifest`、未运行生成器写操作、未改 workflow/生产、未合并 main、未部署、未调用 compress/acp_status。
