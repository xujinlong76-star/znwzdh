# verify 合并落地风险与回滚清单（2026-12-20）

> 性质：只读复核 + 新建清单文档；不改任何已有文件/源码/生成物，不 push/合并/部署（未调 compress）。
> 最新基线（本次实跑）：`git -c http.version=TLSv1.2 fetch github main` rc=0；`github/main` = `a231a70d58e02e335696d20b3c29a6f503d257f8`（未前进，目标文件 `git diff --stat` 为空）；verify = `consolidate/verify-1219` HEAD `da7bb8012b62e65a9eb837a016c415e7d34f9e6a`（未变）。
> 依据：W643 解法 commit `b28d13666b60044b319b9a7f25ca3a33a0c17611` + W659 复核 commit `c0b66da6faab58c6e8a3132248cb855d808e65dc`。

## 0. 附：W643 分支可推性结论
**可推**：`docs/arch-verify-merge-conflict-1220` @ `b28d13666b60044b319b9a7f25ca3a33a0c17611` 的 worktree `C:/Users/88/Desktop/web/wt-arch-verify-merge-1220` `git status --porcelain` 为空；commit 只含 `deliverables/architecture/verify合并冲突解法-1220.md`（`git show --name-only` / 对 `a231a70d5` 的 `git diff --name-only` 均只有该 1 文件，163 行新增）；不含源码、测试、生成物或 W643 文件之外内容；分支基于当前最新 `github/main`（a231a70d5）。唯一提示：commit 为本地新建，尚未 push（推送前无需再改内容）。

## 1. 四处落地最容易出错的 3 个点 / 症状 / 快速判读 / 回滚点

### 1.1 hotlist 并集（`apps/api/src/hotlist/sources.ts` + 夹具/测试）

| # | 最容易出错点 | 出错症状 | 快速判读命令 | 回滚点 |
| :--- | :--- | :--- | :--- | :--- |
| H1 | 双侧都新增了 `HOT_TITLE_ENTITIES`/`decodeHotTitle`，合并时把两份都留下（或只留 verify 版却删掉 main 的调用依赖） | TS 报 `Duplicate identifier 'decodeHotTitle'` / `Cannot redeclare block-scoped variable`，构建/测试直接红 | `git grep -n "function decodeHotTitle" -- apps/api/src/hotlist/sources.ts`（必须恰好 1 行）；`node node_modules/typescript/bin/tsc --noEmit -p apps/api/tsconfig.json`（exit 0） | 回退 `apps/api/src/hotlist/sources.ts` 的 helper hunk 到解题前，按 W643 只留一份 helper + 双 clean 函数重新合 |
| H2 | 4 个新增 fixture 没并集（main 只有 `hackernews.json`，verify 只有 `github/stackoverflow/v2ex.json`），或测试改了但 fixture 漏搬 | 对应 parse 测试 ENOENT/读夹具失败；`hotlist-sources`/`hotlist-brief`/`hotlist-hackernews`/`hotlist-stackoverflow` 任一红 | `git ls-files apps/api/test/fixtures/hotlist`（并集后应为 10 个：6 基座 + hackernews/github/stackoverflow/v2ex）；`node node_modules/vitest/vitest.mjs run apps/api/test/hotlist-sources.test.ts apps/api/test/hotlist-brief.test.ts apps/api/test/hotlist-hackernews.test.ts apps/api/test/hotlist-stackoverflow.test.ts --reporter=dot` | 回退 `apps/api/test/fixtures/hotlist/` 下新夹具与 4 个测试文件到解题前，再整套并集 |
| H3 | 源注册表只取一侧（漏 `hackernews` 或漏 `stackoverflow/github/v2ex`），或顺序与测试 `ids`/brief 夹具映射不一致 | 断言源 id 列表/夹具映射不符（如 `expected [...] to include "hackernews"` 或 brief 的 `byId.get("stackoverflow")` 为 undefined） | `git grep -n 'id: "hackernews"\|id: "stackoverflow"\|id: "github"\|id: "v2ex"' -- apps/api/src/hotlist/sources.ts`（4 个都要命中）；`git grep -n "hackernews.json\|github.json\|stackoverflow.json\|v2ex.json" -- apps/api/test/hotlist-brief.test.ts apps/api/test/hotlist-sources.test.ts` | 回退源注册表与 `hotlist-brief.test.ts`/`hotlist-sources.test.ts` 的并集 hunk，按 `hackernews → stackoverflow → github → v2ex` 固定顺序重并 |

