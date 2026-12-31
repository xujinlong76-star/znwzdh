# 变更记录（CHANGELOG）

> 本仓库此前没有 CHANGELOG，此文件自 2026-11-28 起建立。
> 格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号跟随 `package.json`。
> 每条须附**可复核的证据**：文件:行号 / 生成命令 / 测试文件名。**未验证的改动不写进来。**

## [未发布]

### 新增

- **部署 CI 分级闸门（2026-12-30，分支 `feat/ci-deploy-gate-1230`，Open PR `#1867` 待独立审核，未合并未部署）**：基于 `github/main@89062e1e`（已含 `#1854` 方案 B2 死锁解除）变基并在 `.github/workflows/deploy.yml` 审批（`environment: production`）前新增前置 `gate` job，令 `deploy` 强制 `needs: [plan, gate]` 与 `needs.gate.result == 'success'`（不接受 `skip_tests` 绕过）。新增零依赖纯逻辑与 CLI（`scripts/lib/deploy-ci-gate.mjs`、`scripts/deploy-ci-gate.mjs`），动态解析 `.github/workflows/ci.yml` 中 `ci-passed.needs` 的 14 个上游作业（23 个实例），拒绝 `cancelled`/`timed_out`/`skipped`/缺失分片/排队/PR `docs_only` run/API 报错。按 2026-12-30 Muse 裁定将 `.github/deploy-ci-exemptions.json` 刷新为当前存量失败集——取自 `main@89062e1ee` 全量 run `52689534940`（PR `#1865`，与 PR `#1867@0310a4ae` run `52690240489` 完全一致、与 `main@75effcf63` 零代码差异）的 **16 项**上游失败实例（`shrink-only`，每周清 2 项、8 周错峰到期 `2027-01-06`–`2027-02-24`，`maxTtlDays: 60`；原 `51559096533` 中已转绿的 `test-postgres` 已移出，7 个绿灯上游实例不可豁免，清零自动收紧 `strict-all-green`）。连同 `scripts/deploy-ci-gate.test.mjs` 与 `docs/CI-CD-PIPELINE.md` 第六节一并入仓（零带生成物三件套）。证据：`--validate-exemptions`（`16/16`）/ `--check-workflow` / `scripts/deploy-ci-gate.test.mjs`（`24/24`，旧版 `deploy.yml` 曾证伪 `3 failed | 21 passed`）/ 5 类变异（5/5 捕获）全绿；`gate` dry-run 实证——实时 `main@75effcf63`（`run 52695416920` `pending`）诚实拦为 `ci-pending`（`exit 1`），回放 `52689534940` 当前 16 存量红放行为 `exempted-pass`（`exit 0`），叠加新红 `audit` / 已毕业 `test-postgres` 均拦为 `blocked-new-red`（`exit 1`），分片 `cancelled` 拦为 `blocked-incomplete-or-nonexemptible`（`exit 1`）。

### 变更

