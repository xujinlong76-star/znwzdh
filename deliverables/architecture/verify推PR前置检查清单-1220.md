# verify 推 PR 前置检查清单（2026-12-20）

> 性质：只读清单 + PR 描述模板（本文件是唯一新建文件）；不改源码/生成物/已有文件，不 push、不建 PR、不合并、不部署。
> 目标分支：`docs/arch-verify-merge-conflict-1220` @ `b28d13666b60044b319b9a7f25ca3a33a0c17611`（worktree `C:/Users/88/Desktop/web/wt-arch-verify-merge-1220`）。
> 基线：`github/main` = `a231a70d58e02e335696d20b3c29a6f503d257f8`（本次 fetch rc=0，未前进）。
> 授权边界：**push 需 Muse 授权**；本单（W684）不 push、不建 PR。

## 1. push 前 5 项检查（逐项可勾，含命令与本次实测）

- [x] **1. worktree clean**
  - 命令：`git -C C:/Users/88/Desktop/web/wt-arch-verify-merge-1220 status --porcelain`
  - 期望：输出为空（无未提交改动/未跟踪文件；`node_modules` junction 为 gitignore，不显示）。实测：空。
- [x] **2. commit 完整**
  - 命令：`git -C C:/Users/88/Desktop/web/wt-arch-verify-merge-1220 rev-parse HEAD` → 期望 `b28d13666b60044b319b9a7f25ca3a33a0c17611`；`git -C ... rev-list --count github/main..HEAD` → 期望 `1`；`git -C ... show --stat --oneline HEAD` → 期望 `1 file changed, 163 insertions(+)`。实测均符合。
- [x] **3. 只含解法文档**
  - 命令：`git -C ... show --name-only --format= HEAD` → 期望仅 `deliverables/architecture/verify合并冲突解法-1220.md`；`git -C ... diff --name-only github/main..HEAD` → 期望同仅该文档；不得出现源码/测试/生成物（`apps/`、`packages/`、`scripts/`、`docs/`）。实测仅该文档。
- [x] **4. 基线最新**
  - 命令：`git -c http.version=TLSv1.2 fetch github main`（rc=0）；`git rev-parse github/main` → `a231a70d58e02e335696d20b3c29a6f503d257f8`；`git -C ... merge-base --is-ancestor github/main HEAD` → exit 0；`git rev-list --count github/main..HEAD` → `1`。实测符合。若远端 main 再前进，先 fetch 比对；`git diff --name-only github/main..HEAD` 仍需只含解法文档（有变化则 rebase/更新后重走 1–4）。
- [x] **5. 未 push**
  - 命令：`git -c http.version=TLSv1.2 ls-remote github refs/heads/docs/arch-verify-merge-conflict-1220` → 期望输出为空（远端无该分支）。实测 rc=0、输出空。
  - 说明：`git ls-remote` 为空证明远端尚无 `docs/arch-verify-merge-conflict-1220`；推送动作尚未发生，且需 Muse 授权（见第 3 节）。

## 2. PR 描述模板（标题 + 正文要点）

**标题**：`docs(arch): verify 合并 main 三处冲突解法（hotlist 并集 / core-mirrors external 3 / gates 守卫合并 / 四链重出前提）`

