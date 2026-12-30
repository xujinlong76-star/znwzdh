# 全站重复功能阶段 2 复扫与清理证据包（fullsite-dedupe-stage2-1231）

- **分支**：`fix/fullsite-dedupe-stage2-1231`（**叠分支**于 Stage 1 `fix/home-dual-search-closeout-1231@0d140d7ee` → `PR #1828@8b4055c5b` → `main@4c5dff766`）
- **状态**：**未合并、未部署，停等独立审核**
- **与 `PR #1864`（`feat/dedupe-features-1229@5e654c1bb`）对齐**：业务源码 **0 文件重叠**（阶段 3 去重核对通过；已跳过 `#1864` 负责的 `/favorites`、`AccountCard`、`OverviewPage`、`PluginCard`、`PluginSimilar`、`category-board`、`related-tags`、`tags/[slug]`、`site-detail-view`、`brief/page.tsx`、`GlobalTopBar`、`public-alias-redirects`）。

## 1. 全站 10 类页面复扫结论

| 页面 / 模块 | 复扫结论 | 处置 |
| :--- | :--- | :--- |
| 首页顶栏 / 移动底栏（单57 D-02） | `< sm` 窄屏顶栏 `/me` 与底栏 `MobileNav`「我的」同屏双入口 | **S2-1 本单已修**：`navigation-toolbar.tsx` `/me` 按钮改 `hidden sm:inline-flex`（桌面保留） |
| 首页遗留 `AiFinderDialog` | `PR #1828` 卸载后 0 挂载，仍残留 555 行文件 + 懒加载死导出（能力已迁入 `search-palette-similar-tab.tsx` / `SpotlightModal`） | **S2-2 本单已删**：`git rm ai-finder-dialog.tsx` + 移除 `navigation-content-lazy.tsx` 死导出 |
| `/me` 登录态（`me-view.tsx`） | `<QuickActions />` 4 张卡片（`/me/data`、`/favorites`、`/me/history`、`/me/settings#profile`）与正下方 `EntryGroups` 100% 重复 | **S2-3 本单已删**：移除 `<QuickActions />` 并 `git rm quick-actions.tsx`（保留遥测徽章更全的 `EntryGroups`），同步清理 `url-hygiene.test.ts` 过期例外 |
| `/sites` | 1 个本地目录筛选，无双搜索 | 非重复，不动 |
| `/search` | 1 个主搜索表单 | 非重复，不动 |
| `/changelog` | 1 个更新日志搜索表单 | 非重复，不动 |
| `/marketplace` | 1 个插件搜索表单；空态入口与列表卡片互斥 | 非重复（`PluginCard` / `PluginSimilar` 已在 `#1864` 修） |
| `/favorites` / `/brief` / `/site/[id]` / `category` / `tags` / `GlobalTopBar` / `AccountCard` / `OverviewPage` | 已由 `PR #1864` 覆盖 | **阶段 3 严格避让，不重复改** |

## 2. 独立 DOM 入口计数对照（`metrics-before.json` vs `metrics-after.json`）

| 场景 | 指标 | BEFORE | AFTER | `overflowX` |
| :--- | :--- | ---: | ---: | ---: |
| `home-shell-1440x900` | `a[href="/me"]` | `1` | **`1`** | `0` |
| `home-shell-390x844` | `a[href="/me"]` | `2` | **`1`** | `0` |
| `me-dashboard-1440x900` | `me/data` · `favorites` · `me/history` · `me/settings#profile` | `2 / 2 / 2 / 2` | **`1 / 1 / 1 / 1`** | `0` |
| `me-dashboard-390x844` | `me/data` · `favorites` · `me/history` · `me/settings#profile` | `2 / 2 / 2 / 2` | **`1 / 1 / 1 / 1`** | `0` |

## 3. 独立视觉审阅（只读子代理核对 4 对 8 张整页 PNG）

| 截图 | 修复前 | 修复后 | 排版异常 | 结论 |
| :--- | :--- | :--- | :--- | :--- |
| `home-shell-1440x900` | 1 处（顶栏右侧用户中心图标） | **1 处**（桌面保留） | 无 | **PASS** |
| `home-shell-390x844` | 2 处（顶栏图标 + 底栏「我的」） | **1 处**（仅底栏「我的」） | 无 | **PASS** |
| `me-dashboard-1440x900` | 18 处（「快捷操作」4 卡 +「全部入口」14 项） | **14 处**（仅「全部入口」5+3+3+3） | 无 | **PASS** |
| `me-dashboard-390x844` | 18 处（「快捷操作」4 卡 +「全部入口」14 项） | **14 处**（仅「全部入口」5+3+3+3） | 无新增 | **PASS** |

## 4. 存量说明

- `58q8-开发进度总表.md` 仓内未检出（标未证实）；遵循方案 B2 不带生成物三件套。
