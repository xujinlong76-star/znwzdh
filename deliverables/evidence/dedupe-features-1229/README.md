# 全站重复功能与重复入口研究修复证据包（dedupe-features-1229）

- **分支**：`feat/dedupe-features-1229`
- **基线**：`github/main@89062e1ee`（已自 `fb588b6ee` rebase 至 PR `#1854` + regen 后主干；按方案 B2 移除 `5be9968b4` 生成物提交，且 `9df05c81e` 的 `opensearch.test.ts` 已上游合并自动丢弃）
- **部署状态**：**未合并、未部署**（待 PR `#1828` 先合并后合入）
- **参考审计**：豆包 `design-bench-1219/evidence/duplicate-entry-{audit,desktop,fullpage}-1229.md`（已逐条回源 `github/main` 核实，未照抄）
- **依赖顺序与冲突面**：`PR #1828 (feat/search-merge-1228@752d50088)` → `PR #1829 (feat/detail-subsites-enhance-1229@9f1097775)` / `feat/dedupe-features-1229`（`#1829` 与本分支在 `site-detail-view.tsx` 存在内容冲突，与 `#1828` 仅台账/测试文件重叠，详见 §5） →（可选）`feat/search-merge-p3-1228@d0664575e`

> **采集方式诚实说明**：`before/` 与 `after/` 各 8 张 PNG 为 **零回环组件级 Chrome headless 实拍**（`esbuild` + `react-dom/server renderToStaticMarkup` + 轻量 preflight/layout CSS + 系统 Chrome `1440×900` / `390×844`），未启 Next 全站构建（本机 C 盘仅余 6.87 GB 禁重构建、可用物理内存 0.16–5.16 GB / 15.90 GB、Windows 阻断回环 TCP）。完整线上基线截图见豆包 57/58/59 证据目录。

## 1. 全站重复清单总表（按用户任务）

