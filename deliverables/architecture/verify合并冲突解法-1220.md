# verify 合并 main 三处冲突解法（2026-12-20）

> 性质：只读核对 + 可执行解法文档；不改源码、不改迁移、不 push、不部署。
> 证据时点：2026-12-20 16:40–17:05（Asia/Shanghai）。
> 基线（实跑）：`github/main` = `a231a70d58e02e335696d20b3c29a6f503d257f8`（worktree 创建时；与 `53885bc6d` 相比本文件涉及的 5 个目标文件无 diff）；verify = `consolidate/verify-1219` HEAD `da7bb8012b62e65a9eb837a016c415e7d34f9e6a`；verify 的 `origin/main` = `e99045dcb63f8a2aa6be0af4bac8f40a790278c0`。
> 提交数实测：`git rev-list --count e99045dcb..HEAD`（verify）= `61`；`git rev-list --count e99045dcb..github/main` = `76`（工单背景写“59 笔独有”为旧时点，以本实测为准）。
> 隔离 worktree：`C:/Users/88/Desktop/web/wt-arch-verify-merge-1220`；分支 `docs/arch-verify-merge-conflict-1220`（基于 github/main）。

## 1. `apps/api/src/hotlist/sources.ts` 并集解法

### 冲突面（实跑）
- 文件规模：main `444` 行 / verify `517` 行；相对基线 `git diff --stat`：main `+68`，verify `+141`。
- 同一位置双侧都新增了 HTML 实体解码 helper：
  - main `apps/api/src/hotlist/sources.ts:75-77` `HOT_TITLE_ENTITIES`，`:78-90` `decodeHotTitle`，`:92-103` `cleanHttpUrl`。
  - verify `apps/api/src/hotlist/sources.ts:75-82` `HOT_TITLE_ENTITIES`，`:83-95` `decodeHotTitle`，`:334-347` `cleanStackOverflowUrl`。
  - 两份 `decodeHotTitle` 的正则和实体表完全等价（`/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi`），只有注释/排版不同。
- 源注册表在同一插入点（`zhihu` 之后）双侧追加：
  - main：`:373-383` `id: "hackernews"`（`parseHackerNews`，`headers: { Accept: "application/json" }`）。
  - verify：`:424-435` `id: "stackoverflow"`、`:436-446` `id: "github"`、`:447-456` `id: "v2ex"`（`parseStackOverflow` / `parseGithub` / `parseV2ex`；SO `Accept: application/json`，github/v2ex `User-Agent: BROWSER_UA`）。
- 结论：文本冲突（helper 块 + zhihu 后插入点），语义是 append-only 源注册表（`HOTLIST_SOURCES: readonly HotlistSourceDef[]`），可无损并集。

### 并集落地步骤（可直接执行）
1. **helper 只留一份**：保留一份 `HOT_TITLE_ENTITIES` + `decodeHotTitle`（等价实现，选任一排版），删除另一处重复定义；建议用 main 的紧凑写法或 verify 的注释版均可，函数体保持 `export` 不涉及的内部函数。
2. **两个 clean 函数都留**：保留 main 的 `cleanHttpUrl`（`:92-103`）和 verify 的 `cleanStackOverflowUrl`（`:334-347`），都放在 `decodeHotTitle` 之后、`toHotValue` 之前或原各自的解析器附近（两者互不依赖）。
3. **解析器并集**：保留 `parseHackerNews`（main）与 `parseStackOverflow` / `parseGithub` / `parseV2ex`（verify）。
4. **源注册表并集**：在 `zhihu` 条目之后、`kuaishou` 之前，按固定顺序放 4 个新源（顺序固定便于测试与 UI 稳定，实际顺序无契约限制）：
   `hackernews`（main 原文） → `stackoverflow`（verify 原文） → `github`（verify 原文） → `v2ex`（verify 原文） → `kuaishou`（原有）。
5. **测试/夹具并集**（双侧同文件改动，需手工并集，不取单侧）：
   - 夹具保留双方新增：`apps/api/test/fixtures/hotlist/hackernews.json`（main）+ `github.json` / `stackoverflow.json` / `v2ex.json`（verify）。
   - `apps/api/test/hotlist-sources.test.ts`：保留 main 的 hackernews 用例与 verify 的 github/stackoverflow/v2ex 用例；源 id 列表断言取 4 源并集（`hackernews` + `stackoverflow` + `github` + `v2ex`）；共享 helper 只留一份。
   - `apps/api/test/hotlist-brief.test.ts`：保留 main 的 `["hn.algolia.com","hackernews.json"]` 与 verify 的 `api.stackexchange.com`/`github.com`/`v2ex.com` 夹具映射及断言，去重 `byId` 等公共代码。
   - verify 新增的 `apps/api/test/hotlist-stackoverflow.test.ts` 保留。
