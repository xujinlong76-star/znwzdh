# A6 补证报告（`feat/command-pwa-a6-1226` @ `d86f6ad76`）

> 结论口径：**PARTIAL / BLOCKED（待补真实栈截图与 Turbopack 运行时预算）**。代码层与行为守卫（红绿 8/8、定向 9/9 文件 100/100 用例、双端 typecheck 0 错误、6,671 站真实快照库 `app.inject()` 实测、webpack 编译+TS 通过且 A6 懒加载零泄漏首页初始 JS）全部实证通过；但当前 Windows 宿主环境阻断 `127.0.0.1` 回环 TCP（`SELF_LOOPBACK_ERR ETIMEDOUT`，见 [loopback-blocker.txt](logs/loopback-blocker.txt)），导致 **1920/390 真实栈截图**、**Turbopack `check-bundle-budget.mjs`** 与 **`html-budget.mjs --url`** 无法在本机实跑，未伪造任何 mock/静态截图。

- 工作树：`C:\Users\88\Desktop\web\wt-command-pwa-a6-1226`（隔离 worktree，未触碰主树在途文件）
- 分支：`feat/command-pwa-a6-1226`（已合流 `main@429b06da5f81a144b1011eed96a7497167ca7d5b`，合并提交 `192d2f1f2`）
- 边界核查：与 `github/feat/int11-split-1226` **0 重叠**；与 `github/feat/csp-hash-microcache-1226` **0 重叠**；14 个 A6 前端文件在 `apps/web-overlay` 与 `apps/web` 间 **逐字节 `SYNC`**（另 3 个非 A6 既有漂移 `next.config.js`、`src/app/page.tsx`、`src/lib/storage-adapter.ts` 未触碰）。详见 [boundary-and-mirror.txt](logs/boundary-and-mirror.txt)。
- CI 状态：`gh` CLI 在本环境不可用（`GH_CLI_AVAILABLE: False`），远端 HEAD 核对为 `d86f6ad76c02c7559adaf57191b6e7879616ada5`。详见 [ci-status.txt](logs/ci-status.txt)。

---

## 1. 守卫先红后绿（8/8 真红捕获 + 字节级 SHA-256 恢复 + 复跑真绿）

执行脚本：[run-red-green-guards.mjs](run-red-green-guards.mjs)｜完整原始日志：[red-green-guard.txt](logs/red-green-guard.txt)（`RG_EXIT=0`）

| 编号 | 注入缺陷 | 定向命令 | RED 退出码 | 捕获 | 恢复校验（SHA-256 前 12 位） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| G1-home-task-event | 移除 `HomeTaskCapsuleHub` 的 `HOME_TASK_SELECT_EVENT` 监听 | `command-pwa-a6-behavior.test.ts -t G1：` | 1 | YES | `290aadd97b92`（双份） |
| G2-hero-hotkey-and-event | 命令面板按钮退回旧键 `⌘K` 与 `navhub:focus-search` | `command-pwa-a6-behavior.test.ts -t G2：` | 1 | YES | `290aadd97b92`（双份） |
| G3-fe-subsite-filter | `spotlight-quick-jumps.ts` 绕过 `directSubLinks`（放行 `{q}` 模板） | `command-pwa-a6-behavior.test.ts -t G3：` | 1 | YES | `dbf2806ae9ec`（双份） |
| G3-api-actions-passthrough | `packages/store/src/repository/dialect.ts:195` 剥离 `actions` | `apps/api/test/search-actions-subsites.test.ts` | 1 | YES | `50242c24bded` |
| G6-spotlight-task-enter | Spotlight 回车打开首页任务时去掉 `HOME_TASK_SELECT_EVENT` 派发 | `command-pwa-a6-behavior.test.ts -t G6/G7：` | 1 | YES | `89cf5ab2ab6f`（双份） |
| G7-scenes-negative-cache | 禁用 `/api/hub/scenes` 失败后的负缓存冷却判断 | `command-pwa-a6-behavior.test.ts -t 负缓存冷却` | 1 | YES | `89cf5ab2ab6f`（双份） |
| G7-guide-unmount-cleanup | 移除 `PwaHomeGuide` 卸载清理 `clearTimeout` | `command-pwa-a6-behavior.test.ts -t 定时器在卸载时被清理` | 1 | YES | `d6ac05bdf94c`（双份） |
| G7-cmd-pwa-guide | 移除 Spotlight 系统指令 `cmd-pwa-guide` | `command-pwa-a6-behavior.test.ts -t 系统指令` | 1 | YES | `8e07cdcd9cb4`（双份） |

> **首轮变异附带发现（如实登记）**：首次尝试将 `G3-fe-subsite-filter` 指向 `command-pwa-a6.test.ts -t 子站提取` 时返回 `RED_EXIT=0`（未捕获），原因在于该单测查询词为 `'翻译'`，未命中 `'站内搜'`（`urlTemplate` 含 `{q}`），而 `javascript:alert(1)` 已被下游 `safeHref` + `isSafeHttpUrl` 拦截。改指行为守卫 `command-pwa-a6-behavior.test.ts -t G3：`（查询词 `'百度'`，含 `'百度站内搜'`）后立即真红捕获。后续可按需补强 `command-pwa-a6.test.ts` 中对 `{q}` 模板的查询词覆盖。

还原后 4 个 A6 核心测试文件复跑：`Test Files 4 passed (4) | Tests 26 passed (26) | GREEN_EXIT=0`。