### 1.2 core-mirrors 统一 external 3（`scripts/core-mirrors.json` + `docs/CODEBASE_OVERVIEW.md`）

| # | 最容易出错点 | 出错症状 | 快速判读命令 | 回滚点 |
| :--- | :--- | :--- | :--- | :--- |
| C1 | 只加了 external 两条却没删 main adapter 里的 `html-text`/`html-metadata`（双登记），或只取 main 的 adapter 4/external 1 | JSON 合法但分类数不对；guard 不一定报红，文档/清单口径与 W619/W624 裁定漂移 | `node -e "const j=require('./scripts/core-mirrors.json'); console.log(j.verbatim.length,j.adapter.length,j.external.length); console.log(j.adapter.map(x=>x.name).join(',')); console.log(j.external.map(x=>x.name).join(','))"` → 期望 `14 2 3` / `layout-sync,diy-presets` / `plugin-manifest,html-metadata,html-text` | 回退 `scripts/core-mirrors.json` 到解题前，按 verify external 段 3 项 + 删 main adapter 两条重做 |
| C2 | 误把 `html-text`/`html-metadata` 当 verbatim 登记或跑了 `sync-core-mirrors.mjs` 写盘，把 overlay 的 41 行 `stripHtmlTags` 覆盖成 core 的 2 行 shim | 前端 `stripHtmlTags` 行为丢失/测试红；overlay `html-text.ts` 被改写（出现 `from "./bookmark-parser.ts"` 转出） | `node scripts/sync-core-mirrors.mjs --check`（只校验 14 个 verbatim，应 exit 0 且不列 html-text/html-metadata）；`git grep -n "bookmark-parser" -- apps/web-overlay/src/lib/html-text.ts`（应为 0 命中）；`git diff HEAD -- apps/web-overlay/src/lib/html-text.ts`（应为空） | 在隔离 worktree 用 `git restore -- apps/web-overlay/src/lib/html-text.ts apps/web-overlay/src/lib/server/html-metadata.ts` 还原这两份镜像（勿在共享主树直接 checkout），再确认未登记 verbatim |
| C3 | 只改清单不同批更新 `docs/CODEBASE_OVERVIEW.md:134-139` 镜像表（main 表仍是旧 13 个 verbatim 名、adapter 2、external 仅 plugin-manifest、无 vendored 行） | 文档表与清单 14/2/3/3 矛盾；review 被指文档漂移；(`check-core-mirrors` 本身不会因此红) | `node -e "console.log(require('fs').readFileSync('docs/CODEBASE_OVERVIEW.md','utf8').split('\n').slice(131,139).join('\n'))"`（看 :136-139 是否 14/2/3/3 + vendored + parity 引用）；`git diff --name-only`（应含 `docs/CODEBASE_OVERVIEW.md`） | 回退该文档表 hunk 到解题前，按 root `cf4852d` 的 L134-139 原文重贴 |

### 1.3 check-gates-registry 守卫合并（`scripts/check-gates-registry.mjs` + `scripts/lib/gates-registry.mjs` + 测试）