6. **合并后验证**：
   - `git diff --check`（无冲突标记/空白错误）
   - `node node_modules/vitest/vitest.mjs run apps/api/test/hotlist-sources.test.ts apps/api/test/hotlist-brief.test.ts apps/api/test/hotlist-stackoverflow.test.ts --reporter=dot` → exit 0
   - `git grep -n "function decodeHotTitle" -- apps/api/src/hotlist/sources.ts` → 恰好 1 处。

## 2. `scripts/core-mirrors.json` 分类分歧 → 统一口径

### 现状（实跑 JSON 解析）
| 维度 | main（a231a70d5） | verify（da7bb8012） |
| :--- | :--- | :--- |
| verbatim / adapter / external / vendored | 14 / 4 / 1 / 3 | 14 / 2 / 3 / 3 |
| adapter 成员 | layout-sync, html-text, html-metadata, diy-presets（L70/75/80/85） | layout-sync, diy-presets（L70/75） |
| external 成员 | plugin-manifest（L93） | plugin-manifest, html-metadata, html-text（L83/89/95） |
| 生成器口径行数（去尾换行） | 127 | 129 |

### 统一口径：**external 3 项、adapter 2 项（14/2/3/3，129 行）**
- 理由：① W619 裁定 + W624 已按「已有独立 parity 测试」登记为 external；② `html-text` / `html-metadata` 已有 `apps/web-overlay/test/plugin-similar-degrade.test.ts:162-164` 字节钉住，`html-metadata-context.test.ts:48-58` 也有 parity；`external` 段语义正是“已有独立 parity 守门，不重复造闸门”；③ `scripts/lib/core-mirror.mjs:228-238 registeredMirrorPairs()` 已把 `external` 的 `source->target` 纳入登记，`check-core-mirrors.mjs` 反向扫描不会误报；④ `sync-core-mirrors.mjs:70/83` 的 `--check` 与写盘只遍历 `manifest.verbatim`，external 不参与同步，无副作用。

### 落地步骤
1. `scripts/core-mirrors.json`：采用 verify HEAD 的 `external` 段原文（`plugin-manifest` + `html-metadata` + `html-text`，含 source/target/why），并删除 main 中 `adapter` 里的 `html-text`（L74-79）与 `html-metadata`（L80-84）两条；`adapter` 只保留 `layout-sync`、`diy-presets`。结果与 verify HEAD 的 129 行文件一致。
   - 合并后的 `external` 关键字段：
     - `html-metadata`: `source=packages/core/src/html-metadata.ts`, `target=apps/web-overlay/src/lib/server/html-metadata.ts`
     - `html-text`: `source=packages/core/src/html-text.ts`, `target=apps/web-overlay/src/lib/html-text.ts`
     - `plugin-manifest`: 原样保留。
2. 同步文档表：`docs/CODEBASE_OVERVIEW.md:134-139` 镜像表在 main/verify 两边都停在旧口径（verbatim 13 个旧名单、adapter 2、external 仅 plugin-manifest、无 vendored 行）。改用 root 分支 `cf4852d` 的 `docs/CODEBASE_OVERVIEW.md:132-139` 原文：verbatim 14 个新名单、adapter 2、external 3 项（含 `plugin-similar-degrade.test.ts:162-164`）、vendored 3 项。
3. 合并后验证：
   - `node -e "JSON.parse(require('fs').readFileSync('scripts/core-mirrors.json','utf8')); console.log('JSON_OK')"` → `JSON_OK`
   - `node scripts/check-core-mirrors.mjs` → exit 0（无未登记/漂移）
   - `node scripts/sync-core-mirrors.mjs --check` → exit 0（只校验 14 个 verbatim）
4. 回滚：若裁定改回 adapter 方案，恢复 main 的 adapter 两条、删 external 两条、文档表改回 adapter 4/external 1；零数据/迁移影响。

## 3. `scripts/check-gates-registry.mjs` 双方守卫合并