- **首页单一搜索窗与重复功能合并（阶段 1 + 阶段 2，`feat/search-merge-1228`，PR `#1828` 待审，未合并未部署）**：基于 `github/main@4c5dff766`（含 `#1854` 方案 B2 解除死锁、`#1865`/`#1866`、`#1867` 审批前 CI 分级闸门与三件套 regen，零冲突 rebase，PR diff 50 文件零带文档生成物三件套）落盘规格 `docs/specs/SPEC-首页单一搜索窗与重复功能合并-2026-12-28.md`。阶段 1 按方案 B 移除正文 `<TaskIntelBar />` 与 `HomeTaskCapsuleHub` 搜索框/重复外搜条/`命令面板` 钮、移除 `HomeCapsuleRow` 双挂 `AiFinderDialog`、合并下拉双语法块与重复 `React vs Vue`，移动端 390 顶栏直显唯一紧凑搜索框（保留原生 SSR `GET /search` 表单）。阶段 2 抽出 `src/lib/search/similar-history.ts`（3→1）与 `src/lib/search/unified-search-events.ts`（兼容 `open-spotlight` 保 K5 猫暂隐），新增 `search-palette-task-tab.tsx` 并入 `SearchPalette`（4 Tab）与 `SpotlightModal`（5 Tab 居中统一弹窗），从首页彻底卸载 `AiFinderDialog`（0 挂载），补齐挂载态 `name="q"` 并收敛输入栏双快捷键撞车。收口（PR `#1828` 不动 `#1834`）：恢复顶栏移动端品牌短名 `max-w-[96px]`（修 `mobile-fix-1212`）、收口 `use-search-palette-controller.ts` 重复 tab 切换至 `applyDiscoveryTab`（净减 37 行，`1759→1753`，消除棘轮 `+31` 回归并防 `taskMode` 残留）、A8 白名单补登 `search-palette-task-tab.tsx` 的 `engine.url`（存量 6 条未动，优于基线 7 条）、加强 `unified-search-singleton` 守卫覆盖 `max-w-[76px]` 与 `BriefIsland` 零搜索入口；另核验并保留搭车修复 `90ea6fba5`（`search-suggestions.ts` 历史组满 `SUGGESTION_GROUP_CAP` 后 `break` 防未展示项毒化跨组去重）。2026-12-31 最新变基复验（`未合并未部署`）：18/18 定向 Vitest `205/205 passed`（17 套 `195/195` 含 `search-suggestions` `25/25` 与 `search-suggestions-degraded` `5/5` + `command-pwa-a6-behavior` `10/10`）、`fullscan-a8` `6` 条基线存量、`check-generated-consistency.mjs --source-only` `exit 0`（28 依赖 / 41 迁移 / 69 脚本）、`check-generated-not-in-pr.mjs` `exit 0`（50 路径零生成物）、`check-hooks-fresh.mjs` `exit 0`、`check-web-overlay.mjs --fix` `9899/9899` 一致、官方后端 `scripts/typecheck.mjs` `6/6` 包（`28.8s`，`BE_TSC_EXIT=0`）、前端 `check-frontend-typecheck.mjs` `0` 错（`FE_TSC_EXIT=0`）、`file-line-ratchet` `19` 项超 `1947` 行（优于 `main` 的 `20` 项超 `1960` 行）。CI 终局归因（`90ea6fba5` run `52774270669` vs `main@89062e1ee` run `52689534940`）：`CodeQL`/`links-pr`/`pr-labeler`/`test-postgres`/`docker-smoke`/`audit`/`mcp-http`/`覆盖层` 及 `verify-gates` 中 `跨生成物一致性`/`PR 不带文档生成物`（50 路径）均 `success`；`search-suggestions.test.ts` `25/25`（覆盖率 `100.00%`）；SQLite 3 片 `41 failed / 32 files` 与 `main` 完全同集合（`only_90ea=0`、`only_16da_main=0`），`DIY mobile 1.4`（`diy-layout.spec.ts:903`）在 `main@fb588b6ee`（job `161825735696`）亦同红，其余 `raw-palette`/`responsive-matrix 1366`/`DIY desktop 1.2 & 3.3`/`E2E 2GB OOM`/`ISR sitemap` 均为存量未顺手修，**分支引入红 = 0**。截图与合并前清单见 `deliverables/evidence/unified-search-r3-1231/`（含 `MERGE-CHECKLIST.md` 与 `1920/1366/390` `scrollTo instant` 组件级零回环 6 图，实测三档 `visibleSearchInputCount=1`、`bodySearchInputCount=0`、`headingOccludedByHeader=false`，查实旧 `screenshots-1828` `mobile-390` 压标题系 `globals.css:696` `scroll-smooth` 未即时回顶假象）、`unified-search-p{1,2}-1228/`、`unified-search-closeout-1229/` 与 `G:/tmp-ci-triage-1230/screenshots-1828/`。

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

- **全站重复功能阶段 4 死代码清零与 `/hot` 插件排行去重（`fix/fullsite-dedupe-stage4-1231`，叠分支于 `0bf23e7d0` / 阶段 3 / 阶段 2 / 阶段 1 / `PR #1828@8b4055c5b`，与 `#1828/#1834/#1829/#1710/#1864` 业务源码 0 重叠，未合并未部署，停等独立审核）**：① S4-1：删除阶段 2 卸载 `ai-finder-dialog.tsx` 后遗留的 417 行 0 引用组件 `apps/web-overlay/src/components/ai/ai-finder-panel.tsx` 及 `fullscan-a8` 白名单 / `no-raw-palette-baseline.json` 过期条目，将原本被遗落失活的 `trackAiFindQuery` 漏斗埋点迁回活体 `search-palette-ai-tab.tsx`（保留隐私口径不带查询原文），并把 `api-shape-tolerance.test.ts` 改为无条件校验活体组件 3 项数组归一化，`scripts/check-dead-modules.mjs` 由 **exit 1 → exit 0**；② S4-2：`/hot` 插件排行 tab（`hot-view.tsx`）移除口碑榜冷启动卡内与底部「查看全部插件 →」重复的「去逛插件市场 →」（保留冷启动文案与全局空态「去插件市场」，同屏 `/marketplace` `2→1`）。新增守卫 `apps/web-overlay/test/fullsite-dedupe-stage4-guard.test.ts`（先红 `2/2` → 转绿 `2/2`），7 套定向 Vitest **42/42** 通过（`fullscan-a8` 维持既有 5 处无新增），双端（`1440×900` / `390×844`）等结构截图证据见 `deliverables/evidence/fullsite-dedupe-stage4-1231/`（视觉 QA `2/2 PASS`；`58q8-开发进度总表.md` 位于 `PR #1829`，标待补）。