---

## 2. 定向测试与 Typecheck（0 错误）

| 检查项 | 证据日志 | 原始结果 | Exit Code |
| :--- | :--- | :--- | :--- |
| A6 及关联全量定向测试（9 文件，`apps/web/test/**` + `apps/api/test/**`） | [targeted-tests.txt](logs/targeted-tests.txt) | `Test Files 9 passed (9) \| Tests 100 passed (100)`（10.82s） | `0` |
| 后端与核心包 `node scripts/typecheck.mjs`（TS 7.1.2 native） | [typecheck-packages.txt](logs/typecheck-packages.txt) | `通过：6 个包（40.2s，TypeScript 7.1.2 native）` | `0` |
| 前端 `node scripts/check-frontend-typecheck.mjs` | [typecheck-web.txt](logs/typecheck-web.txt) | `前端 tsc 通过：错误 0 个（阈值 0）` | `0` |
| `next build --webpack` 编译 + Next TS 阶段 | [web-build-webpack.txt](logs/web-build-webpack.txt) | `Compiled successfully in 5.2min` / `Finished TypeScript in 2.5min`（预渲染阶段因 `NAVHUB_SITE_URL=http://127.0.0.1:13111` 未设 `NAVHUB_E2E_PROD=1` 中止，`EXIT_CODE=1`） | `1`（仅预渲染 env） |

> 说明：`vitest.config.ts` 排除 `apps/web-overlay/test/**`，真实前端测试执行面为镜像 `apps/web/test/**`（本次已确认 14 个 A6 文件全部字节同步）。

---

## 3. G2 键位同源确认说明

### 3.1 真实生效规则（单一事实源：`apps/web-overlay/src/lib/user-preferences.ts`）
- `topSearchHotkeyMatches`（顶栏搜索框聚焦）：`Ctrl/⌘+K`（**无 Shift**）；偏好 `'slash'` 时返回 `false` 不截获。
- `spotlightModalHotkeyMatches`（超级搜索 / Spotlight 命令面板呼出）：`Ctrl/⌘+Shift+K` 或非编辑态裸 `/`（排除 `Shift+/` 即 `?`）。
- `spotlightHotkeyHint(mode, modKey)`：`'both'` → macOS `⌘⇧K 或 /` / Win+Linux `Ctrl+Shift+K 或 /`；`'mod+k'` → `⌘⇧K` / `Ctrl+Shift+K`；`'slash'` → `/`。

### 3.2 A6 已核验同源位置
- `apps/web-overlay/src/components/home-task-capsule-hub.tsx`（`d86f6ad76` 修复）：
  - `hero-spotlight-trigger` 按钮文案经 `spotlightHotkeyHint(shortcutMode, modKey)` 动态生成（SSR 首绘固定 `'Ctrl'` 防 #418 水合冲突，挂载后按 `getModifierKey()` 校正）；
  - 点击派发 `open-spotlight`（不再派发 `navhub:focus-search`）；
  - 移动端该按钮为 `hidden sm:inline-flex`（390px 视口不展示此桌面快捷键按钮）。
- `apps/web-overlay/src/components/search/global-spotlight-gateway.tsx`：监听 `topSearchHotkeyMatches` / `spotlightModalHotkeyMatches` / `open-spotlight`。
- `apps/web-overlay/src/hooks/use-spotlight-controller.ts`：弹窗打开后仍接管 `topSearchHotkeyMatches`（关弹窗并聚焦顶栏 `[data-search-input]`）与 `spotlightModalHotkeyMatches`（开关弹窗）。
- `apps/web-overlay/src/components/search/search-palette-presentation.tsx:492-499`：点击派发 `open-spotlight`，提示走 `spotlightHotkeyHint`。
- `apps/web-overlay/src/components/keyboard-shortcuts-dialog.tsx:108` 与 `onboarding-card.tsx:100`：指南文案均走 `spotlightHotkeyHint`。
- `apps/web-overlay/src/lib/seo/llms-txt.ts:61`：准确说明 `Ctrl/⌘+Shift+K 或 /` 开命令面板、`Ctrl/⌘+K` 聚焦顶栏搜索框。

### 3.3 发现的 A6 范围外既有键位冲突 / 过期文案（本次不越界修改，单列跟进）
1. **行为冲突**：`apps/web-overlay/src/components/keyboard-shortcuts-dialog.tsx:153-156` 在非编辑态捕获裸 `/` 时派发 `navhub:focus-search`，与 `global-spotlight-gateway.tsx` 捕获裸 `/` 打开 `SpotlightModal` 双重触发（待真浏览器实测焦点落点并另单收口）。
2. **过期文案（仍写 `⌘K`）**：
   - `apps/web-overlay/src/components/user-center/dashboard/entry-groups.tsx:222,342`（`'⌘K /'` / `'⌘K'` / `'⌘K 或 /'`）
   - `apps/web-overlay/src/components/user-center/settings-panel.tsx:1052`（`<kbd>⌘K 或 /</kbd>`）
   - `apps/web-overlay/src/components/diy/bento-block-widgets.tsx:181`（`badge="⌘K"`）
3. **真实浏览器键位实测**：因本环境 `127.0.0.1` 回环阻断，未能跑通 `capture-a6-evidence.mjs` 的 `Control+k` / `/` / `Control+Shift+k` 真浏览器按键断言，留待回环可用环境复测。

