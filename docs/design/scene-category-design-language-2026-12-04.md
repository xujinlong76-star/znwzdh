# 场景词类目页设计语言规范（③ 立项 · 2026-12-04 用户拍板 P1）

> 设计师交付 · 2026-12-04 · 文字级规范，编码批再出视觉稿
> 拍板：场景词升一级导航（P1）；与 W347 提案③一致，不推翻
> 现状证据：`/scenes`（scenes/page.tsx:88-97）、`/scenes/[id]`（scenes/[id]/page.tsx:119-164）、侧栏（sidebar.tsx:107-108）

## 一、一级导航入口形态

### 现状
侧栏是分类树（sidebar.tsx:107-108 七分类 4 字短标题 + 手风琴），场景词目前**不在侧栏**——场景入口散在首页 micro-strip（home-micro-strip.tsx:163「场景」胶囊）、AI 找站面板（search-palette.tsx:2182「全部 24 场景」）、⌘K 场景搜索（search-palette.tsx:2858）。

### 规范
场景词升一级导航，**进侧栏顶部独立区**（与分类树并列，不混入分类列表）：
- 位置：侧栏分类树上方，`场景词` 区标题（text-xs text-muted-foreground，与分类树层级区分）
- 条目形态：场景词 chip（`rounded-full border border-border bg-muted/40 px-2.5 py-1 text-xs`，复用 scenes-explorer.tsx:127 分类筛选 chip 同款），点击跳 /scenes/{id}
- 数量：首批 ≤8 个高频场景词（数据源 `GET /api/scenes` 的 group 聚合，scene-groups.ts 的 groupOfScene）
- 折叠：场景词区默认展开，可折叠（aria-expanded，与分类手风琴同口径 sidebar.tsx:751）
- 移动端：侧栏 <768px 隐藏，场景词区走**首页顶部横滚条**（复用 ecosystem-graph.tsx:933 场景胶囊横滚容器 `overflow-x-auto no-scrollbar touch-pan-x`），触屏可横滑

### 视觉稿节点
- 侧栏「场景词」区（桌面 240px 宽）
- 首页顶部场景词横滚条（移动 390px）

## 二、类目页版式（/scenes/[id] 规范升级）

### 现状（scenes/[id]/page.tsx:119-164）
header：h1（title+全流程网站与步骤）、description、group/cost/level 徽标、步数+站数、收藏按钮+AI CTA。
步骤区（:172-202）：每步 h2 + tip 提示 + 站点卡片网格（sm 2 列 / 1536px 3 列）。

### 规范（三段式版式，hero 区对齐 W310 category-hero-og-spec）

```
┌──────────────────────────────────────────┐
│  [场景词图标]  场景名（h1）                 │ ← :120 已有
│               描述（text-base muted）      │ ← :121 已有
│  [group] [cost] [level] [AI生成徽标]      │ ← :127-154 已有
│  共 N 步 · M 个网站                       │ ← :144-146 已有
│  [收藏] [用AI按这个场景找站]              │ ← :148-161 已有
├──────────────────────────────────────────┤
│  步骤区（每步 h2 + tip + 站点卡片网格）    │ ← :172-202 已有
├──────────────────────────────────────────┤
│  教程/案例区（新增）                       │
└──────────────────────────────────────────┘
```

**新增：教程/案例区**（hero 区与步骤区之间，或步骤区之后）：
- 位置：步骤区之后，`space-y-6` 内追加
- 结构：`section` + h2「延伸教程与案例」+ 教程卡片流（标题/来源/摘要，`rounded-xl border border-border bg-card p-4`，复用 site-card.tsx:209 卡片壳）
- 数据源：场景关联教程（step.tip 已有提示位，扩展为教程条目数组；无数据时空态 EmptyState，DESIGN-SYSTEM.md §3）
- 卡片内站点链接复用 step.sites 的 Link 口径（scenes/[id]/page.tsx:218）

### 状态规范

| 态 | 触发 | UI 表现 | 出口 |
|---|---|---|---|
| default | 场景存在 | 三段式全渲染 | — |
| loading | 首屏 SSR | RouteSkeleton grid 形态（scenes/loading.tsx:5-6 已覆盖 /scenes 与 /scenes/[id]） | — |
| empty | steps 为空 | h1 + description 保留，步骤区 EmptyState（「这个场景还没有整理步骤」+ 回 /scenes 出口） | 回 /scenes |
| degraded | 中枢降级（:166-170 已有） | amber 提示条，步骤区保留部分数据 | 刷新 / 回首页 AI 找站 |
| long-tail | 步骤 >6 | 步骤区折叠为前 3 步 + 「展开全部 N 步」按钮（`min-h-11` 触达） | 点击展开 |

### 移动端适配（与 P1 触屏范式联动）

- 侧栏场景词区 → 首页横滚条（见 §一）
- 步骤卡片网格：390px 下 `grid-cols-1`（现状 sm:grid-cols-2 在 390px 已单列，保持）
- 教程卡片：单列，`p-4` 内边距
- 收藏按钮 + AI CTA：`min-h-11`（:148/:157 已有 44px），触屏常显不 hover 渐隐（mobile-touch-interaction-spec-2026-12-02.md §二）
- 步骤折叠按钮：`min-h-11` + `focus-visible:ring-2 focus-visible:ring-ring`

### 暗色适配（与②暗色体系化联动）

- 场景名/描述/徽标：沿用 foreground/muted-foreground（暗色实测 19.05:1/7.77:1，W320 PASS）
- 教程卡片：`bg-card` → 暗色建议 surface-layer-1（globals.css:468 `oklch(0.16 0.02 264 / 0.7)`）替代 bg-card/85，形成「底→卡」纵深（dark-mode-audit-2026-12-02.md §二主张）
- AI 生成徽标（:150-153 amber-500/10）：暗色下 amber-500/10 对深底对比度需实测，若 <3:1 改 `--pinned-foreground`（globals.css:441 暗色 amber-400 档，W320 实测 11.78:1 PASS）

## 三、组件清单

| 组件 | 现状 | 新增/复用 |
|---|---|---|
| 侧栏场景词区 | 无 | 新增（sidebar.tsx 内，chip 复用 scenes-explorer.tsx:127） |
| 首页场景词横滚条 | 无（micro-strip 胶囊是 AI 找站入口，非场景词导航） | 新增（复用 ecosystem-graph.tsx:933 横滚容器） |
| /scenes/[id] hero 区 | 已有（:119-164） | 不动 |
| 步骤区 | 已有（:172-202） | 不动 |
| 教程/案例区 | 无 | 新增（EmptyState 空态复用 DESIGN-SYSTEM.md §3） |
| 场景词 OG 图 | 已有（scenes/[id]/opengraph-image.tsx 1200×630） | 不动 |

## 四、证据清单

- scenes/page.tsx:88-97（/scenes 索引页 h1 + ScenesExplorer）
- scenes/[id]/page.tsx:119-164（hero 区）、:172-202（步骤区）、:166-170（degraded 提示）
- scenes-explorer.tsx:127（分类筛选 chip 形态参照）
- sidebar.tsx:107-108（分类树短标题）、:751（手风琴 aria-expanded）
- ecosystem-graph.tsx:933（场景胶囊横滚容器）
- mobile-touch-interaction-spec-2026-12-02.md（P1 触屏范式）
- category-hero-og-spec-2026-12-02.md（W310 hero 区口径）
- dark-mode-audit-2026-12-02.md（W320 暗色 token 实测）
- DESIGN-SYSTEM.md §3（EmptyState）、§7（对比度配方）
