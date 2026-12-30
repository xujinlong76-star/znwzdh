# PR #1828 合并前核查清单（MERGE-CHECKLIST · 2026-12-31）

- **状态**：**待独立审核 · 未合并 · 未部署**
- **PR**：[#1828](https://github.com/xujinlong76-star/znwzdh/pull/1828)（分支 `feat/search-merge-1228`）
- **基线**：`github/main@4c5dff7663c49340046406995b10e3bcc6296c4f`（已含 `#1854`、`#1865`、`#1866`、`#1867` 与三件套 regen）
- **合并顺序**：**核心序第 1**：先审先合 `#1828` → 再将 `#1834`（阶段 3，当前叠加于 `d0664575e`）base 改指 `main` 变基审核 → 后续 `#1829` / `#1864` 等依序推进。

## 一、必须核对项（逐项如实标注）

| # | 检查项 | 状态 | 证据 / 备注 |
| :-: | :--- | :---: | :--- |
| 1 | 变基最新 `main` 零冲突 | ✅ | 零冲突 rebase 至 `4c5dff766`（`REBASE_EXIT=0`，`50` 个文件） |
| 2 | 零带文档生成物三件套（方案 B2） | ✅ | `check-generated-not-in-pr.mjs` `exit 0`（50 路径）；CI `90ea6fba5` 同项 `success` |
| 3 | 搭车提交 `90ea6fba5` 复核 | ✅ | `search-suggestions.ts` 仅历史组满 `SUGGESTION_GROUP_CAP` 后 `break` 防毒化 `seenLabels`；专题组用 `seenCollectionIds`，相关搜索为末组无后续毒化风险；本地 + CI `search-suggestions.test.ts` **25/25**（覆盖率 **100.00%**），`search-suggestions-degraded.test.ts` **5/5** |
| 4 | 分支引入 CI 红清零（`90ea6fba5` CI `52774270669`） | ✅ | 32 checks：`13` green/skip（含 `CodeQL`/`test-postgres`/`docker-smoke`/`audit`/`mcp-http`/`覆盖层`/`跨生成物一致性`/`PR 不带文档生成物`），`19` fail 全为存量/基建/级联；SQLite 3 片 `41 failed / 32 files` 与 `main@89062e1ee`（`52689534940`）完全同集合（`ONLY_90ea=0`, `ONLY_16da_MAIN=0`）；**分支引入红 = 0** |
| 5 | 首页单搜索入口（同屏 `=== 1`） | ✅ | 方案 B：顶栏唯一 `<form action="/search">` + `data-search-input`；正文 `<TaskIntelBar />`、`HomeTaskCapsuleHub` 重复搜索框/外搜条/`命令面板` 钮、`AiFinderDialog` 双挂载全部清除；`BriefIsland` 零搜索入口守卫已覆盖；1920/1366/390 三档实测 `visibleSearchInputCount=1`、`bodySearchInputCount=0` |
| 6 | 定向测试与官方前/后端 `tsc` | ✅ | 18/18 套定向 Vitest **`205/205 passed`**（17 套 `195/195` + `command-pwa-a6-behavior` `10/10`）；`fullscan-a8` `6` 条基线存量（优于 `main` `7` 条）；`check-frontend-typecheck.mjs` `0` 错；`scripts/typecheck.mjs` `6/6` 包（`28.8s`，TS 7.1.2 native）`0` 错；`check-web-overlay.mjs --fix` `9899/9899` 一致 |
| 7 | `CHANGELOG.md` / `changelog-data.ts` / 总表 | ✅ | 如实标注「PR `#1828` 待审，未合并未部署」，未写「已上线」 |
| 8 | 零跳门禁 / 未合并 / 未部署 | ✅ | 全程无 `--no-verify`、无 `SKIP`；推送走正常 `pre-push`（含物化 HEAD 前端 `tsc`），不合并、不部署 |

## 二、存量未修（仅登记，不顺手大修）

- `verify-gates` → `file-line-ratchet`：`19` 项超 `1947` 行（优于 `main` 的 `20` 项超 `1960` 行；`use-search-palette-controller.ts` `1759→1753`、`similar-hub-client.tsx` `990` 可移出阈值）。
- `前端门禁` → `check-no-raw-palette`：`sites-directory-filterable-grid.tsx` 4 处（PR 未改），导致后续 8 步跳过。
- `SQLite` 3 片 / `覆盖率门禁`：`41` 条存量失败（32 文件；W5 覆盖率阈值本身 `✅ 阈值达标`）。
- `响应式布局验收`：`home · 1366x768` 区间 `[1,1]` 实得 `4`（基线默认折叠传统分类后回退选中胶囊网格）。
- `DIY Layout E2E`：`desktop` `1.2`/`3.3` 与 `mobile` `1.4`（均同 `main@fb588b6ee` 失败）。
- `浏览器 E2E` 分片 1–8：`next build` TS 校验阶段 2GB 堆 `OOM`；`ci-red-ledger` 22 条超 TTL。
- `线上 ISR 抽查`：`sitemap 120s` 仅 18 条无 `/site/*`（PR 未改 API/sitemap/seed）。
- `PG 真库套件`：本机无 `NAVHUB_TEST_DATABASE_URL`（本地 `pg-prepush` 仅静态接线绿，CI `test-postgres` 已 **`success`**）。

## 三、合并后与上线前复验清单

1. **新 head CI 复核**：待 GitHub Actions 对本轮推送 head 出终局后，确认仍保持 `0` 分支引入红。
2. **完整生产构建与真 API 整页视觉复核**：本机可用内存 `0.72–1.91 GB / 15.90 GB`，未在本地强行重跑 `next build --webpack`；请在 CI / 大内存审核机上以真实 API（消除 `screenshots-1828` 本地兜底降级横幅与 `NavSph` 兜底文案）及 `scrollTo({ top: 0, behavior: 'instant' })` 复拍一次 1920/1366/390 整页图。
3. **部署门禁联动**：`#1867`（CI 分级闸门）已合入 `main@7751172c9`，合入 `#1828` 后按生产发布规范走 `deploy-preflight.mjs` + 审批闸门 + 四项验收，**严禁直接绕过部署**。
4. **后续叠加单**：`#1828` 合入 `main` 后，再把 `#1834` base 改指 `main` 并解 `use-search-palette-controller.ts` 与台账冲突。