**正文**：
```markdown
## 背景
- 解法分支：docs/arch-verify-merge-conflict-1220 @ b28d13666b60044b319b9a7f25ca3a33a0c17611（基于 github/main a231a70d58e02e335696d20b3c29a6f503d257f8）。
- 配套复核：verify 合并冲突解法复核-1220.md（c0b66da6）、verify 合并落地风险与回滚清单-1220.md（08889cfe）、CI 四链重出生成物预期-1220.md（b1c75a96）。
- 本分支目前只含架构解法文档；验证与冲突修复落地在合并 PR 中按本文档执行。

## 三处冲突解法
1. `apps/api/src/hotlist/sources.ts` 并集：`HOT_TITLE_ENTITIES`/`decodeHotTitle` 去重保留一份；`cleanHttpUrl` 与 `cleanStackOverflowUrl` 均保留；源注册表并集 `hackernews`（main）→ `stackoverflow` → `github` → `v2ex`（verify）→ `kuaishou`；fixture 并集 4 个（hackernews/github/stackoverflow/v2ex.json）+ `hotlist-sources.test.ts` / `hotlist-brief.test.ts` 用例并集 + 保留 `hotlist-hackernews.test.ts` / `hotlist-stackoverflow.test.ts`。
2. `scripts/core-mirrors.json` 统一 14/2/3/3：adapter 2（layout-sync、diy-presets）+ external 3（plugin-manifest、html-metadata、html-text）；同批同步 `docs/CODEBASE_OVERVIEW.md:134-139` 镜像表（含 `vendored` 行与 `plugin-similar-degrade.test.ts:162-164` parity 引用）。
3. `scripts/check-gates-registry.mjs` 双方守卫合并：保留 verify 的 `classifyTestFile`/`mirror-env-missing` 分类 + main 的 `ASSERT_RE`/`emptyTests` 空测试拦截；保留 `scripts/lib/gates-registry.mjs` 的 `classifyTestFile` 唯一定义；`scripts/check-gates-registry.test.ts` 双侧用例并集。

## CI 四链重出前提（合并后执行，禁止手改与只补一行）
- 顺序：`node scripts/gen-docs-metrics.mjs` → `node scripts/gen-file-index.mjs` → `node scripts/gen-docs-index.mjs` → `node scripts/check-generated-consistency.mjs`。
- 原因：`gen-file-index.mjs:81` 读取 `docs/metrics.json`；`check-generated-consistency.mjs:404-406` 同时读 metrics/docs-index/FILE_INDEX 并在 `:423-448` 交叉校验。
- 禁止只补 `core-mirrors.json` 一行：本地 main 分支 `cf4852d` 的 FILE_INDEX 实测 28 处漂移、verify HEAD `da7bb8012` 实测 5 处；代码冻结后一次性全量重出。
- `docs/CODEBASE_OVERVIEW.md` 不在四链写盘内，需按 14/2/3/3 表手工同步并在 PR 中同批提交。

## 不并行改生成物
- 合并冲突解决/代码冻结前，不并行运行生成器，不手改 `docs/metrics.json`、`docs/CODEBASE_FILE_INDEX.md`、`docs/docs-index.json`、`docs/CODEBASE_OVERVIEW.md`。
- 生成物重出只由一个执行者/CI 在最终树上一次完成，随后四链 `--check` 全绿再请求合并。

## 验收与回滚
- 验收：W659 复核文档 §1-§4、W665 风险清单 §3 的 10 条合并检查清单逐项通过（含 `check-core-mirrors`、`sync-core-mirrors --check`、gates 检查、四链 `--check`、consistency exit 0）。
- 回滚：三处冲突解法均为代码/注册表/文档层可逆改动，按 W665 §1 的回滚点回退；无 schema/migration/数据迁移变更。
```

> 注：本分支只含解法文档 PR；若需要的是“实施合并 verify 到 main”的代码 PR，应在独立分支落地三处解法 + 测试并集 + 四链重出后另建，不要把仅文档分支当作代码合并 PR。

## 3. push 授权与命令（本单不执行）
- **push 需 Muse 授权**；本单（W684）只读产出清单，不执行 push、不建 PR、不合并、不部署。
- 授权后示例命令（仅模板、未执行；按 Muse 指定远端/分支执行）：
```
git -C C:/Users/88/Desktop/web/wt-arch-verify-merge-1220 -c http.version=TLSv1.2 push -u github docs/arch-verify-merge-conflict-1220
```
- 推送后回读：`git -c http.version=TLSv1.2 ls-remote github refs/heads/docs/arch-verify-merge-conflict-1220` 应返回 `b28d13666b60044b319b9a7f25ca3a33a0c17611`。

## 4. 证据（本次只读实跑）
```
$ git -C C:/Users/88/Desktop/web/wt-arch-verify-merge-1220 branch --show-current
docs/arch-verify-merge-conflict-1220
$ git -C C:/Users/88/Desktop/web/wt-arch-verify-merge-1220 rev-parse HEAD
b28d13666b60044b319b9a7f25ca3a33a0c17611
$ git -C C:/Users/88/Desktop/web/wt-arch-verify-merge-1220 status --porcelain
(empty)
$ git -C C:/Users/88/Desktop/web/wt-arch-verify-merge-1220 rev-list --count github/main..HEAD
1
$ git -C C:/Users/88/Desktop/web/wt-arch-verify-merge-1220 merge-base --is-ancestor github/main HEAD   # exit code
0
$ git -C C:/Users/88/Desktop/web/wt-arch-verify-merge-1220 show --stat --oneline HEAD
b28d13666 docs(arch): verify 合并 main 三处冲突可执行解法（hotlist并集/core-mirrors external统一/check-gates守卫合并/CI重出顺序）
 ...verify合并冲突解法-1220.md | 163 +++++++++++++++++++++
 1 file changed, 163 insertions(+)
$ git -C C:/Users/88/Desktop/web/wt-arch-verify-merge-1220 diff --name-only github/main..HEAD
deliverables/architecture/verify合并冲突解法-1220.md
$ git -c http.version=TLSv1.2 fetch github main   # rc=0
$ git rev-parse github/main
a231a70d58e02e335696d20b3c29a6f503d257f8
$ git -c http.version=TLSv1.2 ls-remote github refs/heads/docs/arch-verify-merge-conflict-1220
(empty; rc=0)
```

（以上全部为本次只读/只写新文件的结果；未改源码/生成物/既有文件，未 push、未建 PR、未合并、未部署。）