---

## 4. G3 子站透传与诚实降格确认说明

### 4.1 端到端链路
1. 存储映射 `packages/store/src/repository/dialect.ts:195`（`rowToSite`）与 `apps/api/src/storage.ts:372`：优先取 `metadata.actions`，缺失时回落 `getEnhancedSiteData(url)`（来自 `ECOSYSTEM_MAP`），无策划词条站不下发虚构 `actions`。
2. `apps/api/src/routes/search.ts:265-270`：`GET /api/search` 通过 `getSitesByIds` 取完整行并经 `publicSearchSite` 仅剥 `health.error`/`health.redirectTo`，原样保留 `site.actions`。
3. `apps/web-overlay/src/lib/search-rerank.ts`：`rankSearchHits` 原样保留 `site.actions`。
4. `apps/web-overlay/src/lib/search/spotlight-quick-jumps.ts`：`extractSpotlightSubsites` 经 `directSubLinks`（`site-sub-links.ts:196`）剔除 `{q}` 搜索模板与非法 scheme，再过 `safeHref` + `isSafeHttpUrl` 双重校验，上限 `MAX_SUBSITE_JUMPS=6`。
5. 场景包接口：`apps/api/src/routes/scenes.ts:55` `GET /api/scenes`（已在 `hub-route-policy.generated.ts:335` 登记为 `public`）返回 `{ ok: true, degraded, total, scenes }`，与 `parseSpotlightScenesResponse` 对齐。

### 4.2 6,671 站真实快照库 `app.inject()` 实测（[api-realdb-inject.txt](logs/api-realdb-inject.txt) / [json](logs/api-realdb-inject.json)）
- 快照校验：`%TEMP%\navhub-a6-evidence-db\navhub.db`（主库只读副本，未触碰主库），`PRAGMA quick_check = ok`，有效站 `6671`、启用类目 `257`。
- `GET /api/health`：`HTTP 200 ok=true`（40ms）。
- `GET /api/scenes`：`HTTP 200`，`12,353 B`，`ok=true degraded=null total=24 nonEmpty=24`（示例：`make-ppt` 12 站/3 步、`edit-video` 24 站/6 步、`write-paper` 12 站/3 步）。
- `GET /api/search?q=百度&limit=10`：`HTTP 200`，`16,910 B`，10 条命中中父站 `百度搜索`（`nav-cbae192f7877`，`https://www.baidu.com`）透传 **13 条 `actions`**（含百度贴吧/知道/百科/网盘/地图/翻译）。
- `GET /api/search?q=GitHub&limit=10`：`HTTP 200`，`22,705 B`，父站 `GitHub`（`https://github.com`）透传 **2 条 `actions`**（`search-repo` 含 `{q}` 由 `directSubLinks` 过滤，`trending` 直达保留）。
- **诚实降格实证**：`GET /api/search?q=百度翻译&limit=5` 返回 5 条命中（百度翻译、百度网盘、必应翻译、Google 翻译、百度百科），**全部 `actionCount=0`** → `extractSpotlightSubsites` 返回 `[]`，不编造子站行；`GET /api/search?q=Figma&limit=5` 中 `Figma` 仅 1 条 action，其余 4 个独立子域/文档站（Community/Blog/REST API/插件文档）均 `actionCount=0`。

---

## 5. G4 Payload 实测（静态 webpack + 懒加载隔离）

执行脚本：[measure-g4-static.mjs](measure-g4-static.mjs)｜完整原始数据：[g4-payload.txt](logs/g4-payload.txt) / [g4-payload.json](logs/g4-payload.json)｜`check-bundle-budget.mjs` 原始输出：[bundle-budget-raw.json](logs/bundle-budget-raw.json)

### 5.1 A6 懒加载隔离实证（`static/chunks/**/*.js` 全量指纹扫描）

| 特征指纹 | `/` 初始 JS 命中 | `/offline` 初始 JS 命中 | 所在 Chunk | Raw / Gzip | 结论 |
| :--- | :---: | :---: | :--- | :--- | :--- |
| `spotlight-quickjump-listbox` | **0** | 0 | `static/chunks/20238.499c9ab8d97cd468.js` | 97.8 KB / 30.2 KB | 仅在懒加载 `SpotlightModal` 内 |
| `/api/hub/scenes` | **0** | 0 | `20238.499c9ab8d97cd468.js`, `59863-e403310ce614179b.js` | 97.8 KB / 25.7 KB | 零首屏请求、零初始 JS 泄漏 |
| `cmd-pwa-guide` | **0** | 0 | `static/chunks/76174.adbeb56b0239d3dd.js` | 57.4 KB / 24.0 KB | 仅在懒加载 `SpotlightModal` 内 |
| `pwa-home-guide-copy` | **0** | 1 | `static/chunks/app/offline/page-1afcc9f0dfc27e0b.js` | 29.6 KB / 10.0 KB | 仅在 `/offline` 路由 |
| `hero-spotlight-trigger` | 1 | 1（webpack 共享块） | `static/chunks/62265-3dc083c7faf023ba.js` | 377.6 KB / 110.6 KB | 既有首页任务胶囊组件（`d86f6ad76` 仅改文案与事件名） |

### 5.2 路由初始 JS 字节（webpack 实测，**与 Turbopack 阈值不可直接横比**）

