# ADR：RegenGeneratedDocs 连环失败修复方案（草案，2026-12-25）

> 状态：**Proposed（草案，待架构师 + 总管双签）**；本单只出 ADR，不实施修复、不改 workflow、不运行 `--write-migration-manifest` 或任何生成器写操作。
> 文件命名按工单指定；若并入 `docs/adr/` 编号序列，可由架构师重命名为 `NNNN-regen-generated-docs-decouple.md` 并同步 `docs/adr/README.md`。
> 依据：W883 `deliverables/architecture/RegenGeneratedDocs连环失败根因-1225.md`、W892 `deliverables/ops/RegenGeneratedDocs运行面取证-1225.md`、W932 `deliverables/ops/RegenGeneratedDocs故障runbook-1225.md`、`scripts/diagnose-regen-drift.mjs`。

## 上下文

main `898b606c4` 上 `.github/workflows/regen-generated-docs.yml` 自 run #485 起连环失败（W892：最近 100 条 `failure=58 / success=28 / cancelled=14`，最后成功 run `51586800613` @ 12-24 12:39 UTC）。每个失败 run 的 step 4「两轮真重生成三件套」（L53-60）末尾 `node scripts/check-generated-consistency.mjs`（L60，全量）因「数据库迁移源码闭包 manifest 漂移」exit 1，step 5「只提交三件套并回推」（L61-77）从未执行，导致三件套停在旧 main，main 上 `ci.yml verify-gates` 三件套 `--check`（L1594/1601/1608）持续红，形成「合并→regen 红→三件套旧→下一合并再红」的连环。

W932 只读诊断脚本 `node scripts/diagnose-regen-drift.mjs --ref=github/main --json` 实跑（exit 1，DRIFT）精确定位 **2 处漂移**（闭包 28 sourceFiles / 5 guardFiles / 41 迁移版本；check 脚本登记 69/69 一致）：

| 漂移类型 | 路径 | manifest 记录（expected） | 当前源码实算（actual） |
|---|---|---|---|
| `HASH_DIFF` | `packages/store/src/migrations/hover-seo-fields.ts` | `8d3207ee7539b74a51d83986495f8f938d08b53bd9ee08394832da5ec7fc158c` | `15476ae442a2e54bcb3cd1d72d8df6b2b3dab1d9485f4b309bd7c438d5a09495` |
| `ADDED` | `packages/store/src/migrations/hover-seo-copy-1224.json` | `<none>` | `63455b2489ae8cd0692ea6cf0d981b6627652d6dfc56c7f5b6b6b2dbd9526ccd` |

引入链：`hover-seo-fields.ts` 由 `3fb3f7eb8`（#1550）修改并新增 `import copyJson from "./hover-seo-copy-1224.json" with { type: "json" };`（L10），而 `packages/store/migration-source-manifest.json` 停在 `d13a27f9b`（#1548）。源侧一致性在 `ci.yml:1610-1624` 已覆盖（PR `--source-only`，push main 全量），却被 `regen-generated-docs.yml:60` 绑成三件套回推的前置。

## 决策

### P0（立即解锁当前 main）：官方 `--write-migration-manifest` 刷新 manifest

1. 审阅 `3fb3f7eb8` 对 `hover-seo-fields.ts` 与 `hover-seo-copy-1224.json` 的语义变更（确认非误提交/恶意）。
2. 在 **Linux/WSL** 检出 `github/main` 执行官方生成器 `node scripts/check-generated-consistency.mjs --write-migration-manifest`（**Windows 不可**：`writeRepoFileSync` 依赖 `/proc/self/fd` 失败关闭，见 `scripts/check-generated-consistency.mjs:187-191`）。
3. 仅提交刷新后的 `packages/store/migration-source-manifest.json` 并 push main（需人工审批），触发 `regen-generated-docs.yml` 回推三件套。
4. 禁止手改 manifest、禁止手改三件套、禁止 `--no-verify` / force push。

### P1（断连环，需双签后另单实施）：把源侧 manifest 从 regen 前置解耦

**决策**：修改 `.github/workflows/regen-generated-docs.yml:60`，把全量 `node scripts/check-generated-consistency.mjs` 降级为「只验三件套公共口径」，或迁出本 job。

