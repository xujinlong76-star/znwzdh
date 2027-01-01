# A4 决策对比台真栈验证与合流收口报告（合流 `main@b8577b19d` + 证据全入仓）

- 结论：**PASS（待 PR #1698 CI 终局与独立复核确认后方可推进合并；未自行合并、未部署）**
- 分支：`feat/compare-desk-a4-1226`（已合流最新 `github/main@b8577b19d`，合流提交 `70391c536`，`behind main = 0`）
- 方案 B2 约束：`docs/metrics.json`、`docs/docs-index.json`、`docs/CODEBASE_FILE_INDEX.md` 相对 `github/main@b8577b19d` **零差异**（`scripts/check-generated-not-in-pr.mjs` 检查 25 个路径通过，不带生成物进 PR）
- 撞车核查：业务改动面仅限 A4 12 文件（`apps/web-overlay/` 与 `apps/web/` 12/12 逐字节一致），与 `main@b8577b19d`、CSP 分支（`4ecde35bb`）与 `int11` 分支（`feat/int11-split-1226`）零业务文件重叠。
- 仓内完整证据包（`deliverables/a4-compare-desk-evidence/`）：
  - 先红复现脚本：[`deliverables/a4-compare-desk-evidence/reproduce-a4-red.mjs`](./a4-compare-desk-evidence/reproduce-a4-red.mjs)
  - 先红复现原始日志（`7f0e4c2a2` 修复前 `3 failed | 27 passed (30)`, `exit_code=1`）：[`deliverables/a4-compare-desk-evidence/red-run-pre-fix.txt`](./a4-compare-desk-evidence/red-run-pre-fix.txt)
  - 进程内真栈探针脚本：[`deliverables/a4-compare-desk-evidence/probe-a4-real-stack.mjs`](./a4-compare-desk-evidence/probe-a4-real-stack.mjs)
  - webpack 分包与零泄露扫描脚本：[`deliverables/a4-compare-desk-evidence/measure-a4-payload.mjs`](./a4-compare-desk-evidence/measure-a4-payload.mjs)
  - 真实行程与双视口度量 JSON：[`deliverables/a4-compare-desk-evidence/real-stack-report.json`](./a4-compare-desk-evidence/real-stack-report.json)
  - webpack 分包与泄露扫描 JSON：[`deliverables/a4-compare-desk-evidence/payload-wp.json`](./a4-compare-desk-evidence/payload-wp.json)
  - 1920/390 真实构建截图（10 张）：[`deliverables/a4-compare-desk-evidence/screenshots/`](./a4-compare-desk-evidence/screenshots/)

---

## 一、两处阻断缺陷返修与先红复现

1. **缺陷 #2（`rel.site` 扁平契约不匹配）：**
   - 根因：真实 `GET /api/sites/:id/relations` 返回扁平关系行（无嵌套 `rel.site`），旧实现读 `rel.site` 导致失效目标过滤与 `statusVerified`/`reachabilityVerified` 恒失真。
   - 修复（已在 `53b69f86f` 落地，合流 `b8577b19d` 无冲突保留）：
     - `apps/web-overlay/src/lib/server/compare-desk-loader.ts`：新增 `loadRelationTargets`（上限 `COMPARE_DESK_MAX_RELATION_TARGETS = 8`），经公开 `hubGetProbe('/api/sites/:targetId')` 补查平替目标站状态并写入 `relationTargets`；
     - `apps/web-overlay/src/lib/compare-desk.ts`：移除全部 `rel.site` 读取，改读 `raw.relationTargets[targetId]`；缺失目标诚实标记 `statusSource: 'hub-unresolved'`；
     - `apps/web-overlay/src/components/compare-desk-view.tsx`：区分 `种子候选 · 待核验`（`statusSource === 'seed'`）与 `状态待核验`（未解析中枢关系）；
     - `apps/web-overlay/test/compare-desk-a4.test.ts`：替换假 `rel.site` 夹具为真实扁平形状，增源码禁读 `rel.site` 守卫与 `loadCompareDeskData` 真实契约测试。