| 路由 | Webpack Chunk 数 | Raw | Gzip | `bundle-budget.json` 阈值（Turbopack 校准） |
| :--- | :---: | :---: | :---: | :---: |
| `/` | 46 | 1559.2 KB (1,596,586 B) | 500.4 KB | 1545 KB |
| `/offline` | 52 | 1626.0 KB (1,664,974 B) | 525.8 KB | 766 KB |
| `/scenes` | 52 | 1626.3 KB (1,665,340 B) | 524.9 KB | 743 KB |
| `/scenes/[id]` | 52 | 1626.3 KB (1,665,340 B) | 524.9 KB | 729 KB |
| `/search` | 53 | 1621.2 KB (1,660,074 B) | 525.1 KB | 847 KB |
| `/favorites` | 59 | 1845.5 KB (1,889,745 B) | 593.1 KB | 1176 KB |

> **口径提示**：Next 16 webpack 不产出 `app-build-manifest.json`，导致 `scripts/check-bundle-budget.mjs --json` 返回空数组 `routes: []`（见 [bundle-budget-raw.json](logs/bundle-budget-raw.json)）；上表直接解析 `build-manifest.json` 的 `rootMainFiles` + `page_client-reference-manifest.js`。由于 webpack 与 Turbopack 的共享块切分差异极大（连未改动的 `/scenes` 与 `/offline` 都比 Turbopack 阈值大 ~880–919 KB），**不可把 webpack 数字当成 Turbopack 门禁通过或超限结论**。

---

## 6. 缺口与复现脚本（已入仓，可在回环正常环境一键补齐）

1. **1920x1080 & 390x844 真实栈截图（6 张 PNG）**：因本机 `127.0.0.1` 回环 TCP `ETIMEDOUT` 阻断，**未生成**。复现脚本已入仓：[capture-a6-evidence.mjs](capture-a6-evidence.mjs)（支持本机 Chrome/Edge，自动校验 HTTP 200、零控制台/水合报错、零横向溢出、`min-h-11` 44px 触控靶、`Ctrl+K`/`/`/`Ctrl+Shift+K` 键位、PPT 任务同页直达、百度子站展开、无 `actions` 诚实降格）。
2. **Turbopack `check-bundle-budget.mjs` 与 `html-budget.mjs --url` 运行时载荷**：因回环 `ETIMEDOUT` 阻断，**待在 Linux CI 或回环正常机补跑**；运行时采集脚本已入仓：[measure-g4-payload.mjs](measure-g4-payload.mjs)。
3. **GitHub Actions CI 日志**：本机未安装 `gh` CLI，无法直接读取远端 run 日志；本地等价门禁均已跑通并落盘 `.txt`。
4. **A6 返修二轮（R2）已完成收口**（合流 `main@429b06da` 后）：
   - **G2 裸 `/` 双触发修复**：`apps/web-overlay/src/components/keyboard-shortcuts-dialog.tsx` 移除裸 `/` 派发 `navhub:focus-search`（统一由 `GlobalSpotlightGateway` / `SpotlightModal` 经 `spotlightModalHotkeyMatches` 单源接管）。
   - **三处过期 `⌘K` 文案同源化**：
     - `apps/web-overlay/src/components/user-center/dashboard/entry-groups.tsx` → `spotlightHotkeyHint`（含 SSR 安全的 `defaultBadge: spotlightHotkeyHint('both', 'Ctrl')` 与 `getModifierKey()`）。
     - `apps/web-overlay/src/components/user-center/settings-panel.tsx` → `spotlightHotkeyHint(value.spotlightShortcut, modKey)` + `topSearchHotkeyHint(modKey)`。
     - `apps/web-overlay/src/components/diy/bento-block-widgets.tsx` → `badge={hotkeyLabel}` 与 `<kbd>{hotkeyLabel}</kbd>` 均取 `topSearchHotkeyHint(modKey)`（与其 `onTriggerSearch` 派发 `Ctrl+K` 对齐）。
   - **`command-pwa-a6.test.ts` `{q}` 覆盖补强**：新增查 `'Google'` 断言，剔除 `'站内搜'`（`{q}`）与 `'危险入口'`（`javascript:`）。
   - **镜像同步**：上述 6 文件均已逐字节同步至 `apps/web/`。
   - **R2 验证**：
     - 定向+关联测试 [targeted-tests-r2.txt](logs/targeted-tests-r2.txt)：`Test Files 13 passed (13) | Tests 198 passed (198)`，`EXIT_CODE=0`。
     - ESLint [eslint-r2.txt](logs/eslint-r2.txt)：`ESLINT_R2_EXIT=0`。
     - Typecheck（R2）：[typecheck-packages-r2.txt](logs/typecheck-packages-r2.txt)（6 包 TS 7.1.2 native，`EXIT_CODE=0`）+ [typecheck-web-r2.txt](logs/typecheck-web-r2.txt)（0 错误，`EXIT_CODE=0`）。
     - R2 先红后绿（5/5）([run-red-green-guards-r2.mjs](run-red-green-guards-r2.mjs) / [red-green-guard-r2.txt](logs/red-green-guard-r2.txt))：`G3-fe-subsite-filter-unit`（`command-pwa-a6.test.ts -t 子站提取` 真红）、`G2-shortcuts-bare-slash`、`G2-bento-stale-badge`、`G2-entry-groups-stale`、`G2-settings-panel-stale` 全部 `RED_EXIT=1 CAUGHT=true` 并按 SHA-256 逐字节还原；复跑 4 核心文件 `Test Files 4 passed (4) | Tests 28 passed (28) | GREEN_EXIT=0`。
     - 注：`G2-shortcuts-bare-slash` 首轮因 `-t "裸 /"` 含空格在 Windows `shell: true` 下拆分而扫到全仓 1,818 文件（仍准确捕获本用例红灯，且附带再次印证 `127.0.0.1:49994` 回环 `ETIMEDOUT`），脚本已改为无空格筛选词 `KeyboardShortcutsDialog`。
   - **Linux CI 复现模板**：已补强 [capture-a6-evidence.mjs](capture-a6-evidence.mjs)（兼容 Linux Playwright Chromium、新增破图/`44px` 小按钮/裸 `/` 零双触发审计），并提供只读即用型 workflow 模板 [a6-evidence-ci.yml.example](a6-evidence-ci.yml.example)（避免因本机 PAT 无 `workflow` scope 被远端拒推）。
   - **PR/CI 阻断说明**：本环境复测仍阻断 `127.0.0.1` 回环 TCP（`LOOPBACK_ERR ETIMEDOUT 127.0.0.1:62336`），且未安装 `gh` CLI、未设置 `GH_TOKEN`/`GITHUB_TOKEN`（遵守不碰 secrets 未读任何凭据），因此 **无法在本机创建 PR、触发远端 CI、拉取 Linux CI artifact 或生成 Turbopack 非空 `bundle-budget` 与 1920/390 PNG 截图**。


