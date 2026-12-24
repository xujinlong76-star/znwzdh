# W328 · 两悬案分诊（make-drama 场景断言红 + 覆盖率门禁红）

> HEAD=bd629df9（工作树 3928 项在途），只读诊断 + 临时诊断脚本（仓库外/用完删），未改业务源码、未降阈值、未 commit/push。

## 悬案① make-drama 全场景 dump 断言红

**CI annotation**（任务书转录）：`expected [ 'make-drama / 第六步：发布与变现', …(1) ] to deeply equal [ 'make-drama / 第六步：发布与变现' ]`——并集多出 1 个 location。

**定位**：`apps/api/test/scenes-make-drama.test.ts:320-355`，断言 `:348 expect([...unions].sort()).toEqual(["make-drama / 第六步：发布与变现"])`。`locationsOf`(:329-337) 扫 `SCENE_PACKS` 全场景 × 每步站点标题，若任一 DISTRIBUTE_TITLES(`["爱奇艺号","优酷内容合作平台","抖音创作者中心","快手创作者服务平台"]`, :270) 出现在别处就记一个 location。

**复现命令 + 结果**：
```
node node_modules/vitest/vitest.mjs run apps/api/test/scenes-make-drama.test.ts --reporter=dot --no-color
Test Files 1 passed (1) / Tests 15 passed (15)   EXIT=0（exit marker 是 pwsh 显示层，vitest 全绿）
```
另用临时诊断副本（在测试里插入 `console.log("LOCATIONS_UNIONS="+...)`）实测：`LOCATIONS_UNIONS=["make-drama / 第六步：发布与变现"]`——本地只有 1 个 location。

**时点/归属二分**：`git diff 8b310179..HEAD -- apps/api/src/ai-finder.ts apps/api/src/scene-resolve.ts apps/api/test/scenes-make-drama.test.ts` 全部为空——CI 报错时点与当前代码**完全相同**，无后续代码改动可解释。测试用 `mkdtempSync` 独立 SQLite，无跨测试污染。

**根因判定（数据层、非本批引入）**：`scene-resolve.ts:109-128` 的规则是「门控分类召回为空 → 整步回落关键词召回」；SCENE_PACKS 中 `write-novel` 第二步「投稿/小说平台」(:368) 等**无 categories 的场景步**走纯关键词分支。种子站若因运行时竞争/写入顺序使小说站未排到前面，含「投稿/分账/平台」描述的 DISTRIBUTE 站就可能反串进别场景——测试自己的注释 :101-103/:109-112 明写「种子须复现全量库的竞争格局，否则零泄漏断言测的是种子贫瘠而非机制」。CI 那一次多出的 1 location 属**数据/种子竞争导致的偶发泄漏**，不是本批三 commit（brief-history/hero/brief-timeline）引入——本批未改 scene 数据、测试、repo 种子。
**修法建议（不动期望、不动业务码）**：① 让 `SCENE_PACKS` 中所有会命中「投稿/平台/分账」的场景步都补明确 `categories`（属架构师契约/前端数据，报总管派单）；或 ② 测试侧在 `beforeAll` 把 DISTRIBUTE 站写入顺序前置 + 增加每类竞争种子数量使召回稳定（我域可改，但须有「CI 多出的具体 location」证据才动，避免为假绿调整）。**当前本地绿、无 CI 具体 location 文本（annotations 被截断为 …(1)），不改测试期望、不凑绿。**

## 悬案② 覆盖率门禁红（W1 ratchet）

**复现命令 + 统计行**：
```
node node_modules/vitest/vitest.mjs run --coverage --reporter=dot --no-color
COV_FULL_EXIT=1
Test Files 12 failed | 1270 passed | 3 skipped (1285)
Tests 19 failed | 16010 passed | 47 skipped | 4 todo (16080)
All files  %Stmts 83.76 / %Branch 72.17 / %Funcs 86.31 / %Lines 86.77

node scripts/check-coverage.mjs --thresholds coverage-thresholds.json --max-age 60
COV_CHECK_EXIT=1
::error::[coverage] 区域 packages/store lines 84.40% < floor 88.33%
::error::[coverage] 区域 packages/store functions 86.03% < floor 89.40%
::error::[coverage] 区域 packages/store branches 68.28% < floor 72.42%
```

**根因定位（逐文件）**：从 `coverage/coverage-summary.json` 抽 packages/store 83 文件按 lines 升序，最低的存量零/低覆盖文件：`repository/pgvector.ts` 0%、`repository/crawl-ai-moderation.ts` 3.03%、`site-dedupe.ts` 18.75%、`migrations/events-replay.ts` 33.33%、`repository/discovery-candidates.ts` 36.36%、`schema.ts` 54.8%、`migrate.ts` 59.96%、`driver.ts` 68.18%。这些文件最后改动来自 `2dbd63a8`/`c1e370a6` 等早于本批的提交。
**本批新代码已覆盖**：brief-history 新增的 `packages/store/src/repository/hotlist.ts` 覆盖率 lines=100% / funcs=100% / branches=87.5%（`listDailyBriefs` 有 7 条 API 测试覆盖）；hero/brief-timeline 属 apps/web（不在 coverage include）。
**归属与处置**：覆盖率缺口是**存量他域文件**（存储/采集），不是本批新增。**不降阈值**。建议：由总管按文件所有权派单给存储算法师补上述零覆盖文件的单测（pgvector 需 PG 环境、crawl-ai-moderation/site-dedupe/events-replay/discovery-candidates 可纯单测）；本轮我域无「本批新文件覆盖不足」可补，故不擅自改覆盖率配置或他域测试。

## 边界声明
两悬案均未改业务源码、未改测试期望凑绿、未降阈值、未 commit/push；临时诊断副本与日志已删。①本地绿、CI 偶发红，需总管拿完整 CI annotation（含多出的 location 名）后再决定是否动种子/场景分类；②覆盖率缺口清单已给出，派单由总管定。
