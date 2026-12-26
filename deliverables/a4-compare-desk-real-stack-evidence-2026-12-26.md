# A4 决策对比台真栈验证报告（合流 `main@429b06da5` + 缺陷 #1/#2 返修后）

- 结论：**PASS（待独立复核 & CI 全绿后方可推进合并；未合并、未部署）**
- 分支：`feat/compare-desk-a4-1226`（已合流 `main@429b06da5`，合流提交 `7f0e4c2a2`）
- 方案 B2 约束：`docs/metrics.json`、`docs/docs-index.json`、`docs/CODEBASE_FILE_INDEX.md` 与 `main@429b06da5` **零差异**（不带生成物进 PR）
- 仓内证据包：
  - 真实行程与双视口度量 JSON：[`deliverables/a4-compare-desk-evidence/real-stack-report.json`](./a4-compare-desk-evidence/real-stack-report.json)
  - webpack 分包与泄露扫描 JSON：[`deliverables/a4-compare-desk-evidence/payload-wp.json`](./a4-compare-desk-evidence/payload-wp.json)
  - 1920/390 真实构建截图（10 张）：[`deliverables/a4-compare-desk-evidence/screenshots/`](./a4-compare-desk-evidence/screenshots/)

---

## 一、两处阻断缺陷返修（TDD 先红后绿）

1. **缺陷 #2（`rel.site` 扁平契约不匹配）：**
   - 根因：真实 `GET /api/sites/:id/relations` 返回扁平关系行（无嵌套 `rel.site`），旧实现读 `rel.site` 导致失效目标过滤与 `statusVerified`/`reachabilityVerified` 恒失真，旧单测夹具用假 `rel.site` 掩盖了问题。
   - 修复：
     - `apps/web-overlay/src/lib/server/compare-desk-loader.ts`：新增 `loadRelationTargets`（上限 `COMPARE_DESK_MAX_RELATION_TARGETS = 8`），对 `alternative` 关系的 `targetSiteId` 经公开 `hubGetProbe('/api/sites/:targetId')` 实时补查并写入 `relationTargets`；
     - `apps/web-overlay/src/lib/compare-desk.ts`：移除全部 `rel.site` 读取，改读 `raw.relationTargets[targetId]`；缺失目标诚实标记 `statusSource: 'hub-unresolved'`（`statusVerified: false`，不再误称 `种子快照候选`）；
     - `apps/web-overlay/src/components/compare-desk-view.tsx`：区分 `种子候选 · 待核验`（`statusSource === 'seed'`）与 `状态待核验`（未解析中枢关系）；
     - `apps/web-overlay/test/compare-desk-a4.test.ts`：替换假 `rel.site` 夹具为真实扁平形状，增加源码禁读 `rel.site` 守卫与 `loadCompareDeskData` 真实契约测试（先红 3/30 → 修复后全绿 30/30）。

2. **缺陷 #1（辅助 suggestions 401 污染 `hubDegraded`）：**
   - 根因：`compare-desk-loader.ts` 无鉴权调用 `scope: "read"` 的 `/api/sites?status=active&limit=20`，生产鉴权模式下恒返回 `401` 并污染主矩阵 `hubDegraded = true`。
   - 修复：快捷建议改走公开 `/api/search?q=&status=active&limit=20`（解析 `hit.site`），且主矩阵 `hubDegraded` 仅在目标对比站点本身回退本地种子时置 `true`，与 `suggestionsDegraded` 彻底解耦。

3. **B2 生成物口径：**
   - `docs/metrics.json` 还原为 `main@429b06da5` 版本（PR 零 diff）；`compare-desk-a4.test.ts` 改为校验结构完整性与 Node 24 基线（`v24.24.0`），不再要求 PR 内修改生成物。

---

## 二、隔离真栈三旅程结果（修复后复跑）

运行环境：本机阻断 `127.0.0.1` 回环 TCP，采用隔离 SQLite 库 `a4-test.db`（1649 个真实基线站 + 19 条生态平替，另设独立空类目 `cat-a4-empty-a`/`cat-a4-empty-b`/`cat-a4-broken` 与夹具 `a4-bare-alpha`、`a4-bare-beta`、`a4-broken-demo`、`a4-broken-alt-hidden`）+ 同进程真实 Fastify `apiApp.inject()` + `next build --webpack` 产物（`.next-a4-verify-wp`，`BUILD_WP_V2_EXIT=0`）+ 真实 `nextApp.getRequestHandler()` + Playwright 无头 Chrome。