---

## 7. A6 返修三轮（R3，合流 `github/main@fc9b51f4e` + 真实 Turbopack 预算 + 真实栈 1920/390 截图 + 分支红清零）

> 结论口径：**ISSUES（A6 分支代码/守卫/双端 typecheck/真实 Turbopack 预算采集/1920+390 真实栈 8 图入仓/CodeQL 与棘轮分支红修复全部完成；存量预算超限 `/` +5.3 KB、`/vm/[mode]` +5.0 KB、`/site/[id]` +16.9 KB 与主干存量红灯逐项定性单列，不写整体通过）**。

### 7.1 合流与边界
- 已无冲突合流最新 `github/main@fc9b51f4e`（`spotlight-presentation.tsx` 与 `b6e9708b1` 零冲突合入；`docs/CODEBASE_FILE_INDEX.md`、`docs/docs-index.json`、`docs/metrics.json` 相对 `github/main` 零差异，`check-generated-not-in-pr.mjs` 58 路径通过）。
- 与 `feat/compare-desk-a4-1226` **0 重叠**，与 `feat/int11-split-1226` **0 重叠**。
- 38 个关联 `apps/web-overlay/` 文件已逐字节同步至 `apps/web/`（`A6_MIRROR_DRIFT=0`）。

### 7.2 G2 同型收口与移动端 44px 修复
- `apps/web-overlay/src/components/navigation-content.tsx`（并同步跟踪镜像 `apps/web/src/components/navigation-content.tsx`）：分类聚焦态改为 `topSearchHotkeyMatches(e, shortcutMode)` + `!e.isComposing`，移除裸 `/` 派发 `navhub:focus-search` 与漏判 `shiftKey` 劫持 `Ctrl/⌘+Shift+K` 的同型冲突（文件行数 `-10`）。
- `apps/web-overlay/src/components/search/search-palette-presentation.tsx`：`<kbd>` 提示按 `preferences.spotlightShortcut` 条件渲染并使用 `topSearchHotkeyHint(modKey)`。
- `apps/web-overlay/src/components/keyboard-shortcuts-dialog.tsx`：修正 2 处过期注释。
- `apps/web-overlay/src/components/home-task-capsule-hub.tsx:253`：修复真实栈 390px 实测抓到的快捷外搜 5 枚链接高度 `32px` → `min-h-11 sm:min-h-7`（移动端 ≥44px，桌面不变）。
- 关联守卫测试同步语义化：`global-undo-keys.test.ts`、`mobile-a11y-1216.test.ts`、`command-pwa-a6.test.ts`、`command-pwa-a6-behavior.test.ts`。

### 7.3 分支红清零（CodeQL / `file-line-ratchet` / `no-raw-palette`）
- **CodeQL 高危**（`capture-a6-evidence.mjs:159`）：`/baidu\.com/i.test(...)` 替换为严格 URL hostname 校验 `isHostOrSubdomain(h.site.url, 'baidu.com')`。
- **CodeQL 中危**（`measure-g4-payload.mjs:264`）：`contentType` 白名单收敛、`script src` 正则+目录包含性校验且落盘仅写 `chunkIndex` 与数值字节。
- **`file-line-ratchet`**：
  - 拆出 `apps/web-overlay/src/components/search/spotlight-quick-jumps-view.tsx`（补 `tabIndex={-1}` + `Enter`/`Space` 键盘响应），`spotlight-presentation.tsx` 降至 **1008 行**（基线 1043，余量 35）；
  - 拆出 `apps/web-overlay/src/components/user-center/settings-primitives.tsx` 与 `hibernation-settings-section.tsx`（`<Moon>` 改用 `text-muted-foreground`），`settings-panel.tsx` 降至 **1019 行**（基线 1125，余量 106）。
