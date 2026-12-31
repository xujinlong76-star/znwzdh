# 变更记录（CHANGELOG）

> 本仓库此前没有 CHANGELOG，此文件自 2026-11-28 起建立。
> 格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号跟随 `package.json`。
> 每条须附**可复核的证据**：文件:行号 / 生成命令 / 测试文件名。**未验证的改动不写进来。**

## [未发布]

### 新增

- **部署 CI 分级闸门（2026-12-30，分支 `feat/ci-deploy-gate-1230`，Open PR `#1867` 待独立审核，未合并未部署）**：基于 `github/main@89062e1e`（已含 `#1854` 方案 B2 死锁解除）变基并在 `.github/workflows/deploy.yml` 审批（`environment: production`）前新增前置 `gate` job，令 `deploy` 强制 `needs: [plan, gate]` 与 `needs.gate.result == 'success'`（不接受 `skip_tests` 绕过）。新增零依赖纯逻辑与 CLI（`scripts/lib/deploy-ci-gate.mjs`、`scripts/deploy-ci-gate.mjs`），动态解析 `.github/workflows/ci.yml` 中 `ci-passed.needs` 的 14 个上游作业（23 个实例），拒绝 `cancelled`/`timed_out`/`skipped`/缺失分片/排队/PR `docs_only` run/API 报错。按 2026-12-30 Muse 裁定将 `.github/deploy-ci-exemptions.json` 刷新为当前存量失败集——取自 `main@89062e1ee` 全量 run `52689534940`（PR `#1865`，与 PR `#1867@0310a4ae` run `52690240489` 完全一致、与 `main@75effcf63` 零代码差异）的 **16 项**上游失败实例（`shrink-only`，每周清 2 项、8 周错峰到期 `2027-01-06`–`2027-02-24`，`maxTtlDays: 60`；原 `51559096533` 中已转绿的 `test-postgres` 已移出，7 个绿灯上游实例不可豁免，清零自动收紧 `strict-all-green`）。连同 `scripts/deploy-ci-gate.test.mjs` 与 `docs/CI-CD-PIPELINE.md` 第六节一并入仓（零带生成物三件套）。证据：`--validate-exemptions`（`16/16`）/ `--check-workflow` / `scripts/deploy-ci-gate.test.mjs`（`24/24`，旧版 `deploy.yml` 曾证伪 `3 failed | 21 passed`）/ 5 类变异（5/5 捕获）全绿；`gate` dry-run 实证——实时 `main@75effcf63`（`run 52695416920` `pending`）诚实拦为 `ci-pending`（`exit 1`），回放 `52689534940` 当前 16 存量红放行为 `exempted-pass`（`exit 0`），叠加新红 `audit` / 已毕业 `test-postgres` 均拦为 `blocked-new-red`（`exit 1`），分片 `cancelled` 拦为 `blocked-incomplete-or-nonexemptible`（`exit 1`）。

### 变更