| # | 最容易出错点 | 出错症状 | 快速判读命令 | 回滚点 |
| :--- | :--- | :--- | :--- | :--- |
| G1 | 合并循环只取 main 版（只有 `existsSync` 存在性判定），丢掉 verify 的 `classifyTestFile`/`mirror-env-missing` 归类 | 在未 vendor (`apps/web` 镜像测试文件未生成) 的检出里，`check-gates-registry` 把 `apps/web/...` 镜像测试误报成一批「登记的测试文件不存在」并 exit 1（verify 修过的 12 项假缺失回退） | `git grep -n "classifyTestFile\|mirror-env-missing" -- scripts/check-gates-registry.mjs scripts/lib/gates-registry.mjs`（check 脚本应有 import+调用、lib 应有定义）；`node scripts/check-gates-registry.mjs`（应 exit 0 且出现环境缺失提示而非红） | 回退 `scripts/check-gates-registry.mjs` + `scripts/lib/gates-registry.mjs` 到解题前，按 verify 版分类逻辑重并 |
| G2 | 合并循环只取 verify 版，丢掉 main 的 `emptyTests`/`ASSERT_RE` 断言检查 | 空文件/只有注释或只写 describe 的伪测试不再判红（假绿），registry 报「全部存在」但覆盖为零 | `git grep -n "ASSERT_RE\|emptyTests" -- scripts/check-gates-registry.mjs`（应命中定义、push、提示文案）；`node scripts/check-gates-registry.mjs` 成功文案应为 `登记的测试文件全部存在且有断言` | 回退 check 脚本到解题前，按 W643 合并块（`cls==="mirror-env-missing"` 跳过、`cls!=="exists"` 进 missing、exists 再读文本断言）重并 |
| G3 | 合并循环块时重复声明 `missingTests`/`emptyTests`/`mirrorEnvMissing`/`ASSERT_RE`，或冲突标记残留、测试未并集 | `node --check` 报 `SyntaxError: Identifier 'missingTests' has already been declared`；或冲突标记导致脚本/测试直接失败 | `node --check scripts/check-gates-registry.mjs`；`node --check scripts/lib/gates-registry.mjs`；`node node_modules/vitest/vitest.mjs run scripts/check-gates-registry.test.ts --reporter=dot`；`git diff --check` | 回退三个文件（check 脚本 / lib / test）到解题前，按合并块只声明一次重做 |

### 1.4 CI 四链重出（`gen-docs-metrics → gen-file-index → gen-docs-index → check-generated-consistency`）

| # | 最容易出错点 | 出错症状 | 快速判读命令 | 回滚点 |
| :--- | :--- | :--- | :--- | :--- |
| I1 | 顺序颠倒（如先 `gen-file-index` 后 `gen-docs-metrics`，或 `check-generated-consistency` 放在重出前） | 先跑的 file-index 用了旧 `docs/metrics.json` 的规模速览，随后 metrics 变了；单文件 `--check` 可能全绿但跨生成物一致性红（docsMd/testFiles/check 脚本数/FILE_INDEX 合计对不上），或读到新旧的混合态 | 按序重出后依次跑四链；异常时 `node scripts/check-generated-consistency.mjs` 看差异项；`node scripts/gen-file-index.mjs --check`（exit 1 会打印 `索引漂移`） | 用 `git restore` 丢弃三份生成物（`docs/metrics.json`/`docs/CODEBASE_FILE_INDEX.md`/`docs/docs-index.json`）的中间产物，从第 1 步重跑整链 |
| I2 | 只补 `scripts/core-mirrors.json` 一行（117→129）或手改生成物 | `gen-file-index --check` 仍红（`索引漂移：请运行 node scripts/gen-file-index.mjs 重出`）；全量比对显示大量行数不符 | `node scripts/gen-file-index.mjs --check`；全量行校验：root 分支 `cf4852d` 实测 28 处漂移（core-mirrors 117→129 + `apps/api/src/metrics.ts` 946→998、`apps/api/src/routes/search.ts` 365→405、`docs/CODEBASE_OVERVIEW.md` 573→574、`docs/docs-index.json` 1690→1708、`navigation.json` 22275→22445、`packages/store/src/migrations/schema-migrations.ts` 1002→1019 等 27 处）；verify HEAD `da7bb8012` 实测 5 处（`apps/api/src/routes/archive.ts` 450→454、`apps/web-overlay/test/mobile-touch-targets.test.ts` 523→527、`apps/web-overlay/test/touch-hit-area-guard.test.ts` 52→54、`apps/web-overlay/test/touch-target-residue-1216.test.ts` 43→61、`docs/metrics.json` 63→62） | `git restore` 生成物回退到重出前，代码冻结后整链重出（禁手改） |
| I3 | 在代码/测试/文档还没定稿时就重出，之后又有提交改行数；或 CI 外手工只跑部分链 | 重出后又漂：后续任一提交改文件行数 → `gen-file-index --check`/`check-generated-consistency` 再次红；局部重出留下新生成物之间口径差 | 代码冻结/合并完成后按序重出，再跑四链 `--check` + `node scripts/check-generated-all.mjs`；每次新增提交后再跑同组检查 | 保持生成物可重出；失败时用 `git restore` 丢掉生成物 diff，在最终冻结树重跑整链（生成器确定性口径可复现） |

