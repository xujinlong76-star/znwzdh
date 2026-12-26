# RegenGeneratedDocs P0 执行前只读核对清单（#W1062 / W1060，2026-12-25）

- 分支/worktree：`docs/dsh-regen-p0-precheck-1225`，`C:\Users\88\Desktop\web\wt-dsh-regen-p0-precheck-1225`，基 `898b606c44315106f16eafa3007243bb60aba5d5`
- 性质：**执行前只读核对清单，明确不实施修复**；未运行 `--write-migration-manifest` 或任何生成器写操作，未改 `.github/workflows/*.yml`、生产与环境变量。
- 依据：W979 ADR 草案 `docs/adr/ADR-RegenGeneratedDocs修复方案-1225.md`（PR #1624）、W932 `deliverables/ops/RegenGeneratedDocs故障runbook-1225.md` 与 `scripts/diagnose-regen-drift.mjs`、W883/W892。

## 0. 取证时点说明

本单建树时 `github/main` 已由 `898b606c4` 前进至 `3836373474ab604082278eaf15d5efac9b380a41`（Merge PR #1414）。按工单字面「基 `898b606c4`」建立本分支；对 `github/main` 实跑 W932 只读诊断脚本，**2 处漂移路径与哈希与 `898b606c4` 完全一致**（见 §2），故 P0 核对结论对两个 SHA 均成立。

## 1. 前置条件与权限（P0 执行前逐项确认）

| # | 前置项 | 要求与原因 | 只读核对命令 |
|---|---|---|---|
| 1.1 | **Linux / WSL2 环境** | `scripts/check-generated-consistency.mjs:187-191` `writeRepoFileSync` 依赖 `/proc/self/fd` 复核打开的文件描述符真实路径在仓库内；Windows 无 `/proc/self/fd` 时 **fail-closed 拒绝写入**（`无 /proc/self/fd，无法安全验证写入目标，拒绝写入（失败关闭）`），禁止改用 PowerShell 手改 manifest | `test -d /proc/self/fd && echo LINUX_FD_OK`（预期 `LINUX_FD_OK`） |
| 1.2 | **干净检出与基线一致** | 检出 `github/main`（398b606c4 或已前进的 383637347，以当次审批目标为准），工作树无他人未提交改动混入提交 | `git rev-parse HEAD`；`git status --porcelain`（预期空） |
| 1.3 | 依赖就绪 | 934 包依赖完整，`node scripts/...` 可解析 | `corepack pnpm install --frozen-lockfile --prefer-offline`（仅前置安装，不属生成器写操作）；`node -e "..."` 或 `node --check scripts/check-generated-consistency.mjs` |
| 1.4 | 语义审阅 | 审阅 `3fb3f7eb8`（#1550）对 `hover-seo-fields.ts` 与 `hover-seo-copy-1224.json` 的改动，确认非误提交/恶意 | `git show --stat 3fb3f7eb8 -- packages/store/src/migrations/`；`git show 3fb3f7eb8 -- packages/store/src/migrations/hover-seo-fields.ts` |
| 1.5 | 人工审批 | push main 需按团队红线人工审批；本清单**不执行**任何写入/push | 总管/架构双签 ADR PR #1624 + P0 执行审批 |
| 1.6 | 禁止事项 | 禁手改 manifest、禁手改三件套、禁 `git add -A`、禁 `--no-verify`、禁 force push、禁改 workflow | 对照本清单 §4 与 ADR 备选否决表 |

## 2. 2 处漂移路径与哈希复核（本单实跑）

命令原文与 exit：
```
node scripts/diagnose-regen-drift.mjs --ref=github/main
→ DIAG_EXIT=1（VERDICT=DRIFT）
  闭包 sourceFiles=28 guardFiles=5 迁移版本=41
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
```
（脚本位于 `C:\Users\88\Desktop\web\wt-dsh-regen-runbook-1225\scripts\diagnose-regen-drift.mjs`，纯只读，拒绝 `--write-migration-manifest` exit 2）

| 漂移类型 | 路径 | expected（manifest 记录） | actual（源码实算） | 工单验收值一致 |
|---|---|---|---|---|
| `HASH_DIFF` | `packages/store/src/migrations/hover-seo-fields.ts` | `8d3207ee7539b74a51d83986495f8f938d08b53bd9ee08394832da5ec7fc158c` | `15476ae442a2e54bcb3cd1d72d8df6b2b3dab1d9485f4b309bd7c438d5a09495` | ✅ `8d3207ee→15476ae4` |
| `ADDED` | `packages/store/src/migrations/hover-seo-copy-1224.json` | `<none>` | `63455b2489ae8cd0692ea6cf0d981b6627652d6dfc56c7f5b6b6b2dbd9526ccd` | ✅ `63455b24` |