- **PR #1829 详情页子站生态增强 · Round 5 优化收口（2026-12-31，分支 `feat/detail-subsites-enhance-1229`，未合并未部署，待独立审核）**：
  - **FAQ 截断修复与单一数据源**：`apps/web-overlay/src/lib/site-decision.ts`（及镜像）移除 `cleanFaqList(..., 50)` 截断、保留去重全量计数并仅将示例名称 `[...new Set(subLinks)].slice(0, 8)`；`site-decision-kit.tsx`（及镜像）改为复用 `directSubLinks(site.actions, { selfUrl: site.url }).map((a) => a.label)`，与 `SiteSubLinks` / `ItemList` JSON-LD 同源。
  - **Portal 浮层逃逸、锁滚、渐隐与防孤行**：`site-sub-links.tsx`（及镜像）改用 `createPortal(..., document.body)` 渲染 Hover `popover` 与移动 `sheet`/`backdrop`（`z-index: 60` 压住 `GlobalTopBar` `z-index: 30`），打开 `sheet` 锁 `document.body.style.overflow = 'hidden'` 并在关闭恢复；新增 `ResizeObserver` + `onScroll` 更新 `dataset.fadeLeft`/`dataset.fadeRight` 配 `globals.css` 移动端 `<=639px` `mask-image` 右/左缘渐隐；子站卡 `b`/`small` 改 `overflow-wrap: break-word; text-wrap: pretty;`，消除 6 处单字孤行；`packages/core/src/ecosystem-batch1.ts` 第 10–11 行陈旧注释同步修正（百度学术 200、贴吧 403）。
  - **先红后绿、真实 SSR 实拍与 QA 复检**：新增守卫先红 `RED_EXIT=1` → 修后定向 Vitest `3/3` 文件 `76/76` 通过、`check-frontend-typecheck.mjs` `0` 错；零回环 Next.js 16 SSR 实拍 7 张 `screenshots/ssr-r5-*.png` + `ssr-google-audit-r5.json`（`231,000 B`、`HTTP 200`、`ItemList: 89`、FAQ 实显 `89`、`popoverInBodyDirect: true`、`backdropParentIsBody: true`、`topBarCoveredByBackdrop: true`、`bodyOverflowLocked/Restored: true`、`allOpenIcons: 89/89`、`pageErrors: 0`、`hydrationWarnings: 0`、`missingAssets: 0`、`allOpenPopoverCount: 0`），独立视觉 QA 子代理复检 **PASS**。已 `--no-ff` 合入远端 `dd89c1e33`（`W-DEV-102`：`site-detail-view.tsx` 实显优先去重补位、`site-sub-links.ts` 跳过无有效 URL 候选、`site-detail-recommendations.test.ts`，并撤出本地进度表 `58q8-开发进度总表.md`）。

- **PR #1829 详情页子站生态增强 · Round 4 rebase 至 `main@89062e1ee` 并移除文档生成物（2026-12-30，分支 `feat/detail-subsites-enhance-1229`，未合并未部署，待独立审核）**：
  - **移除生成物与变基对齐**：PR `#1854` 合入 `main`（`5103e45bf`）且 `regen-generated-docs.yml` 回推三件套（`89062e1ee`）后，本分支自 `9f1097775` rebase 至 `github/main@89062e1ee`（冲突仅发生在 `4ca2b6cd8 → 41c20991e` 的 `docs/docs-index.json` 与 `docs/metrics.json`，按 `main` 版本解冲突剔除；`41c20991e` 实际仅改 3 个非文档文件，`b934e92dd` 的 `opensearch.test.ts` 重复补丁自动丢弃）。`git diff --name-only github/main..HEAD -- docs/` 为空，`check-generated-not-in-pr.mjs` 校验 110 路径 `EXIT=0`；`packages/store/migration-source-manifest.json` 相对 `main` 仅保留 `dialect.ts` 一行差异，`check-generated-consistency.mjs --source-only` `EXIT=0`（28 依赖 / 41 迁移 / 69 脚本）；`check-hooks-fresh.mjs` `EXIT=0`；子站数据、去重改动与 Round 3 截图证据零丢失（`9f1097775..HEAD` 对应目录 diff 为空），5 个关键文件双镜像 SHA-256 全部 `SAME`。
  - **rebase 后实跑验证**：定向 Vitest 14/14 套 `182/182` 通过（`VITEST_EXIT=0`，`24.30s`，含 `site-sub-links` 29/29、`opensearch` 5/5、`mock-hygiene` 4/4、`ecosystem-empty-actions` 4/4、`core` 36/36）；`node scripts/check-frontend-typecheck.mjs` `0` 错（`TSC_EXIT=0`）。状态：**未合并未部署，待独立审核**。