## 2. 为什么必须是这个顺序（依赖理由）

1. **`node scripts/gen-docs-metrics.mjs` 必须最先**：写 `docs/metrics.json`（`scripts/gen-docs-metrics.mjs:34` OUT、`:325` writeFileSync），它是文档数字的单一事实源（文件头 `:3`）。
2. **`node scripts/gen-file-index.mjs` 消费 `docs/metrics.json`**：`scripts/gen-file-index.mjs:81` `const metrics = JSON.parse(readFileSync(join(ROOT, "docs/metrics.json"), "utf8"))`，并在 `:82` 把规模速览写进 `docs/CODEBASE_FILE_INDEX.md`（OUT `:24`、write `:148`）；所以它必须在 metrics 之后，否则索引头部数字是上一次 metrics 的旧值。
3. **`node scripts/gen-docs-index.mjs` 登记 docs/ 下 .md（含 `CODEBASE_FILE_INDEX.md`，见 `scripts/gen-docs-index.mjs:67/:162`）并写 `docs/docs-index.json`（OUT `:39`、write `:484`）**：须在前两份生成物就位后执行，索引里的文档集合/行数才对得上。
4. **`node scripts/check-generated-consistency.mjs` 必须最后**：它同时读三份生成物 `docs/metrics.json` / `docs/docs-index.json` / `docs/CODEBASE_FILE_INDEX.md`（`:404-406`）并做交叉比对（如 `:429` `FILE_INDEX 合计 total == git ls-files 计数`），放前面会读到旧/混合态而误报或漏报。
5. CI 同序：`.github/workflows/ci.yml:1443` metrics `--check` → `:1447` file-index `--check` → `:1451` docs-index `--check` → `:1455` consistency。重出与校验保持同一顺序，才能复现 CI。

## 3. Muse 推 PR 前的合并检查清单（逐条可勾，共 10 条）

- [ ] 1. 分支已基于最新 `github/main`（fetch 后 `a231a70d5`）合并/变基，`git diff --name-only --diff-filter=U` 为空，无冲突标记（`git diff --check` 通过）。
- [ ] 2. `apps/api/src/hotlist/sources.ts`：`function decodeHotTitle` 恰好 1 处；`hackernews/stackoverflow/github/v2ex` 四个源与 `cleanHttpUrl`、`cleanStackOverflowUrl` 均在。
- [ ] 3. 4 个新增 fixture 齐全（并集后 `apps/api/test/fixtures/hotlist` 共 10 个），`hotlist-sources`/`hotlist-brief`/`hotlist-hackernews`/`hotlist-stackoverflow` 测试并集且全绿。
- [ ] 4. `scripts/core-mirrors.json`：verbatim 14 / adapter 2（layout-sync、diy-presets）/ external 3（plugin-manifest、html-metadata、html-text）/ vendored 3；JSON.parse exit 0；无 adapter/external 双登记。
- [ ] 5. `docs/CODEBASE_OVERVIEW.md:134-139` 已同步为 14/2/3/3 表文（含 vendored 行与 `plugin-similar-degrade.test.ts:162-164` parity 引用）。
- [ ] 6. `node scripts/check-core-mirrors.mjs` 与 `node scripts/sync-core-mirrors.mjs --check` 均 exit 0；overlay `apps/web-overlay/src/lib/html-text.ts` 未被写成 core shim。
- [ ] 7. `scripts/check-gates-registry.mjs` 同时保留 verify 的 `classifyTestFile`/`mirror-env-missing` 与 main 的 `ASSERT_RE`/`emptyTests`；`node --check` 两脚本通过；`node scripts/check-gates-registry.mjs` exit 0；`scripts/check-gates-registry.test.ts` 绿。
- [ ] 8. 代码冻结后按 `gen-docs-metrics → gen-file-index → gen-docs-index → check-generated-consistency` 整链重出；四链 `--check` 全 exit 0；`node scripts/check-generated-all.mjs` exit 0。
- [ ] 9. 改动面核对：仅三处冲突解法 + 对应测试/夹具 + 生成物重出；未越界改重力六个前端文件、未动 schema/migration/公共类型、无手改生成物。
- [ ] 10. 记录 PR commit SHA 与证据（命令+exit+输出），交 Muse 审查后由授权方 push/建 PR/合并；本会话只本地提交不 push。

