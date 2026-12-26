# A5 今日简报活信息岛 · 隔离真栈补证包

- 原始分支提交：`feat/brief-island-a5-1226@77c15e805284baf3ad2ea88d1bea2e5e7c0595d3`
- Rebase 基线：`github/main@f8cbe58c700622f66399249bf2ea11f6a55214a9`
- Rebase 后代码提交：`382d9f76d` / `a8f777873`（仅代码 commits，无业务代码修改；本目录为纯补证文件）
- 结论标记：**ISSUES（不等于 PASS，未合并、未部署）**

## 隔离真栈配置

- 构建命令：`NEXT_DIST_DIR=.next-a5-verify NAVHUB_E2E_PROD=1 node node_modules/next/dist/bin/next build --webpack`（Next.js 16.5.3 webpack 模式，`BUILD_EXIT=0`，170.19s，内置 TS 25.6s / 0 错）
- 运行栈：`apps/api/src/main.ts`（`:18875`，独立 SQLite `navhub-a5.db`，`NAVHUB_SEED_EMBEDDINGS=0`，1649 站/127 类目/2265 视频）+ `next start`（`:13505`，`NAVHUB_AUTH_REQUIRED=true`，一次性内存随机密钥）
- 宿主网络说明：本机 `Meta Tunnel` / `Tailscale Tunnel` 导致 `127.0.0.1`、`::1`、`localhost` 与 `172.22.160.1` 均 `ETIMEDOUT`，仅 `192.168.1.2` 可通；同时生产默认 CSP 含 `upgrade-insecure-requests`，故在隔离 scratch 目录前置自签 TLS 反代（`https://192.168.1.2:13506` → `http://192.168.1.2:13505`，不改任何业务 CSP 头）完成真实 HTTPS + `enforce/nonce` 采证。
- 阶段口径：
  - Phase 1（`default`）：冷种子 DB + 仓库基线 `data/dist/dramas.unified.json`（`2026-11-30`，已超 7 天门控）→ 实证仅渲染 `场景包今日入口`。
  - Phase 2（`populated`）：仅在隔离 DB 灌入 `hotlist_sources`/`hotlist_entries`（微博/百度/知乎）、两条真实种子站 `health_checks`（`nav-00594940b277` 恢复、`nav-0040b04719f7` 异常），并在隔离目录生成当日 `dramas.unified.json` 副本 → 实证四域全部走真实 API（HTTP 200）渲染；503 态为先真请求写满缓存再由 Playwright `page.route` 注入 503。

## 文件清单

- 截图（10 张，共约 3.6 MB）：
  - `01-default-1920.png` / `02-default-390.png`（默认冷种子整页）
  - `03-live-4domains-1920.png` / `03-live-4domains-1920-island.png`（四域全活 1920 整页与岛裁剪）
  - `03-live-4domains-1920-personalization-off.png`（点击「本地个性化关」后，隐藏收藏存活变化与追剧清单入口，仅重拉 3 条公开 API，0 条 `health-history`）
  - `03-live-4domains-1920-closed.png`（关闭并重载后，仅剩 44px 重开条，0 条 API 请求）
  - `04-live-4domains-390.png` / `04-live-4domains-390-island.png` / `04-live-4domains-390-picker.png`（390px 整页、岛裁剪与选域展开；注：滚屏整页截图中固定顶栏/底栏遮挡为 Playwright `fullPage` 正常叠加）
  - `05-live-503-stale-1920-island.png`（503 故障注入回落旧缓存，显式标注 `旧缓存 · 2026-12-26 12:06`）
- 实测度量与日志：
  - `payload-metrics.json`（webpack 异步 chunk `static/chunks/95515.f605b596fffab55d.js`：59,961 B raw / 15,803 B gzip，`briefIslandInHomeInitial: false`）
  - `live-metrics-default.json` / `live-metrics-populated.json`（SSR 444,962 B / 0 字节 A5、`overflow`、`broken`、`smallButtons`、`apiResponses`、`cspViolations`、`hydrationWarnings`）
  - `build-webpack-e2e.log` / `bundle-budget-report.log`

## 已实测的阻塞/待修项（本补证单未擅改业务源码）

1. **ESLint 阻断错误（会拦截 CI `test-web`）**：`apps/web/src/components/brief-island.tsx` 第 802 行 `error prefer-const`（`'updated' is never reassigned`），第 788 行 `warning`（多余 `eslint-disable react-hooks/exhaustive-deps`）。
2. **PR 草稿 / CI**：本机无 `gh` CLI，且 `GITHUB_TOKEN`/`GH_TOKEN` 未设置；公开 API 查询 `feat/brief-island-a5-1226` 当前 0 PR、0 Actions run。
3. **视觉/交互打磨项（非阻断）**：1 域或 3 域时桌面 2 列网格右半留空；选域芯片（`热榜`、`收藏存活变化`）与卡片标题（`热榜缓存精选`、`收藏站存活变化`）措辞微差；503 态 `旧缓存 · 按 2026-12-26 轮换 · 2026-12-26 12:06` 日期重复且子源仍显示相对时间；切换「本地个性化关」后在 `requestIdleCallback(1500ms)` 重拉前会短暂闪现旧缓存徽章。
