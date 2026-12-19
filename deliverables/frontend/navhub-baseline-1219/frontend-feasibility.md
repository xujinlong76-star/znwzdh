# 前端可行性评估 · 重设计方案前端落地基线

> W621 交付 · 2026-12-20 · 通道 magpie/auto/qwen3.8-27b
> 基线截图：本目录 01-home.png / 02-category.png / 03-detail.png（1440x900，Edge headless 实拍）

---
> **分类页说明**：本站无独立分类页路由（/category/[slug] 在生产环境 404）。分类功能以两种形式存在：① 首页内 tab/筛选（客户端 JS 过滤，无独立 URL）；② /tags 标签总览页（独立路由，SSR 渲染）。基线截图 02-category.png 截取的是 /tags 标签总览页。

## 1. 现有前端结构速览

### 1.1 三页路由与渲染模型

| 页面 | 路由 | 服务端壳 | 主要岛组件 | 渲染模式 |
|------|------|---------|-----------|---------|
| 首页 | / | app/page.tsx | NavigationContent + 子组件 | ISR 60s（Data Cache + cacheTag） |
| 分类页 | /category/[slug] | app/category/[slug]/page.tsx | CategoryBoard（SSR 列表直出） | ISR + generateStaticParams 预渲染达标分类 |
| 详情页 | /site/[id] | app/site/[id]/page.tsx | SiteDetailView（岛内自带骨架屏） | ISR 60s + 软 404 闸（detail-gate） |

关键约束：
- 首页 ISR 60s 再验证，导航变更最多 60s 全站可见（NAVHUB_STORAGE_REVALIDATE_S 可调）
- 详情页不能有 loading.tsx（骨架屏边界会把 404 变流式 200），加载态由岛内自管
- 分类页 instant = false 阻塞渲染，真 404 由 proxy 存在性闸承担
- 取数统一走 hubGet / hubGetProbe（lib/server/hub.ts），缓存分档由数据层承担

### 1.2 核心组件清单（与两方案直接相关）

**首页**：
- components/navigation-content.tsx — 首页主岛（分类导航卡片列表）
- components/navigation-content-support.tsx — 支持逻辑（折叠、高亮）
- components/navigation-content-lazy.tsx — 懒加载包装
- components/navigation-content-sidebar.tsx — 侧栏
- components/navigation-card-variants.tsx — 卡片变体
- components/home-capsule-row.tsx — 胶囊行
- components/home-quick-dock.tsx — 快速坞
- components/home-drama-cinema.tsx — 影视区
- components/home-brief-strip.tsx — 简报条
- components/home-plugin-spotlight.tsx — 插件聚焦
- components/home-today-zone.tsx — 今日区
- components/home-subtitle-hint.tsx — 副标题提示
- components/home-filter-dropdown.tsx — 过滤下拉
- components/diy/ — DIY 布局系统（11 个文件）

**分类页**：
- app/category/[slug]/category-board.tsx — 分类看板（SSR 列表）
- components/category-quick-jump-bar.tsx — 快速跳转栏
- components/category-site-filter-bar.tsx — 站点过滤栏
- components/category-density-menu-content.tsx — 密度菜单
- components/category-index-filterable-list.tsx — 可过滤列表
- components/density-provider.tsx / density-toggle.tsx — 密度切换

**详情页**：
- components/site-detail-view.tsx — 站点详情主岛
- components/site-card.tsx — 站点卡片
- components/breadcrumbs.tsx — 面包屑

### 1.3 设计 Token 体系

Tailwind CSS v4 + globals.css @theme 块：
- 颜色：--color-primary / --color-background / --color-foreground / --color-secondary / --color-destructive / --color-border / --color-border-strong / --color-ring / --color-link / --color-input
- 语义色：--color-on-gradient / --color-on-gradient-dark / --color-pinned / --color-success / --color-category
- 字体：--font-sans（西文系统栈 + PingFang SC / Microsoft YaHei / Noto Sans SC）
- 暗色：@custom-variant dark + data-accent 皮肤块
- 动画：tailwindcss-animate 插件

注意：无独立 tailwind.config.js，全部走 CSS @theme + @source 声明。@source 行有守卫测试（app/test/tw-source-coverage.test.ts），新增目录必须补 @source 行。

### 1.4 样式文件

- src/styles/globals.css — 主入口
- src/styles/display-mode.css — 显示模式
- src/styles/reduced-motion.css — 减少动画
- src/styles/skip-link.css — 无障碍跳过链接

---

## 2. 设计师两套方案前端改动评估

### 方案 A：现代简约（plan-a）

核心思路：减少视觉噪音、增大留白、统一圆角与间距、弱化装饰元素。

