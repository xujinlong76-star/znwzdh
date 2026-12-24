# W150 · W128 提交切分的文档同步核对（2026-11-30）

> 产出：文档工程师。只读核对，未改代码、未改生成物、未 commit/push。
> 范围：把工作树在途改动按可迁提交批次归类，逐批列出应连带的文档 / 生成物；
> 特别核对 `docs/metrics.json` 与 `docs/docs-index.json` 是否必须随最后一批重出。
>
> **局限（如实声明）**：W128 的「8 段提交方案」原文在当前工作区、群聊（全员发布群）、
> 我的对话历史、总管记忆、会话搜索中都未找到（`grep -rni "W128|八段|8 段提交" docs deliverables` → 0；
> `read_group_chat 全员发布群 query=W128` → Nothing；`bot_recall 总管 W128` → 无命中）。
> 因此下表**不是对 W128 原文的逐条复述**，而是依据工作树 65 项在途文件的实际类别 +
> 生成器的判据（`gen-docs-metrics.mjs:172-208`、`gen-docs-index.mjs:395-416`）推导的
> 「8 类改动 → 文档同步」对照。若 W128 的分段边界与此不同，请以 W128 原文为准，
> 本文的判据部分（哪些文件动、哪些生成物必须重出）仍然成立。

---

## 0. 证据（命令原文 + exit code + 输出）

HEAD：`git log -1 --format='%H %ad %s'` → `d8bf8eaf3b3ca8247c86282f6169a23cc1598979 2026-11-29T20:45:51+08:00 fix(seed): 3 个网络小说站点的 categorySlug 改到注册表叶子 web-novels-reading`。
工作树：`git status --porcelain` → 65 项（M 与 ?? 合计）。

`node scripts/gen-docs-metrics.mjs --check` → **exit 0**：
```
[docs-metrics] ✅ 数字在容差内：51190 行 api / 389 路由 / 2016 测试文件
[docs-metrics] 提示：以下计数较基线增长（正常演进，重跑生成即可刷新基线）：testFiles 2013→2016、docsMd 129→135、apps/web-overlay/src.lines 286471→286678、packages/store/src.lines 29426→29436、scripts.files 265→268、scripts.lines 63138→63550
```
（同命令在本轮早些时候（10:02）跑过一次，输出 testFiles 2015 / docsMd 131 / overlay 286664 / scripts.lines 63157；
并行会话持续落盘导致数字增长——这本身就是「最后一批后必须重出」的直接证据。）

`node scripts/gen-docs-index.mjs --check` → **exit 0**：
```
[docs-index] ✅ --check 通过：docs/ 下 131 份 .md 全部已登记；deliverables/ 20 份报告 / 15 个子目录；scripts/ 51 个 check-*.mjs。
```
（注：10:02 首次跑时也是 131；metrics 提示的 docsMd 129→135 是**磁盘**口径，
docs-index 的 131 是它自己登记的 .md 集合口径；两者口径不同，不矛盾。）

基线值（docs/metrics.json）：`generatedAt=2026-11-29T14:56:45.061Z`(:3)、
`bffRoutes=58`(:40)、`pages=95`(:41)、`testFiles=2013`(:42)、`tables=55`(:47)、
`ci.jobs=13`(:49)、`docsMd=129`(:53)、overlay lines=286471(:11)、store lines=29426(:19)、scripts lines=63138(:31)。

---

## 1. 判定原则（来自生成器，不猜）

- `gen-docs-metrics.mjs:179-184`：结构性数字 = `tables` / `ci.jobs` / `pages` / `bffRoutes`，
  **任何变化都判红**，文档必须同步。
- `:185-193`：规模数字 = `restRoutes` / `testFiles` / `docsMd` / 各 source 的 files+lines，
  回退 >10% 判红，**增长只提示**，忽略 generatedAt。
- `gen-docs-index.mjs:400-405`：磁盘 docs/ 下每一份 .md 必须已登记，缺一份即 exit 1；
  `:407-415` counts 必须与数组长度一致。
- 结论：**只有改动触及结构性数字（新页面/新 BFF 路由/新表/CI 作业数变化）时，metrics.json 才是"必须"重出；
  纯规模增长可以选择性重出（推荐随最后一批重出以刷新基线）。docs-index.json 则在任何 docs/ 下新增 .md 时必须重出。**

---

## 2. 逐批「改动 → 文档同步」对照表

> 分段按工作树实际文件类别推导（W128 原文缺失，见开头声明）。
> 列「文档/生成物动作」中「重出」= 跑生成器，禁止手改。