### 两侧各自新增（实跑 diff）
- **main**（`scripts/check-gates-registry.mjs:96-135`）：新增 `emptyTests`、`ASSERT_RE = /\b(?:it|test)\s*\(/`；对存在的测试文件读文本，无 `it/test(` 则进 `emptyTests`；`problems.push(...emptyTests)`；成功文案改为 `登记的测试文件全部存在且有断言`。
- **verify**（`scripts/check-gates-registry.mjs`）：第 18 行 import `classifyTestFile`；L99-116 新增 `mirrorEnvMissing`，用 `classifyTestFile(test, REPO_ROOT)` 判定 `mirror-env-missing`（不判红，仅提示跑 `node scripts/generate-web-mirror.mjs`），其余非 exists 仍进 `missingTests`；并在 `scripts/lib/gates-registry.mjs:20` 增加 `existsSync`/`resolve` import、`:129` 起新增 `export function classifyTestFile(test, rootDir)`（`:131-136` 逻辑：目标存在 `exists`；`apps/web/*` 且 overlay 源存在 `mirror-env-missing`；否则 `missing`）。main 未改 `scripts/lib/gates-registry.mjs`，直接保留 verify 的该段即可。

### 合并点（保留双方逻辑）
1. 保留 verify 的 import：`import { classifyTestFile, reviewGates, testFilesOf, validateRegistry } from "./lib/gates-registry.mjs";`
2. 将 main 的“空文件/无断言”检查并入 verify 的循环（建议最终代码）：
```js
const missingTests = [];
const emptyTests = [];
const mirrorEnvMissing = [];
const ASSERT_RE = /\b(?:it|test)\s*\(/;
for (const gate of registry.gates) {
  for (const test of testFilesOf(gate)) {
    const cls = classifyTestFile(test, REPO_ROOT);
    if (cls === "mirror-env-missing") {
      mirrorEnvMissing.push(test);
      continue;
    }
    if (cls !== "exists") {
      missingTests.push(`门禁「${gate.name}」登记的测试文件不存在：${test}`);
      continue;
    }
    const abs = resolve(REPO_ROOT, test);
    let text = "";
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      // 存在但读不了：按空文件处理，同样不能算「有测试」
    }
    if (!ASSERT_RE.test(text)) {
      emptyTests.push(`门禁「${gate.name}」登记的测试文件没有断言（it/test）：${test}`);
    }
  }
}
if (mirrorEnvMissing.length > 0) {
  console.log(`${P}⚠️ 环境缺失：apps/web 有 ${mirrorEnvMissing.length} 个镜像测试文件未生成（未 vendor）——`);
  console.log(`   ${[...new Set(mirrorEnvMissing)].join("、")}`);
  console.log(`   这是环境前置不是清单缺陷：跑 node scripts/generate-web-mirror.mjs（pnpm mirror:web）后复查。`);
}
problems.push(...missingTests, ...emptyTests);
```
   语义对照：`mirror-env-missing` 仅对 `apps/web/*` 且 overlay 源存在时触发，跳过断言检查且不判红（verify）；真正 `missing` 仍红（verify）；`exists` 必须含 `it(`/`test(` 断言（main），读失败按空文件处理（main）。
3. 保留 main 成功文案 `登记的测试文件全部存在且有断言`；保留 verify 的镜像环境缺失提示块。
4. 测试合并：`scripts/check-gates-registry.test.ts` 双侧都改（main `+25/-1`、verify `+161/-1`），需并集保留两组用例（main 的空测试/无断言拦截 + verify 的 mirror-env-missing 分类/提示）；`scripts/lib/gates-registry.mjs` 保留 verify 的 `classifyTestFile` 改动（含 `scripts/check-gates-registry.test.ts` 若 import 了它）。
5. 合并后验证：`node scripts/check-gates-registry.mjs` → exit 0；`node node_modules/vitest/vitest.mjs run scripts/check-gates-registry.test.ts --reporter=dot` → exit 0。

## 4. CI 全量重出生成物顺序（禁止只补一行）

### CI 现有顺序事实（`.github/workflows/ci.yml`）
- `:1443` `node scripts/gen-docs-metrics.mjs --check`
- `:1447` `node scripts/gen-file-index.mjs --check`
- `:1451` `node scripts/gen-docs-index.mjs --check`
- `:1455` `node scripts/check-generated-consistency.mjs`

### 合并后一次性重出顺序（按依赖链）
1. `node scripts/gen-docs-metrics.mjs`（先出 `docs/metrics.json`；`gen-file-index.mjs:81` 要读它）
2. `node scripts/gen-file-index.mjs`（按所有已跟踪文件行数写 `docs/CODEBASE_FILE_INDEX.md`）
3. `node scripts/gen-docs-index.mjs`（登记文档索引与计数）
4. `node scripts/check-generated-consistency.mjs`（三份生成物互相校验）
复验（与 CI 同口径）：
`node scripts/gen-docs-metrics.mjs --check && node scripts/gen-file-index.mjs --check && node scripts/gen-docs-index.mjs --check && node scripts/check-generated-consistency.mjs`，全部 exit 0；如仓库另有 `check:generated`（`node scripts/check-generated-all.mjs`）按同轮跑。