- **PR #1829 详情页子站生态增强 · Round 3 关缺口收口（2026-12-30，分支 `feat/detail-subsites-enhance-1229`，未合并未部署，待独立审核）**：
  - **同区块重复外链清零（先红后绿）**：`site-detail-view.tsx` 双镜像（`1768→1756` 行，低于 `1769` 棘轮）Hero URL 文本改不可点 `<span>`、主按钮「立即直达官方主站」升级 `<SiteOutboundLink>`，平替卡 URL 文本改 `<span>` 并补外链图标 `aria-label`（保留 `reportVisit`/`detail_alt_list`/`externalRel` 契约）；`site-sub-links.test.ts` 新增同区外链去重守卫，旧码先红 `2≠1`（`RED_EXIT=1`）→ 修后 `29/29` 全绿。
  - **详情页顶栏与紧凑截图槽**：`apps/web-overlay/src/app/site/[id]/layout.tsx`（及镜像）复用全站 `GlobalTopBar`；`site-screenshot.tsx`（及镜像）将 `!shot` 空态从 `320px` 收紧至 `58px` 紧凑单行占位（真图 `16/10` 槽位不变），移动端 390px 首屏完整露出 Hero 操作区与子站区入口。
  - **CI 19 红归因与总表入仓**：`ci-19-attribution-1230-r3.md` 实证 `ce56bf804` 覆盖率 41 条失败断言 `NEW_IN_CE56=[]`/`ONLY_IN_OURS_TESTS=[]`，新增 `E2E (mobile-narrow)` 为基线 flaky `diy-layout.spec.ts:903`（对照 Run `52563108150` 首轮亦红）；因治理 PR `#1854` 仍 `open/merged=false`，按「不跳门禁」暂未剔除 `docs/docs-index.json`/`docs/metrics.json`（注：此为 Round 3 时点快照；`#1854` 现已合入 `5103e45bf`，两份生成物已于上方 Round 4 rebase 至 `main@89062e1ee` 剔除）；`58q8-开发进度总表.md` 已同步纳入本 PR diff（状态如实标「未合并未部署」）。
  - **真实 SSR Round 3 整页截图与验证**：`ssr-google-audit-r3.json` + 9 张 `screenshots/ssr-r3-*.png`（G 盘 `next build --webpack` `EXIT=0` + `app.renderToHTML()` + Playwright 内存路由）：`237,213 B`、`HTTP 200`、`hasHeader: true (57px)`、`screenshotSlotHeight: 58px`、`dupExternalAcrossSections: []`、`dupExternalSameSection: []`、`subLinkInternalDups: []`、`allOpenIcons: 89/89`（65 真标 + 24 域首字母 SVG 占位，零灰块零破图）、`pageErrors: 0`、`hydrationWarnings: 0`、`missingAssets: 0`（2 条 `consoleErrors` 为离线 `abort()` 外源触发 `net::ERR_FAILED`）；QA 子代理验收 0 高严重度问题，登记非阻断微瑕：`.sl-backdrop` `z-index: 60` 受 `<main>` 层叠上下文约束致 `GlobalTopBar` 未被遮罩压暗。定向 Vitest 12/12 套 `173/173` 通过，`fullscan-a8` 对 `site-detail-view.tsx` `0` 命中，`check-frontend-typecheck.mjs` `0` 错（`TSC_EXIT=0`）。

