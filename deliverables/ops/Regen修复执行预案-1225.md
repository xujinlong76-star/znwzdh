# RegenGeneratedDocs P0/P1 修复执行预案（#W979 / W981，2026-12-25）

- 分支/worktree：`docs/dsh-regen-fix-adr-1225`，基 `github/main 898b606c44315106f16eafa3007243bb60aba5d5`
- 性质：**执行预案（只列命令，不实施）**；未运行 `--write-migration-manifest` 或任何生成器写操作、未改 `.github/workflows/*.yml`、未改生产与环境变量、未打印密钥/Token/.env 内容。
- 配套 ADR：`docs/adr/ADR-RegenGeneratedDocs修复方案-1225.md`

## 1. 2 处漂移路径与哈希（W932 只读诊断实跑）

命令原文与 exit：
```
node scripts/diagnose-regen-drift.mjs --ref=github/main --json
→ exit 1；DIAG_JSON verdict=DRIFT driftEntries=2 sourceFiles=28 guardFiles=5 versions=41
  registry reg=69 live=69 unreg=0
```
明细（expected = `packages/store/migration-source-manifest.json` 记录值；actual = 当前 git 对象实算 SHA-256）：

| 类型 | 路径 | expected | actual |
|---|---|---|---|
| `HASH_DIFF` | `packages/store/src/migrations/hover-seo-fields.ts` | `8d3207ee7539b74a51d83986495f8f938d08b53bd9ee08394832da5ec7fc158c` | `15476ae442a2e54bcb3cd1d72d8df6b2b3dab1d9485f4b309bd7c438d5a09495` |
| `ADDED` | `packages/store/src/migrations/hover-seo-copy-1224.json` | `<none>` | `63455b2489ae8cd0692ea6cf0d981b6627652d6dfc56c7f5b6b6b2dbd9526ccd` |

引入证据：`3fb3f7eb8`（#1550）改 `hover-seo-fields.ts` 并新增 `import copyJson from "./hover-seo-copy-1224.json" with { type: "json" };`（L10）；manifest 最后更新为 `d13a27f9b`（#1548）。migrationVersions 41/41 一致、guardFiles 5/5 一致、check 脚本登记 69/69 一致 → **唯一漂移面是 2 个 sourceFiles**。

## 2. Linux/WSL 执行前置条件（P0 必读）

1. **操作系统**：必须是 Linux 或 WSL2。`scripts/check-generated-consistency.mjs:187-191` 的 `writeRepoFileSync` 依赖 `/proc/self/fd` 复核描述符真实路径，Windows 下不存在该路径会 fail-closed 拒绝写入（`无 /proc/self/fd，无法安全验证写入目标，拒绝写入（失败关闭）`）。
2. **检出基线**：`github/main = 898b606c44315106f16eafa3007243bb60aba5d5`，工作树干净（无他人未提交改动混进提交），`node_modules` 已就绪（934 包依赖完整）。
3. **语义审阅**：先审阅 `3fb3f7eb8` 对 `hover-seo-fields.ts` 与 `hover-seo-copy-1224.json` 的改动，确认非误提交/恶意。
4. **审批**：push main 需按团队红线人工审批；本预案不含任何 git push 执行。
5. **只读诊断先行**：在 Linux/WSL 检出跑 `node scripts/diagnose-regen-drift.mjs --ref=github/main`，确认 DIFFS=2 与 §1 哈希一致后再写入。

## 3. P0 解锁步骤（命令序列，不执行）

```bash
# 0) 前置核对（Linux/WSL，cwd = github/main 检出）
test -d /proc/self/fd && echo "LINUX_FD_OK"
git rev-parse HEAD                                       # 预期 898b606c44315106f16eafa3007243bb60aba5d5
git status --porcelain                                   # 预期空
node scripts/diagnose-regen-drift.mjs                    # 预期 VERDICT=DRIFT EXIT=1（2 项）

# 1) 官方写入（唯一允许的 manifest 刷新入口）
node scripts/check-generated-consistency.mjs --write-migration-manifest
# 预期输出：[generated-consistency] 已写入迁移源码 manifest：28 个依赖文件 / 41 条迁移

# 2) 只读复核
node scripts/check-generated-consistency.mjs             # 预期 exit 0
node scripts/diagnose-regen-drift.mjs                    # 预期 VERDICT=CLEAN EXIT=0
git diff --stat                                          # 预期仅 packages/store/migration-source-manifest.json

# 3) 提交并 push main（需人工审批；只提交 manifest 一个文件，禁 git add -A）
git add packages/store/migration-source-manifest.json
git commit -m "chore(store): 刷新迁移源码闭包 manifest（解锁 RegenGeneratedDocs 回推）"
git push origin HEAD:main
```

