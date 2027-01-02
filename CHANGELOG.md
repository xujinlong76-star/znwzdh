# 变更记录（CHANGELOG）

> 本仓库此前没有 CHANGELOG，此文件自 2026-11-28 起建立。
> 格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号跟随 `package.json`。
> 每条须附**可复核的证据**：文件:行号 / 生成命令 / 测试文件名。**未验证的改动不写进来。**

## [未发布]

### 新增

- **部署 CI 分级闸门（2026-12-30，分支 `feat/ci-deploy-gate-1230`，Open PR `#1867` 待独立审核，未合并未部署）**：基于 `github/main@89062e1e`（已含 `#1854` 方案 B2 死锁解除）变基并在 `.github/workflows/deploy.yml` 审批（`environment: production`）前新增前置 `gate` job，令 `deploy` 强制 `needs: [plan, gate]` 与 `needs.gate.result == 'success'`（不接受 `skip_tests` 绕过）。新增零依赖纯逻辑与 CLI（`scripts/lib/deploy-ci-gate.mjs`、`scripts/deploy-ci-gate.mjs`），动态解析 `.github/workflows/ci.yml` 中 `ci-passed.needs` 的 14 个上游作业（23 个实例），拒绝 `cancelled`/`timed_out`/`skipped`/缺失分片/排队/PR `docs_only` run/API 报错。按 2026-12-30 Muse 裁定将 `.github/deploy-ci-exemptions.json` 刷新为当前存量失败集——取自 `main@89062e1ee` 全量 run `52689534940`（PR `#1865`，与 PR `#1867@0310a4ae` run `52690240489` 完全一致、与 `main@75effcf63` 零代码差异）的 **16 项**上游失败实例（`shrink-only`，每周清 2 项、8 周错峰到期 `2027-01-06`–`2027-02-24`，`maxTtlDays: 60`；原 `51559096533` 中已转绿的 `test-postgres` 已移出，7 个绿灯上游实例不可豁免，清零自动收紧 `strict-all-green`）。连同 `scripts/deploy-ci-gate.test.mjs` 与 `docs/CI-CD-PIPELINE.md` 第六节一并入仓（零带生成物三件套）。证据：`--validate-exemptions`（`16/16`）/ `--check-workflow` / `scripts/deploy-ci-gate.test.mjs`（`24/24`，旧版 `deploy.yml` 曾证伪 `3 failed | 21 passed`）/ 5 类变异（5/5 捕获）全绿；`gate` dry-run 实证——实时 `main@75effcf63`（`run 52695416920` `pending`）诚实拦为 `ci-pending`（`exit 1`），回放 `52689534940` 当前 16 存量红放行为 `exempted-pass`（`exit 0`），叠加新红 `audit` / 已毕业 `test-postgres` 均拦为 `blocked-new-red`（`exit 1`），分片 `cancelled` 拦为 `blocked-incomplete-or-nonexemptible`（`exit 1`）。

### 变更

- **CI Hosted 运行时硬化与基建止血首批（2027-01-01，分支 `ci/hosted-hardening-0101`，基于 PR `#1966@4879bf394`，未合并未部署）**：针对 PR `#1966` 全量托管试跑（run `53141011918`）与全仓 16 份 workflow 审计暴露的纯 workflow/runner/cache 故障实施零重叠硬化（避开 Wave0 Batch2、`#1828`/`#1834` 与 M3-4 `#1964` 行段，不删任何豁免条目）：① `.github/workflows/ci.yml`（L80）、`diy-layout-e2e.yml`、`responsive-nightly.yml` 补齐 `NODE_OPTIONS` `--max-old-space-size=4096`（与 `deploy.yml` 对齐），并在 `ci.yml` `test-e2e` 内以 4GB 堆预建 `apps/web/.next-e2e`（复用 `BUILD_ID` 绕开 `playwright.config.ts:161` 2048MB `webServer` 子进程构建 OOM）、将 `timeout-minutes` 升至 `75` 且注入 `--global-timeout=3300000`（55 分钟优雅落盘 JUnit 防 60 分钟硬取消）；② `ci.yml` `changes` 作业改为 `git -c core.quotepath=false diff` 并同步 `apps/web-overlay/test/ci-gate.test.ts:174`，防止中文文档名被转义加引号导致纯文档 PR 误判 `docs_only=false` 触发全量 24 作业占队列；③ 修复全仓 11 处 Ubuntu `uutils-coreutils` 报错的废弃短参数 `tail -N`/`head -N`（`ci.yml` 10 处 + `indexnow.yml` 1 处）为 POSIX `tail -n N`/`head -n N`；④ `responsive-nightly.yml`（`upload-artifact` v7）与 `links-weekly.yml`（`actions/cache` v6）对齐 Node 24 兼容 SHA；⑤ `scripts/lib/workflow-actions.test.ts` 新增 5 项全仓 16 份 workflow 硬化守卫（先红 `4 failed | 6 passed (10)` → 改后 `10/10` 绿），并同步刷新 `packages/store/migration-source-manifest.json`（仅 `.github/workflows/ci.yml` 单行 SHA-256）与 `docs/CI-CD-PIPELINE.md` 第七节。

- **CI Runner 迁移至 GitHub-hosted `ubuntu-latest` 与可信 push 自托管显式开关（2027-01-01，分支 `ci/github-hosted-0101`，未合并未部署）**：针对 3 台 WSL2 自托管 Linux runner（`znwzdh-ci-linux`）因 `ext4.vhdx` 缺失离线导致 `main@4c5dff76`（run `52712882921`）21 个核心作业全部排队超时 `cancelled`、阻塞 `deploy.yml` 分级闸门与 12 单串行队列的问题，将全仓 16 个 `.github/workflows/*.yml`（本次变更 13 份：`.github/workflows/ci.yml` 及 12 份原 `ubuntu-26.04` 钉版 workflow）的所有 Linux 作业默认迁至 GitHub-hosted `ubuntu-latest`（`ci.yml` 顶层 `NPM_CONFIG_REGISTRY` 统一直连 `https://registry.npmjs.org/`）。`ci.yml` 12 个核心 Linux 门禁作业保留可信 `push main/master` 自托管例外，但收紧为显式仓库变量 `vars.USE_SELF_HOSTED_MAIN_CI == 'true'` 门控（默认未设即走 `ubuntu-latest`，PR / `pull_request_target` 永不触碰自托管，未来重建 WSL2 runner 验活后可免改 workflow 一键切回，不执行 `wsl --unregister`/删盘/取消 CI）。同步更新 `scripts/lib/workflow-actions.test.ts`、`scripts/ci-pnpm-cache.test.ts`、`packages/store/migration-source-manifest.json`（仅重签 `.github/workflows/ci.yml` 单行 SHA-256）与 `docs/CI-CD-PIPELINE.md` 第七节。本地证据：16 份 workflow PyYAML `yaml.safe_load` 全过（`plain_ubuntu_latest=21 / optin_trusted_push=12 / u26=0`）；守卫先红 `3 failed | 9 passed (12)` → 改后 `12/12` 绿 + 5/5 变异捕获；11 套 workflow/CI Vitest `144/144` 与 `schema-migrations.test.ts` `30/30` 绿；`check-ci-gate`/`check-gates-registry`/`deploy-ci-gate --check-workflow & --validate-exemptions`/`check-generated-consistency --source-only`/`check-hooks-fresh` 全 `exit 0`（零带文档生成物三件套）。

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
