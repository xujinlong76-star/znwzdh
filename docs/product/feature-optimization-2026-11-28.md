# NavHub 功能优化优先级清单（2026-11-28）

> 委派：W61 · 山羊胡网总管。产出：一份可派活的功能盘点报告，覆盖 99 个页面路由与 57 个 API 路由。
> 边界：只写本文件；未改任何 src / test / 配置。全部结论可追到 `文件:行号`。
> 口径：**以 `apps/web-overlay/src` 为准**（ADR-0005：`docs/adr/0005-web-overlay-source-of-truth-and-mirror-boundary.md:8`「只有 apps/web-overlay 可编辑，apps/web 是生成镜像」）。
> 计数：`apps/web-overlay/src/app` 下 `page.tsx` = 99、`route.ts` = 57，与委派数字一致。

---

## 0. 方法与证据命令（原始输出片段）

```powershell
cd C:\Users\88\Desktop\web\源码镜像
"web:      $((Get-ChildItem 'apps/web/src/app' -Recurse -Filter page.tsx).Count)"
"overlay:  $((Get-ChildItem 'apps/web-overlay/src/app' -Recurse -Filter page.tsx).Count)"
"web:      $((Get-ChildItem 'apps/web/src/app' -Recurse -Filter route.ts).Count)"
"overlay:  $((Get-ChildItem 'apps/web-overlay/src/app' -Recurse -Filter route.ts).Count)"
```
```
=== page.tsx counts ===
web:      106
overlay:  99
=== route.ts counts ===
web:      57
overlay:  57
```

```powershell
Get-ChildItem "apps/web-overlay/src/app" -Recurse -Filter page.tsx | Sort-Object FullName
Get-ChildItem "apps/web-overlay/src/app" -Recurse -Filter route.ts | Sort-Object FullName
# 输出见 §1 页面清单、§2 API 清单
```

**证据纪律声明**：本轮先读了 CHANGELOG 与 docs/specs，确认上一轮盘点的 F1/F2/F3/F4′、冷启动 ⌘K、空库措辞、requestId 三方一致、patrol 索引、scenes 串行、邮件 relay **均已修复并有留痕**。按 W61「不许把已上线功能报成『待开发』」，这些全部从缺口清单剔除，只在 §5「已修复·转验收」列出。

---

## 1. 页面清单（99 条逐条标注）

标注口径（写死，避免拍脑袋）：
- **保留** = 核心用户旅程或不可替代的管理能力，源码有实质实现（非纯壳）。
- **合并** = 与兄弟页共享同一视图/状态模型，可收敛为 Tab 或筛选参数而不减功能。
- **下线** = 无实质内容、已被替代、或仅作上游兼容残留。
- **待补** = 页面存在但功能不完整／缺四态／缺验收证据（**不是"待开发"**，是"现有能力需补齐"）。

### 1.1 管理端 `/admin/*`（28 条）

| # | 路由 | 文件:行 | 标注 | 一句理由 |
|---|---|---|---|---|
| 1 | `/admin/ai` | `admin/ai/page.tsx:1-601` | 保留 | AI 模型配置是系统级唯一入口，601 行含密钥管理（`:409`「尚未配置密钥」为正常未配置态）。 |
| 2 | `/admin/audit` | `admin/audit/page.tsx:1-256` | 保留 | 审计日志唯一入口，`:127` 支持按执行者过滤，无同类替代。 |
| 3 | `/admin/categories` | `admin/categories/page.tsx:1-468` | 合并 | 与 `/admin/taxonomy`（770 行）同为分类治理，前者管树、后者管提案，可在 taxonomy 内加 Tab 收敛入口。 |
| 4 | `/admin/collections` | `admin/collections/page.tsx:1-498` | 保留 | 精选专题的策展写路径，`:243/:247` 新建 slug/标题，与用户侧只读 `/collections` 不是一回事。 |
| 5 | `/admin/crawl-ops` | `admin/crawl-ops/page.tsx:1-295` | 保留 | 采集运营含金标标注（`:231`）、分歧仲裁（`:232`）、来源登记（`:244-249`），不可拆。 |
| 6 | `/admin/data/link-health` | `admin/data/link-health/page.tsx:1-353` | 保留 | A10 坏站处置闭环，独立写路径，不能并入 `/admin/data`。 |
| 7 | `/admin/data` | `admin/data/page.tsx:1-514` | 保留 | DEV_BACKLOG A9 数据管理首页，514 行，是冷备/恢复/巡检的父入口。 |
| 8 | `/admin/data/restore` | `admin/data/restore/page.tsx:1-28` | 保留 | 28 行是三步向导壳（注释自述"选文件本地解析→预演→"），实体在客户端，不是空页。 |
| 9 | `/admin/facets` | `admin/facets/page.tsx:1-657` | 保留 | 多维分面治理 Phase 2，657 行，`:476`「尚未标注分面」为正常空态。 |
| 10 | `/admin/jobs` | `admin/jobs/page.tsx:1-870` | 保留 | 任务队列与调度面板，`:669` 支持定向触发，运维刚需。 |
| 11 | `/admin/navigation` | `admin/navigation/page.tsx:1-307` | 保留 | 导航树 CRUD 入口，四个子路由（categories/items/subcategory）都挂在它下面。 |
| 12 | `/admin` | `admin/page.tsx:1-11` | 保留 | 控制台壳，实体在 `AdminDashboardClient`，`:432-435` 有加载/失败占位区分。 |
| 13 | `/admin/plugin-health` | `admin/plugin-health/page.tsx:1-119` | 合并 | 插件网址体检（119 行）与 `/admin/plugins` 治理同域，建议作为 plugins 的 Tab。 |
| 14 | `/admin/plugins` | `admin/plugins/page.tsx:1-1728` | 待补 | 审核治理页 1728 行（D4 架构债），待拆；功能本身必需。 |
| 15 | `/admin/resources` | `admin/resources/page.tsx:1-1017` | 保留 | 资源库管理 1017 行，`:577` 有独立搜索，无替代。 |
| 16 | `/admin/site` | `admin/site/page.impl.tsx:1-926` | 保留 | 站点全局配置（品牌/PWA/ICP/外观），`layout.tsx:109` 证明后台改品牌名会同步 iOS 主屏名。 |
| 17 | `/admin/sitelist` | `admin/sitelist/page.tsx:1-1503` | 待补 | 站点清单 1503 行（A2 已拆一轮），仍属 D4 巨型文件；写路径不可删。 |
| 18 | `/admin/site-reports` | `admin/site-reports/page.tsx:1-257` | 保留 | 站点纠错复核（升级第 10 条），独立审核流。 |
| 19 | `/admin/stats` | `admin/stats/page.tsx:1-567` | 合并 | 运营看板与 `/admin` 控制台 KPI 重叠，可保留独立路由但复用同一数据组件。 |
| 20 | `/admin/submissions` | `admin/submissions/page.tsx:1-435` | 保留 | 收录投稿审核，`:403` 驳回理由留痕，用户侧 `/submit` 的对手端。 |
| 21 | `/admin/tags` | `admin/tags/page.tsx:1-384` | 合并 | 标签 CRUD 与 `/admin/taxonomy` 的标签提案同域，建议收敛为一个治理页两 Tab。 |
| 22 | `/admin/taxonomy` | `admin/taxonomy/page.tsx:1-770` | 保留 | 分类与标签智能治理，`:220` 明确处理"一级类目没加载出来"的异常态，比 tags 更完整。 |
| 23 | `/admin/tokens` | `admin/tokens/page.tsx:1-716` | 保留 | API Token 凭据管理，`:377` 空态诚实，`:498` 支持按客户端命名。 |
| 24 | `/admin/trash` | `admin/trash/page.tsx:1-188` | 合并 | 管理端软删除站回收站，与用户侧 `/favorites/trash` 模型相同，可共用组件。 |
| 25 | `/admin/videos/[id]/categories/[categoryId]/items` | `admin/videos/[id]/categories/[categoryId]/items/page.tsx:1-646` | 保留 | 视频子分类条目治理，`:380/:397` 有搜索与状态筛选，层级深但不可省。 |
| 26 | `/admin/videos/[id]/categories` | `admin/videos/[id]/categories/page.tsx:1-445` | 保留 | 视频分类管理，是 #25 的父级，`:275/:296` 提供筛选。 |
| 27 | `/admin/videos/[id]/items` | `admin/videos/[id]/items/page.tsx:1-820` | 保留 | 视频条目主治理页，`:467/:500/:532/:556` 四个筛选维度。 |
| 28 | `/admin/videos` | `admin/videos/page.tsx:1-350` | 保留 | 视频域总入口，`:224/:240` 分类搜索与状态筛选。 |