- **`no-raw-palette`**：仅收紧 `scripts/no-raw-palette-baseline.json` 中已降基线的 `search-palette-presentation.tsx`（`138 → 111`），`settings-panel.tsx` 保持 `4`，门禁全量 `EXIT=0`。

### 7.4 验证实跑（本次 R3）
- 定向+关联+合流单测（[logs/targeted-tests-r3.txt](logs/targeted-tests-r3.txt)）：**`21/21 文件，311/311 用例通过`**（`EXIT=0`）。
- 后端/核心包 `node scripts/typecheck.mjs`：**6/6 包通过**（79.2s，TS 7.1.2 native，`EXIT=0`）。
- 前端 `node scripts/check-frontend-typecheck.mjs`：**错误 0**（阈值 0，`EXIT=0`）。
- ESLint 目标 12 文件：**0 error / 37 warning（均为既有未用导入/变量告警）**（`EXIT=0`）。
- `check-no-raw-palette.mjs`：`EXIT=0`；`check-no-explicit-any.mjs`：`EXIT=0`（269 处未超基线）；`check-pseudo-guards.mjs`：`EXIT=0`。

### 7.5 真实 Next 16.5.3 Turbopack 预算实测（`.next-a6-turbo`，Node `v24.22.2` + 临时 `forceWorkerThreads`，两份配置均已按 SHA-256 还原）
- 构建日志：[logs/turbopack-build-force-wt.txt](logs/turbopack-build-force-wt.txt)（`EXIT_CODE=0`；注：本机 Node 26.15.0 与 24.22.2 下 `workerThreads` 因 Node #65100 回退 `childProcesses` 触发 `127.0.0.1` `ETIMEDOUT`，仅临时启用 `forceWorkerThreads` 实跑取证）。
- 预算结果（[logs/bundle-budget-turbopack.txt](logs/bundle-budget-turbopack.txt) / [json](logs/bundle-budget-turbopack.json) / [summary](logs/bundle-budget-summary-turbopack.txt)）：114 条路由中 111 条在预算内（`/offline` **771,780 B / 784,384 B**、`/scenes` **751,714 B / 760,832 B**、`/scenes/[id]` **739,880 B / 746,496 B**、`/search` **848,346 B / 867,328 B**、`/favorites` **1,172,852 B / 1,204,224 B** 全部通过）；3 条超限：
  - `/`：1,587,541 B（1550 KB） vs 预算 1,582,080 B（1545 KB，**+5,461 B**）；
  - `/vm/[mode]`：1,589,273 B（1552 KB） vs 预算 1,584,128 B（1547 KB，**+5,145 B**）；
  - `/site/[id]`：1,106,887 B（1081 KB） vs 预算 1,089,536 B（1064 KB，**+17,351 B**，A6 零改动此路由且 `siteInitial=0`）。
- 懒加载隔离实测（[logs/g4-turbopack-lazy-isolation.txt](logs/g4-turbopack-lazy-isolation.txt) / [json](logs/g4-turbopack-lazy-isolation.json)）：
  - `spotlight-quickjump-listbox`、`\/api\/hub\/scenes`、`cmd-pwa-guide`、`pwa-home-guide-copy` 在 `/` 与 `/site/[id]` 初始 JS 命中均为 **0**；`pwa-home-guide-copy` 仅在 `/offline`（1）。
- `check-sites-budget.mjs`（Turbopack）：PASS（`791,989 B / 800,768 B`）；`check-isr-routes.mjs`（Turbopack）：**9/9 PASS**；`html-budget.mjs --dist=apps/web/.next-a6-turbo/server/app`：`EXIT=0`（注：离线空数据源构建 0 站，不作满数据 HTML 体积验收依据）。

### 7.6 真实栈 1920/390 截图入仓（基于真实 Turbopack `.next-a6-turbo` + Fastify `apiApp.inject()` + 6,520 站真实 SQLite 只读快照副本）
- 探针脚本：[probe-a6-real-stack.mjs](probe-a6-real-stack.mjs)｜报告：[logs/real-stack-e2e.txt](logs/real-stack-e2e.txt) / [json](logs/real-stack-e2e.json)（**26/28 PASS**，零 JS 页面错误 `PAGE_ERRORS=0`，零水合告警 `HYDRATION_WARNINGS=0`；2 项 `FAIL` 全部为离线沙箱无法拉取 B 站外部封面的 9 次 `/api/media/proxy` `502` 与 4 次外链 `abort`）。
- 入仓截图（`screenshots/`，共 8 张）：
  - `desktop-1920-home.png`（`Ctrl+Shift+K 或 /`，无横向溢出）
  - `desktop-1920-spotlight-ppt.png`（滚入 `#spotlight-quickjump-listbox`：任务 `做PPT`/`精选`/`找免费AI` + 真实场景包 `做 PPT`）
  - `desktop-1920-task-switched-ppt.png`（`Enter` 同页切换至 `?task=ppt` 且激活 `做PPT` tab）
  - `desktop-1920-spotlight-baidu-subsites.png`（滚入 `#spotlight-quickjump-listbox`：真实 `子站` 百度贴吧/知道/百科/网盘/地图/翻译）
  - `desktop-1920-offline-guide.png`（`/offline#home-guide`，Chrome/Edge/Firefox/Safari + 44px 复制按钮）
  - `mobile-390-home.png`（390px 零横向溢出、`smallButtons: []`、5 枚快捷外搜链接已修至 ≥44px）
  - `mobile-390-spotlight-baidu.png`（390px 对话框零溢出、`minOptionHeight=56px`、6 条真实百度子站）
  - `mobile-390-offline-guide.png`（390px 零溢出、`smallButtons: []`）