### 为什么不能只补 `core-mirrors.json` 一行（实跑全量比对）
- 本地 main 分支语义树 `cf4852d`（`docs/CODEBASE_FILE_INDEX.md` 记录 `scripts/core-mirrors.json` = 117，`:5530`）全量 5631 行对比：**28 处**行数漂移（含 `scripts/core-mirrors.json` 117→129，及 `apps/api/src/metrics.ts` 946→998、`apps/api/src/routes/search.ts` 365→405、`docs/CODEBASE_OVERVIEW.md` 573→574、`docs/docs-index.json` 1690→1708、`navigation.json` 22275→22445、`packages/store/src/migrations/schema-migrations.ts` 1002→1019 等 27 处）。
- verify HEAD `da7bb8012` 的 `docs/CODEBASE_FILE_INDEX.md` 全量 5373 行对比：**5 处**漂移（`apps/api/src/routes/archive.ts` 450→454、`apps/web-overlay/test/mobile-touch-targets.test.ts` 523→527、`apps/web-overlay/test/touch-hit-area-guard.test.ts` 52→54、`apps/web-overlay/test/touch-target-residue-1216.test.ts` 43→61、`docs/metrics.json` 63→62）——verify 最后两笔提交改了行数但未重出。
- 结论：合并后必须在 CI/一次性重出链中整链重出（不可手改任何生成物；`gen-file-index` 只重出该文件会留下其余 27 处/5 处红）。

## 5. 执行顺序与回滚
1. 先解 `apps/api/src/hotlist/sources.ts`（helper 去重 + 4 源并集 + 双侧测试并集），跑 3 个 hotlist 测试文件。
2. 再定 `scripts/core-mirrors.json` → 统一 external 3 / adapter 2，同步 `docs/CODEBASE_OVERVIEW.md:134-139` 镜像表；跑 `check-core-mirrors` 与 `sync-core-mirrors --check`。
3. 再合 `scripts/check-gates-registry.mjs` + `scripts/check-gates-registry.test.ts` + `scripts/lib/gates-registry.mjs`（保留 verify `classifyTestFile`），跑检查与测试。
4. 最后在合并后树跑全量重出四链（第 4 节顺序），再跑四链 `--check` 与 `check:generated`。
5. 回滚：三处冲突均为代码/注册表文档层可逆改动（无 schema/migration/DB 数据变更）；回退合并冲突解法与生成物重出提交即可恢复 main 行为。

## 6. 证据命令与关键输出（实跑）

```
$ git rev-parse github/main
a231a70d58e02e335696d20b3c29a6f503d257f8
$ git -C C:/Users/88/Desktop/web/web-consolidate-1219-verify rev-parse HEAD
da7bb8012b62e65a9eb837a016c415e7d34f9e6a
$ git diff --stat e99045dcb..HEAD -- apps/api/src/hotlist/sources.ts   # verify
 apps/api/src/hotlist/sources.ts | 141 ++++++++++++++++++++++++++++++++++++++++
$ git diff --stat e99045dcb..github/main -- apps/api/src/hotlist/sources.ts   # main
 apps/api/src/hotlist/sources.ts |  68 +++++++++++++++++++++++++++++++++
# main core-mirrors.json: verbatim=14 adapter=4 external=1 vendored=3, 生成器口径 127 行
# verify core-mirrors.json: verbatim=14 adapter=2 external=3 vendored=3, 生成器口径 129 行
# check-gates-registry main: L101-123 emptyTests/ASSERT_RE；verify: L18 import classifyTestFile, L99-116 mirrorEnvMissing
# scripts/lib/gates-registry.mjs verify: L20 imports, L129 classifyTestFile
$ git show github/main:.github/workflows/ci.yml | sed -n '1443,1456p'
1443: run: node scripts/gen-docs-metrics.mjs --check
1447: run: node scripts/gen-file-index.mjs --check
1451: run: node scripts/gen-docs-index.mjs --check
1455: run: node scripts/check-generated-consistency.mjs
```

（文档内所有行号/计数均来自本次只读 `git show`/`git diff --stat`/全量行数比对实跑；未运行任何生成器、未修改源码/生成物、未 push、未部署。）
