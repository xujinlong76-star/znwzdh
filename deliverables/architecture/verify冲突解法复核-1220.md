# verify 合并冲突解法复核（2026-12-20）

> 性质：只读复核；只新建本文件，不改 W643 文件、不改源码/生成物、不 push/合并/部署。
> 复核对象：W643 `deliverables/architecture/verify合并冲突解法-1220.md`（commit `b28d13666b60044b319b9a7f25ca3a33a0c17611`，分支 `docs/arch-verify-merge-conflict-1220`）。
> 最新基线：`git -c http.version=TLSv1.2 fetch github main` rc=0；`github/main` = `a231a70d58e02e335696d20b3c29a6f503d257f8`（与 W643 基线相同，未前进）；verify = `consolidate/verify-1219` HEAD `da7bb8012b62e65a9eb837a016c415e7d34f9e6a`（未变）。

## 1. 最新 main 下三处解法是否仍成立

- **仍然成立**：`git diff --stat a231a70d5..github/main -- apps/api/src/hotlist/sources.ts scripts/core-mirrors.json docs/CODEBASE_OVERVIEW.md scripts/check-gates-registry.mjs scripts/lib/gates-registry.mjs .github/workflows/ci.yml` 为空；三处冲突文件基准未变。
- 实测复核数据（2026-12-20 17:30–18:00）：
  - `apps/api/src/hotlist/sources.ts`：main 444 行（+68）、verify 517 行（+141）；main `:75-77 HOT_TITLE_ENTITIES` / `:78-90 decodeHotTitle` / `:92-103 cleanHttpUrl` / `:374 id=hackernews`；verify `:75-82 HOT_TITLE_ENTITIES` / `:83-95 decodeHotTitle` / `:334-347 cleanStackOverflowUrl` / `:425 stackoverflow` `:437 github` `:448 v2ex`。W643 的“helper 去重 + 双 clean 函数 + 4 源并集”仍逐行对得上。
  - `scripts/core-mirrors.json`：main = verbatim 14 / adapter 4（layout-sync、html-text、html-metadata、diy-presets）/ external 1（plugin-manifest）/ vendored 3，生成器口径 127 行；verify = 14 / 2（layout-sync、diy-presets）/ 3（plugin-manifest、html-metadata、html-text）/ 3，129 行——与 W643 一致。
  - `scripts/check-gates-registry.mjs`：main `:101-123`（`emptyTests`/`ASSERT_RE`）与 verify `:99-116`（`mirrorEnvMissing`/`classifyTestFile`）均未变；verify 的 `scripts/lib/gates-registry.mjs:129` `classifyTestFile` 仍在。
  - CI 顺序未变：`.github/workflows/ci.yml:1443 gen-docs-metrics --check` → `:1447 gen-file-index --check` → `:1451 gen-docs-index --check` → `:1455 check-generated-consistency`。

## 2. 专项核对（夹具 / 文档表 / 重复定义）

### 2.1 hotlist 并集夹具与测试是否齐全（实跑 `git cat-file -e` / `git show`）
| 源 | fixture 所在侧 | 引用它的测试（实测） | 结论 |
| :--- | :--- | :--- | :--- |
| hackernews | main：`apps/api/test/fixtures/hotlist/hackernews.json` | main `apps/api/test/hotlist-hackernews.test.ts`（140 行，引用 `hackernews.json`）；main `apps/api/test/hotlist-brief.test.ts` 引用 `hackernews.json` | 齐全（仅 main） |
| github | verify：`apps/api/test/fixtures/hotlist/github.json` | verify `apps/api/test/hotlist-sources.test.ts` 引用 `github.json` | 齐全（仅 verify） |
| stackoverflow | verify：`apps/api/test/fixtures/hotlist/stackoverflow.json` | verify `apps/api/test/hotlist-stackoverflow.test.ts`（151 行，引用 `stackoverflow.json`）；verify `apps/api/test/hotlist-brief.test.ts` 引用 `stackoverflow.json` | 齐全（仅 verify） |
| v2ex | verify：`apps/api/test/fixtures/hotlist/v2ex.json` | verify `apps/api/test/hotlist-sources.test.ts` 引用 `v2ex.json` | 齐全（仅 verify） |

- 公共 6 个既有 fixture（baidu/bilibili/douyin/toutiao/weibo/zhihu）两侧都在。4 个新源 fixture 分居两分支、文件名无重叠，并集后齐全。测试文件：`hotlist-hackernews.test.ts`（main）与 `hotlist-stackoverflow.test.ts`（verify）互不冲突可并存；`hotlist-sources.test.ts` / `hotlist-brief.test.ts` 两侧都改，需要手工并集（保留 main 的 hackernews 用例 + verify 的 github/stackoverflow/v2ex 用例与 fixture 映射）。
- 交叉缺失（并集前）：main 缺 github/stackoverflow/v2ex 三个 json 及 `hotlist-stackoverflow.test.ts`；verify 缺 `hackernews.json` 与 `hotlist-hackernews.test.ts`。并集合并后不缺失（不补文件则对应测试必红）。

