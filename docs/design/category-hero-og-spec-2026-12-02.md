# 分类 hero + OG 视觉规范（/category/[slug] 落地页）

> 设计师交付 · 2026-12-02 · 规范冻结，前端按此实施
> 适用：`apps/web-overlay/src/app/category/[slug]/category-board.tsx` 顶部 hero 区 + OG 图体系

## 一、实态（开工前核清，12/12 可 grep 复验）

| 项 | 现状 | 证据 |
|---|---|---|
| OG 图 | **已存在** | category/[slug]/opengraph-image.tsx（1200×630 = OG_IMAGE_SIZE，ogShareCard 构图，metaLine 带真实收录数 `${data.count} curated sites in this category`） |
| OG token | **已存在** | og-text.ts:11 `OG_IMAGE_SIZE = { width: 1200, height: 630 }`、:12 `OG_IMAGE_CONTENT_TYPE = 'image/png'`、:48 `ogBestLabel` |
| OG meta | **已存在** | category/page.tsx:81-109（title/description/pageShareMetadata） |
| 真实收录数 | **已算好** | category-board.tsx:148-149 `totalInCategory`（descendantSiteCounts 聚合，与 OG 图同源） |
| hero 区 | **未做** | category-board.tsx 顶部 :294-423 是提示条+操作区，无「分类名+收录数+简介」hero 区 |

**结论：OG 体系已完备（1200×630 + ogShareCard + 真实收录数），缺的是页面顶部 hero 区。规范只新增 hero 区，OG 不重做。**

## 二、hero 区版式（新增）

### 位置
`category-board.tsx` 顶部（在 :294 提示条之前），全宽。

### 结构（三段式）

```
┌─────────────────────────────────────────────┐
│  [分类图标 48px]  分类名（text-2xl font-bold）  │ ← 左对齐
│                   分类简介（text-sm muted）    │
│                                              │
│  [收录 N 个站点] [M 个标签] [K 个子分类]        │ ← 统计行
└─────────────────────────────────────────────┘
```

### 尺寸与颜色（只引用站内既有 token，不新造色值）

| 元素 | 尺寸 | token | 证据 |
|---|---|---|---|
| hero 容器 | `rounded-2xl border border-border bg-card p-5 sm:p-6` | `--border` / `--card` | DESIGN-SYSTEM.md:38（border/card token） |
| 分类图标 | `h-12 w-12 rounded-xl bg-muted/40 border border-border/50` | `--muted` / `--border` | site-card.tsx:67（图标框同款） |
| 分类名 | `text-2xl font-bold text-foreground` | `--foreground` | DESIGN-SYSTEM.md:32 |
| 分类简介 | `mt-1 text-sm text-muted-foreground line-clamp-2` | `--muted-foreground` | DESIGN-SYSTEM.md:36 |
| 统计行 | `mt-3 flex flex-wrap gap-2 text-xs text-muted-foreground` | `--muted-foreground` | category-board.tsx:633（标签云同款口径） |
| 统计数字 | `font-mono font-semibold text-foreground` | `--foreground` | mono 数字白名单（DESIGN-SYSTEM.md §8.2） |
| 统计标签 | `text-muted-foreground` | `--muted-foreground` | 同上 |

### 数据源

- 分类名：`category.title`（category-board.tsx:294 已用）
- 分类简介：`category.description`（category-board.tsx:294 已用）
- 收录数：`totalInCategory`（category-board.tsx:148-149 已算好，descendantSiteCounts 聚合）
- 标签数：`topTags.length`（category-board.tsx:633 已算好）
- 子分类数：`inPageSubcategories.length`（category-board.tsx:201 已算好）

### 降级口径

- `totalInCategory` 为 null 时（中枢降级），统计行只显示「收录站点数暂不可用」不显示数字——不写 0（opengraph-image.tsx:44 注释同口径：「写成 0 会在分享卡上留下确定性的假信息」）
- `category.description` 为空时，简介行不渲染（不留空行）

## 三、OG 图规格（与全站 OG 体系一致，不新增）

| 项 | 规格 | 证据 |
|---|---|---|
| 尺寸 | 1200×630（OG_IMAGE_SIZE） | og-text.ts:11 |
| contentType | image/png（OG_IMAGE_CONTENT_TYPE） | og-text.ts:12 |
| 构图 | ogShareCard（brand + sectionLabel + kindPill + hero + metaLine + footnote + cta） | og-card.ts（全站统一构图） |
| hero 文本 | ogBestLabel([titleEn, asciiKey]) \|\| 'CATEGORY' | opengraph-image.tsx:54 |
| metaLine | `${data.count} curated sites in this category`（真实收录数，null 时降级文案） | opengraph-image.tsx:62-65 |
| alt | '山羊胡分类分享卡片' | opengraph-image.tsx:24 |

**OG 图不重做**——现有 opengraph-image.tsx 已满足 SEO 落地页规格（对照竞品 ai-bot.cn 分类页 SEO：数字+年份化标题+枚举 description，我们已有 title/description/OG 图+真实收录数）。hero 区是页面内视觉组织，OG 图是分享卡片，两者独立。

## 四、验收判据

```bash
# hero 区存在（源码守卫）
grep -c "分类名\|totalInCategory\|hero" category-board.tsx  # > 0
# OG 图不回归（现有守卫）
npx vitest run apps/web/test/seo-og-image.test.ts  # 若存在
# 浏览器实测
# /category/[slug] 顶部 hero 区：分类名 + 简介 + 统计行可见
# OG 图：1200×630，metaLine 带真实收录数
```

## 五、证据清单

- category/[slug]/opengraph-image.tsx:22-23（OG_IMAGE_SIZE/contentType）、:54-67（ogShareCard 构图 + 真实收录数）
- og-text.ts:11-12（OG_IMAGE_SIZE/OG_IMAGE_CONTENT_TYPE）、:48（ogBestLabel）
- category/page.tsx:81-109（title/description/OG meta）
- category-board.tsx:148-149（totalInCategory 聚合）、:294（category.description）、:633（topTags）、:201（inPageSubcategories）
- site-card.tsx:67（图标框 token 参照）
- DESIGN-SYSTEM.md:32/36/38（foreground/muted-foreground/border/card token）