- **独立视觉复核附带记录（A6 范围外/后续体验优化项，如实登记）**：
  1. `#spotlight-quickjump-listbox` 当前渲染在站点/视频/插件结果下方（折叠屏外），后续可评估是否前置快捷直达条（本次保留现有 `spotlight-presentation.test.ts` 默认「回车打开站点」排序契约）；
  2. 离线沙箱视频封面 `/api/media/proxy` 返回 `502` 显示破图，及 Video Hub 标题含未解码 HTML 实体（`&amp;` / `&quot;`）；
  3. 390px 首页右侧小猫猫 `<` 悬浮切换箭头轻度压住黑色 `搜索` 按钮右缘；
  4. 桌面顶栏搜索框右缘既有并列 `Ctrl+K` / `/` / `Ctrl+Shift+K 或 /` 三枚徽章略冗余。

---

## 8. A6 预算归因收口（R4：同机同口径对照 `main@fc9b51f4e` + 真瘦身不抬基线 + 覆盖率死角补零 + 真数据 HTML 预算 + 1366 定性）

> 结论口径：**ISSUES（`/` 与 `/vm/[mode]` 经真瘦身已双双低于预算与 `main`；`hibernation-settings-section.tsx` 与 `settings-primitives.tsx` 覆盖率死角已从 0% 补至 100%；真实 6,520+ 站 HTML/flight 预算全绿；唯一残留预算超限 `/site/[id]` +17,351 B 中 +17,010 B 为 `main` 存量、分支净增 +341 B；`file-line-ratchet`/`links-pr`/`a11y-contrast:408` 均实证为 `main` 存量红，不越界改动、不抬基线）**。

### 8.1 同机同口径 Turbopack 对照归因表（Node `v24.22.2` + 临时 `forceWorkerThreads`，两份配置均已按 SHA-256 还原）
- `main@fc9b51f4e`（隔离 worktree `.next-cmp-main`）与 `A6@66be5ba39`（`.next-cmp-a6`）及瘦身后 `A6`（`.next-cmp-a6-r4`）全部 114 路由完整取数，原始证据见 [r4-budget-attribution-main-vs-66be5ba3.md](logs/r4-budget-attribution-main-vs-66be5ba3.md) 与 [r4-budget-before-after-slimming.md](logs/r4-budget-before-after-slimming.md)。

| 路由 | 预算 (B) | `main@fc9b51f4e` (B) | `main` vs 预算 | `66be5ba39` (B) | `66be5ba39` vs 预算 | Delta (`66be5ba39 - main`) | 瘦身后 R4 (B) | R4 vs `main` | R4 vs 预算 | 结论 |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| `/` | 1,582,080 | 1,586,036 | +3,956 | 1,587,541 | +5,461 | +1,505 | **1,573,338** | **-12,698** | **-8,742** | 存量超限+分支增量；真瘦身后低于预算与 `main` |
| `/vm/[mode]` | 1,584,128 | 1,587,768 | +3,640 | 1,589,273 | +5,145 | +1,505 | **1,575,070** | **-12,698** | **-9,058** | 存量超限+分支增量；真瘦身后低于预算与 `main` |
| `/site/[id]` | 1,089,536 | 1,106,546 | +17,010 | 1,106,887 | +17,351 | +341 | 1,106,887 | +341 | +17,351 | **98.0% 为 `main` 存量**（+90 B 全局 `InstallPrompt` + +251 B Turbopack 拆 `site-sub-links.ts` 包装开销） |
| `/offline` | 784,384 | 765,522 | -18,862 | 771,780 | -12,604 | +6,258 | 771,780 | +6,258 | -12,604 | 预算内通过 |
| `/me` | 1,085,440 | 1,032,648 | -52,792 | 1,033,408 | -52,032 | +760 | 1,033,408 | +760 | -52,032 | 预算内通过 |

### 8.2 真瘦身动作（零撞车 `csp` / `int11` / `a5`，零抬基线，零数据重复）
1. 拆出 `apps/web-overlay/src/lib/home-task-capsule-shell.ts`（5,512 B）：仅含默认 `featured` 胶囊、11 枚 tab 元数据与精选频道条，`home-task-capsules.ts` 复用并重导出（18,392 B → 690 行），`HOME_TASK_CAPSULES` 契约与 `spotlight-quick-jumps.ts` 零破坏。
2. `apps/web-overlay/src/components/home-task-capsule-hub.tsx` 首屏仅静态引入轻壳，点击/URL `?task=`/`popstate`/`HOME_TASK_SELECT_EVENT` 切非默认胶囊时按需 `import('@/lib/home-task-capsules')`，`aria-selected` 保持同帧即时切换；为 `/` 与 `/vm/[mode]` 净减 **-14,203 B**。
3. `apps/web-overlay/src/components/install-prompt.tsx` 移除 `next/link` 导入，尾链改为 `<a href="/offline#home-guide">设为主页引导</a>`。
4. 明确未碰 `navigation-content.tsx`（与 `csp`/`a5` 重叠）、`layout.tsx`（与 `csp` 重叠）、`site-sub-links.ts`（与 `int11` 重叠）与 `scripts/bundle-budget.json`。