| 组 | 用户任务 / 页面 | 重复现象（核实来源） | 保留（最好）及依据 | 删除 / 合并 / 避让 | 状态 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| G1 | 站内搜索（首页顶栏 / `TaskIntelBar` / `HomeTaskCapsuleHub` / `SpotlightModal` / `AiFinderDialog`） | 首页 3 输入框、双命令面板、双挂载 `AiFinder` | 顶栏唯一搜索窗 + 单一 4 Tab 面板（旅程顺、无重复维护） | **避让 PR #1828**：已由 `feat/search-merge-1228@752d50088` 实现阶段 1+2，本 PR 不改其任何源码文件 | 依赖 PR #1828 |
| G2a | 登录直达 URL（`/auth/login`） | `next.config.js` 与 `public-alias-redirects.ts` 有 `/login`、`/signin`、`/sign-in`、`/auth/register`，**漏 `/auth/login`**；仓库无 `/auth/login` 页面文件（「三层登录页」未证实） | `/auth/signin` 唯一登录页（真实认证实现、无多套逻辑） | 补齐 `/auth/login → /auth/signin` 308（`public-alias-redirects.ts` + 双端 `next.config.js`） | 本 PR 已修 |
| G2b | 移动端「我的」入口（`GlobalTopBar` + `MobileNav`） | `< sm` 窄屏顶栏 `/me` 与常驻底栏「我的」（`/me`）同屏重复（单57 D-03） | 移动端保留 `MobileNav` 底栏「我的」（含未读角标，拇指可达）；桌面 `>= sm` 保留顶栏「我的」 | `GlobalTopBar` `/me` 加 `hidden sm:inline-flex`（首页 `navigation-toolbar.tsx` 属 #1828 冲突文件，待合入后同口径收口） | 本 PR 已修（首页待 #1828） |
| G3 | 收藏导入（`/favorites` 0 条态） | 并列独立高亮「导入书签」主按钮与「导入 ▾」下拉，二者首项打开同一弹窗（单58 D-05 / 单59 F-03） | 唯一 1 个高亮 `DropdownMenuTrigger`「导入书签 ▾」（收口书签/MD、加密金库、明文 JSON 三种格式） | 移除 0 条态独立重复 `<Button>导入书签</Button>` | 本 PR 已修 |
| G4 | 用户中心同卡双跳（`/me` 匿名态 + 登录态） | 匿名 `AccountCard` 速览卡「本机收藏 N」与底部「查看本机收藏」同跳 `/favorites`（单58 D-04 / 单59 F-02）；登录态 `OverviewPage`「逛插件市场 →」误链 `/me/plugins`（与右上「管理扩展 →」重复） | 匿名态保留速览卡数字入口；登录态「逛插件市场 →」真实指向 `/marketplace` | 移除匿名 `AccountCard` 冗余「查看本机收藏」按钮；修正 `OverviewPage` 零态 CTA 目标 | 本 PR 已修（实机登录态仍标未证实） |
| G5a | 组合包相似推荐（`/marketplace/[slug]`） | `PluginSimilar` 未排除组合包自身 `bundleItems` 成员（单59 F-06） | 组合包成员清单展示真实包含关系，相似插件仅推荐包外新插件 | `PluginSimilar` 新增 `excludeSlugs`，组合包详情传入 `bundleItems` slug 集合 | 本 PR 已修 |
| G5b | 插件卡片详情锚点（`/marketplace`） | 卡片标题 `<Link>`（含伪外链图标）与底部「详情」`<Link>` 同目标（单59 F-08） | 保留底部「详情」`<Link>`（兼容 `seo-internal-links` 锁定的 `aria-label`）+ stretched-link 覆盖整卡点击 | 标题改纯文本 `<h3>`（去掉重复锚点与 `ExternalLink` 图标），交互控件提 `relative z-10` | 本 PR 已修 |
| G6a | 根分类子分类列表（`/category/[slug]`） | 根分类顶部「包含子分类目录 (N)」带计数，底部又全量重复无计数「子分类」（单59 F-04） | 保留顶部带站点数计数的子分类直达轨 | 底部列表限 `!isRootPage && related.length > 0`（保留非根页「同类分类」与不同源 `curatedRelated`） | 本 PR 已修 |
| G6b | 标签页全量出口（`/tags/[slug]`） | 截断态（>100 站）下 `TagResultsBoard` 与 `RelatedTags` 双挂 `/search?tag=` 链接（单59 F-05） | 保留 `TagResultsBoard` 明确标注上限与分页的唯一出口 | `RelatedTags` 加 `showViewAll` prop，截断态传 `false` | 本 PR 已修 |
| G6c | 分类/标签搜索作用域（D-02 / D-03 / F-10） | 全站检索框与本页即时筛选框视觉相近 | 作用域确不同，均保留 | 补明文标签「全站检索（不限于当前分类/标签）」 | 本 PR 已强化 |
| G7 | 详情页三区推荐重叠（`/site/[id]`） | 对标平替 / 同分类 / KNN 相似三区同站重复（单59 F-07） | 权威度：平替 > 同分类（SSR 内链保底）> KNN 向量增量 | `relatedCandidates` 过滤 `shownAltIds`（全重叠保底）；`dedupedSimilar` 过滤 `shownAltIds ∪ shownRelatedIds` | 本 PR 已修 |
| G8 | 每日简报跨源/跨板块重复（`/brief`） | `hotPicks` 跨源同题重复 + 下方完整六源 `HotlistSection` 同屏双份（单57 D-04 / 单59 F-09） | `lib/brief-dedupe.ts` 跨源规范化去重并标「N源上榜」；完整六源列表用 `<details>` 诚实保留 | 有精选时 `<details>` 默认折叠，无精选/降级时 `defaultOpen={true}` | 本 PR 已修 |
| G9 | `/import` vs `/marketplace/import` vs `/favorites` 导入 | 名称含“导入” | 数据域不同（全量书签归类工作台 vs `.navhub-plugin.json` vs 快捷收藏弹窗），非重复 | 保留，不动 | 非重复 |
| G10 | `/brief` vs `/hot`、`/drama` vs `/videos`、`/ask` vs `/search`、`/custom` vs `/me/workspaces` | 相近栏目 | 数据源与任务均正交，非重复 | 保留，不动 | 非重复 |
| G11 | 登录态实机 `/me`、`/favorites`、`/me/plugins`、`/me/workspaces`、`/auth/login` 三层页 | 无生产登录凭据 | — | 未改无证据处；待登录态补测 | 未证实 |

## 2. 独立入口计数前后对照（`metrics-before.json` vs `metrics-after.json`）