- **PR #1829 详情页子站生态增强 · 缺口闭环收口（2026-12-30，分支 `feat/detail-subsites-enhance-1229`，待审核未合并未部署）**：
  - **13 条待核子站 URL 逐条复核与死链清除**：严格 TLS+Cookie jar+Chrome 实测（详见 `deliverables/evidence/detail-subsites-enhance-1229/pending13-recheck-1230.md` 与 `.json`），总数 **204 → 202 条**：新增核验 200 共 5 条（`admin.google.com`、`microsoft-365`、`onedrive.com` 与真实 Chrome 实测 `outlook.live.com`/`todo.microsoft.com` 301→200），保留标注 6 条合法官方反爬/限流域名（`gemini` 302 abuse、`scholar`/`images` 429、`books`/`tieba`/`sora` 403 CF challenge），**删除 2 条确认天猫泛域名死链** `myseller.tmall.com` 与 `xinpin.tmall.com`（与随机不存在子域同跳 `store.taobao.com/shop/noshop.htm`「没有找到相应的店铺信息」；官方商家后台 `myseller.taobao.com` 已在淘宝清单）— 改动 `packages/core/src/ecosystem-batch1.ts`、双镜像 `site-sub-links.test.ts`（天猫 `3→1`）与 `changelog-data.ts`（保持 `pending=35`）。
  - **CI 18 红逐项归因**（`ci-18-attribution-1230.md`）：对比无关 PR `52569228840` 覆盖率全量 41 条失败断言 `ONLY_IN_OURS_TESTS: []`（17 项为存量/OOM 基线红，PR #1829 反而消除了 `mock-hygiene` 与 `site-detail-view.tsx` 行数棘轮及 migration manifest 漂移）；唯一分支引入红为 `PR 不带文档生成物`（`docs/docs-index.json`、`docs/metrics.json` 与本地 `scripts/install-git-hooks.mjs:196` `pre-commit` 死锁，不跳钩子，待独立治理 PR 拆解）。
  - **真实 Next.js 16 SSR 整页 `/site/google` 实拍**（`ssr-google-audit-1230.json` + 9 张 `screenshots/ssr-*.png`）：G 盘隔离 `next build --webpack` (`EXIT=0`) + 进程内 `app.renderToHTML()`（零 TCP/零 loopback）+ Playwright Chrome 内存路由实拍（`232,271 B`、`HTTP 200`、4 类 JSON-LD 含 `ItemList: 89`、`h1Count: 1`、桌面/移动 0 横向溢出、65/65 本地图标加载、移动端第 2 组 `▸→▾` 首击展开、Sheet 焦点陷阱闭环、`consoleErrors/pageErrors/hydrationWarnings/missingLocalAssets` 全 `0`）；独立全页复数：子站区站内重复 `0`、母站自链 `0`、跨区外部重复 `0`、`/videos?q=Google` 仅 `1` 处；顺带实测发现 `main` 基线 `site-decision.ts:430` 的 `cleanFaqList(..., 50)` 截断导致 FAQ 显示 `50 个子站`（待独立修复，不混入本 PR）。
  - **实跑验证**：定向 Vitest 11 文件 `128/128` 通过（首轮 9 文件 `96/96` + 复跑 `site-sub-links` 28/28、`mock-hygiene` 4/4）；`node scripts/check-frontend-typecheck.mjs` `0` 错误（`TSC_EXIT=0`）；双镜像 SHA-256 一致。

- **长期 C · 首页任务胶囊重构（阶段 1，待 Muse 审核，未合并未部署）**：基于 `github/main@898b606c4`，新增 `apps/web-overlay/src/lib/home-task-capsules.ts`、`apps/web-overlay/src/components/home-task-capsule-hub.tsx` 与 `apps/web-overlay/test/home-task-capsule-hub.test.ts`，在 `navigation-content.tsx`（及镜像 `apps/web/src/components/navigation-content.tsx`）最小挂载并默认折叠传统分类网格为二级区（编辑态/单分类聚焦/工作区筛选自动展开，底部 SEO 目录带与全部详情/子站路由保留）。覆盖精选 + 10 个高频任务胶囊（含查快递/看剧/找免费AI/办政务/抠图/写论文等），原生 `GET /search` 表单复用 `buildZeroResultEngines` 多引擎出口，59/59 本地图标实存且无竞价混排。证据：守卫先红后绿（7/7 + 双向变异 exit 1 还原）、12/14 套定向守卫全绿（143/145，唯一既有项为 `tw-source-coverage` 主干 `sitemap` 2 路由）、`check-frontend-typecheck.mjs` 0 错、`check-web-overlay.mjs` exit 0、`next build --webpack` exit 0、零回环真实 Chrome 1920/390 截图（溢出 0 / 破图 0 / 圆角图 0 / 小按钮 0 / 控制台报错 0）；因当前 Windows 环境阻断 `127.0.0.1` 回环 TCP，完整 HTTP 跨页全栈旅程与 `feat/integration10-1225` 在 `navigation-content.tsx` 的 2 处合并点留待 Muse 审核环境复验。

### 修复