### 1.2 用户核心旅程（导航/搜索/收藏/提交，27 条）

| # | 路由 | 文件:行 | 标注 | 一句理由 |
|---|---|---|---|---|
| 29 | `/algorithms` | `algorithms/page.tsx:1-46` | 保留 | 算法实验室是推荐/排序交互演示，`:7-14` 记录 revalidate 自愈原因，不可删。 |
| 30 | `/ask` | `ask/page.tsx:1-30` | 保留 | 收藏内引用问答，`robots.index=false`（`:14`），登录用户专属。 |
| 31 | `/auth/forgot-password` | `auth/forgot-password/page.tsx:1-123` | 保留 | 找回密码链路，与 reset 是两步不可合并。 |
| 32 | `/auth/reset-password` | `auth/reset-password/page.tsx:1-173` | 保留 | 令牌消费端点，`:122/:138` 新密码与确认双输入。 |
| 33 | `/auth/signin` | `auth/signin/page.tsx:1-438` | 保留 | 登录主入口，`:283` 管理口令输入，438 行含多身份分支。 |
| 34 | `/auth/signup` | `auth/signup/page.tsx:1-234` | 保留 | 注册入口，`:161/:178/:195` 用户名/邮箱/密码。 |
| 35 | `/auth/verify-email` | `auth/verify-email/page.tsx:1-127` | 保留 | 邮箱验证令牌落地页，账号生命周期必需。 |
| 36 | `/brief` | `brief/page.tsx:1-381` | 保留 | 每日简报，`:359`「暂未覆盖的平台」是诚实的覆盖说明。 |
| 37 | `/category/[slug]/p/[n]` | `category/[slug]/p/[n]/page.tsx:1-126` | 保留 | 来自 `?page=N` 拆分（`category-board.tsx:45`），带 revalidate，不能退回查询参数。 |
| 38 | `/category/[slug]` | `category/[slug]/page.tsx:1-129` | 保留 | 分类详情，`:40` revalidate=60、`:55` 取数，主导航落点。 |
| 39 | `/category` | `category/page.tsx:1-144` | 保留 | 分类总览，`:36` revalidate=300、`:91` 计数用 60s（与 #38 不一致，见缺口 G-5）。 |
| 40 | `/collections/[slug]` | `collections/[slug]/page.tsx:1-123` | 保留 | 专题详情，`collection-detail-view.tsx:561` 有全站搜索兜底。 |
| 41 | `/collections` | `collections/page.tsx:1-39` | 保留 | 专题列表服务端壳（39 行），客户端岛渲染。 |
| 42 | `/compare` | `compare/page.tsx:1-160` | 合并 | 对照页壳，与 `/pub/compare/[slug]`（218 行）同一数据模型，可共用视图。 |
| 43 | `/custom` | `custom/page.tsx:1-83` | 保留 | 自定义展示模式，`:6` 注释说明 ISR 自愈，是差异化能力。 |
| 44 | `/drama` | `drama/page.tsx:1-61` | 保留 | 短剧专区独立落地页，与 `/me/watchlist` 的追剧清单不同（公域 vs 私域）。 |
| 45 | `/exam/guokao-checklist` | `exam/guokao-checklist/page.tsx:1-249` | 保留 | 高考清单垂直工具，249 行独立交互。 |
| 46 | `/exam` | `exam/page.tsx:1-330` | 保留 | 备考聚合页，`:50` "直接读站内分类，不硬编码链接"，数据驱动。 |
| 47 | `/extension` | `extension/page.tsx:1-111` | 保留 | 浏览器扩展下载/说明页，`:6` 记录 ISR 自愈原因。 |
| 48 | `/favorites` | `favorites/page.tsx:1-2907` | 待补 | 收藏主链路 2907 行（D4 架构债），且同步冲突无 e2e（见缺口 G-9）。 |
| 49 | `/favorites/shelved` | `favorites/shelved/page.tsx:1-196` | 合并 | 「已移出」是收藏的状态视图，可作为 `/favorites?state=shelved`。 |
| 50 | `/favorites/stale` | `favorites/stale/page.tsx:1-205` | 合并 | 「好久没打开」同上，是筛选而非独立功能。 |
| 51 | `/favorites/trash` | `favorites/trash/page.tsx:1-552` | 合并 | 用户侧回收站，与 #49/#50 共享收藏数据模型，可三合一为状态 Tab。 |
| 52 | `/graph` | `graph/page.tsx:1-106` | 保留 | 技术图谱双曲可视化，独立交互，无替代。 |
| 53 | `/hot` | `hot/page.tsx:1-160` | 待补 | 榜单页数据冷启动，`hot-view.tsx:13/:798` 明说"访问量未积累、不生成排名"；文案已诚实但需埋点补齐。 |
| 54 | `/import` | `import/page.tsx:1-72` | 保留 | 书签导入，`:19-25` 注释说明只传 200KB 指纹而非 2MB 目录，隐私与带宽设计不可替代。 |
| 55 | `/marketplace/[slug]` | `marketplace/[slug]/page.tsx:1-105` | 保留 | 插件详情服务端入口，`plugin-detail-view.tsx:228` 深链安装逻辑。 |
| 56 | `/marketplace/[slug]/preview` | `marketplace/[slug]/preview/page.tsx:1-46` | 保留 | 作者/管理员预览通道，审核流必需。 |
| 57 | `/marketplace/author/[key]` | `marketplace/author/[key]/page.tsx:1-89` | 保留 | 公开作者页，`author-plugins-view.tsx:253` 认证徽章逻辑。 |
| 58 | `/marketplace/categories` | `marketplace/categories/page.tsx:1-188` | 保留 | 插件市场分类浏览，独立的插件分面。 |
| 59 | `/marketplace/import` | `marketplace/import/page.tsx:1-296` | 保留 | 跨实例 `.navhub-plugin.json` 导入向导，`:188-226` 有无障碍与示例设计。 |
| 60 | `/marketplace/installed` | `marketplace/installed/page.tsx:1-817` | 保留 | 已安装插件管家，`:85/:131` 严格区分首载/失败/空态。 |
| 61 | `/marketplace/mine` | `marketplace/mine/page.tsx:1-368` | 保留 | 作者中心（全部状态），与 publish 向导不同职责。 |
| 62 | `/marketplace` | `marketplace/page.tsx:1-204` | 保留 | 插件市场首页，主发现入口。 |
| 63 | `/marketplace/publish` | `marketplace/publish/page.tsx:1-580` | 保留 | 社区插件发布向导，A3.3 已拆分（壳 784→582），有 E2E 守卫。 |
| 64 | `/offline` | `offline/page.tsx:1-66` | 保留 | 离线阅读，客户端快照，PWA 能力闭环。 |
| 65 | `/pack` | `pack/page.tsx:1-363` | 保留 | 链接包 `#pack=` 接收页，分享链路落点。 |
| 66 | `/page.tsx` | `page.tsx:1-395` | 保留 | 首页本身，北极星"首访成功导航率"的承载页。 |
| 67 | `/preferences` | `preferences/page.tsx:1-410` | 保留 | 个性化画像终端视图，排序权重的用户控制面。 |
| 68 | `/pub/[slug]` | `pub/[slug]/page.tsx:1-192` | 保留 | 公开页分享落点，匿名可达。 |
| 69 | `/pub/compare/[slug]` | `pub/compare/[slug]/page.tsx:1-218` | 合并 | 与 #42 `/compare` 同模型，公开版可复用私有版视图 + 只读包装。 |
| 70 | `/scenes/[id]` | `scenes/[id]/page.tsx:1-239` | 保留 | 场景详情，`scene-resolve.ts:240` 并发度 4 的主消费方。 |
| 71 | `/scenes` | `scenes/page.tsx:1-150` | 保留 | 场景聚合入口，24 个场景包的列表面。 |
| 72 | `/search` | `search/page.tsx:1-158` | 待补 | 搜索页本体完整，但**全仓无搜索语法帮助入口**（见缺口 G-1）。 |
| 73 | `/similar` | `similar/page.tsx:1-56` | 保留 | 相似站发现，`SimilarHubClient` 五维融合，独立能力。 |
| 74 | `/site/[id]` | `site/[id]/page.tsx:1-339` | 保留 | 站点详情主落点，339 行含多岛。 |
| 75 | `/sites/p/[n]` | `sites/p/[n]/page.tsx:1-77` | 保留 | 站点目录第 2 页起，与 #76 共用 `fetchPagedCatalog`。 |
| 76 | `/sites` | `sites/page.tsx:1-38` | 保留 | 全站目录第 1 页，`sites-catalog.ts:17-19` 记录排序边界残留（见缺口 G-6）。 |
| 77 | `/submit` | `submit/page.tsx:1-111` | 保留 | 用户投稿入口，与 `/admin/submissions` 构成闭环。 |
| 78 | `/tags/[slug]` | `tags/[slug]/page.tsx:1-175` | 保留 | 标签详情，独立分面落点。 |
| 79 | `/tags` | `tags/page.tsx:1-69` | 保留 | 标签总览，`:69` 注释记录标题迁移历史。 |
| 80 | `/videos` | `videos/page.tsx:1-114` | 保留 | 视频域首页，`:64` 记录索引判据变更。 |
| 81 | `/videos/player` | `videos/player/page.tsx:1-46` | 合并 | 通用播放器壳，与 #82 `/videos/v/[id]` 可共用组件（一个按 query、一个按 path）。 |
| 82 | `/videos/v/[id]` | `videos/v/[id]/page.tsx:1-496` | 保留 | 视频详情主落点，496 行。 |
| 83 | `/vm/[mode]` | `vm/[mode]/page.tsx:1-43` | 保留 | 展示模式预渲染变体（Zero-CLS 的 ISR 形态），特殊路由不可合并。 |
| 84 | `/weather` | `weather/page.tsx:1-20` | 保留 | 独立天气页，承载挂件放不下的 24h/7 日详情（`:7-9`）。 |