2. **缺陷 #1（辅助 suggestions 401 污染 `hubDegraded`）：**
   - 根因：无鉴权调用 `scope: "read"` 的 `/api/sites?status=active&limit=20`，生产鉴权模式下恒返回 `401` 并污染主矩阵 `hubDegraded = true`。
   - 修复（已在 `53b69f86f` 落地，合流 `b8577b19d` 无冲突保留）：快捷建议改走公开 `/api/search?q=&status=active&limit=20`（解析 `hit.site`），且主矩阵 `hubDegraded` 仅在目标对比站点自身回退本地种子时置 `true`，与 `suggestionsDegraded` 彻底解耦。

3. **先红复现日志（零污染隔离运行）：**
   - 通过 `node deliverables/a4-compare-desk-evidence/reproduce-a4-red.mjs` 在系统临时目录中提取 `7f0e4c2a2` 四个修复前文件配当前测试运行，原始输出落盘 `red-run-pre-fix.txt`：**`3 failed | 27 passed (30)`**（`exit_code: 1`），精确命中缺陷 #2 两例与缺陷 #1 一例；在当前 HEAD 实跑 `pnpm exec vitest run apps/web/test/compare-desk-a4.test.ts --reporter=verbose`：**`30 passed (30)`**（610ms）。

---

## 二、合流 `main@b8577b19d` 后隔离真栈复测结果

运行环境：本机回环 TCP 被阻断（实测 `127.0.0.1:56351` `ETIMEDOUT`），`probe-a4-real-stack.mjs` 采用隔离 SQLite 临时库（1649 个真实基线站 + 2265 条视频 + 夹具 `a4-bare-alpha`/`a4-bare-beta`/`a4-broken-demo`/`a4-broken-alt-hidden` + `youtube` 近 2 天/`cloudflare` 14 天前巡检与 3 条 flat-shape `alternative` 关系）+ 生产鉴权模式（`NAVHUB_AUTH_REQUIRED=1`，运行期 `randomBytes` 生成临时密钥）Fastify `apiApp.inject()` + 隔离 `next build --webpack` 产物（`.next-a4-close-wp`，`BUILD_WP_EXIT=0`）+ 真实 `nextApp.getRequestHandler()` + Playwright 无头 Chromium（`page.route` 拦截 Bridge）。测试结束后已删除临时 `.next-a4-close-wp` 与 `tsconfig.json` 自动插入项。

| 用例 | 路径 | HTTP | SSR耗时 | HTML (raw/gz) | `<table>` | 核心断言结果 |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| `j1-bare` | `/compare/desk?sites=a4-bare-alpha,a4-bare-beta` | 200 | 1913ms | 122,363 B / 16,145 B | true | **12/12 格全部 `暂无证据`**；`/api/search?q=&status=active&limit=20 -> 200`；**无 `降级提示`** |
| `j1b-real` | `/compare/desk?sites=chatgpt,deepseek` | 200 | 155ms | 126,525 B / 17,150 B | true | 真实种子差异正常、flat-shape 关系全部 `200` 补查、**无 `降级提示`** |
| `j2-toomany` | `/compare/desk?sites=chatgpt,deepseek,vercel,claude,unsplash` | 200 | 54ms | 65,105 B / 11,590 B | **false** | 拒绝渲染对比表，明确点名超限引用 `unsplash`，**无 `降级提示`** |
| `j3-broken` | `/compare/desk?sites=a4-broken-demo,chatgpt` | 200 | 115ms | 133,196 B / 18,072 B | true | `YouTube` 标 **`近 7 天可达`**、`Cloudflare` 标 **`存活待核实`**、`a4-broken-alt-hidden`（HTTP 500）被**实时剔除**，零 `种子候选 · 待核验` / 零 `降级提示` |
| `j4-dedupe` | `/compare/desk?sites=chatgpt,nav-da02af4f6414,deepseek` | 200 | 93ms | 125,455 B / 18,878 B | true | 合并提示正常、零未找到误报、**无 `降级提示`** |

- SEO/安全头：5 组全部 `noindex, follow`、`canonical="/compare/desk"`、CSP 头在位。
- 客户端检索联动：`/api/search?q=cursor&status=active&limit=8 -> 200`（3,570 B），`hasResultHeading=true`、`hasCursor=true`。
- 详情页最小接入（`/site/chatgpt`）：1920px `加入对比` `94×36px`；390px `加入对比` `94×44px`；点击后均显现 `去对比台`（`href=/compare/desk?sites=chatgpt`）。

---

## 三、1920 / 390 截图度量与视觉复核