### 2.2 `core-mirrors` 统一 14/2/3/3 后 `CODEBASE_OVERVIEW.md` 表文一致性
- main 当前 `docs/CODEBASE_OVERVIEW.md:134-139` 的镜像表仍是旧口径：`:136` 只列 13 个旧 verbatim 名、`:137` adapter 只列 layout-sync/diy-presets、`:138` external 仅 plugin-manifest、无 `vendored` 行——与 main `scripts/core-mirrors.json` 的 adapter 4（含 html-text/html-metadata）本身也不一致，必须同批同步。
- 候选表文（root 分支 `cf4852d` 的 `docs/CODEBASE_OVERVIEW.md:134-139`）与统一后的 14/2/3/3 完全一致：
  - `:136` 14 个 verbatim：architecture-recipe / batch-operations / client-vector-search / comparison / copilot-frame / crdt-sync / prefetch / vault / wayback-resolver / probe-policy / arithmetic / display-mode-types / display-mode-resolver / display-mode-migrate —— 与 main `core-mirrors.json` verbatim 名单逐项核对，缺失 0 个。
  - `:137` adapter 2：`lib/modular/layout-sync.ts`、`lib/modular/diy-presets.ts`（与统一后的 adapter 一致）。
  - `:138` external 3：`lib/plugins/plugin-manifest.ts`（`test/plugin-manifest-parity.test.ts`）、`lib/html-text.ts`（`plugin-similar-degrade.test.ts:162-164`）、`lib/server/html-metadata.ts`（`plugin-similar-degrade.test.ts:162-164`）。
  - `:139` vendored 3：`health-state` / `shortlink-target` / `uncategorized-id`。
- parity 测试在位：main 与 verify 的 `apps/web-overlay/test/plugin-similar-degrade.test.ts`（167 行，:162-164 字节钉住 core↔overlay）与 `apps/web-overlay/test/html-metadata-context.test.ts`（66 行，:56 对拍）都在。
- 文档小瑕疵（非阻断）：`:132` 仍写“镜像分三类”，但表已有 verbatim/adapter/external/vendored 四行（存量措辞，可选顺手修）。

### 2.3 `check-gates-registry` 合并后是否有重复 class/函数定义
- 实测：main 与 verify 的 `scripts/check-gates-registry.mjs` 中 `class ` 定义均为 **0**；verify 的 `scripts/lib/gates-registry.mjs` 中 `class ` 为 **0**、`function classifyTestFile` 为 **1**。
- verify `scripts/check-gates-registry.mjs` 中 `classifyTestFile` 出现 2 次（`:18` import + 调用点 `:103`），未定义同名函数；main 文件中无 `classifyTestFile`。
- 合并后：`classifyTestFile` 只来自 `scripts/lib/gates-registry.mjs` 一处定义（verify 的 `:129` 起），`check-gates-registry.mjs` 只 import 一次；不会出现重复 class 定义或重复函数定义。需防的是合并循环块时重复声明 `missingTests`/`emptyTests`/`mirrorEnvMissing`/`ASSERT_RE`（按 W643 合并块只声明一次）。

## 3. 每处解法的落地顺序 + 依赖 + 风险点 + 回滚点

### 3.1 `hotlist/sources.ts` 并集
- **顺序**：① 并集 fixture（保留 main `hackernews.json` + verify `github/stackoverflow/v2ex.json`）→ ② 去重 helper（`HOT_TITLE_ENTITIES`/`decodeHotTitle` 只留一份）+ 保留两个 clean 函数（`cleanHttpUrl` / `cleanStackOverflowUrl`）→ ③ 并集 4 个解析器与源注册表条目（`hackernews` → `stackoverflow` → `github` → `v2ex`，`zhihu` 之后、`kuaishou` 之前）→ ④ 并集 `hotlist-sources.test.ts` / `hotlist-brief.test.ts` 用例 → ⑤ 定向 vitest：`apps/api/test/hotlist-sources.test.ts`、`hotlist-brief.test.ts`、`hotlist-hackernews.test.ts`、`hotlist-stackoverflow.test.ts`。
- **依赖**：测试依赖第①步 fixture 全量；`parseHackerNews` 依赖 `decodeHotTitle`+`cleanHttpUrl`；`parseStackOverflow` 依赖 `decodeHotTitle`+`cleanStackOverflowUrl`；`hotlist-brief` 夹具映射依赖两端域名（hn.algolia.com / api.stackexchange.com / github / v2ex）。
- **风险点**：① 两份 `decodeHotTitle` 同时留下 → 重复标识符（TS 编译/运行直接失败）；② 只保留一侧 helper 导致另一侧解析器依赖缺失；③ fixture 漏搬 → 对应 parse 测试红；④ 源顺序与测试 `ids` 期望不一致；⑤ `hotlist-sources.test.ts`/`hotlist-brief.test.ts` 双侧 hunk 冲突漏保留一侧用例。
- **回滚点**：单提交回退 `apps/api/src/hotlist/sources.ts` + 4 个 fixture + 4 个测试文件；纯代码/测试改动，无 schema/数据影响。