- **生成物漂移治理与方案 B2 规则对齐（PR 待合入，未部署）**：解决 `main@fb588b6e` 存量三件套漂移（`docs-index` `581→582`、`docs-metrics` `bffRoutes 71→73`、`FILE_INDEX` `12755→12811`）及本地 `pre-commit` 与 CI `check-generated-not-in-pr.mjs` 互斥死锁（堵死 PR `#1828`/`#1829` 等）。
  - **一致规则（方案 B2 主干后置生成）**：`docs/CODEBASE_FILE_INDEX.md`、`docs/docs-index.json`、`docs/metrics.json` 一律不进 PR，合并后由 `regen-generated-docs.yml` 统一重出回推 `main`。
  - **本地钩子与清单对齐**：`scripts/install-git-hooks.mjs` 移除旧 `gen-docs-index/metrics --check` 阻断，复用 `scripts/check-generated-not-in-pr.mjs` 拦暂存区三件套；`scripts/gates.json` 撤下 `docs-index-check`/`docs-metrics-check`，改登 `generated-not-in-staged`；三份生成器（`gen-docs-metrics.mjs` 另去 `node: process.version` 环境 churn、`gen-docs-index.mjs`、`gen-file-index.mjs`）提示语统一改为 B2 口径。
  - **regen 解耦与源侧解锁**：`scripts/check-generated-consistency.mjs` 新增互斥校验的 `--generated-only`（只验三件套交叉口径，导出 `parseConsistencyMode`）；`.github/workflows/regen-generated-docs.yml` 改用 `--generated-only` 作回推门槛（源侧 `--source-only` 仅告警 + 开/更去重 issue，永不自动写 manifest），并加 `origin/main` 重生成、non-ff 3 次重试、`if: github.ref == 'refs/heads/main'`；`packages/store/migration-source-manifest.json` 同步 `driver.ts`（`fb2d749c2` / PR `#1691` 遗留，合并后替代开放 PR `#1743`）与 `check-generated-consistency.mjs` 2 项 SHA-256。
  - **先红后绿验证**：`scripts/precommit-generated-b2.test.ts`、`scripts/regen-generated-docs-workflow.test.ts`、`scripts/generated-consistency-mode.test.ts` 改前全红 → 改后连同 `check-generated-not-in-pr`/`check-gates-registry`/`check-hooks-fresh`/`gen-docs-metrics`/`gen-docs-index` 全部通过；`check-hooks-fresh`、`check-gates-registry`、`check-ci-gate`、`--source-only` 均 `exit 0`；两轮本地 `regen` 演练验证 `582`/`bffRoutes:73`/`12811` `--generated-only` `exit 0` 后还原三件套（本 PR 零带生成物）。合入后各工作树请执行 `node scripts/install-git-hooks.mjs` 重装本地钩子。
  - **2026-12-30 收口补充（归因清零 + 行为守卫 + 证伪复核）**：
    - `c8489e1bb` CI 19 红（CI `52645219686` 17 项 + DIY `52645219690` 2 项）对照基线 PR `52569228840` 与 `main@fb588b6ee` 逐项归因：18 项为存量/基建（OOM）/时钟炸弹（`hotlist-brief.test.ts:558` `04:00–11:00 CST` 命中 `brief.ts:491`）/聚合门；本分支较基线已修 `mock-hygiene.test.ts` 与 `--source-only` manifest 漂移；**唯一分支引入红** `scripts/precommit-select.test.ts:162`（新增真消费者 `precommit-generated-b2.test.ts` 致 `12→13`）已改为真消费者断言 + `<=16` 且 `< scriptsTotal/4` 口径清零。
    - `scripts/precommit-generated-b2.test.ts` 增补行为级用例，直跑 `scripts/check-generated-not-in-pr.mjs` 验证纯文档 `exit 0`、任一生成物 `exit 1`。
    - 旧基线 `main@fb588b6ee` 证伪：`docs-index` `581→582`、`bffRoutes` `71→73`、`FILE_INDEX` `12755→12814`、`node: v24.24.0`；新 B2 15 项断言旧 `0/15` → 新 `15/15`；旧钩子 vs CI 死锁双向冲突、新钩子与 CI 一致；`--source-only`/`--generated-only` 与 `--write-migration-manifest` 互斥均 `exit 1`。
    - 实跑验证：12 套定向 Vitest `108/108` 绿，`scripts/typecheck.mjs` `6/6` 包通过（`TypeScript 7.1.2 native`，`155.6s`），`vendor-web.mjs` + `scripts/check-frontend-typecheck.mjs` `0` 错（`FE_TSC_EXIT=0`）；`check-pseudo-guards`、`check-comment-only-assertions`、`check-hooks-fresh`、`check-gates-registry`、`check-ci-gate` 均 `exit 0`。