10 次渲染（5 用例 × `1920×1080` & `390×844`）全部：
- `HTTP=200`、`pageErrors=0`、`sameOriginErrors=0`、`overflowX=-10`（零横向溢出）、`brokenImagesVisible=0`（`brokenImagesAll` 3–5 项均为隐藏节点）；
- `consoleErrors=1`：全部 10 次均为离线拦截桥下 SW 注册提示 `'An unknown error occurred when fetching the script.'`（无 A4 JS/水合报错；详情页另多 1 条外链拦截 `'Failed to load resource: net::ERR_FAILED'`）；
- `smallButtons`：A4 自有控件 `<44px = 0`、`<24px = 0`；`<main>` 内 22 项 `<44px` 均来自共用 `Breadcrumbs`（2）与 `Footer`（20）。

独立只读视觉复核发现的**范围外共用组件/采样事项**（本单不动共享组件，留作后续跟进）：
1. `detail-btn-390.png` 中共用 `compare-tray.tsx:134`（`fixed inset-x-0 bottom-0 z-40`）底部对比浮条与移动端 fixed 底部导航栏发生垂直重叠，建议后续在 `compare-tray.tsx` 单独抬高移动端 `bottom` 偏移并重拍滚动定位图；
2. 4 张 390px 对比台图因 `fullPage: true` 使 Chromium 将 fixed 底部导航栏叠印在首屏底位置（遮挡部分按钮/徽章首屏像素），后续截图脚本可补视口分段或临时改为 static；
3. `site-favicon.tsx:1967` 兜底字母块自带 `rounded-xs`（A4 外层容器已设为 `rounded-none`）；
4. 轻微文案细节：`j3-broken` 横幅日期为 `2026/12/26`、表格为 `2026-12-26`，以及 `j1-bare-390` 分享 URL 单词内断行。

---

## 四、Payload 复量与零泄露审计（webpack `.next-a4-close-wp`）

- `/compare/desk` 初始 JS：`1,782,116 B` raw / `580,964 B` gz（57 chunks）
- `/compare` 初始 JS：`1,771,133 B` raw / `576,367 B` gz（54 chunks）
- **增量（`/compare/desk` − `/compare`）：`+10,983 B` raw / `+4,597 B` gz（+3 chunks）**
- `CompareDeskControls` 独立异步块：`static/chunks/37642.497c2d380b1f67e0.js`（`22,043 B` / gz `8,194 B`，`inDeskInit=false`, `inCompareInit=false`, `inSiteInit=false`）
- 682 块全量扫描：`暂无证据` / `子站种子清单` / `官网核验（tool-facts）` / `种子快照（无实时存活数据）` / `已失效，已自动给出平替` 命中数全为 `0`。

---

## 五、测试、类型检查与构建汇总（合流 `b8577b19d` 后本次实跑）

- 先红复现 `node deliverables/a4-compare-desk-evidence/reproduce-a4-red.mjs`：**`3 failed | 27 passed (30)`**（`exit_code=1`）
- A4 定向单测 `pnpm exec vitest run apps/web/test/compare-desk-a4.test.ts --reporter=verbose`：**`30 passed (30)`**（610ms）
- 同族 `compare` 守卫（9 文件）：**`147 passed (147)`**（1.59s）
- 合流 `main` 相关单测（6 文件）：5 文件全绿；`route-state-coverage.test.ts` 2 例失败指向既有 `apps/web-overlay/src/app/en/page.tsx`（存量，与 `/compare/desk` 无关）
- `node scripts/typecheck.mjs`：**`6/6 包通过`**（15.8s, TypeScript 7.1.2 native）
- `node scripts/check-frontend-typecheck.mjs`：**`0 错误`**（阈值 0）
- `node scripts/fix-mock-hygiene.mjs --changed apps/web-overlay/test/compare-desk-a4.test.ts`：通过
- `scripts/check-generated-not-in-pr.mjs`（注入 PR 25 路径）：通过
- `node apps/web/node_modules/next/dist/bin/next build --webpack`（`NEXT_DIST_DIR=.next-a4-close-wp`）：`Compiled successfully in 3.9min` / `Finished TypeScript in 3.2min` / `192` 页 / **`BUILD_WP_EXIT=0`**
- `apps/web-overlay/` ↔ `apps/web/` 12 个 A4 文件 SHA-256 逐字节一致（`MIRROR_DRIFT_COUNT 0`）。
