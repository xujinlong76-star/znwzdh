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