### 1.3 用户中心 `/me/*`（14 条）

| # | 路由 | 文件:行 | 标注 | 一句理由 |
|---|---|---|---|---|
| 85 | `/me/account` | `me/account/page.tsx:1-15` | 保留 | 账号与身份壳，实体 `account-view.tsx`（身份来源/匿名合并/自检）。 |
| 86 | `/me/annotations` | `me/annotations/page.tsx:1-459` | 保留 | 批注总览按收藏聚合，`:213` 有文字搜索。 |
| 87 | `/me/data` | `me/data/page.tsx:1-766` | 保留 | 数据主权 4.0（全景清点/导出/导入/精确删除），`:690` 粘贴导入。 |
| 88 | `/me/feedback` | `me/feedback/page.tsx:1-21` | 保留 | 收录反馈状态页，与 `/submit` 配套。 |
| 89 | `/me/growth` | `me/growth/page.tsx:1-37` | 保留 | 成长与任务（11-21 从 `/me` 迁入），`:34` 懒加载边界。 |
| 90 | `/me/history` | `me/history/page.tsx:1-787` | 保留 | 搜索历史 4.0，`:534/:638` 双筛选，787 行。 |
| 91 | `/me/notifications` | `me/notifications/page.tsx:1-313` | 保留 | 站内通知，`:142` 失败时诚实说明"云端未确认"。 |
| 92 | `/me` | `me/page.tsx:1-37` | 保留 | 用户中心概览壳，整棵 `/me/*` 已 noindex。 |
| 93 | `/me/plugins` | `me/plugins/page.tsx:1-15` | 合并 | 我的插件（15 行壳）与 `/marketplace/installed` 高度重叠，建议合并为一处。 |
| 94 | `/me/settings` | `me/settings/page.tsx:1-17` | 保留 | 设置壳，`settings-panel.tsx:358-376` 含引导卡重置入口。 |
| 95 | `/me/sites` | `me/sites/page.tsx:1-15` | 保留 | 我的站点（用户自建、跨设备同步），15 行壳 + 客户端。 |
| 96 | `/me/vault` | `me/vault/page.tsx:1-299` | 保留 | E2EE 云端金库，安全敏感独立页。 |
| 97 | `/me/wanted` | `me/wanted/page.tsx:1-21` | 保留 | 零结果待找查询，与搜索无结果态联动。 |
| 98 | `/me/watchlist` | `me/watchlist/page.tsx:1-854` | 保留 | 追剧清单（在追+进度+提醒），854 行。 |
| 99 | `/me/workspaces` | `me/workspaces/page.tsx:1-461` | 保留 | 工作空间管理，`:406/:413` 成员邀请，DIY/workspace 的写路径。 |

