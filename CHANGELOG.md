# 变更记录（CHANGELOG）

> 本仓库此前没有 CHANGELOG，此文件自 2026-11-28 起建立。
> 格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号跟随 `package.json`。
> 每条须附**可复核的证据**：文件:行号 / 生成命令 / 测试文件名。**未验证的改动不写进来。**

## [未发布]

### 新增

### 变更

- **首页单一搜索窗与重复功能合并（阶段 1 + 阶段 2，`feat/search-merge-1228`，待审 PR，未合并未部署）**：基于 `github/main@fb588b6e` 落盘规格 `docs/specs/SPEC-首页单一搜索窗与重复功能合并-2026-12-28.md`（`7e458a80e`）。阶段 1（`0fb724998`）按方案 B 移除正文 `<TaskIntelBar />` 与 `HomeTaskCapsuleHub` 搜索框/重复外搜条/`命令面板` 钮、移除 `HomeCapsuleRow` 双挂 `AiFinderDialog`、合并下拉双语法块与重复 `React vs Vue`，移动端 390 顶栏直显唯一紧凑搜索框（保留原生 SSR `GET /search` 表单）。阶段 2（`fc6c789fd`）抽出 `src/lib/search/similar-history.ts`（3→1）与 `src/lib/search/unified-search-events.ts`（兼容 `open-spotlight` 保 K5 猫暂隐），新增 `search-palette-task-tab.tsx` 并入 `SearchPalette`（4 Tab）与 `SpotlightModal`（5 Tab 居中统一弹窗），从首页彻底卸载 `AiFinderDialog`（0 挂载），补齐挂载态 `name="q"` 并收敛输入栏双快捷键撞车。证据：`unified-search-singleton` 先红 5/5 → 绿 5/5、`unified-search-p2` 6/6、14 文件 164/164、`check-frontend-typecheck` 0 错、`typecheck.mjs` 6/6、`next build --webpack` exit 0、`deliverables/evidence/unified-search-p{1,2}-1228/`（1920/390 截图 6/6 视觉 QA PASS）；`similar-hub-client.tsx` 降至 990 行、`file-line-ratchet` 21→20。

- **长期 C · 首页任务胶囊重构（阶段 1，待 Muse 审核，未合并未部署）**：基于 `github/main@898b606c4`，新增 `apps/web-overlay/src/lib/home-task-capsules.ts`、`apps/web-overlay/src/components/home-task-capsule-hub.tsx` 与 `apps/web-overlay/test/home-task-capsule-hub.test.ts`，在 `navigation-content.tsx`（及镜像 `apps/web/src/components/navigation-content.tsx`）最小挂载并默认折叠传统分类网格为二级区（编辑态/单分类聚焦/工作区筛选自动展开，底部 SEO 目录带与全部详情/子站路由保留）。覆盖精选 + 10 个高频任务胶囊（含查快递/看剧/找免费AI/办政务/抠图/写论文等），原生 `GET /search` 表单复用 `buildZeroResultEngines` 多引擎出口，59/59 本地图标实存且无竞价混排。证据：守卫先红后绿（7/7 + 双向变异 exit 1 还原）、12/14 套定向守卫全绿（143/145，唯一既有项为 `tw-source-coverage` 主干 `sitemap` 2 路由）、`check-frontend-typecheck.mjs` 0 错、`check-web-overlay.mjs` exit 0、`next build --webpack` exit 0、零回环真实 Chrome 1920/390 截图（溢出 0 / 破图 0 / 圆角图 0 / 小按钮 0 / 控制台报错 0）；因当前 Windows 环境阻断 `127.0.0.1` 回环 TCP，完整 HTTP 跨页全栈旅程与 `feat/integration10-1225` 在 `navigation-content.tsx` 的 2 处合并点留待 Muse 审核环境复验。

### 修复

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