引入链：`hover-seo-fields.ts:10` `import copyJson from "./hover-seo-copy-1224.json" with { type: "json" };`（`3fb3f7eb8`），manifest 停在 `d13a27f9b`。guardFiles 5/5、migrationVersions 41/41、check 脚本登记 69/69 均一致 → 唯一漂移面是上述 2 个 sourceFiles。

## 3. 执行前 / 执行后校验命令与回滚步骤（只列不执行）

### 3.1 执行前只读校验（获批后、写入前）
```bash
# Linux/WSL，cwd = github/main 检出
test -d /proc/self/fd && echo LINUX_FD_OK
git rev-parse HEAD
git status --porcelain
node scripts/diagnose-regen-drift.mjs                    # 预期 VERDICT=DRIFT EXIT=1（DIFFS=2，哈希同 §2）
node scripts/check-generated-consistency.mjs             # 预期 exit 1（迁移 manifest 漂移）
```

### 3.2 官方 P0 写入（**本清单不执行**，需另单审批）
```bash
node scripts/check-generated-consistency.mjs --write-migration-manifest
# 预期：[generated-consistency] 已写入迁移源码 manifest：28 个依赖文件 / 41 条迁移
git diff --stat                                          # 预期仅 packages/store/migration-source-manifest.json
git add packages/store/migration-source-manifest.json
git commit -m "chore(store): 刷新迁移源码闭包 manifest（解锁 RegenGeneratedDocs 回推）"
git push origin HEAD:main                                # 需人工审批
```

### 3.3 执行后校验
```bash
node scripts/check-generated-consistency.mjs             # 预期 exit 0
node scripts/diagnose-regen-drift.mjs                    # 预期 VERDICT=CLEAN EXIT=0
node scripts/gen-docs-index.mjs --check                  # 预期 exit 0
node scripts/gen-docs-metrics.mjs --check                # 预期 exit 0
node scripts/gen-file-index.mjs --check                  # 预期 exit 0
```
```powershell
# GitHub 只读查询（凭据内存读取，不打印）
GET /repos/xujinlong76-star/znwzdh/actions/workflows/regen-generated-docs.yml/runs?per_page=1
# 预期 conclusion=success，step5「只提交三件套并回推」=success
git log -1 --grep="chore(docs): regen 文档生成物三件套"   # 预期前进
```

### 3.4 回滚步骤
| 场景 | 回滚命令 | 风险/注意 |
|---|---|---|
| P0 刷新后 regen 仍红或审阅发现 `3fb3f7eb8` 有问题 | `git revert <刷新 manifest 的 commit>`（在 main 上 revert） | main 回到连环失败态；暂停后续合并并重新审阅迁移源码；**禁 force push / reset** |
| P0 成功但 regen 回推三件套异常 | `git revert <"chore(docs): regen 文档生成物三件套（方案 B2 主干后置生成）" 的 commit>` | `regen-generated-docs.yml:63-68` 保证回推 commit 只含三件套；revert 不碰 manifest |
| 通用红线 | 禁 `--force` push、禁删 workflow、禁用 `continue-on-error` 掩盖 | 见 `regen-generated-docs.yml:15-17` |

## 4. 证据与边界

| 命令 | exit | 关键输出 |
|---|---|---|
| `git -C <old> -c http.version=TLSv1.2 fetch github main` | 0 | `898b606c4..383637347 main -> github/main` |
| `git -C <old> worktree add -b docs/dsh-regen-p0-precheck-1225 <wt> 898b606c4` | 0 | `HEAD is now at 898b606c4`；`WT_BRANCH=docs/dsh-regen-p0-precheck-1225` |
| `node scripts/diagnose-regen-drift.mjs --ref=github/main` | **1（DRIFT）** | `DIFFS=2`；`hover-seo-fields.ts` `8d3207ee→15476ae4`；`hover-seo-copy-1224.json` `63455b24`；versions 41/41；登记 69/69 |
| `git -C <old> rev-parse github/main` | 0 | `3836373474ab604082278eaf15d5efac9b380a41` |

**红线确认**：未运行 `--write-migration-manifest` 或任何生成器写操作、未改 `.github/workflows/*.yml`、未改生产与环境变量、未触发 CI 写操作、未打印密钥/Token/.env 内容、未调用 compress/acp_status；仅新增本核对清单。