**汇总**：保留 82 条、合并 12 条、下线 0 条、待补 5 条（`admin/plugins`、`admin/sitelist`、`favorites`、`hot`、`search`）。82+12+0+5=99。
**下线为 0 是诚实结论**：逐条读源码后未发现无实质内容或已被替代的路由；`/vm/[mode]`、`/offline` 等"看起来像壳"的页均有明确设计理由（Zero-CLS / PWA）。不为凑数制造下线项。

---

## 2. API 路由清单（57 条，按域）

验收只要求页面清单逐条标注，API 部分按域归类供后端派活；每条均来自 `Get-ChildItem apps/web-overlay/src/app -Recurse -Filter route.ts` 实测输出。

| 域 | 路由（文件均在 `apps/web-overlay/src/app/` 下） | 条数 |
|---|---|---|
| 认证/会话 | `/api/auth/[...nextauth]`、`/api/me/[[...path]]` | 2 |
| 导航 CRUD | `/api/navigation`、`/api/navigation/[id]`、`/api/navigation/[id]/categories`、`/api/navigation/[id]/items`、`/api/navigation/[id]/move-to-top`、`/api/navigation/[id]/move-to-bottom`、`/api/navigation/reorder`、`/api/navigation/check-default`、`/api/navigation/export`、`/api/navigation/restore` | 10 |
| 首页取数 | `/api/home/navigation`、`/api/home/site`、`/api/hub/[...path]`、`/api/search`、`/api/similar`、`/api/website-metadata` | 6 |
| 站点/资源 | `/api/site`、`/api/site/asset`、`/api/site/asset/[name]`、`/api/resource`、`/api/resource/check-references`、`/api/extension/[id]`、`/api/favicon`、`/api/favicon-im`、`/api/media/proxy` | 9 |
| 视频域 | `/api/videos`、`/api/videos/[id]`、`/api/videos/[id]/items`、`/api/videos/resolve`、`/api/videos/bili-parse`、`/api/videos/bili-stream`、`/api/videos/harvest`、`/api/videos/harvest/task`、`/api/videos/webhook-harvest`、`/api/videos/ai-autonomous-harvest`、`/api/videos/health-sweep`、`/api/videos/history`、`/api/videos/seo-index`、`/api/og/video`、`/api/cron/video-harvest`、`/api/cron/video-health-sweep` | 16 |
| 投稿/治理 | `/api/submissions`、`/api/submissions/[number]`、`/api/admin/stats`、`/api/revalidate`、`/api/csp-report` | 5 |
| 天气/短链/其它 | `/api/weather`、`/api/weather/search`、`/s/[code]`、`/api/health`、`/feed.xml`、`/videos/feed.xml`、`/videos/sitemap.xml`、`/indexnow-key.txt`、`/api/rss` | 9 |
| **合计** | | **57** |