| 改动点 | 涉及文件 | 改动量 | 说明 |
|--------|---------|--------|------|
| 卡片圆角统一 | navigation-card-variants.tsx, site-card.tsx | 中 | 统一为 rounded-xl 或 rounded-lg；改组件内 className |
| 间距/留白调整 | globals.css @theme + 各卡片组件 | 中 | 增大 padding/margin；涉及 NavigationContent、CategoryBoard、SiteDetailView |
| 色彩降噪 | globals.css data-accent 块 | 低 | 减少 accent 色使用场景，主色保持；暗色块同步调 |
| 装饰元素弱化 | home-drama-cinema.tsx, home-plugin-spotlight.tsx, home-today-zone.tsx | 中 | 简化影视区/插件聚焦/今日区视觉装饰 |
| 字号/字重层级 | globals.css + 各组件 | 低 | 统一 h1-h4 字重，减少 font-bold 滥用 |
| 导航栏精简 | layout.tsx（app 级）+ header 组件 | 中 | 减少顶部导航项，合并功能入口 |

预估工作量：3-5 人天（不含设计还原像素级走查）

### 方案 B：信息密集（plan-b）

核心思路：提高单位面积信息密度、紧凑布局、多列网格、快速扫描。

| 改动点 | 涉及文件 | 改动量 | 说明 |
|--------|---------|--------|------|
| 网格列数增加 | navigation-content.tsx, category-board.tsx, site-detail-view.tsx | 高 | 卡片从当前列数增至 4-6 列；改 grid-template-columns + 响应式断点 |
| 卡片信息压缩 | navigation-card-variants.tsx, site-card.tsx | 高 | 减少卡片内元素；需新增 compact 变体 |
| 密度切换扩展 | density-provider.tsx, density-toggle.tsx | 中 | 扩展现有 density 系统支持更密集档位 |
| 侧栏/工具栏紧凑 | navigation-content-sidebar.tsx, home-quick-dock.tsx | 中 | 缩小侧栏宽度、dock 项间距 |
| 列表行高压缩 | category-site-filter-bar.tsx, category-index-filterable-list.tsx | 中 | 减小行高、字号，增加可见行数 |
| 详情页多栏 | site-detail-view.tsx | 高 | 从单栏改为两栏（主内容 + 侧栏推荐/相关站点） |
| 响应式适配 | 所有上述组件 | 中 | 密集布局在小屏需降级，增加 breakpoint 条件渲染 |

预估工作量：5-8 人天（不含设计还原像素级走查）

---

## 3. 组件复用情况

**可直接复用（改 token/className 即可）**：
- site-card.tsx — 站点卡片，两方案共用基础
- breadcrumbs.tsx — 面包屑，不变
- density-provider.tsx / density-toggle.tsx — 密度系统，plan-b 扩展
- category-quick-jump-bar.tsx — 分类跳转栏，不变
- JsonLd, Breadcrumbs — SEO 组件，不变

**需要结构性改动**：
- NavigationContent — 首页主岛，两方案都改布局结构
- CategoryBoard — 分类看板，列数/行高/过滤栏
- SiteDetailView — 详情页主岛，plan-b 多栏改造
- navigation-card-variants.tsx — 卡片变体系统，需新增 compact 变体
- DIY 布局系统（components/diy/ 11 文件）— plan-b 密集模式需适配 DIY 栅格

**不需要改动**：
- 数据层（hubGet, hubGetProbe, data-loader.ts）
- API 路由（/api/site, /api/navigation 等）
- 认证/用户中心（/auth, /me）
- 管理后台（/admin）
- SEO/JSON-LD 逻辑

---

## 4. 双镜像纪律提醒

唯一事实源：apps/web-overlay/
生成镜像：apps/web/（永不手改）

### 4.1 改动流程

1. 在 apps/web-overlay/src/ 下改源码
2. 跑 pnpm mirror:web 同步到 apps/web/（逐字节一致）
3. 跑 node scripts/check-web-overlay.mjs 验证 exit 0
4. 跑 pnpm typecheck:web 验证 exit 0
5. 跑 pnpm test（vitest 只收 apps/web/test/**）

### 4.2 测试镜像

- apps/web-overlay/test/ 是源，apps/web/test/ 是镜像
- vitest.config.ts 显式排除 overlay/test，只跑 apps/web/test
- 改测试必须双份同步，否则等于没跑

### 4.3 @source 守卫

- 新增组件目录必须同步补 globals.css 的 @source 行
- app/test/tw-source-coverage.test.ts 会检查 @source 覆盖
- 漏 @source → Tailwind 类不生成 → 构建绿但样式丢失

### 4.4 门禁

- scripts/check-no-raw-palette.mjs — 禁裸色，改用语义 token
- scripts/bundle-budget.json — 首屏包体预算
- check:generated — 生成物（docs-index.json、metrics.json）门禁
- CI：diy-layout-e2e.yml（DIY 布局必须过）

---

## 5. 风险与注意事项

1. ISR 缓存：首页/详情页 60s 再验证，改完部署后最多 60s 可见，验收需等一个缓存周期
2. @source 覆盖：新增目录漏 @source 行 → 样式静默丢失（构建不报错）
3. DIY 布局：plan-b 密集模式需与 DIY 栅格系统兼容，否则用户自定义布局会错位
4. 性能预算：密集布局增加 DOM 节点数，需实测 INP/LCP 不超标
5. 暗色模式：两套方案都要暗色适配，data-accent 块同步改
6. 移动端：密集布局在小屏必须降级，不能直接压缩（触控 >=44px 红线）
7. Next.js 16：先读 apps/web/AGENTS.md，next.revalidate / tags 语义不能乱改