## 4. 回滚步骤

| 场景 | 回滚命令 | 风险/注意 |
|---|---|---|
| P0 刷新后 regen 仍红或审阅发现 `3fb3f7eb8` 有问题 | `git revert <刷新 manifest 的 commit>`（在 main 上 revert，**禁 force push / reset**） | main 回到连环失败态；同时暂停后续合并，重新审阅迁移源码 |
| P0 成功但 regen 回推的三件套异常 | `git revert <"chore(docs): regen 文档生成物三件套（方案 B2 主干后置生成）" 的 commit>` | `regen-generated-docs.yml:63-68` 保证回推 commit 只含三件套；revert 只恢复三件套，不碰 manifest |
| P1 解耦后 CI 出现源侧/三件套不一致 | `git revert <workflow L60 改动 commit>` 恢复 `node scripts/check-generated-consistency.mjs` | 回到「源侧漂移锁死回推」旧结构；须先完成 P0 再评估 |
| 通用红线 | 禁 `--force` push、禁删 workflow、禁用 `continue-on-error` 掩盖 | 见 `regen-generated-docs.yml:15-17` 注释 |

## 5. 验证命令（P0 与 P1 分阶段）

### P0 验收
```bash
# 本地只读
node scripts/diagnose-regen-drift.mjs --ref=github/main   # 预期 VERDICT=CLEAN EXIT=0
node scripts/check-generated-consistency.mjs              # 预期 exit 0（Linux/WSL）
node scripts/gen-docs-index.mjs --check                   # 预期 exit 0
node scripts/gen-docs-metrics.mjs --check                 # 预期 exit 0
node scripts/gen-file-index.mjs --check                   # 预期 exit 0
```
```powershell
# GitHub 只读查询（凭据内存读取，不打印）
GET /repos/xujinlong76-star/znwzdh/actions/workflows/regen-generated-docs.yml/runs?per_page=1
# 预期 conclusion=success，且 step5「只提交三件套并回推」=success
git log -1 --grep="chore(docs): regen 文档生成物三件套"   # 预期前进
```
随 main `ci.yml verify-gates` 三件套 `--check`（L1594/1601/1608）转绿。

### P1 验收（另单实施后）
```bash
grep -n "check-generated-consistency" .github/workflows/regen-generated-docs.yml
# 按 ADR 选定方案核对 L60 已解耦；确认 ci.yml:1610-1624 源侧判据仍在
# 在隔离验证分支构造一次源侧 manifest 漂移：
#   → regen 仍可回推三件套（不再被源侧锁死）
#   → ci.yml generated-consistency 仍判红（源侧判据未丢失）
```

## 6. 证据与边界

- 实跑取证：`node scripts/diagnose-regen-drift.mjs --ref=github/main --json` → exit 1（DRIFT，2 项）；`git -C <wt> show github/main:.github/workflows/regen-generated-docs.yml` L53-77 与 `ci.yml` L1590-1634 行号核对。
- 历史运行面：W892 `RegenGeneratedDocs运行面取证-1225.md`（`total_count=491`，最后成功 run `51586800613`，之后连续 failure/cancelled；失败 step 恒为 step 4）。
- 根因链：W883 `RegenGeneratedDocs连环失败根因-1225.md`；只读诊断工具与 runbook：W932 `RegenGeneratedDocs故障runbook-1225.md`。
- **红线确认**：未运行 `--write-migration-manifest` 或任何生成器写操作、未改 workflow / 生产 / 环境变量、未触发 CI、未打印密钥、未调用 compress/acp_status。