| 用例 | 路径 | HTTP | SSR耗时 | HTML (raw/gz) | `<table>` | 核心断言结果 |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| `j1-bare` | `/compare/desk?sites=a4-bare-alpha,a4-bare-beta` | 200 | 4825ms | 122,335 B / 16,008 B | true | **12/12 格全部 `暂无证据`**；`/api/search?q=&status=active&limit=20 -> 200`；**无 `降级提示`** |
| `j1b-real` | `/compare/desk?sites=chatgpt,deepseek` | 200 | 420ms | 126,465 B / 16,986 B | true | 真实种子差异正常、flat-shape 关系全部 `200` 补查、**无 `降级提示`** |
| `j2-toomany` | `/compare/desk?sites=chatgpt,deepseek,vercel,claude,unsplash` | 200 | 161ms | 65,105 B / 11,482 B | **false** | 拒绝渲染对比表，明确点名超限引用 `unsplash`，**无 `降级提示`** |
| `j3-broken` | `/compare/desk?sites=a4-broken-demo,chatgpt` | 200 | 416ms | 133,150 B / 17,900 B | true | `YouTube` 标 **`近 7 天可达`**、`Cloudflare` 标 **`存活待核实`**、失效目标 `a4-broken-alt-hidden`（HTTP 500）被**实时剔除**，零 `种子候选 · 待核验` / 零 `降级提示` |
| `j4-dedupe` | `/compare/desk?sites=chatgpt,nav-da02af4f6414,deepseek` | 200 | 192ms | 125,455 B / 18,726 B | true | 合并提示正常、零未找到误报、**无 `降级提示`** |

- 客户端搜索：`/api/search?q=cursor&status=active&limit=8 -> 200`（3,569 B），`hasResultHeading=true`、`hasCursor=true`。
- 详情页最小接入（`/site/chatgpt`）：1920px `加入对比` `94×36px`；390px `加入对比` `94×44px`；点击后均显现 `去对比台`（`href=/compare/desk?sites=chatgpt`）。

---

## 三、1920 / 390 截图与度量

10 次渲染（5 用例 × `1920×1080` & `390×844`）全部：
- `HTTP=200`、`consoleErrors=0`、`pageErrors=0`、`sameOriginErrors=0`
- `overflowX=-10`（零横向溢出）
- `brokenImagesVisible=0`（`brokenImagesAll` 3–5 项均为隐藏布局节点）
- `smallButtons`：A4 自有控件 `<44px = 0`、`<24px = 0`；`<main>` 内 22 项 `<44px`（`<24px = 0`）均来自共用 `Breadcrumbs`（2 项）与共用 `Footer`（20 项，36px 高）。

---

## 四、Payload 增量与零泄露审计（webpack `.next-a4-verify-wp`）

- `/compare/desk` 初始 JS：`1,669,484 B` raw / `540,401 B` gz（56 chunks）
- `/compare` 初始 JS：`1,658,501 B` raw / `535,804 B` gz（53 chunks）
- **增量（`/compare/desk` − `/compare`）：`+10,983 B` raw / `+4,597 B` gz（+3 chunks）**
- `CompareDeskControls` 独立异步块：`static/chunks/37642.497c2d380b1f67e0.js`（`22,043 B` / gz `8,188 B`，`inDeskInit/inCompareInit/inSiteInit` 全 `false`）
- 680 块全量扫描：`暂无证据` / `子站种子清单` / `官网核验（tool-facts）` / `种子快照（无实时存活数据）` / `已失效，已自动给出平替` 命中数全为 `0`。

---

## 五、测试、类型检查与构建汇总

- `pnpm exec vitest run apps/web/test/compare-desk-a4.test.ts --reporter=verbose`：先红 `3 failed | 27 passed (30)` → 修复后 **`30 passed (30)`**（`VITEST_EXIT=0`, 2.46s）
- 同族 `compare` 守卫（5 文件）：**`115 passed (115)`**（`COMPARE_FAMILY_EXIT=0`, 2.42s）
- `node scripts/typecheck.mjs`：**`6/6 包通过`**（48.9s, TypeScript 7.1.2 native）
- `node scripts/check-frontend-typecheck.mjs`：**`0 错误`**（阈值 0, `TSC_WEB_EXIT=0`）
- `node scripts/fix-mock-hygiene.mjs --changed apps/web-overlay/test/compare-desk-a4.test.ts`：通过
- `node node_modules/next/dist/bin/next build --webpack`（`NEXT_DIST_DIR=.next-a4-verify-wp`）：`Compiled successfully in 8.2min` / `Finished TypeScript in 6.6min` / `192/192` / `BUILD_WP_V2_EXIT=0`
- `apps/web-overlay/` ↔ `apps/web/` 修改文件逐字节 SHA-256 校验全部一致。