### 8.3 真数据 HTML/Flight 预算（6,520+ 站 SQLite 快照，非 0 站离线构建）
证据：[r4-html-budget-live.json](logs/r4-html-budget-live.json)（`.next-cmp-a6-r4` + 同进程 Fastify `apiApp.inject()`）
- `/`：`HTTP 200`，**969,545 B (946.8 KB) / 4,096 KB**，RSC flight **703,417 B (686.9 KB) / 1,536 KB**，`complete=true`，`degraded=false`，`exit=0`。
- `/offline`：`HTTP 200`，64,135 B (62.6 KB)，flight 34,780 B (34.0 KB)，`exit=0`。
- `/hot`：`HTTP 200`，472,124 B (461.1 KB)，flight 256,031 B (250.0 KB)，`exit=0`。
- `/tags`：`HTTP 200`，632,762 B (617.9 KB)，flight 141,593 B (138.3 KB)，`exit=0`。
- `/scenes`：`HTTP 200`，228,560 B (223.2 KB)，flight 71,346 B (69.7 KB)，`exit=0`。
- `/site/baidu-33`（由 `/site/nav-cbae192f7877` 301 跳转）：`HTTP 200`，149,743 B (146.2 KB)，flight 61,945 B (60.5 KB)，`exit=0`。

### 8.4 覆盖率 `patch` / `requireCoveredNew` 与 `1366` 响应式定性
- **覆盖率死角修复**：PR #1699 原提交 `66be5ba39` 拆出的 2 个新文件 `hibernation-settings-section.tsx`（`0/49 = 0.0%`）与 `settings-primitives.tsx`（`0/32 = 0.0%`）此前零测试引用，触发 `coverage-thresholds.json` `requireCoveredNew`（<50%）。新增 `apps/web-overlay/test/settings-primitives-hibernation.test.ts` 后复跑 v8 覆盖率：
  - `hibernation-settings-section.tsx`：**100% (5/5 lines, 100% fn, 100% br)**（statement 级 49/49）；
  - `settings-primitives.tsx`：**100% (2/2 lines, 100% fn, 100% br)**（statement 级 32/32）；
  - `home-task-capsule-shell.ts`：**100% (9/9 lines, 100% fn, 100% br)**；
  - `home-task-capsules.ts`：**100% (6/6 lines, 100% fn, 100% br)**；
  - `spotlight-quick-jumps.ts`：**100% (65/65 lines, 100% fn, 82.71% br)**；
  - `pwa-home-guide.tsx`：`73.17%`、`spotlight-quick-jumps-view.tsx`：`70%`、`home-task-capsule-hub.tsx`：`71.23%`；
  - A6 总 patch 覆盖率：**`79.30% (429/541) → 94.27% (510/541)`**（远超 50% 阈值）。
- **`1366x768` & `390x844` 响应式定性**（[r4-responsive-1366-390.json](logs/r4-responsive-1366-390.json) + `screenshots/desktop-1366-home.png`）：6 条 PR 档核心路由（`/`、`/hot`、`/tags`、`/graph`、`/favorites`、`/me`）在 `1366x768` 与 `390x844` 下全部 `overflow=-10`、`toolbarIssues=[]`、`touchIssues=[]`、`pageErrors=[]`；首页因 `HomeTaskCapsuleHub` 默认折叠传统分类网格（`navGridCount=0`），`e2e/responsive-matrix.spec.ts` `grid-metrics` 会按设计 `skip`。`main@fc9b51f4e` 上 `响应式矩阵全量（6 视口）` 已为存量 `failure`；PR #1699 `66be5ba39` 该 job 无公开测试断言注解（无 Actions logs 权限，不臆测未见行）。

### 8.5 瘦身后验证与 `main` 存量红定性
- 定向单测 11/11 文件、126/126 用例通过（`EXIT=0`）。
- 后端/核心包 `node scripts/typecheck.mjs`：6/6 通过（83.7s，TS 7.1.2 native，`EXIT=0`）。
- 前端 `node scripts/check-frontend-typecheck.mjs`：0 错误（阈值 0，`EXIT=0`）。
- ESLint 改动 6 文件：0 error / 0 warning（`EXIT=0`）。
- `check-web-overlay.mjs`：9,880 文件一致（`EXIT=0`）；`check-no-raw-palette`（`EXIT=0`）、`check-no-explicit-any`（`EXIT=0`）、`check-pseudo-guards`（`EXIT=0`）、`check-comment-only-assertions`（`EXIT=0`）、`check-sites-budget`（PASS，余量 8,779 B）、`check-isr-routes`（9/9 PASS）。
- 真实栈 1920/390 截图基于 `.next-cmp-a6-r4` 全量刷新（`26/28 PASS`，`PAGE_ERRORS=0`，`HYDRATION_WARNINGS=0`，2 项 FAIL 仍为离线沙箱 B 站外链封面 `/api/media/proxy` 502），另补 `screenshots/desktop-1366-home.png`。
- PR #1699 其余红项归因（[r4-pr1699-ci-delta-66be5ba3.md](logs/r4-pr1699-ci-delta-66be5ba3.md)）：`file-line-ratchet` 20 项违规均非本分支新增（A6 触碰的 4 个大文件全部变短）；`links-pr` 仅扫 `README.md`/`docs`/`wiki.md`（本分支零改动）；`a11y-contrast.test.ts:408` 在 `main` 上亦不存在目标串（存量红）。
