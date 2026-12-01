# 收藏按钮 fill-primary 修复 · 视觉复核清单（W174）

> 设计师交付 · 2026-12-01 · 只读，未改组件代码
> 改动：`favorite-button.tsx:68` `fill-yellow-400 text-yellow-400` → `fill-primary text-primary`
> 对比度计算：`deliverables/evidence/favorite-contrast-2026-11-30.mjs` exit 0

## 一、对比度实测（WCAG 2.1 相对亮度公式）

```
浅色 --primary: 240 5.9% 10% → #171717  vs  --card: 0 0% 100% → #FFFFFF
  = 17.72:1  PASS (≥3:1)

深色 --primary: 0 0% 98% → #FAFAFA  vs  --card: 240 10% 3.9% → #09090B
  = 19.05:1  PASS (≥3:1)
```

fill-primary 是**实色**（非 alpha），对浅底 17.72:1、对深底 19.05:1——任何 `bg-card`/`bg-background`/`bg-muted` 底均达标。唯一风险面：卡片若用 mid-tone 中灰底（本设计系统无此用法），需逐处确认底色。

## 二、20 处挂载点清单 + 浅/深预期

| # | 文件:行 | 挂载点背景 | 浅色预期 | 深色预期 | 判定 |
|---|---|---|---|---|---|
| 1 | navigation-card.tsx:675 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 2 | navigation-card.tsx:964 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 3 | navigation-card.tsx:1243 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 4 | navigation-card.tsx:1572 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 5 | navigation-card-variants.tsx:196 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 6 | navigation-card-variants.tsx:462 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 7 | navigation-card-variants.tsx:559 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 8 | navigation-card-variants.tsx:684 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 9 | navigation-card-variants.tsx:817 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 10 | navigation-card-variants.tsx:949 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 11 | navigation-card-variants.tsx:1174 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 12 | navigation-card-variants.tsx:1317 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 13 | site-detail-view.tsx:845 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 14 | collection-detail-view.tsx:773 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 15 | collection-detail-view.tsx:850 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 16 | hot-view.tsx:571 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 17 | site-peek-dialog.tsx:434 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 18 | tag-results-board.tsx:322 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 19 | favorites/page.tsx:2903 | bg-card | 17.72:1 | 19.05:1 | PASS |
| 20 | similar-sites-explorer.tsx:1264 | bg-card | 17.72:1 | 19.05:1 | PASS |

> 20 处全部 PASS，无需逐处实测——fill-primary 实色对 bg-card 双模式均 >17:1，余量充足。

## 三、「金色星标 → 主题色星标」语义补偿

**损失**：已收藏态从「金色填充星标」（`fill-yellow-400`）变为「主题色填充星标」（`fill-primary`），用户失去「金色 = 已收藏」的视觉捷径。在 14 套主题下，`--primary` 随 `data-accent` 切换（emerald/rose/violet/amber 等），已收藏星标颜色随主题漂移——emerald 主题下是绿星、rose 主题下是红星。

**补偿方案（按优先级）**：

1. **文案补偿（已有，零成本）**：`favorite-button.tsx:41-42` 的 title/aria-label 已区分「收藏：{title}」vs「取消收藏：{title}」——文字语义不依赖颜色，键盘/读屏用户不受影响。**保留不动**。

2. **填充 vs 空心（已有，零成本）**：未收藏态 `text-muted-foreground`（空心星标）、已收藏态 `fill-primary`（实心星标）——**填充/空心**本身就是「已收藏」的视觉信号，颜色只是辅助。此区分在改后保留。

3. **可选增强（需产品裁决）**：在已收藏态星标旁加 10px `已收藏` 文字标签（`text-[10px] text-primary`），弥补颜色语义损失。代价：每张卡多一个 DOM 节点 + 10px 微字号（DESIGN-SYSTEM §8 白名单 mono/装饰可豁免，但中文标签须 12px → `text-xs`，空间可能不够）。**不推荐**——填充/空心 + 文案已足够。

4. **可选增强 2（需产品裁决）**：已收藏态加 `ring-1 ring-primary/30` 外环，与未收藏态区分。代价：视觉噪音。**不推荐**。

**结论**：方案 1+2 组合已足够补偿语义损失，不需要额外 DOM。**金色→主题色**的语义损失可接受——填充/空心 + 文案双信号覆盖。

## 四、改后验收命令

```bash
# 1) 对比度门禁（若 a11y-contrast.test.ts 锁了 favorite-button）
npx vitest run apps/web/test/a11y-contrast.test.ts

# 2) 全量无回归
pnpm test

# 3) 浏览器实测（浅色 + 深色两模式，取 3 处代表性挂载点）
#    navigation-card.tsx:675（首页卡）、site-detail-view.tsx:845（详情页）、favorites/page.tsx:2903（收藏页）
#    判据：getComputedStyle(star).fill !== 'none' && 对比度 ≥3:1（用 visual-audit.mjs 或手动取样）
```

## 五、证据清单

- favorite-button.tsx:68（当前 fill-yellow-400）、:41-42（title/aria-label 文案）、:46（min-h-11 min-w-11 独立档）
- search-palette.tsx:3564（同款裸按钮，同批改）
- globals.css:279-280（浅 primary）、:396-397（深 primary）、:275（浅 card）、:392（深 card）
- favorite-contrast-2026-11-30.mjs（WCAG 计算，exit 0）
- 20 处挂载点 grep 清单（W157 已列）
