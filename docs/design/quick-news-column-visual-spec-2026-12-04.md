# 快讯栏目视觉规范（④ 立项 · 2026-12-04 用户拍板 P1 · 试点）

> 设计师交付 · 2026-12-04 · 文字级规范，编码批再出视觉稿
> 拍板：快讯栏目试点（P1）；首页 IA 加层不替换采纳（主结构不动，内容作薄条与 tab）
> 现状证据：首页主结构（navigation-content.tsx:1741-1742 flex md:flex-row）、类目 tab（category-board.tsx 内筛选条）、运营位无

## 一、tab 形态（卡片流上方，与类目 tab 共存的层级关系）

### 现状
首页 = 搜索 + 类目 + 卡片流（navigation-content.tsx:1741-1742），无内容栏目 tab。分类页有筛选条（category-board.tsx:451/560/582 圆角按钮组）。

### 规范（加层不替换）
快讯栏目 tab **加在卡片流上方**，与类目 tab 不冲突（类目 tab 在侧栏/顶栏，快讯 tab 在主内容区顶部）：

```
┌──────────────────────────────────────────┐
│  [最新收录] [编辑精选] [标签趋势]          │ ← 快讯 tab 条（高 40px）
├──────────────────────────────────────────┤
│  快讯条目卡片流（单列，间距 gap-3）         │
│  ┌────────────────────────────────────┐  │
│  │ [来源] 标题（text-sm semibold）      │  │
│  │ 摘要（text-xs muted，line-clamp-2） │  │
│  │ [时间 mono] [标签 chip]             │  │
│  └────────────────────────────────────┘  │
└──────────────────────────────────────────┘
```

- tab 条：`flex gap-1 border-b border-border pb-2`，tab 按钮 `rounded-md px-3 py-1.5 text-xs`（复用 category-board.tsx:451 圆角按钮口径），active 态 `bg-primary/10 text-primary`（复用 :451 hover 口径）
- 层级关系：快讯 tab 是**内容层**（发现），类目 tab 是**结构层**（导航）——快讯 tab 在主内容区顶部、类目在侧栏，两者不互斥；快讯 tab 切换只改下方卡片流数据源，不动类目上下文
- 位置：卡片流上方，`space-y-4` 之前；搜索栏下方不占位（搜索栏是主结构，不动）

### 状态规范

| 态 | 触发 | UI 表现 | 出口 |
|---|---|---|---|
| default | 选中「最新收录」 | tab 高亮 + 卡片流渲染 | — |
| empty | 该 tab 无条目 | 卡片流区 EmptyState（「暂无快讯」+ 回首页搜索出口，DESIGN-SYSTEM.md §3） | 搜索框 |
| loading | 首屏取数 | 卡片流骨架（route-skeleton.tsx list 形态） | — |
| long-tail | 条目 >20 | 卡片流分页「加载更多」（`min-h-11` 触达） | 点击加载 |

## 二、快讯条目卡片（标题/摘要/时间/来源排版）

- 卡片壳：`rounded-xl border border-border bg-card p-4`（复用 site-card.tsx:209 卡片壳）
- 来源：`text-[11px] text-muted-foreground font-medium`（左对齐首行，mono 数字白名单外）
- 标题：`text-sm font-semibold text-foreground`（来源下方，line-clamp-1 防溢出）
- 摘要：`mt-1 text-xs text-muted-foreground line-clamp-2`（DESIGN-SYSTEM.md §8.1 12px 口径）
- 时间：`text-[10px] font-mono text-muted-foreground`（右下角，mono 数字白名单 §8.2）
- 标签 chip：`rounded-full bg-muted px-1.5 py-0.5 text-[10px]`（复用 category-board.tsx:513 徽标口径）
- 触达：整卡可点（`min-h-[44px]` 整卡触达，复用 site-card.tsx:677 `peer absolute inset-0 z-0` 覆盖层模型），键盘焦点环 `focus-visible:ring-2 focus-visible:ring-primary/45`