### 3.2 `scripts/core-mirrors.json` 统一 external 3 + `CODEBASE_OVERVIEW.md` 同步
- **顺序**：① 改 `scripts/core-mirrors.json`（采用 verify 的 external 段 3 项：plugin-manifest/html-metadata/html-text；删除 main adapter 的 html-text/html-metadata，adapter 只留 layout-sync/diy-presets）→ ② 同批更新 `docs/CODEBASE_OVERVIEW.md:134-139` 为 14/2/3/3 表文（含 vendored 行）→ ③ 跑 `node -e "JSON.parse(...)"`、`node scripts/check-core-mirrors.mjs`、`node scripts/sync-core-mirrors.mjs --check`。
- **依赖**：`external` 条目依赖 `apps/web-overlay/test/plugin-similar-degrade.test.ts:162-164` parity 测试在位（两分支均在）；`scripts/lib/core-mirror.mjs:228-238 registeredMirrorPairs()` 包含 external；`sync-core-mirrors.mjs:70/83` 只遍历 verbatim，external 不参与同步。
- **风险点**：① 只改 JSON 不改 `CODEBASE_OVERVIEW.md` → 文档表继续旧口径（13 旧名/缺 external 2 项），与清单漂移；② 误把 html-text/html-metadata 留在 adapter 又加 external → 双登记重复（JSON 合法但语义混乱）；③ 若改回 adapter 4 方案，与 W619/W624 裁定及 `cc5e2b4a9` 已落地口径冲突；④ `sync --check` 只看 verbatim，不会自动修 external，需靠两处 parity 测试兜。
- **回滚点**：回退 `scripts/core-mirrors.json` 与 `docs/CODEBASE_OVERVIEW.md` 两文件即可；无迁移/数据变更。

### 3.3 `scripts/check-gates-registry.mjs` 双方守卫合并
- **顺序**：① 保留 verify 的 `scripts/lib/gates-registry.mjs:129` `classifyTestFile` 与 fs/path import → ② 合并 `scripts/check-gates-registry.mjs`：保留 verify 的 `import classifyTestFile` 循环（`mirror-env-missing` → `mirrorEnvMissing`，不判红）并并入 main 的 `emptyTests`/`ASSERT_RE` 断言检查（`exists` 才读文件，读失败按空文件）→ ③ 保留 main 成功文案 `登记的测试文件全部存在且有断言` + verify 的环境缺失提示块 → ④ 并集 `scripts/check-gates-registry.test.ts`（main +25/-1 的空测试/无断言用例 + verify +161/-1 的 mirror-env-missing 用例）→ ⑤ 跑 `node scripts/check-gates-registry.mjs` 与 `node node_modules/vitest/vitest.mjs run scripts/check-gates-registry.test.ts --reporter=dot`。
- **依赖**：check 脚本依赖 lib 的 `classifyTestFile` 导出；mirror-env-missing 行为依赖 `apps/web-overlay/<同rel>` 源存在；空测试拦截依赖 `ASSERT_RE = /\b(?:it|test)\s*\(/`。
- **风险点**：① 只取 main 循环 → 丢掉未 vendor 环境的 `mirror-env-missing` 不判红能力（回到 12 项假红）；② 只取 verify 循环 → 空/伪测试不再拦（假绿）；③ 合并时重复声明 `missingTests`/`emptyTests`/`mirrorEnvMissing` 等 → SyntaxError；④ 测试文件两套 `describe`/fixture 重复或漏并；⑤ `existsSync` import 可能残留但无害（不造成重复定义，见 2.3）。
- **回滚点**：回退 `scripts/check-gates-registry.mjs`、`scripts/lib/gates-registry.mjs`、`scripts/check-gates-registry.test.ts` 三文件；纯门禁逻辑，无数据影响。