| 批次 | 在途改动（工作树实例） | 触及的结构性/规模字段 | 必须连带文档/生成物 |
|---|---|---|---|
| 1. typecheck 阻塞前置 | `scripts/gen-docs-index.mjs`、`scripts/verify.mjs`、`scripts/prepush-gates.mjs(.test.ts)`、`scripts/gates.json`、`AGENTS.md` | `scripts.files` +3、`scripts.lines` +412（规模）；CI jobs 若改 ci.yml 才动 | 无结构性变化；随最后一批重出 metrics 即可；`docs/wiki/09-run-and-test.md` 仅在脚本命令用法变化时同步（本批未改命令契约） |
| 2. 5 条真缺陷修复（假反馈 / 两条伪守卫 / 来源标签错归类 / seed-data 断链） | `apps/api/src/routes/site-reports.ts`、`apps/api/test/verify-api.test.ts`、`packages/core/src/rest-responses.ts`、`apps/web-overlay/src/lib/site-report.ts`、`scripts/check-pseudo-guards.mjs`、多处 test | `testFiles` +3（规模）、api lines（规模） | 无结构性；若 API 契约/响应形状变了须同步 `docs/wiki/02-api.md` 与 REST 契约生成物（契约先行红线）——本批表象是 bug 修复，需后端确认是否触及契约 |
| 3. 收藏可达性小批（搜索卡一键收藏 / /ask 入口 / 首访埋点） | `apps/web-overlay/src/app/search/search-results.tsx`、`src/components/search-palette.tsx`、`site-card.tsx`、`site-peek-dialog.tsx`、`src/lib/site-report.ts`、对应 test | 若 `/ask` 是 `page.tsx` 会动 `pages`；目前工作树只见 route 组件改动，未见新 `page.tsx` | 若新增 `/ask` 页面：`pages` 结构性变化 → metrics 必须重出；`docs/wiki/03-web.md` 补入口说明；若只是卡片交互则无文档动作 |
| 4. 字号治理 / 设计 token | `apps/web-overlay/src/styles/globals.css`、`docs/DESIGN-SYSTEM.md`、design spec 新增 | docsMd +1（规模） | 新增的 `docs/specs/SPEC-字号治理-2026-11-30.md` 是 docs/ 下新 .md → **docs-index.json 必须重出**；DESIGN-SYSTEM.md 由设计师自己维护（所有权归设计，文档只核对不代改） |
| 5. 零引用清理 / 契约收敛 B13 | `apps/web-overlay/src/lib/rest-contracts.generated.ts`、`packages/core/src/rest-responses.ts`、测试 | 无结构性字段变化 | 契约文件是生成物 → 由 `pnpm gen:rest-contracts` 重出（属代码契约，需架构师确认）；`docs/wiki/02-api.md` 若引用契约字段须同步；文档侧不手改生成物 |
| 6. SEO 现行口径同步 + 缺口台账（本次已完成，独立于 W128） | `docs/seo/CURRENT.md`（已改）、`docs/seo/SEO-DEEP-RESEARCH-PLAN-2026-11-30.md`（新增）、`scripts/indexnow.yml`（新增 workflow 未入 ci.yml） | docsMd +2（规模）；若 indexnow.yml 是文件而非 ci.yml 内 job，`ci.jobs` 不变 | 新增 2 份 docs/.md → **docs-index.json 必须重出**（当前 `--check` 仍绿说明已被登记或从磁盘口径外；提交前以重出后 check 为准） |
| 7. ADR / 规格新增 | `docs/adr/ADR-PG-VECTOR-REHYDRATE.md`、`docs/design/feedback-report-spec-2026-11-30.md`、`docs/specs/*` 新增 | docsMd +N（规模）；ADR 不改结构性 | **docs-index.json 必须重出**；`docs/adr/README.md` 索引由架构师维护（ADR 归架构师，文档不动） |
| 8. 最后一批：生成物刷新 + 收口 | 以上全部提交完成后 | 所有规模字段的最终值 | **metrics.json 与 docs-index.json 都必须重出**：`node scripts/gen-docs-metrics.mjs` + `node scripts/gen-docs-index.mjs`，然后两 `--check` 必须 exit 0；生成物与代码同批提交，避免"提交后文档漂移" |

---

## 3. 用户的问题：metrics.json / docs-index.json 要不要随最后一批重出？

**要，两个都要。**

- `docs-index.json`：只要前面任一批新增了 `docs/**` 下的 .md（当前新增至少 3 份：规格、SEO 研究、ADR，外加 design spec），
  `gen-docs-index.mjs:400-405` 就会把"未登记的 .md"判红。当前 `--check` exit 0 说明工作树的索引已被某次生成覆盖，
  但**提交时若分批提交而索引只在最后一批重出，中间批次会短暂红**——建议每批新增 docs/.md 时同批重出索引，
  或把所有 docs 新增集中在最后一批并一次重出。
- `metrics.json`：结构性字段（pages/bffRoutes/tables/ci.jobs）任一变化即红。当前工作树有 `page.tsx` 新增（磁盘 99 vs 基线 95，
  但生成器口径可能排除 build 产物；以生成器 `--check` 为准——当前仍绿，说明结构性未变），
  所以严格说只有规模增长（testFiles/docsMd/lines）时 metrics 是"可选重出"。但规模基线已落后 3 天、
  提示行每次都打印，推荐在最后一批**主动重出刷新基线**，否则下次有人删几个测试文件触发 >10% 回退判红时，
  基线本身已经是错的。
- **禁止手改**：两文件只跑生成器重出（`node scripts/gen-docs-metrics.mjs`、`node scripts/gen-docs-index.mjs`），
  重出后立刻 `--check` 复验并把生成物 diff 一起提交。

---

## 4. 完成判定（给后续提交者）

1. 每个新增 `docs/**/*.md` 的批次：`docs-index.json` 已重出或集中在最后一批，最终 `node scripts/gen-docs-index.mjs --check` exit 0。
2. 最后一批：`node scripts/gen-docs-metrics.mjs` 后紧跟 `node scripts/gen-docs-metrics.mjs --check` exit 0，且提示行消失或仅剩真实增长。
3. 结构性变化（新页面 / BFF 路由 / 表 / CI job）的提交：同批包含 metrics 重出，不得留到"下次"。
4. 全程无手改 `metrics.json` / `docs-index.json` / `rest-contracts.generated.ts`；生成物只由各自生成器产出。
5. 跨所有权（ADR 归架构师、契约归架构师、docs/wiki/02-api.md 涉 API 变更）先 @ 对应角色，不由文档 Bot 代改。