## 三、运营位薄条规范（hao123 式头部薄条的我方版本）

### 定位
hao123 头部强运营位 → 我方**薄条**（1 行高，不抢首屏主结构）：搜索栏与卡片流之间的窄条，高 ≤48px。

### 版式
```
┌──────────────────────────────────────────┐
│  [运营位卡片 1] [运营位卡片 2]  ← 横滚     │ ← 高 40-48px，1-2 卡
└──────────────────────────────────────────┘
```

- 容器：`flex gap-2 overflow-x-auto no-scrollbar`（复用 ecosystem-graph.tsx:933 横滚口径），高 `min-h-10 max-h-12`
- 卡片：`shrink-0 rounded-lg border border-primary/20 bg-primary/5 px-3 py-1.5 text-xs`（复用 category-board.tsx:378 提示条壳），标题 `text-foreground font-medium` + 副文案 `text-muted-foreground`（line-clamp-1）
- 数量：1-2 卡（hao123 多卡横滚，我方试点克制——薄条不抢主结构）
- 数据源：编辑精选/活动 banner（运营配置，无数据时整条不渲染——不放假运营位）
- 触达：整卡 `min-h-[44px]`，触屏常显不 hover（mobile-touch-interaction-spec §二）

## 四、暗色适配（与②暗色体系化联动，OKLCH surface 层次）

- tab 条/卡片壳：`bg-card` → 暗色建议 surface-layer-1（globals.css:468 `oklch(0.16 0.02 264 / 0.7)`）替代 bg-card/85，形成「底→卡」纵深（dark-mode-audit-2026-12-02.md §二主张）
- 运营位卡片：`bg-primary/5` 暗色下 primary=近白（globals.css:426），/5 alpha 对深底需实测；若对比度 <3:1 改 surface-layer-1 实底 + text-foreground 文字
- 时间 mono：`text-muted-foreground` 暗色实测 7.77:1 PASS（W320）
- 来源/摘要：`text-muted-foreground` 7.77:1 PASS
- 标题：`text-foreground` 19.05:1 PASS
- 焦点环：`ring` 暗色 13.46:1 PASS

## 五、组件清单

| 组件 | 现状 | 新增/复用 |
|---|---|---|
| 快讯 tab 条 | 无 | 新增（tab 按钮复用 category-board.tsx:451 口径） |
| 快讯条目卡片 | 无 | 新增（壳复用 site-card.tsx:209，触达复用 :677 覆盖层） |
| 运营位薄条 | 无 | 新增（横滚复用 ecosystem-graph.tsx:933，卡片复用 category-board.tsx:378） |
| EmptyState 空态 | 已有（DESIGN-SYSTEM.md §3） | 复用 |
| 骨架屏 | 已有（route-skeleton.tsx） | 复用 list 形态 |

## 六、视觉稿节点清单（编码批另单）

1. 首页快讯 tab 条 + 运营位薄条（桌面 1280px + 移动 390px 两态）
2. 快讯条目卡片（来源/标题/摘要/时间/标签五要素排版）
3. 暗色两态（tab 条 + 卡片 + 薄条）
4. 空态 + 加载骨架 + 长尾「加载更多」

## 七、证据清单

- navigation-content.tsx:1741-1742（首页主结构 flex md:flex-row，加层不动主结构）
- category-board.tsx:451/560/582（类目筛选按钮口径）、:378（提示条壳）、:513（徽标口径）
- site-card.tsx:209（卡片壳）、:677（整卡触达覆盖层）
- ecosystem-graph.tsx:933（横滚容器）
- mobile-touch-interaction-spec-2026-12-02.md（P1 触屏范式）
- dark-mode-audit-2026-12-02.md（W320 暗色 token 实测：foreground 19.05/muted 7.77/ring 13.46 PASS）
- DESIGN-SYSTEM.md §3（EmptyState）、§8（字号口径）、§7（对比度配方）
- W347 提案④（运营位薄条 + 内容栏目 tab，加层不替换）