**API 侧判断**：57 条中无一条可下线。`/api/cron/video-*` 与 `/api/videos/health-sweep` 是定时触发与手动触发的一对，不可互替；`/api/videos/harvest` 与 `/api/videos/webhook-harvest` 是主动抓取与回调两条入口。

---

## 3. 功能缺口（15 条，全部带证据）

> 分级说明：G-01~G-15 是**当前工作树实测仍存在**的缺口。上一轮已修复项见 §5，不在这里重复。

### G-01 搜索语法无可发现入口
- 证据：`grep -rn "搜索语法|搜索帮助|search syntax|查询语法|高级搜索" apps/web-overlay/src --include=*.tsx` → **仅 1 条命中**，且是插件描述文本 `apps/web-overlay/src/app/marketplace/installed/page.tsx:409`「支持多套主题一键切换、快捷前缀直达语法速查」，不是搜索面板内的帮助入口。
- 现状：`search-palette.tsx`（3440 行）有语义/分类/标签多轨，但用户无从知道 `!前缀`、`site:` 等语法。
- 影响：四路检索能力存在但用户只用得到字面搜索，北极星"首访成功导航率"被低估。

### G-02 配置漂移：源码读 114 个 `NAVHUB_*`，`.env.example` 只声明 72 个
- 证据命令：
```powershell
$keys = # 正则 process\.env\.(NAVHUB_[A-Z0-9_]+)|env\.(NAVHUB_[A-Z0-9_]+) 扫 apps/api/src、apps/web-overlay/src/app|lib、packages、scripts
```
```
process.env.NAVHUB_* keys actually read: 114
.env.example declared keys: 72
read but undocumented: 77
NAVHUB_ADMIN_PASSWORD / NAVHUB_ADMIN_TOKEN / NAVHUB_BOOTSTRAP_TOKEN
NAVHUB_AUTH_REQUIRED / NAVHUB_ALLOW_DEFAULT_PASSWORD / NAVHUB_ALLOW_CROSS_SCOPE
NAVHUB_API_BASE_URL / NAVHUB_BASE_URL / NAVHUB_DB_PATH / ...
```
- 说明：77 个中含 CI/E2E 专用键（`NAVHUB_CI_PATH`、`NAVHUB_E2E_DB_PATH` 等），不是全部面向部署者；但 `NAVHUB_AUTH_REQUIRED`、`NAVHUB_ADMIN_PASSWORD`、`NAVHUB_BOOTSTRAP_TOKEN`、`NAVHUB_ALLOW_DEFAULT_PASSWORD` 是**安全关键项**，缺失文档会导致生产误配。

### G-03 架构债：4 个巨型文件仍在
- 证据（实测行数）：
```
  4288  apps/web-overlay/src/lib/navhub-api.ts       (304 个 ^export)
  3440  apps/web-overlay/src/components/search-palette.tsx  (56 处 useState)
  2907  apps/web-overlay/src/app/favorites/page.tsx
  2216  apps/api/src/jobs.ts
  1728  apps/web-overlay/src/app/admin/plugins/page.tsx
  1503  apps/web-overlay/src/app/admin/sitelist/page.tsx
```
- 注：`next-step-recommendations-2026-11-25.md:61` 的旧数字（4556/3625/3108/2675）已过期，本轮以磁盘实测为准。

### G-04 健康报告只覆盖前 500 站，库有 5096
- 证据：`apps/api/src/routes/health-audit.ts:34` `const allSites = await ctx.repo.listSites({ limit: 500 })`；`:92` 另一处 `limit: 100`。
- 影响：健康审计的"全库"结论实际只覆盖 9.8%，与 5096 站基数不符；报告未标 truncated。

### G-05 分类计数 TTL 口径不一致（可出现 OG 达标而页面 404）
- 证据：
  - `apps/web-overlay/src/app/category/[slug]/page.tsx:40` `export const revalidate = 60`；`:55` `loadActiveCategoryCounts(3600)`
  - `apps/web-overlay/src/app/category/page.tsx:36` `export const revalidate = 300`；`:91` `loadActiveCategoryCounts(60)`
  - `apps/web-overlay/src/app/category/[slug]/category-board.tsx:117` `loadActiveCategoryCounts(60)`
  - `apps/web-overlay/src/app/category/[slug]/opengraph-image.tsx:28-29` `loadCategories(3600)` / `loadActiveCategoryCounts(3600)`
- 影响：巡检把某类目打到阈值以下后，OG 卡（3600s）仍显示"达标"而正文（60s）已 404，最长不一致 1 小时。