### 移除

### 安全

## [0.1.0] - 待发布（Tag 待维护者拍板，见 `docs/releases/v0.1.0-draft.md`）

### 新增 · 发布与可观测机制（2026-12-14，成熟度评估 E 线）

- **版本与发布约定**：`docs/RELEASE.md`（SemVer、CHANGELOG 结转、发布检查、
  回滚锚点）+ `scripts/release-check.mjs`（核对版本/CHANGELOG/发布说明/
  迁移清单/生成物漂移，`--build` 额外构建）+ `docs/releases/v0.1.0-draft.md`
  一键发布材料。打 Tag/Release 本身仍等维护者拍板。
- **security.txt**：`apps/web-overlay/public/.well-known/security.txt`
  （联系渠道站内 `/me/feedback`，RFC 9116 字段齐全；overlay 为源、构建时同步镜像）。
- **监控告警最小实现**：`scripts/health-probe.mjs`（探活匿名面、重试、结构化
  告警事件、退出码）+ `scripts/backup-freshness.mjs`（备份超龄/缺清单告警），
  判定逻辑由 `scripts/ops-release-probe.test.ts` 钉住；定时 workflow 单独排队。
- **备份恢复补齐**：`docs/BACKUP-RUNBOOK.md` 增恢复演练模板、验证点清单、
  PostgreSQL 恢复步骤与新鲜度告警接线。


### 新增

- **立项规格落盘制度**：`docs/specs/` 成为大需求立项唯一落盘地，命名 `SPEC-<功能名>-<YYYY-MM-DD>.md`，六节必填（目标与范围 / 验收标准 AC / API 与 Schema 契约 / UI 状态规范 / 不做清单 / 影响面与回滚）。
  - 约定说明：[`docs/specs/README.md`](docs/specs/README.md)
  - 索引登记：[`docs/INDEX.md`](docs/INDEX.md) 「立项规格（现行）」节、`docs/docs-index.json`（`specs/README.md`、`specs/SPEC-首访信任-2026-11-27.md` 两条，`source=disk-extra`）
- **首访信任立项规格**：[`docs/specs/SPEC-首访信任-2026-11-27.md`](docs/specs/SPEC-首访信任-2026-11-27.md)（377 行，v2）。**签字状态：架构师契约已冻结 ✅ ｜ 总管范围/排期已签 ✅ ｜ 测试工程师 AC 可测性待签**（L311）。

### 修复 · 首访信任（F1 / F2 / F3 / F4′）

四项修复均已落到 `apps/web-overlay/src`，并与 `apps/web` 镜像逐字节一致（SHA256 前 12 位）：

| 缺陷 | 修复位置（apps/web-overlay/src/components/） | 镜像哈希 |
|---|---|---|
| **F1** `features.onboarding` 死开关（全仓零读取方，后台开关关不掉徽章） | `navigation-content.tsx:1669` `showGuideBadge={!isModuleHidden('mod:onboarding-card') && sectionOn('onboarding')}`；`:2566` `showOnboardingCard={sectionOn('onboarding')}`；`home-windows/appearance-guide-dialog.tsx:57` 新增 `showOnboardingCard?: boolean`、`:64` 默认 `true`、`:358` 条件渲染 | `57DFB71D7A78` / `2D60C9EC43CB` ✅ SAME |
| **F2** 徽章关不掉（原判据需 `onboardingDismissed && homepageClaimed` 两键同时成立） | `home-capsule-row.tsx:113` `setGuidePending(!onboardingDismissed)` —— `homepageClaimed` 已从徽章判据摘出 | `2CEE6015DB6D` ✅ SAME |
| **F3** 首页无降级态（全仓 30+ 处别的聚合页都接了 `HubDegradedNotice`） | `navigation-content.tsx:47` import；`:279` 声明 `degradedCatalog?: boolean`；`:333` 默认 `false`；`:2089` 渲染 `HubDegradedNotice`；`:2196` `{!degradedCatalog && sortedCategories.length === 0 && (` —— 降级条与空态**互斥**，不谎报「没有数据」 | `57DFB71D7A78` ✅ SAME |
| **F4′** CTA 文案写「新手向导」但落在外观 Tab（文案与落地不一致） | `navigation-content.tsx:921` `handleOpenAppearanceGuide = useCallback((tab: 'appearance' \| 'guide' = 'appearance')`；`:922` `setAppearanceTab(tab)` —— CTA 现在可直接落 `guide` Tab | `57DFB71D7A78` ✅ SAME |