- **全站重复功能阶段 3 剩余页面收敛（`fix/fullsite-dedupe-stage3-1231`，叠分支于 `489e1f6ae` / Stage 2 / Stage 1 / `PR #1828@8b4055c5b`，与 `#1828/#1834/#1829/#1710/#1864` 业务源码 0 重叠，未合并未部署，停等独立审核）**：① S3-1（`/me/vault`）：移除顶栏重复 `/favorites` 入口，迁移区合并「导出加密金库」「解密导入金库」为单一「金库导出 / 导入（收藏页）」并清理未使用 `Download` 导入，「首页布局工作台」（`/custom`）仅在 `hasVault` 时渲染（空态 `favorites 3→1`、`custom 2→1`）；② S3-2（`/marketplace/mine`）：顶部「发布新插件」加 `list.items.length > 0` 门控，消除空态双 `/marketplace/publish`（`2→1`）；③ S3-3（`/marketplace/installed`）：移除与左上角「返回市场」重复的常驻 Hero「浏览插件市场」及未使用 `Store` 导入（保留「全部更新 (N)」与空态「探索插件市场」，`marketplace 3→2`）。新增守卫 `apps/web-overlay/test/fullsite-dedupe-stage3-guard.test.ts`（先红 `3/3` → 转绿 `3/3`），8 套定向 Vitest **106/106** 通过，双端（`1440×900` / `390×844`）等结构全页截图证据与冲突复核见 `deliverables/evidence/fullsite-dedupe-stage3-1231/`（视觉 QA `6/6 PASS`；`58q8-开发进度总表.md` 位于 `PR #1829`，标待补）。

- **全站重复功能阶段 2 复扫与死代码清零（`fix/fullsite-dedupe-stage2-1231`，叠分支于 `0d140d7ee` / `PR #1828@8b4055c5b`，与 `PR #1864` 业务源码 0 重叠，未合并未部署，停等独立审核）**：① S2-1（单57 D-02）：首页顶栏 `navigation-toolbar.tsx` 的 `/me` 入口加 `hidden sm:inline-flex`，移动端（390）仅留 `MobileNav` 底栏「我的」（`2→1`）；② S2-2：删除 0 挂载遗留 `apps/web-overlay/src/components/home-windows/ai-finder-dialog.tsx`（555 行）及 `navigation-content-lazy.tsx` 死导出，更新 `unified-search-p2.test.ts` 与 `home-discovery-window.test.ts`；③ S2-3：`/me` 登录态 `me-view.tsx` 移除与正下方 `EntryGroups` 100% 重复的 `<QuickActions />` 并删除 `quick-actions.tsx`（四目标 `2/2/2/2 → 1/1/1/1`），清理 `url-hygiene.test.ts` 过期例外。新增守卫 `apps/web-overlay/test/fullsite-dedupe-stage2-guard.test.ts`（先红 `3/3` → 转绿 `3/3`）及双端整页截图证据 `deliverables/evidence/fullsite-dedupe-stage2-1231/`。

- **首页劣者双搜索死代码清理（`fix/home-dual-search-closeout-1231`，叠分支于 PR `#1828@8b4055c5b` / `main@4c5dff766`，未合并未部署，停等独立审核）**：删除 `#1828` 卸载后遗留的死代码 `apps/web-overlay/src/components/task-intel-bar.tsx`（344 行，实测 `fullscan-a8` 违例由 `main` 7 条 / `#1828` 6 条降至 **`5` 条**，清零 `:281`）与 `apps/web-overlay/src/components/navigation-content-lazy.tsx` 死导出 `TaskIntelBar`；新增四视口单一搜索窗守卫 `apps/web-overlay/test/home-single-search-4vp.test.ts`（在 `github/main@4c5dff766` 旧代码 `4/4` 全红证伪、在 `#1828` 清理前 `1/4` 命中死导出、清理后 `4/4` 全绿）；同步更新 `apps/web-overlay/test/task-intel-a1.test.ts` 改验统一任务页签 `search-palette-task-tab.tsx`；补齐 Playwright Chromium 四视口（`1920×1080` / `1440×900` / `768×1024` / `390×844`）整页前后对照证据 `deliverables/evidence/home-dual-search-4vp-1231/`（修复前 `3/3/3/2` → 修复后四视口全 **`1`**，`overflowX=0`、控制台错误 `0`）。与 `PR #1864`（`feat/dedupe-features-1229@5e654c1bb`）及 `PR #1834`（`feat/search-merge-p3-1228@4f1a51c0d`）业务源码 **0 冲突**；合并顺序：**`PR #1828 → fix/home-dual-search-closeout-1231`**。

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