### G-06 目录页分块取数的排序边界漏项（已知残留）
- 证据：`apps/web-overlay/src/lib/server/sites-catalog.ts:17-19` 注释原文「已知残留：`/api/sites` 的排序是 `sort ASC, weight DESC`，`sort` 相同的行为并列，极端情况下块边界可能漏掉一两条…目录是 60s 一刷的爬虫面，不为这个概率改中枢排序契约」；`:62-83` 分块循环，`:80` 触顶记 truncated。
- 判断：这是**有意的取舍**不是 bug；但报告中必须如实列为"已知边界"，避免测试工程师当成新缺陷重复报。

### G-07 登录失败计数是进程内 Map，多实例部署下失效
- 证据：`apps/api/src/routes/account.ts:54` `const loginFailures = new Map<string, { count: number; firstAt: number }>()`；`:61/:73-75/:83` 读写；`:505` 「登录失败次数过多，请 15 分钟后再试」。
- 现状：README 标注"本地开发版未上线"（`README.md:13`），单实例下可用；但一旦多副本部署，攻击者可通过换实例绕过锁定。
- 影响：不是当前阻断，是**上线前必改**项。

### G-08 `search-palette.tsx` 重置路径漏 `semanticAvailable`
- 证据：`apps/web-overlay/src/components/search-palette.tsx:423` `const [semanticAvailable, setSemanticAvailable] = useState(true)`；`:884` 仅在一次响应里 `setSemanticAvailable(res.semanticAvailable)`。
- `next-step-recommendations-2026-11-25.md:61` 记录"重置路径已漏 semanticAvailable"；本轮 grep 全文件仅 4 处命中该标识符，未见重置时复位。
- 影响：切换搜索模式后，语义不可用的提示可能残留到下一次会话。

### G-09 收藏同步冲突无 e2e 覆盖
- 证据：
```powershell
Get-ChildItem e2e -Recurse -Filter *.spec.ts   # 56 个
Get-ChildItem e2e -Recurse -Filter *.spec.ts | Where-Object { $_.Name -match 'sync|favor|conflict' }
```
```
favorites-trash-view.spec.ts
admin-restore-async.spec.ts
```
- 结论：56 个 e2e 中**无**收藏同步冲突用例（`next-step-recommendations-2026-11-25.md:58` 的 D1 缺口仍在）。

### G-10 email 渠道 relay 已接但缺端到端投递证据
- 证据：`apps/api/src/jobs.ts:1068-1075` 注入 `mail` 发送器；`packages/store/src/repository/notifications.ts:197-270` email 行领取/退避/失败态；`docs/ACCOUNT-LIFECYCLE-2026-11-01.md:83` 列有 `notification-email-relay.test.ts`。
- 判断：代码与单测在，**但本轮未找到"真实 SMTP 投递成功"的集成证据**（未配 SMTP 时退化为日志投递，`ACCOUNT-LIFECYCLE:59`）。这是验收缺口不是开发缺口。

### G-11 `/hot` 榜单冷启动无排名，且无埋点补齐路径
- 证据：`apps/web-overlay/src/app/hot/hot-view.tsx:13`「访问量统计尚未积累、榜单不反映真实热度」；`:798`「访问量统计尚未积累，当前不生成排名；可先浏览全部站点，或稍后再来看看。」
- 判断：文案诚实（符合产品原则），但**没有任何入口告诉用户"访问即贡献排名"**，冷启动闭环缺一环。

### G-12 管理端 3 页"待补"标注对应的是架构债而非功能缺失
- 证据：G-03 的 1728/1503 行 + `favorites/page.tsx:2907` 行。
- 判断：这三页功能完整但改动风险高，需在 G-03 拆分后再接新需求，否则每次改动都要全量回归。

### G-13 合并候选共 12 条路由，导航信息架构冗余
- 证据：§1 中标注"合并"的 12 条（#3/#13/#19/#21/#24/#42/#49/#50/#51/#69/#81/#93）。
- 判断：不是功能错误，是 IA 成本——用户要记住 `/favorites`、`/favorites/shelved`、`/favorites/stale`、`/favorites/trash` 四个入口才能找回收内容。

### G-14 404 页面自己带搜索框但没有全局语法提示
- 证据：`apps/web-overlay/src/app/not-found.tsx:107` `<SearchPalette placeholder="没找到？直接搜导航…（中文 / 拼音 / 语义）（按 / 快速搜索）" />`。
- 判断：与 G-01 同源——搜索入口很多，但语法教育为零。

### G-15 既有决策文档中的 `sites.weight` 口径尚未在 UI 落地
- 证据：`README.md` 与 `docs/navigation-enhancement-plan.md` 记录 `sites.weight` 无写入方（全部 5092/5096 站为 0）；`packages/store/src/migrate.ts:698` 索引是 `featured DESC, trend_score DESC`，不含 weight；`apps/web-overlay/src/lib/rank-mode.ts:60` 注释仍写「编辑推荐（site.featured / weight 高）」。
- 判断：产品已拍板"weight=0 为默认未加权、不当主排序键"，但 `rank-mode.ts:60` 的注释与新口径冲突，需统一文案，避免后续实现者按注释误接权重。

---

## 4. 优先级矩阵（P0/P1/P2，每档 ≤8）

判断口径：**用户价值**＝影响的用户路径 × 频次 × 是否伤信任；**实现成本**＝改动文件数 × 是否动契约 × 回归面。

### P0（本轮必做，共 6 条）