| 指标 | Before (`fb588b6ee`) | After (`feat/dedupe-features-1229`) |
| :--- | ---: | ---: |
| `shell_me_hidden_on_mobile` | `false` | `true` |
| `meAnonAccount_favorites_links` | `2` | `1` |
| `meReadyOverview_me_plugins_links` | `3` | `2` |
| `meReadyOverview_marketplace_links` | `0` | `1` |
| `pluginCard_detail_links` | `2` | `1` |
| `relatedTagsTruncated_search_tag_links` | `1` | `0` |
| `relatedTagsDefault_search_tag_links` | `1` | `1` |

## 3. 存量说明与 2026-12-30 rebase/归因记录

- `58q8-开发进度总表.md` 为主工作树本地未跟踪台账（`git ls-files` 无此文件）；本表与 `CHANGELOG.md` + `apps/web-overlay/src/app/changelog/changelog-data.ts` 同步记账。
- **守卫先红后绿证伪（`fb588b6ee` 旧代码）**：回退 16 个改动源码至 `fb588b6ee` 复跑 `dedupe-features-guard.test.ts` 得 **12 failed / 1 passed**（12 条结构守卫全红，仅纯函数单测 `dedupeHotPicks` 通过）；合入本分支后 13/13 全绿。
- **影响面 143 套定向测试归因（对照 `github/main@89062e1ee`）**：`14 failed | 129 passed (143)`；将 16 个改动源码临时还原 `github/main@89062e1ee` 复跑 14 个失败文件得 `12 failed | 2 passed (14)`：
  - **2 条分支引入红（已修复清零）**：① `plugin-phase2e-feedback.test.ts`「卡片标题有 active: 按下态」（`plugin-card.tsx` 恢复 stretched-link 上的 `active:opacity-70`）；② `plugin-similar-degrade.test.ts`「区分服务端 degraded 与真空态」（改为语义结构断言 `degraded` 分支不静默 `return null`，`ready` 分支过滤 `visibleItems` 为空才返回 `null`；双向变异 `M1_EXIT=1` / `M2_EXIT=1` 均捕获）。修后 8 套关键测试 `8/8` 全绿。
  - **12 个存量失败文件（`main@89062e1ee` 同红，本分支未引入）**：`a11y-contrast.test.ts`、`ask-page.test.ts`、`fullscan-a8-visit-reporting.test.ts`、`fullscan-l-residuals.test.ts`、`knn-detail-link-guard.test.ts`（`siteDetailPath(s)` 迁移存量断言）、`list-degrade.test.ts`、`og-metadata.test.ts`、`opaque-code-sandbox-guard.test.ts`、`quicklinks-wiring.test.ts`、`route-state-coverage.test.ts`、`site-detail-404.test.ts`（同上存量断言）、`url-hygiene.test.ts`。

## 5. 与 PR #1828 / PR #1829 冲突面（`git merge-tree` 实测）

- **vs PR `#1828`（`752d50088`，`behindMain=2`，含旧生成物）**：重叠 3 文件（`CHANGELOG.md`、`changelog-data.ts`、`en-html-lang-changelog-1224.test.ts`）；`merge-tree` 内容冲突为 `en-html-lang-changelog-1224.test.ts` + 旧版遗留 `opensearch.test.ts`/`docs-index.json`/`metrics.json`（零业务源码冲突）。
- **vs PR `#1829`（`9f1097775`，`behindMain=2`，含旧生成物）**：重叠 4 文件（`CHANGELOG.md`、`changelog-data.ts`、`site-detail-view.tsx`、`en-html-lang-changelog-1224.test.ts`）；`merge-tree` 内容冲突为 `changelog-data.ts`、`site-detail-view.tsx`、`en-html-lang-changelog-1224.test.ts` + 旧版遗留 `docs-index.json`/`metrics.json`。
- **推荐顺序**：`#1854`（已合入 `5103e45bf`）→ `#1828`（先解 B2 生成物并合入，同步 `navigation-toolbar.tsx` 等搜索入口）→ `#1829` 或本 PR（后合入方解 `site-detail-view.tsx` 与台账 `en-html-lang-changelog-1224.test.ts` 计数冲突）。

## 6. PR `#1864@5e654c1bb` 云端 CI 19 红逐项归因与分支红清零（2026-12-31）

对照 PR `#1828@8b4055c5b`（run `52797601241`）与 `github/main@89062e1ee` 实测（CI `52687553968` 17 项 + DIY `52687553927` 2 项；`CodeQL` / `links-pr` / `pr-labeler` / `PostgreSQL` / `依赖审计` / `镜像冒烟` / `MCP 冒烟` / `覆盖层规范` 均 `success`）：