> 镜像一致性核对命令：`Get-FileHash apps/web-overlay/src/components/<f> -Algorithm SHA256` 与 `apps/web/src/components/<f>` 逐项比对，三者全部 SAME。

### 新增测试

**E2E（Playwright，`e2e/`，全仓 spec 合计 54 个）**

| 文件 | 覆盖 |
|---|---|
| `e2e/first-visit-trust.spec.ts` | AC-1.1c（390×844 移动胶囊行下拉内引导入口 / 1440×900 桌面口径首层不重复露出）、AC-1.2（点徽章直达 guide Tab，`aria-selected=true`）、AC-1.4（F2 两把键**分别独立**置位断言：只置引导键→徽章消失；只置设首页键→徽章仍在） |
| `e2e/first-visit-degrade.spec.ts` | AC-3.1b（降级条可见、带重试，且不在 `[data-bento-canvas]` / `[data-bento-block-id]` 内） |
| `e2e/first-visit-shortcut.spec.ts` | AC-2.2b（`slash` 档 ⌘/Ctrl+K 不 `preventDefault`、无输入框聚焦；`both` / `mod+k` 档仍聚焦顶栏并 `preventDefault`） |

**单元测试（`apps/web/test/`，与 `apps/web-overlay/test/` 镜像一致）**

| 文件 | 覆盖 |
|---|---|
| `first-visit-trust.test.ts` | `F2 / AC-1.4：徽章显隐只由引导键单独决定` |
| `first-visit-degrade-honesty.test.ts` | AC-3.1a 三条：`HubDegradedNotice` 真渲染（`role=status` + 可重试 + 不谎报「没有数据」）、降级 + 空分类时只保留降级条、服务端 `degraded` 一路传到 `degradedCatalog` |
| `ssrf-connection-pinning.test.ts` | SSRF 连接级 pinning：私网与永久阻断地址 / 手动重定向 / 响应限制与超时 / 真实 HTTPS（5 个 describe） |

### 文档

- `docs/INDEX.md`：「我要做什么 → 看哪份」新增立项规格入口；新增「立项规格（现行）」节（含 SPEC 签字状态表）。142 行。
- `docs/docs-index.json`：由 `node scripts/gen-docs-index.mjs` 重生成 —— `docsMdDisk` 105 → 113，登记 `specs/README.md` 与 `specs/SPEC-首访信任-2026-11-27.md`。手写 0 处。
- `docs/metrics.json`：由 `node scripts/gen-docs-metrics.mjs` 重生成（`docsMd` 105 → 113 等随之刷新）。

### 门禁状态（截至 2026-11-28）

| 命令 | exit code | 结果 |
|---|---|---|
| `node scripts/gen-docs-index.mjs --check` | **0** | ✅ docs/ 下 113 份 .md 全部已登记 |
| `node scripts/gen-docs-metrics.mjs --check` | **0** | ✅ 数字在容差内（50833 行 api / 389 路由 / 1968 测试文件） |
| `node scripts/check-root-hygiene.mjs` | **0** | ✅ 根目录受管条目 41 个，无临时探针 / 过程笔记残留 |

**已知遗留（非本轮阻断，需生成器或上游侧改动，超出文档工程师授权）**

- `gen-docs-index.mjs --check` 以 exit 0 通过，但 stderr 有一条软告警：`check-*.mjs` 登记 49、磁盘实物 50，缺 1 份需补进脚本内的 check 清单（每项须写真实用途）。
- `docs/docs-index.json` 的 `scriptsCheckMjs` 常量仍为 49，与本条同源。