| ID | 事项 | 用户价值 | 实现成本 | 依据 |
|---|---|---|---|---|
| P0-1 | G-02 补全安全关键 `.env.example` 键（`AUTH_REQUIRED`/`ADMIN_PASSWORD`/`BOOTSTRAP_TOKEN`/`ALLOW_DEFAULT_PASSWORD`） | 高：生产误配可导致未授权访问 | 低：只改 `.env.example` + 文档，0 行业务代码 | G-02 实测 77 未记录 |
| P0-2 | G-05 统一分类计数 TTL 为 60s（含 OG 卡） | 高：OG 达标而正文 404 是直接伤信任的可见错误 | 低：3 个文件的 TTL 常量，`category/[slug]/page.tsx:55` 等 | G-05 四处证据 |
| P0-3 | G-04 健康报告分页遍历或标注 truncated | 中高：5096 站只有 500 被审计 | 低：`health-audit.ts:34` 单处改分页 | G-04 |
| P0-4 | G-09 补收藏同步冲突 e2e | 高：收藏是北极星路径的终点，冲突会丢数据 | 中：新增 1 个 spec，需构造并发 | G-09 56 spec 无覆盖 |
| P0-5 | G-10 补真实 SMTP 投递的集成验收证据 | 中高：找回密码依赖邮件，未验证等于不可上线 | 中：需测试 SMTP（可用本地 mailhog） | G-10 |
| P0-6 | G-07 登录失败计数改可共享存储（上线前） | 高：多副本下锁定失效 | 中：动 `account.ts:54` + 存储契约，**须先 @架构师仲裁** | G-07；当前单实例暂不阻断 |

### P1（下一迭代，共 7 条）

| ID | 事项 | 用户价值 | 实现成本 | 依据 |
|---|---|---|---|---|
| P1-1 | G-01/G-14 搜索面板内加「语法速查」入口 | 高：解锁已存在的多轨检索能力 | 低：`search-palette.tsx` 加一个可折叠帮助块 + `not-found.tsx` 同款 | G-01/G-14 |
| P1-2 | G-08 修 `semanticAvailable` 重置路径 | 中：残留错误提示 | 低：`search-palette.tsx:423/:884` 单文件 | G-08 |
| P1-3 | G-03 拆 `favorites/page.tsx`（2907 行） | 中高：解锁 P0-4 的 e2e 稳定性 | 高：需行为测试安全网，参考 A1/A2 拆法 | G-03 实测行数 |
| P1-4 | G-03 拆 `admin/plugins/page.tsx`（1728 行） | 中：降低审核流改动风险 | 高：同 A3.3 模式（骨架 + 面板） | G-03 |
| P1-5 | G-03 拆 `admin/sitelist/page.tsx`（1503 行） | 中：同上 | 中：A2 已拆过一轮，可沿用 | G-03 |
| P1-6 | G-11 `/hot` 加"访问即贡献排名"的行动引导 | 中：闭合冷启动 | 低：`hot-view.tsx:798` 文案 + 埋点 | G-11 |
| P1-7 | G-13 合并收藏四个状态视图为 Tab（IA 收敛） | 中：减少记忆成本 | 中：4 路由 → 1 路由 + 查询参数，需保留旧链接重定向 | G-13 |

### P2（排期外，共 5 条）

| ID | 事项 | 用户价值 | 实现成本 | 依据 |
|---|---|---|---|---|
| P2-1 | G-03 拆 `navhub-api.ts`（4288 行/304 导出） | 低（内部）：不改用户可见行为 | 极高：304 导出需逐一定位消费者 | G-03 |
| P2-2 | G-03 拆 `search-palette.tsx`（3440 行/56 useState） | 中：状态重置类 bug 的根因 | 高：56 状态需分组建模 | G-03 + G-08 |
| P2-3 | G-03 拆 `apps/api/src/jobs.ts`（2216 行） | 低（内部） | 高：定时任务时序敏感 | G-03 |
| P2-4 | G-02 补全剩余非安全类 env 文档（CI/E2E 键） | 低：只影响贡献者 | 低：纯文档 | G-02 |
| P2-5 | G-15 统一 `rank-mode.ts:60` 注释与已拍板 weight 口径 | 低：防误接，不改行为 | 极低：1 行注释 | G-15 |

---

## 5. 已修复 · 转验收（**不是缺口，禁止当待开发派活**）

| 项 | 证据 | 状态 |
|---|---|---|
| F1 `features.onboarding` 死开关 | `CHANGELOG.md:22`；`navigation-content.tsx:1669` `showGuideBadge={!isModuleHidden('mod:onboarding-card') && sectionOn('onboarding')}`；`:2566`；`appearance-guide-dialog.tsx:57/:64/:358` | 已修 + E2E `first-visit-module-toggle.spec.ts:124` |
| F2 徽章两键才隐藏 | `home-capsule-row.tsx:113` `setGuidePending(!onboardingDismissed)` | 已修 + 单测 `first-visit-trust.test.ts` |
| F3 首页无降级态 | `navigation-content.tsx:47/:279/:333/:2089/:2196`，降级条与空态互斥 | 已修 + E2E `first-visit-degrade.spec.ts` |
| F4′ CTA 落错 Tab | `navigation-content.tsx:921` `handleOpenAppearanceGuide(tab: 'appearance' \| 'guide' = 'appearance')` | 已修 |
| 冷启动 ⌘K 静默失灵 | `global-spotlight-gateway.tsx:22-40` MutationObserver + 5s 上限 | 11-26 已修 |
| 首页空库措辞 | `navigation-content.tsx:2171-2188` 两分支 + `:2196` 降级互斥 | 已落地 |
| requestId 三方不一致 | `apps/api/src/error-envelope.ts:91-110` `requestIdOf(reply)`；`apps/api/src/routes/shared.ts:65-111` 全部包络带 requestId | 已修 |
| `sites_patrol_idx` 存量库缺失 | `packages/store/src/migrations/schema-migrations.ts:315` `version: "20261126_sites_patrol_idx"`；`packages/store/src/migrate.ts:645` | 已修 |
| `/api/scenes` 全串行 | `apps/api/src/scene-resolve.ts:240` `SCENE_RESOLVE_CONCURRENCY = 4`；`:273-274` Promise.all 池 | 已修 |
| email 渠道静默失败 | `apps/api/src/jobs.ts:1068-1075`；`packages/store/src/repository/notifications.ts:197-270` | 已修（G-10 只剩验收证据） |
| 巨石 A1/A2/A3 | `docs/NEXT-STEPS-PLAN-2026-10-24.md:161-206` 全部 ✅ | 已修（新一轮债务见 G-03） |