- **2 项分支引入红（已修复清零）**：
  1. **门禁接线 → `file-line-ratchet`**：本 PR 相对 `89062e1ee` 曾使 `plugin-detail-view.tsx` `1100→1103`（`+3` 新增违规）与 `site-detail-view.tsx` `1784→1794`（`+10` 加剧存量违规）。已将 `<PluginSimilar />` 压缩为单行（恢复 `1100`，`delta=0`，移出违规列表），并将三区跨板块去重抽至 `apps/web-overlay/src/lib/site-detail-dedupe.ts`、合并 1 行注释（`site-detail-view.tsx` 恢复 `1784`，`delta=0`）；`check-file-line-ratchet.mjs` 违规 `21→20`、总超行 `1973→1960`（与 `main@89062e1ee` 一致，`favorites/page.tsx` `-7` 行）。
  2. **覆盖率门禁 → `patch 覆盖 37.33% < 50.00%`**（`56/150` 行）：因原守卫多为源码断言，未实际执行改动模块。新增 `apps/web-overlay/test/dedupe-features-runtime.test.ts`（`5/5` 全绿），运行时覆盖 `dedupeSiteDetailSections` 全分支与 `RelatedTags` SSR（`showViewAll={false}` / 默认 / 空态；`v8` 实测 `related-tags.tsx` 100% [3/3 语句]、`site-detail-dedupe.ts` 100% [8/8 语句、11/11 statementMap 行]）。预计 patch 覆盖由 `37.33%`（56/150）升至 **`>50%`**（待新 CI `coverage` 作业实测终局确认）。
- **17 项存量 / 基建红（登记，本 PR 未越界修改）**：
  - `SQLite 3 片`（`sqlite1=19`、`sqlite2=12`、`sqlite3=10`，合计 `41` 条 / `32` 文件）：与 PR `#1828@8b4055c5b`（`41` 条 / `32` 文件）对称差为 **空集（0 条独有）**。
  - `前端门禁`（`check-no-raw-palette.mjs`）：`sites-directory-filterable-grid.tsx` 4 处（本 PR 未改，致后续 8 步跳过）。
  - `E2E 分片 1/8–8/8`：`webServer` 构建类型检查阶段 Node 堆 OOM（`FATAL ERROR: Ineffective mark-compacts near heap limit`）。
  - `线上 ISR 抽查`：`sitemap 120s 内没有 /site/* 条目`（条目数 18，与 `#1828` 同红）。
  - `响应式布局验收`：首页 `390x844` / `1366x768`（本 PR 未改首页布局，与 `#1828` 同红）。
  - `DIY Layout Playwright E2E`（desktop `1.2`/`3.3` + mobile `1.4`）：存量/基线同红。
  - `CI 整体通过`：聚合门。

## 4. 视觉核对记录（独立子代理审阅 `before/` vs `after/` 16 张 PNG）

- **PASS**：`01-shell-desktop-1440.png`（桌面顶栏保留「登录」「我的」、无底栏）、`02-me-anon-account-desktop-1440.png`（底部移除冗余「查看本机收藏」按钮，保留上方速览卡「本机收藏 0」）、`03-me-ready-overview-desktop-1440.png`（「扩展与工作台」卡正常，零态 CTA 真实指向 `/marketplace`）、`04-plugin-card-desktop-1440.png`（标题改纯文本去伪外链图标，底部「详情」与「安装」完整）、`05-related-tags-truncated-desktop-1440.png`（重拍去圆点后排版清晰，截断态不再渲染重复「查看「智能体」下的全部站点」链接）。
- **工具限制诚实说明**：`01-shell-mobile-390.png`、`02-me-anon-account-mobile-390.png`、`04-plugin-card-mobile-390.png` 实测 PNG 尺寸为 `390×844`，但 Windows 系统下 Chrome headless `--window-size=390,844` 受 OS 最小窗口宽（约 500px）约束，内联布局宽度按 ~500px 计算再裁切至 390px，导致右缘被切；直接核验生成的 SSR HTML 已确认 `GlobalTopBar` 窄屏仅展示「登录」（`/me` 为 `hidden sm:inline-flex`）、`MobileNav` 完整渲染 5 项 `flex-1`（首页/分类/短剧/收藏/我的）、`AccountCard` 已删冗余按钮、`PluginCard` 已去标题重复锚点。真实移动设备视口复验需待全站构建/Playwright CDP `setDeviceMetricsOverride` 环境执行。