### 3.4 生成物全量重出（合并后、CI/一次性）
- **顺序（固定）**：`node scripts/gen-docs-metrics.mjs` → `node scripts/gen-file-index.mjs` → `node scripts/gen-docs-index.mjs` → `node scripts/check-generated-consistency.mjs`；随后四链 `--check`（`gen-docs-metrics --check`、`gen-file-index --check`、`gen-docs-index --check`、`check-generated-consistency`）与 `node scripts/check-generated-all.mjs`（`check:generated`）。
- **依赖**：`gen-file-index.mjs:81` 要读 `docs/metrics.json`；`gen-docs-index.mjs` 统计 docs.index；`check-generated-consistency` 交叉校验三份生成物——顺序颠倒会让 file-index 行数/索引计数陈旧而红。
- **风险点**：① 只手工补 `scripts/core-mirrors.json` 行 → 本地 main 分支 `cf4852d` 仍有 28 处漂移（除 core-mirrors 117→129 外 27 处，如 `apps/api/src/metrics.ts` 946→998、`apps/api/src/routes/search.ts` 365→405、`docs/CODEBASE_OVERVIEW.md` 573→574、`docs/docs-index.json` 1690→1708、`navigation.json` 22275→22445、`packages/store/src/migrations/schema-migrations.ts` 1002→1019）；verify HEAD `da7bb8012` 仍有 5 处（`apps/api/src/routes/archive.ts` 450→454、`apps/web-overlay/test/mobile-touch-targets.test.ts` 523→527、`apps/web-overlay/test/touch-hit-area-guard.test.ts` 52→54、`apps/web-overlay/test/touch-target-residue-1216.test.ts` 43→61、`docs/metrics.json` 63→62）；② 手改生成物必被 `--check` 判红（AGENTS.md 禁止手改）；③ 重出前若还有新的行数改动，重出后又漂——须在冲突解完/所有代码提交稳定后一次性重出。
- **回滚点**：回退四份生成物（docs/metrics.json、docs/CODEBASE_FILE_INDEX.md、docs/docs-index.json、gen 产物）到重出前，再待代码定稿后重跑生成链即可（生成器确定性口径可复现）。

## 4. 给 Muse 的一句话结论
**从架构契约视角，verify 分支可进入 PR 阶段**：三处解法在最新 main（a231a70d5）复核仍成立、无公共类型/Schema/migration 破坏性冲突；前提是 PR 内完成 hotlist 源/夹具/测试并集、`core-mirrors` 统一 external 3 并同批把 `CODEBASE_OVERVIEW.md` 表同步为 14/2/3/3、`check-gates-registry` 双方守卫保留（无重复定义），并在合并后按 `gen-docs-metrics → gen-file-index → gen-docs-index → check-generated-consistency` 全量重出（严禁只补一行或手改）。

## 5. 证据（命令 + exit + 关键输出）

```
$ git -c http.version=TLSv1.2 fetch github main
rc=0 (FETCH_HEAD a231a70d58e02e335696d20b3c29a6f503d257f8)
$ git rev-parse github/main
a231a70d58e02e335696d20b3c29a6f503d257f8
$ git -C C:/Users/88/Desktop/web/web-consolidate-1219-verify rev-parse HEAD
da7bb8012b62e65a9eb837a016c415e7d34f9e6a
$ git diff --stat a231a70d5..github/main -- apps/api/src/hotlist/sources.ts scripts/core-mirrors.json docs/CODEBASE_OVERVIEW.md scripts/check-gates-registry.mjs scripts/lib/gates-registry.mjs .github/workflows/ci.yml
(empty)
$ git diff --stat e99045dcb..HEAD -- apps/api/src/hotlist/sources.ts   # verify
 apps/api/src/hotlist/sources.ts | 141 +++++...
$ git diff --stat e99045dcb..github/main -- apps/api/src/hotlist/sources.ts   # main
 apps/api/src/hotlist/sources.ts |  68 +++++...
# fixtures: main=baidu,bilibili,douyin,hackernews,toutiao,weibo,zhihu; verify=baidu,bilibili,douyin,github,stackoverflow,toutiao,v2ex,weibo,zhihu
# cross-check: main lacks github/stackoverflow/v2ex/v2ex tests; verify lacks hackernews.json/hotlist-hackernews.test.ts
# core-mirrors: main 14/4/1/3 (127 lines); verify 14/2/3/3 (129 lines)
# root cf4852d CODEBASE_OVERVIEW L136-139: 14 verbatim names missing from main list = (none)
# parity tests present both sides: plugin-similar-degrade.test.ts (167 lines, :162-164), html-metadata-context.test.ts (66 lines, :56)
# check-gates-registry: class defs main=0 verify=0; lib classifyTestFile defs verify=1; check-gates occurrences verify=2 (import+call)
$ git show github/main:.github/workflows/ci.yml   # 1443/1447/1451/1455 ordering unchanged
```

（以上全部为本次只读实跑结果；未运行生成器、未改源码/生成物、未修改 W643 文档、未 push/合并/部署。）
