# W205/W212 · 44px 视觉复核 + 零引用删后可见性

> 设计师交付 · 2026-12-01 · 只读，未改组件代码
> 文件清单与守卫证据见 W210 `deliverables/zero-reference-batch2-ledger-2026-12-01.md`，本文只补视觉复核与删后可见性

## 一、search-palette.tsx:3548 44px 视觉复核

### 实测尺寸

| 元素 | 类名 | 高度 | 宽度 | 圆角 |
|---|---|---|---|---|
| 收藏按钮（:3548） | `min-h-11 min-w-11 p-1.5 rounded-md` | **44px** | **44px** | rounded-md (6px) |
| 相似站按钮（:3530） | `p-1.5 rounded-md`（无 min-h-11） | **~26px**（p-1.5=6px + h-3.5=14px = 26px） | ~26px | rounded-md (6px) |
| 容器（:3527） | `flex shrink-0 items-center gap-1` | — | — | gap=4px |

### 浅色模式
- 收藏按钮：`bg-transparent`（无底色），星标 `fill-primary text-primary`（浅色 `--primary: 240 5.9% 10%` → `#171717`），对白底对比度 **17.72:1** PASS
- 相似站按钮：`text-muted-foreground`（`#62626A`），对白底 **6.05:1** PASS
- hover 态：收藏 `hover:bg-muted`、相似站 `hover:bg-primary/10 hover:text-primary`

### 深色模式
- 收藏按钮：星标 `fill-primary text-primary`（深色 `--primary: 0 0% 98%` → `#FAFAFA`），对深底 `--card: 240 10% 3.9%` → `#09090B` 对比度 **19.05:1** PASS
- 相似站按钮：`text-muted-foreground`（深色 `240 5% 64.9%` → `#A1A1AA`），对深底 **7.76:1** PASS

### 间距协调性判定

**不协调**。收藏按钮 44px vs 相似站按钮 ~26px，差距 18px，在 `gap-1`（4px）容器内：
- 收藏按钮比相邻按钮高 18px，视觉上「大按钮挨小按钮」，比例约 1.7:1
- 收藏按钮是行内最后一个按钮（:3565 后无更多），下方无对齐压力
- **建议**：相似站按钮也补 `min-h-11 min-w-11` 对齐，或收藏按钮降回 `p-1.5`（32px）保持与相邻一致——但 32px 低于 44px 触达基线。**推荐补相似站按钮到 44px**，两按钮等高协调

### focus-visible
收藏按钮已有 `focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring`（:3548），与 `favorite-button.tsx:46` 独立档一致。相似站按钮（:3530）**无 focus-visible**，键盘用户 Tab 到相似站时无焦点环——需补。

## 二、零引用组件删后可见性

| # | 组件 | 删后可见？ | 理由 |
|---|---|---|---|
| 1 | speed-dial-dock.tsx | **不可见** | 已被 home-quick-dock.tsx 替代（:5 注释「合并 SpeedDialDock / 常用 / 最近访问」），删后无功能缺失 |
| 2 | quick-access-tray.tsx | **不可见** | 同上，home-quick-dock.tsx:211 `id="quick-access-tray"` 接管了 DOM id，删后无功能缺失 |
| 3 | home-frequent-visits.tsx | **不可见** | 同上，home-quick-dock.tsx 合并了常用站点功能，删后无功能缺失 |
| 4 | home-recent-visits.tsx | **不可见** | 同上，home-quick-dock.tsx 合并了最近访问功能，删后无功能缺失 |
| 5 | home-hero-deck.tsx | **可见（功能缺失）** | diy-presets.ts:867-870 `heroDeckWidgets` 动态加载，hybrid 模式下首页 hero deck 区将空白；删后 DIY hybrid 模式首页首屏组件区消失，**不可删** |
| 6 | home-micro-strip.tsx | **不可见** | 仅被注释引用（home-announcement.ts:7、growth/task-actions.ts:8），无实际 import，删后无功能缺失 |
| 7 | home-today-more.tsx | **不可见** | 无 import，仅自身定义，删后无功能缺失 |
| 8 | guangdong-zikao-signup-card.tsx | **不可见** | 无 import，删后无功能缺失 |
| 9 | guokao-checklist-return-card.tsx | **不可见** | 无 import，删后无功能缺失 |
| 10 | ui/search-input.tsx | **不可见** | 无 import，search-palette.tsx:1962 与 search-bar.tsx:292 用 `data-search-input` 属性而非组件引用，删后无功能缺失 |

### 结论
- **可删（4 个）**：speed-dial-dock、quick-access-tray、home-frequent-visits、home-recent-visits——已被 home-quick-dock.tsx 完全替代，删后用户不可见任何变化
- **不可删（1 个）**：home-hero-deck——DIY hybrid 模式动态加载，删后首页首屏组件区消失
- **可删（5 个）**：home-micro-strip、home-today-more、guangdong-zikao-signup-card、guokao-checklist-return-card、ui/search-input——零 import 零渲染，删后用户不可见任何变化

## 三、证据清单

- search-palette.tsx:3527（容器 gap-1）、:3530（相似站按钮 p-1.5 无 min-h-11）、:3548（收藏按钮 min-h-11 min-w-11 + focus-visible）、:3565（收藏按钮后无更多按钮）
- favorite-button.tsx:46（独立档 min-h-11 min-w-11 参照）
- home-quick-dock.tsx:5（合并注释）、:211（id="quick-access-tray" 接管）
- diy-presets.ts:867-870（heroDeckWidgets 动态加载 home-hero-deck）
- home-announcement.ts:7、growth/task-actions.ts:8（home-micro-strip 仅注释引用）
- favorite-contrast-2026-11-30.mjs（WCAG 计算 exit 0）
