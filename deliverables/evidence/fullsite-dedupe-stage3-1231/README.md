# 阶段 3 全站剩余页面重复入口收口证据（2026-12-31）

- **分支**：`fix/fullsite-dedupe-stage3-1231`（叠分支于 `fix/fullsite-dedupe-stage2-1231@489e1f6aeeeeaa08111b53b0ca81e15a6faa9da2`）
- **合并顺序**：`PR #1828@8b4055c5b → Stage 1 (fix/home-dual-search-closeout-1231@0d140d7ee) → Stage 2 (fix/fullsite-dedupe-stage2-1231@489e1f6ae) → Stage 3`（与 `PR #1864@5e654c1bb` 并行）
- **状态**：未合并、未部署，停等独立审核；零触碰文档生成物三件套（`docs/docs-index.json`、`docs/metrics.json`、`docs/CODEBASE_FILE_INDEX.md`）
- **进度总表说明**：`58q8-开发进度总表.md` 位于 `PR #1829`（`a5a18919d`），未合入 `main` 及本分支链；此处按待补处理，避免跨分支造冲突副本。

## 1. 冲突面复核（针对阶段 3 三个业务文件）

核验命令：对各 PR 与 `github/main` 的 `merge-base..ref` 检查 `apps/web-overlay/src/app/me/vault/page.tsx`、`apps/web-overlay/src/app/marketplace/mine/page.tsx`、`apps/web-overlay/src/app/marketplace/installed/page.tsx`。

| 远端引用 | 本地短 SHA | 阶段 3 文件重叠 | 备注 |
| --- | --- | --- | --- |
| `github/pr-1828` | `8b4055c5b` | NONE | 本栈基座 |
| `github/pr-1834` | `d0664575e` | NONE | 注：rebase 到 Stage 2 后须保留 Stage 2 删除 `ai-finder-dialog.tsx` |
| `github/pr-1829` | `a5a18919d` | NONE | 含 `58q8-开发进度总表.md`（待补） |
| `github/pr-1710` | `441a7ecf5` | NONE | 本地 ref 快照 |
| `github/pr-1864` | `5e654c1bb` | NONE | 与本分支栈并行 |

## 2. 变更清单（保留最好、删劣入口）

| 检查点 | 文件 | 修复前问题 | 修复后 |
| --- | --- | --- | --- |
| S3-1 | `apps/web-overlay/src/app/me/vault/page.tsx` | 同屏 3 个 `href="/favorites"`（顶栏「金库导出 / 导入」+ 迁移区「导出加密金库」「解密导入金库」）；`!hasVault` 空态下 2 个 `href="/custom"`（空态「打开工作台」+ 迁移区「首页布局工作台」） | 移除顶栏重复 `actions` 按钮；迁移区合并为单一「金库导出 / 导入（收藏页）」并移除未使用 `Download` 导入；「首页布局工作台」受 `hasVault ? (...) : null` 门控 |
| S3-2 | `apps/web-overlay/src/app/marketplace/mine/page.tsx` | 空态（`list.items.length === 0`）同屏并列顶部「发布新插件」与空态卡「发布第一个插件」双 `/marketplace/publish` | 顶部「发布新插件」受 `list.items.length > 0` 门控，空态仅保留「发布第一个插件」 |
| S3-3 | `apps/web-overlay/src/app/marketplace/installed/page.tsx` | Hero 常驻「浏览插件市场」与左上角面包屑「返回市场」重复（空态另挂「探索插件市场」，形成 3 个 `/marketplace`） | 移除 Hero「浏览插件市场」及未使用 `Store` 导入；无待更新项时不渲染空按钮容器，保留左上「返回市场」、「全部更新 (N)」与空态「探索插件市场」 |

## 3. 前后独立计数与视觉验收

> 采集说明：因 C 盘余量告急，本次未执行完整 Next.js SSR 生产构建，改由 Playwright Chromium 按真实源码条件渲染等结构全页 HTML（`capture-stage3.mjs`，产物与临时目录全落 G 盘），覆盖 `1440×900` 与 `390×844` 双端 `fullPage: true` 截图（`before/` 与 `after/` 共 12 张 PNG 及 `metrics-{before,after}.json`）。

| 页面 | 视口 | before 实数 | after 实数 | 溢出 / 布局异常 | 视觉 QA 结论 |
| --- | --- | --- | --- | --- | --- |
| `me-vault-empty` | `1440×900` | `/favorites` 3；`/custom` 2 | `/favorites` 1；`/custom` 1 | `overflowX=0` / 无 | PASS |
| `me-vault-empty` | `390×844` | `/favorites` 3；`/custom` 2 | `/favorites` 1；`/custom` 1 | `overflowX=0` / 无 | PASS |
| `marketplace-mine-empty` | `1440×900` | `/marketplace/publish` 2；`/marketplace` 1 | `/marketplace/publish` 1；`/marketplace` 1 | `overflowX=0` / 无 | PASS |
| `marketplace-mine-empty` | `390×844` | `/marketplace/publish` 2；`/marketplace` 1 | `/marketplace/publish` 1；`/marketplace` 1 | `overflowX=0` / 无 | PASS |
| `marketplace-installed-empty` | `1440×900` | `/marketplace` 3 | `/marketplace` 2（面包屑 + 空态 CTA） | `overflowX=0` / 无 | PASS |
| `marketplace-installed-empty` | `390×844` | `/marketplace` 3 | `/marketplace` 2（面包屑 + 空态 CTA） | `overflowX=0` / 无 | PASS |

注：`capture-stage3.mjs` 首轮 `after` 采样曾因 `CenterPageHeader` 正则跨元素匹配到迁移区 `/favorites` 误报 `vaultHeaderHasFav=true`（`favorites_links=2`），已收窄至 `<CenterPageHeader` 到 `min-h-[85vh]` 区间并重采确认 `vaultHeaderHasFav=false`、`favorites_links=1`；表内数字及 `after/` 截图均来自重采结果。

## 4. 定向测试结果

- `apps/web-overlay/test/fullsite-dedupe-stage3-guard.test.ts`：修改前 **3/3 RED** → 修改后 **3/3 GREEN**
- `apps/web-overlay/test/me-vault.test.ts`：**6/6 PASS**
- `apps/web-overlay/test/me-plugins.test.ts`：**4/4 PASS**
- `apps/web-overlay/test/marketplace-visual.test.ts`：**11/11 PASS**
- `apps/web-overlay/test/plugin-batch-update.test.ts`：**20/20 PASS**
- `apps/web-overlay/test/plugin-preview.test.ts`：**15/15 PASS**
- `apps/web-overlay/test/plugin-author-list-paging-a4b.test.ts`：**6/6 PASS**
- `apps/web-overlay/test/plugin-market-load-failure.test.ts`：**41/41 PASS**（补齐临时配置 `@radix-ui/react-slot` 与 `class-variance-authority` 别名后通过）
- 合计：**8/8 套件，106/106 用例 PASS**。
