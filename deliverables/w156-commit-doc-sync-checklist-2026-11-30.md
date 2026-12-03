# W156 · W128 提交切分的文档同步执行清单（2026-11-30）

> 产出：文档工程师。只读核对；产出仅本文件（deliverables/），未改代码、未改生成物、未 commit/push。
> W150 已出过同主题的「核对报告」，本份按 W156 验收要求改成**四列可照做清单**。

## 局限（如实声明）

W128 的「8 段提交方案」原文在当前工作区、群聊、我的对话、总管记忆、会话搜索均不可得
（本轮 `grep -rni "W128|8 段提交|八段" docs deliverables` 只命中我自己上一轮的 W150 报告；
`read_own_chat query="W128 8 段 提交方案 切分"` → 只有工作单本身）。
因此下表段号是**按工作树在途文件的实际类别推导的 8 类提交批次**，不是 W128 原文逐段复述。
判据部分（哪些文件动、哪份生成物必须重出、命令与验证）独立成立；分段边界请以 W128 原文为准。

## 当前证据（命令原文 + exit code + 输出）

```
$ node scripts/gen-docs-metrics.mjs --check
[docs-metrics] ✅ 数字在容差内：51190 行 api / 389 路由 / 2016 测试文件
[docs-metrics] 提示：以下计数较基线增长（正常演进，重跑生成即可刷新基线）：testFiles 2013→2016、docsMd 129→136、apps/web-overlay/src.lines 286471→286664、packages/store/src.lines 29426→29436、scripts.files 265→267、scripts.lines 63138→63492
metrics_check_exit=0

$ node scripts/gen-docs-index.mjs --check
[docs-index] ❌ --check 未通过（2 项）：
  - 新增 .md 未登记：docs/QA-收藏可达性测试计划-W147.md
  - counts.docsMdDisk=135 与磁盘实测 136 不符
  修法：node scripts/gen-docs-index.mjs（重新生成）后连同新增文档一起提交。
index_check_exit=1
```
`Get-Item docs/QA-收藏可达性测试计划-W147.md` → LastWriteTime 2026/11/30 13:41:10、5303B；
磁盘 docs/*.md 实测 136。这是**正在发生的真实漂移**：测试工程师刚落的新文档没进索引，
正好证明「docs 新增必须同批重出 docs-index.json」。metrics 基线 `docs/metrics.json:3`
generatedAt=2026-11-29T14:56:45.061Z，testFiles=2013(:42)、docsMd=129(:53)。

判据出处：`gen-docs-metrics.mjs:179-184`（结构性 tables/ci.jobs/pages/bffRoutes 任一变即红）、
`:185-198`（规模回退>10%红、增长只提示）；`gen-docs-index.mjs:400-405`（docs 下新 .md 未登记即红）、
`:407-415`（counts 与数组长度一致）。

---

## 执行清单（提交段号 | 要更新的文档/生成物 | 更新命令 | 验证命令）

| 提交段号（按 W128 分段实际类别） | 要更新的文档/生成物 | 更新命令（照做） | 验证命令（exit 0 才算完成） |
|---|---|---|---|
| 段1 · typecheck 阻塞前置与脚本治理 | 无生成物必改；仅当脚本命令用法变化才同步 `docs/wiki/09-run-and-test.md` 对应脚本表 | 无（脚本改动进 `scripts.lines` 规模计数，随末批重出 metrics） | `node scripts/gen-docs-metrics.mjs --check`（结构字段不变则 0） |
| 段2 · 5 条真缺陷（假反馈/伪守卫×2/来源标签错归类/seed-data 断链） | 若 API 响应形状变化：`docs/wiki/02-api.md` + REST 契约（契约属架构师，@ 确认后由 `pnpm gen:rest-contracts` 出） | `pnpm gen:rest-contracts`（仅契约变化时） | `pnpm check:rest-contracts` |
| 段3 · 收藏可达性小批（搜索卡一键收藏 / /ask 入口 / 首访埋点） | 若新增 `/ask` 为 `page.tsx`：`pages` 结构性变 → **metrics.json 本批必须重出**；`docs/wiki/03-web.md` 补入口说明（只在真新增页面时） | `node scripts/gen-docs-metrics.mjs`（仅当 pages 变） | `node scripts/gen-docs-metrics.mjs --check` |
| 段4 · 字号治理 / 设计 token | 新增 `docs/specs/SPEC-字号治理-2026-11-30.md`、`docs/design/feedback-report-spec-2026-11-30.md` → **docs-index.json 必须重出** | `node scripts/gen-docs-index.mjs` | `node scripts/gen-docs-index.mjs --check` |
| 段5 · 零引用清理 / 契约收敛 B13 | `apps/web-overlay/src/lib/rest-contracts.generated.ts` 是契约生成物，由架构师侧 `pnpm gen:rest-contracts` 重出；文档侧不手改 | `pnpm gen:rest-contracts`（架构师授权后） | `pnpm check:rest-contracts` |
| 段6 · SEO 现行口径 + 缺口台账（已完成） | `docs/seo/CURRENT.md`（已改）、`docs/seo/SEO-DEEP-RESEARCH-PLAN-2026-11-30.md`（新增）→ **docs-index.json 必须重出** | `node scripts/gen-docs-index.mjs` | `node scripts/gen-docs-index.mjs --check` |
| 段7 · ADR / 规格新增（含 QA 测试计划） | `docs/adr/ADR-PG-VECTOR-REHYDRATE.md`、`docs/QA-收藏可达性测试计划-W147.md` 等 → **docs-index.json 必须重出**；`docs/adr/README.md` 索引由架构师维护（ADR 归架构师） | `node scripts/gen-docs-index.mjs` | `node scripts/gen-docs-index.mjs --check` |
| 段8 · 最后一批：生成物刷新 + 收口（**metrics.json 与 docs-index.json 都在此批重出**） | `docs/metrics.json`（刷新 testFiles/docsMd/lines 基线）、`docs/docs-index.json`（登记全部新增 .md） | `node scripts/gen-docs-metrics.mjs && node scripts/gen-docs-index.mjs` | `node scripts/gen-docs-metrics.mjs --check && node scripts/gen-docs-index.mjs --check` |

## 关于「metrics.json / docs-index.json 是否随最后一批重出」——明确回答

**两个都要，且 docs-index.json 不能只等最后一批：**

- `docs-index.json`：**必须随最后一批重出**，而且**每个新增 `docs/**/*.md` 的批次都应同批重出**。
  当前 `gen-docs-index.mjs --check` 已 exit 1（`docs/QA-收藏可达性测试计划-W147.md` 未登记、
  counts 135≠136），就是「新增文档没同批重出索引」的实时证据。若把索引只在末批出，
  中间批次 CI 会一直红。
- `metrics.json`：**随最后一批重出**。结构性字段（pages/bffRoutes/tables/ci.jobs）任一变化
  的批次必须**当批重出**（不能等末批）；当前结构性未变、`--check` exit 0，
  但规模基线落后 3 天（testFiles 2013→2016 等），末批重出可刷新基线，
  避免日后规模回退 >10% 判红时基线本身失真。
- 两文件都**禁止手改**，只用上表命令经生成器产出。

## 完成判定

1. 上面四列清单逐段执行，每段「验证命令」exit 0 才进入下一段。
2. 末批后连跑 `node scripts/gen-docs-metrics.mjs --check` 与 `node scripts/gen-docs-index.mjs --check`，两者均 exit 0。
3. 全程无手改 `metrics.json` / `docs-index.json` / `rest-contracts.generated.ts`。
4. 涉 ADR / 公共契约 / `docs/wiki/02-api.md` 的变更先 @ 架构师与总管仲裁，文档 Bot 不越权代改。