理由与边界：
- `ci.yml:1610-1624` 的 `generated-consistency` 已在 PR 阶段跑 `--source-only`（含迁移 manifest + check 脚本登记）并在 push main 跑全量，源侧漂移已由 CI 拦截，无需 regen 重复把守。
- regen job 的职责应收敛为「两轮生成三件套 → 校验三件套公共口径 → 只提交三件套并回推」（`paths-ignore` + L63-68 越界保护 + L69-72 幂等短路 + deploy key 回推已完备）。
- 解耦后任意源侧漂移只拦 PR/main CI，不再锁死三件套回推，阻断「连环失败」的结构性回路。

**具体改动形态（草案，不实施）**：
- 选项 P1-a（推荐）：L60 改跑 `node scripts/check-generated-consistency.mjs --docs-only`（若新增该模式，需与架构师约定脚本参数语义，且不得绕过 `ci.yml` 的源侧判据）。
- 选项 P1-b（零脚本改动）：直接从 `regen-generated-docs.yml` 删除 L60 的 consistency 调用，三件套公共口径由两轮生成器自身 + `ci.yml` push main 的 `--check` 兜底；代价是 regen 回推前少一道三件套交叉校验。
- 选项 P1-c（最小且保守）：L60 保留但改为 `node scripts/check-generated-consistency.mjs --source-only || exit 0`？**否决**——`|| exit 0` 等价于静默掩盖，违背「不用 continue-on-error 掩盖」的项目纪律（`regen-generated-docs.yml:15-17`）。

同步建议（纳入 P1 另单）：把诊断脚本 `scripts/diagnose-regen-drift.mjs` 的「路径 + expected/actual 哈希」输出能力并入 `check-generated-consistency.mjs` 的漂移报错文案（W883 R5），并补失败通知/告警，避免同根因连续 13 次无人定位。

## 备选方案（已否决）

| 备选 | 否决理由 |
|---|---|
| 手改 `packages/store/migration-source-manifest.json` | 违反生成物铁律，哈希口径与生成器不一致，`--check` 必红 |
| `continue-on-error: true` 加在 regen L60 | 掩盖源侧漂移，三件套与源侧不一致被静默放行，违背 L15-17 注释 |
| 整文件回退 `hover-seo-fields.ts` 到 `d13a27f9b` | 回退 #1550 已合并功能，禁止回退已修复项 |
| 把 P0 与 P1 合并为一次改动 | P0 是当前 main 唯一解锁动作、风险最小；P1 涉及 workflow 契约变更，须双签后另单，避免扩大回滚半径 |

## 后果

- **正面**：P0 后 regen step 4 通过、step 5 回推三件套、main `verify-gates` 三件套 `--check` 转绿；P1 后源侧漂移不再锁死三件套回推，连环失败结构性消除。
- **风险**：P0 刷新 manifest 后若 `3fb3f7eb8` 语义有问题，需 revert 刷新提交（见执行预案 §4）；P1 解耦后若 `ci.yml` 源侧判据未及时生效，回归窗口内可能出现三件套与源侧短暂不一致，须由 `ci.yml:1610-1624` 与 PR 禁带闸（`ci.yml:1625-1630`）共同兜底。
- **兼容性**：不改迁移实现、不改 guardFiles、不改 41 条迁移版本、不改 `check-*.mjs` 登记（69/69），预-commit/pre-push 门禁形状不变。

## 验证判据

P0：
```
node scripts/diagnose-regen-drift.mjs --ref=github/main         # 预期 VERDICT=CLEAN EXIT=0
node scripts/check-generated-consistency.mjs                    # 预期 exit 0（Linux/WSL）
GET /actions/workflows/regen-generated-docs.yml/runs?per_page=1 # 最新 conclusion=success，step5=success
git log -1 --grep="chore(docs): regen 文档生成物三件套"          # 前进
```
P1（另单实施后）：
```
grep -n "check-generated-consistency" .github/workflows/regen-generated-docs.yml  # 按选定方案核对
# 构造一次源侧 manifest 漂移（仅在隔离验证分支），确认 regen 仍可回推三件套、CI generated-consistency 仍判红
```