---

## 6. 不做清单（10 条，明确避免无效功）

1. **不做首页直显引导卡**：`home-capsule-row.tsx:6` 注释明确桌面胶囊为省 ~48px 首屏主动移除；恢复它与首页瘦身对冲，且 `docs/product/PRD-首访信任-2026-11-27.md` 已裁定维持非阻断徽章入口。
2. **不新建 onboarding 专用开关**：`features.onboarding` 已存在且已接上（§5 F1），再建一个是重复建设。
3. **不下线任何页面**：99 条逐条核实后下线候选为 0；为凑 KPI 下线有实质功能的路由是净损失。
4. **不改 `/api/sites` 排序契约去消灭 G-06**：`sites-catalog.ts:17-19` 已写明这是 60s 爬虫面的有意取舍，改契约收益低于风险。
5. **不把 `weight` 接回主排序或 RRF**：产品已拍板 `weight=0` 为默认未加权；`packages/store/src/migrate.ts:698` 索引本就不含 weight，接回去等于推翻决策。
6. **不因 D4 架构债重写整个文件**：`docs/NEXT-STEPS-PLAN-2026-10-24.md:143`「巨石整体重写——只做有安全网的渐进拆分」。G-03 必须沿用 A1/A2/A3 的安全网模式。
7. **不把 77 个未记录 env 键全塞进 `.env.example`**：其中 `NAVHUB_CI_PATH`、`NAVHUB_E2E_*` 是内部专用，混进部署模板会制造新误导；P0-1 只补安全关键项。
8. **不把 12 条"合并"候选一次性重构成单页**：`favorites` 四视图合并（P1-7）要先保留旧链接重定向，否则伤害外链与书签用户。
9. **不把已修复项（§5）重新开单**：11 项均有 CHANGELOG/源码证据，重复派活会打回。
10. **不把二手报告数字当验收基线**：`next-step-recommendations-2026-11-25.md:61` 的行数（4556/3625/3108/2675）本轮实测已漂移（4288/3440/2907/2216）；一律以磁盘为准。

---

## 7. 证据小节（逐条可复核）

| 结论 | 证据（文件:行号 或 命令输出） |
|---|---|
| overlay 是事实源 | `docs/adr/0005-web-overlay-source-of-truth-and-mirror-boundary.md:8` |
| 99 页 / 57 API | `Get-ChildItem apps/web-overlay/src/app -Recurse -Filter page.tsx` → 99；`-Filter route.ts` → 57 |
| 搜索语法缺口 | `grep -rn "搜索语法|搜索帮助|查询语法|高级搜索" apps/web-overlay/src --include=*.tsx` → 1 命中（插件描述，非帮助入口） |
| env 漂移 | `process.env.NAVHUB_* keys actually read: 114` / `.env.example declared keys: 72` / `read but undocumented: 77` |
| 架构债行数 | `4288 navhub-api.ts` / `3440 search-palette.tsx (56 useState)` / `2907 favorites/page.tsx` / `2216 jobs.ts` / `1728 admin/plugins/page.tsx` |
| 健康报告截断 | `apps/api/src/routes/health-audit.ts:34` `listSites({ limit: 500 })`、`:92` `limit: 100` |
| TTL 不一致 | `apps/web-overlay/src/app/category/[slug]/page.tsx:40/:55`、`category/page.tsx:36/:91`、`category/[slug]/category-board.tsx:117`、`category/[slug]/opengraph-image.tsx:28-29` |
| 目录边界残留 | `apps/web-overlay/src/lib/server/sites-catalog.ts:17-19/:62-83` |
| 进程内登录锁 | `apps/api/src/routes/account.ts:54/:505` |
| semanticAvailable | `apps/web-overlay/src/components/search-palette.tsx:423/:884` |
| e2e 覆盖 | `Get-ChildItem e2e -Recurse -Filter *.spec.ts` → 56；sync/favor/conflict 命中仅 `favorites-trash-view.spec.ts`、`admin-restore-async.spec.ts` |
| email relay | `apps/api/src/jobs.ts:1068-1075`、`packages/store/src/repository/notifications.ts:197-270` |
| 榜单冷启动 | `apps/web-overlay/src/app/hot/hot-view.tsx:13/:798` |
| weight 口径 | `apps/web-overlay/src/lib/rank-mode.ts:60`、`packages/store/src/migrate.ts:698`、`docs/navigation-enhancement-plan.md` |
| F1–F4′ 已修 | `CHANGELOG.md:16-37` + §5 各 file:line |
| 巨石拆分完成 | `docs/NEXT-STEPS-PLAN-2026-10-24.md:161-206` |

**报告行数**：见交付时 `wc -l` 输出（下方群内汇报附实际数字）。

---

## 8. 自检三问（产品经理铁律）

1. **能否用已有能力实现？** P0-2/P0-3/P0-4/P1-1/P1-2/P1-6/P2-5 全部是改常量、加文案、补 test，无新依赖；只有 P0-6 需要动存储契约，已标注必须先仲裁。
2. **能删掉哪一项？** 删掉了"新增首页引导卡"（与首屏瘦身对冲）、"weight 接回排序"（推翻已拍板决策）、"77 个 env 全量补文档"（会把 CI 内部键暴露给部署者）；P2 四拆项也不敢排进本迭代——收益内部化、回归面太大。
3. **不做的代价是什么？** 不做 P0-1 生产可能未授权访问；不做 P0-2 OG 与正文状态矛盾最长 1 小时；不做 P0-4 收藏冲突会静默丢数据且无证据；不做 P1-1 四路检索能力持续被闲置（北极星被低估）。这些代价都已写进优先级矩阵的"用户价值"列。
