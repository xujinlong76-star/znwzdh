# A5 今日简报活信息岛 · 返修关闭单真栈证据包（v2）

- 基线主干：`github/main@aa1a9bef6702f40c75380eae77505a31f06ad76b`（已 rebase，与 CSP/A4 无冲突 hunk）
- 本轮返修范围（仅 A5 自身文件）：
  - `apps/web-overlay/src/lib/brief-island.ts`：默认偏好改为保守档（`enabled: true, expanded: false, localPersonalization: false, enabledDomains: { hotlist: false, drama: false, 'favorites-health': false, scenes: true }`）；`parseBriefIslandPrefs` 缺省兜底改为引用 `BRIEF_ISLAND_DEFAULT_PREFS`；`expanded=false` 时 `loadBriefIslandSnapshot` 零请求、零本地存储读取并保留已净化缓存。
  - `apps/web-overlay/src/components/brief-island.tsx`：收起态渲染紧凑控制条（`data-testid="brief-island-collapsed"`，含选域/展开/关闭按钮，均 `min-h-11`）；挂载 `useEffect` 在 `!enabled || !expanded` 时中止在途请求且不发起任何加载；切换域/个性化时仅在 `snapshot === null` 才用缓存预热（消除旧缓存闪屏）；单域/奇数列 `scenes` 满宽无孤格；503 轮换徽章去重日期；修复 `prefer-const` ESLint 错误（原第 802 行）与多余 `eslint-disable`（原第 788 行）。
  - `apps/web-overlay/test/brief-island-a5.test.ts`：先红后绿新增 4 条保守默认守卫（RED: `3 failed | 29 passed` → GREEN: `32/32 passed`）。

## 隔离真栈实测环境

- 构建：`NEXT_DIST_DIR=.next-a5-verify NAVHUB_E2E_PROD=1 node node_modules/next/dist/bin/next build --webpack`（Next.js 16.5.3 webpack 模式，`BUILD_EXIT=0`，435.53s，291 路由全部产出）。
- 后端：`apps/api/src/main.ts`（`:18875`，独立 SQLite `navhub-a5.db`，1,649 站 / 127 类目 / 2,265 视频，`NAVHUB_AUTH_REQUIRED=true`，一次性内存随机凭据）；四域全活态场景在隔离 DB 灌入微博/百度/知乎热榜、2 站 `health_checks` 跳变与当日 `dramas.unified.json` 副本。
- 网络与 CSP：宿主 `Meta Tunnel` / `Tailscale Tunnel` 致 `127.0.0.1`、`::1`、`localhost`、`172.22.160.1` 超时，隔离栈绑定 `192.168.1.2`（API `:18875` / Web `:13505`），前置 scratch 自签 TLS 反代（`https://192.168.1.2:13506` → `http://192.168.1.2:13505`），不改动任何业务 CSP 头。
- SSR 核验（`http://192.168.1.2:13505/`）：HTTP 200，`444,962 B`（`434.53 KB`），`containsBriefIsland=false`，`cspNonce=true`，`cspReportOnly=false`，`X-Frame-Options: SAMEORIGIN`。

## 已入仓文件清单（17 项，含本 README，全部受 git 跟踪）

- 截图（12 张 PNG）：
  - `01-default-1920-collapsed.png`（1920 默认保守收起态，高 62px，0 API 请求，0 小按钮）
  - `01-default-1920-expanded-default.png`（1920 点击展开默认态，仅调 `/api/hub/scenes`，满宽 1556px 无孤格）
  - `02-default-390-collapsed.png`（390 默认保守收起态，高 107px，0 API 请求，0 溢出）
  - `02-default-390-expanded-default.png`（390 点击展开默认态，仅调 `/api/hub/scenes`，满宽 340px）
  - `03-optin-4domains-1920.png`（1920 用户显式全开四域 2×2 均分整页，772px×4）
  - `03-optin-4domains-1920-island.png`（1920 四域岛裁剪）
  - `03-optin-4domains-1920-personalization-off.png`（1920 关本地个性化：0 `health-history`、0 旧缓存闪屏、`hasWatchlistLink=false`、`scenes` 1556px 满宽）
  - `03-optin-4domains-1920-closed.png`（1920 关闭态重载：44px 重开条，0 API 请求）
  - `04-optin-4domains-390.png`（390 全开四域整页，0 溢出，0 破图）
  - `04-optin-4domains-390-island.png`（390 四域岛裁剪；注：滚屏时粘性双行移动顶栏叠加属正常捕获伪影）
  - `04-optin-4domains-390-picker.png`（390 选域展开，岛内 `0/29` 小按钮）
  - `05-optin-503-stale-1920-island.png`（1920 503 故障注入回落旧缓存，徽章去重日期为 `旧缓存 · 轮换 · 2026-12-26 15:35`）
- 度量与日志（2 份 JSON + 2 份 UTF-8 TXT）：
  - `live-metrics-v2.json`（SSR、overflow、broken、smallButtons、domainWidths、API 请求列表、`immediateBadges`、CSP/水合/console 统计）
  - `payload-metrics-v2.json`（webpack 异步 chunk `static/chunks/95515.3383c25e59e93ae8.js`：62,926 B raw / 16,130 B gzip，`briefIslandInHomeInitial: false`）
  - `build-webpack-e2e-v2.txt`（完整 `next build --webpack` 构建日志，`.txt` 避开 `*.log` 忽略）
  - `bundle-budget-report-v2.txt`（`check-bundle-budget.mjs --report` 实跑输出；注：Next 16 webpack 不产出 `app-build-manifest.json`，脚本回落误标为 `turbopack`）
- 说明文档：`README.md`

## 校验结果

- 定向 Vitest：8/8 文件，**187/187 passed**（14.55s，含 `brief-island-a5.test.ts` 32/32）
- 官方 Typecheck：`node scripts/typecheck.mjs` **6/6 包 passed**（31.9s，TS 7.1.2 native）；`node scripts/check-frontend-typecheck.mjs` **0 errors**
- ESLint（A5 相关文件）：**0 errors**（`brief-island.tsx` / `brief-island.ts` / `brief-island-a5.test.ts` 0 错 0 警告；仅 `navigation-content.tsx` 留有 2 条既有 warning）
- 视觉子代理独立核验：10 张核心 v2 截图 **PASS**（岛内 0 违禁词、0 溢出、0 孤格、0 日期重复）