## 4. 证据（本次实跑，命令 + exit + 关键输出）

```
$ git -c http.version=TLSv1.2 fetch github main
rc=0
$ git rev-parse github/main
a231a70d58e02e335696d20b3c29a6f503d257f8   # 未前进
$ git -C C:/Users/88/Desktop/web/web-consolidate-1219-verify rev-parse HEAD
da7bb8012b62e65a9eb837a016c415e7d34f9e6a   # 未变
$ git diff --stat a231a70d5..github/main -- apps/api/src/hotlist/sources.ts scripts/core-mirrors.json docs/CODEBASE_OVERVIEW.md scripts/check-gates-registry.mjs scripts/lib/gates-registry.mjs apps/web-overlay/test/plugin-similar-degrade.test.ts apps/api/test/fixtures/hotlist .github/workflows/ci.yml
(empty)
# W643 分支可推性核对（wt-arch-verify-merge-1220）
$ git branch --show-current  → docs/arch-verify-merge-conflict-1220
$ git rev-parse HEAD         → b28d13666b60044b319b9a7f25ca3a33a0c17611
$ git status --porcelain     → (empty)
$ git show --name-only --format= HEAD → deliverables/architecture/verify合并冲突解法-1220.md
$ git diff --name-only a231a70d5..HEAD → 仅 deliverables/architecture/verify合并冲突解法-1220.md
# CI 顺序与依赖（scripts）
$ git show github/main:.github/workflows/ci.yml | sed -n '1440,1456p'
1443 run: node scripts/gen-docs-metrics.mjs --check
1447 run: node scripts/gen-file-index.mjs --check
1451 run: node scripts/gen-docs-index.mjs --check
1455 run: node scripts/check-generated-consistency.mjs
$ git show github/main:scripts/gen-file-index.mjs | sed -n '81,82p'
81 const metrics = JSON.parse(readFileSync(join(ROOT, "docs/metrics.json"), "utf8"));
82 lines.push(`> 规模速览（生成时实测）：...`);
$ git show github/main:scripts/check-generated-consistency.mjs | sed -n '404,406p'
404 const metrics = JSON.parse(readFileSync(join(ROOT, "docs", "metrics.json"), "utf8"));
405 const docsIndex = JSON.parse(readFileSync(join(ROOT, "docs", "docs-index.json"), "utf8"));
406 const fileIndexText = readFileSync(join(ROOT, "docs", "CODEBASE_FILE_INDEX.md"), "utf8");
# 夹具并集为 10 个；双侧新增测试与夹具对应（W659 实跑）
# main: hotlist-hackernews.test.ts(140行, hackernews.json) + hotlist-brief.test.ts(hackernews.json)
# verify: hotlist-stackoverflow.test.ts(151行, stackoverflow.json) + hotlist-sources.test.ts(github.json, v2ex.json) + hotlist-brief.test.ts(stackoverflow.json)
# main core-mirrors 14/4/1/3（127 行）；verify 14/2/3/3（129 行）
# W643 提交测试：`git show --stat` 为 1 file changed, 163 insertions(+)，工作树 clean
```

（以上均为本次只读实跑结果；未修改任何已有文件/源码/生成物、未 push/合并/部署、未调用 compress。）
