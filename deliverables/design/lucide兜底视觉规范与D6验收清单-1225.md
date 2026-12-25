# lucide 兜底视觉规范与 W695 D6 图形对比度验收清单（W978 / 2026-12-25）

> 任务：按 `deliverables/chief/V1字母图标兜底口径裁定-1225.md`（用户红线：不用字母兜底，采纳 W778 §3 选项 B），产出卡片位 `lucide:Globe` / 详情大号位 `lucide:Compass` / Hover `lucide:ExternalLink` 的视觉规范与 W695 D6 ≥3:1 图形对比度验收清单。
> 边界：独立 worktree 分支 `docs/dsh-lucide-fallback-spec-1225`（基 `898b606c44315106f16eafa3007243bb60aba5d5`）；只新增本文件；禁改任何组件/CSS/图标资源，禁碰 W966 已推分支与生产。
> 证据来源：`deliverables/chief/V1字母图标兜底口径裁定-1225.md:3,11`、`deliverables/design/favicon替换优先级-1220.md:24-42,57-61`、`deliverables/design/验收截图规格清单-1220.md:43,52,109`、`deliverables/design/详情子站图标说明视觉缺口-1225.md:38-57`、`deliverables/design/字母图标兜底站视觉清单与卡片图标区直角小修-1225.md`（W966）、`apps/web-overlay/src/styles/globals.css`（本分支实读）、`apps/web-overlay/src/components/site-favicon.tsx:7-23,1955-1975`、`lucide-react@1.94.0` 类型与运行时默认值。

## 0. 结论：PASS（规范冻结，交前端另单落地）

- **裁定已冻结**：V1 不是「待拍板」——用户红线「真实 favicon 优先，无则 lucide 图标，不用字母/首字母色块兜底」（`docs/design/design-rationale.md:35`、MEMORY.md），总管已裁定采纳 W778 §3 选项 B（`V1字母图标兜底口径裁定-1225.md:3,11`）。
- **本单交付**：三图标映射与回退顺序、尺寸/描边/色彩 token 规格、浅/深双风格 WCAG 1.4.11 对比度实算（最低 **5.51:1**，全部 ≥3:1）、390/1280 + D6 原规格截图断言、可执行验收命令。**不改 `site-favicon.tsx`**（由前端另单实施）。
- **与 W966 协同**：W966 已在 `globals.css:1152-1161` 落地图标区直角规则（`.icon-wrap` / `SiteFavicon` 根 / 详情大号盒 / 导航图标盒 → `border-radius:0`，尺寸不变）；本规范沿用直角盒，不回退该规则。

## 1. 回退链与三图标映射（V1 选项 B）

### 1.1 回退顺序（取代现行 `site-favicon.tsx:1955-1975` 双层字母架构）

| 层 | 条件 | 视觉呈现 | 口径 |
|---|---|---|---|
| L1 真实 favicon | `resolveSiteIcon`（:1897）命中 `icon_key`/map/本地 `/brand-icons/` 且 `imgLoaded=true`（:1977-2017） | 真实 `<img>`，`object-contain`，`border-radius:0`（`globals.css:1148-1150`） | 优先，不变 |
| L2 加载中短暂中性占位 | `shouldRenderImg && !imgLoaded` | 中性 `lucide` 兜底图标（与最终失败态同形同色），或纯 `bg-muted/40` 空盒；**绝不渲染字母/首字/渐变徽标** | 短暂，无 CLS（固定盒尺寸） |
| L3 最终失败/无图标/通用黑猫 | `!shouldRenderImg \|\| imgError`（:1937、:1997-2016）或 `isGenericGitHubFavicon` 置空（:1930/:1932-1934） | **常驻 lucide 兜底**：卡片位 `Globe` / 详情大号位 `Compass` / Hover `ExternalLink` | 用户红线落地 |
| 禁止 | 任何情况 | `extractFaviconMonogram`（:145-158）+ `getDeterministicGradient`（:1936）+ 彩色首字徽标（:1965-1975）须整体移除 | `no-letter` 守卫 |

**触发集**（只读引用 W888/W890，不重复统计）：211 并集 = `icon_key` NULL 1 + 双树缺本地文件 3 + `http(s)` 外链 45 + 通用 GitHub 黑猫 162；107 作废、153 种子侧不重叠、6 个 GitHub 系共用品牌标不重复计入（W888 `详情子站图标说明缺口-1225.md:24,30-38`；W890 `详情子站图标说明数据缺口-1225.md:60-71`）。本规范服务这 211 条的运行时呈现，不统计新增缺口。

### 1.2 三图标映射（W778 §2 :26-42）

| 槽位 | lucide 图标 | 语义 | 代码锚点（现行尺寸/底色，本单只读） | 尺寸类（不改 William 自设尺寸） |
|---|---|---|---|---|
| 卡片位（首页/分类/搜索/相关卡/收藏等） | `Globe` | 通用「网站/全球」，线性克制 | `site-card.tsx:62-70` `ICON_WRAP.grid` 40px（接 `--density-icon-size` 默认 40 / dense 34 / spacious 46）、`row`/`compact` 24px；`navigation-card.tsx:656-669` 40px（大卡 52px）；`site-detail-view.tsx:1555-1560`/`:1658-1663` 36px（`w-9 h-9`） | 图标 `size` = 盒内可用宽（`40-2*6=28` / `34-12=22` / `46-12=34` / `24-0=24` / `36-2*4=28`）；**盒尺寸/padding 一律不动** |
| 详情大号位（hero / 详情侧栏大号） | `Compass` | 「探索/方向」，大号更有视觉张力 | `site-detail-view.tsx:680-686` `w-16 h-16`（sm 64×64，p-2 → 内容 48×48）；W778 F9 详情侧栏大号位同 | `size={48}`（sm）/`size={40}`（移动端 56−16=40） |
| Hover 态（卡片 hover / 外链操作提示） | `ExternalLink` | 「即将打开外部链接」，带箭头 | W778 F8（`favicon替换优先级-1220.md:35`）；卡片菜单验收清单 §1.2 | 与所在卡片位同尺寸（24 / 28 / 40 依槽位），仅 hover/focus-visible 切换图标 |

**选择器与图标导出实测**：`lucide-react@1.94.0` `dist/lucide-react.d.ts:7868 declare const Compass: LucideIcon`、`:9701 declare const ExternalLink: LucideIcon`、`:12223 declare const Globe: LucideIcon`；`dist/cjs/lucide-react.js:225-234` `defaultAttributes` = `{ width:24, height:24, viewBox:"0 0 24 24", fill:"none", stroke:"currentColor", "stroke-width":2, "stroke-linecap":"round", "stroke-linejoin":"round" }`。

## 2. 尺寸 / 描边 / 色彩 token 规格（前端可一行行落地）

### 2.1 图标 SVG 属性（三图标统一）

| 属性 | 规范值 | 理由 / 证据 |
|---|---|---|
| `stroke` | `"currentColor"`（lucide 默认，不覆写） | 继承 CSS `color`，深浅双主题自动切换；`lucide-react.js:229` |
| `fill` | `"none"`（lucide 默认） | 线性图标不实心，避免深色下糊成块 |
| `strokeWidth` | **`1.5`**（显式传 `strokeWidth={1.5}`，覆盖默认 2） | W778 §3.2 `favicon替换优先级-1220.md:60`「线性风格，1.5px 描边」 |
| `absoluteStrokeWidth` | `false`（默认） | 随 `size` 等比缩放；24px 位实际描边 1.5px、48px 位 3px 视觉笔重平衡；如需恒定 1.5px 用 `absoluteStrokeWidth` 但须复测细线清晰度 |
| `width` / `height` | 按 §1.2 槽位内容尺寸（不写死全站统一值） | 保持既有盒尺寸与 padding，William 自设尺寸不动 |
| `aria-hidden` | `"true"`（装饰性图标） | 根容器 `site-favicon.tsx:1962` 已保留 `aria-label={displayTitle ? "${displayTitle} 图标" : "站点图标"}`，避免屏幕阅读器重复播报 |
| `borderRadius` | `0`（盒与 SVG 均直角） | W966 `globals.css:1152-1161` 直角规则 + `:1148-1150` `img` 直角 |

### 2.2 色彩 token（只用既有 token，不新造色值、不新增裸色豁免）

| 状态 | color class | 对应 CSS 变量 | 浅色值 | 深色值 | 底色面 |
|---|---|---|---|---|---|
| Default / L2 / L3 兜底 | `text-muted-foreground` | `--muted-foreground` | `240 4% 40%` = `#62626A`（`globals.css:322`） | `240 5% 64.9%` = `#A1A1AA`（`:457`） | `bg-muted/40`（`site-card.tsx:67`）、`bg-muted/60`（`site-detail-view.tsx:680`、`:1555`/`:1658`）、`bg-muted/80`（`navigation-card.tsx:818` 同族）；14 套 `data-accent` 皮肤只改 `--primary/--ring/--link`（`:889-979`），`--muted-foreground`/`--muted` 不变 |
| Hover / Focus-visible | `text-foreground` 或 `text-info-foreground` | `--foreground` / `--info-foreground` | `240 10% 3.9%` / `224 76% 48%`（`:306`/`:353`） | `0 0% 98%` / `213 94% 68%`（`:446`/`:470`） | 同上；-hover 由卡片壳触发，图标跟随 `group-hover:text-foreground` |
| 禁用 | 不新造 disabled 色 | — | — | — | 兜底图标不出现 disabled 态（站点总是可访问） |

**禁止项**：不使用 `getDeterministicGradient` 渐变底、不写 `text-white`/`text-amber-500`/`text-emerald-500` 等裸色（门禁 `scripts/check-no-raw-palette.mjs` 会拦；W778 §3.2 :61 明确「无 no-raw-palette 豁免」）。

## 3. 深浅双风格图形对比度实算（WCAG 2.1 §1.4.11 ≥3:1）

**算法与命令**：HSL→sRGB→alpha 合成到 `bg-card`（浅 `#FFFFFF` / 深 `#09090B`）→相对亮度 `0.2126R+0.7152G+0.0722B`（sRGB 线性化）→ `(L1+0.05)/(L2+0.05)`。
命令原文：`node %TEMP%\w978-contrast.mjs` → `EXIT=0`，原始输出：

```text
=== light ===
mutedFg=#62626A muted=#F4F4F5 bg=#FFFFFF foreground=#09090B
bg-muted/40 => surface #FBFBFB | text-muted-foreground 5.83:1 | text-foreground 19.17:1 | text-info-foreground 6.41:1
bg-muted/60 => surface #F8F8F9 | text-muted-foreground 5.72:1 | text-foreground 18.82:1 | text-info-foreground 6.29:1
bg-muted/80 => surface #F6F6F7 | text-muted-foreground 5.61:1 | text-foreground 18.46:1 | text-info-foreground 6.17:1
bg-muted/100 => surface #F4F4F5 | text-muted-foreground 5.51:1 | text-foreground 18.11:1 | text-info-foreground 6.05:1
border vs card 1.27:1
=== dark ===
mutedFg=#A1A1AA muted=#27272A bg=#09090B foreground=#FAFAFA
bg-muted/40 => surface #151517 | text-muted-foreground 7.12:1 | text-foreground 17.45:1 | text-info-foreground 7.23:1
bg-muted/60 => surface #1B1B1E | text-muted-foreground 6.71:1 | text-foreground 16.45:1 | text-info-foreground 6.81:1
bg-muted/80 => surface #212124 | text-muted-foreground 6.27:1 | text-foreground 15.37:1 | text-info-foreground 6.36:1
bg-muted/100 => surface #27272A | text-muted-foreground 5.81:1 | text-foreground 14.25:1 | text-info-foreground 5.90:1
border vs card 1.34:1
EXIT=0
```

| 判定项 | 阈值 | 浅色最差 | 深色最差 | 结论 |
|---|---|---|---|---|
| `text-muted-foreground` 图形对象（1.4.11） | ≥3:1 | **5.51:1**（`bg-muted/100`） | **5.81:1**（`bg-muted/100`） | ✅ PASS（富余 ≥2.5:1） |
| `text-foreground` / `text-info-foreground` Hover | ≥3:1 | 18.11 / 6.05 | 14.25 / 5.90 | ✅ PASS |
| 与 D6 原规格 `detail-favicon-fallback-a.png` | ≥3:1 对背景 | 5.72:1（hero `bg-muted/60`） | 6.71:1（hero `bg-muted/60`） | ✅ PASS |
| 14 套 `data-accent` 皮肤一致性 | 全皮肤 ≥3:1 | `--muted-foreground`/`--muted` 皮肤不变（`:889-979`） | 同左 | ✅ PASS |

**浏览器实测口径**（落地后必做，防 CSS 层叠/透明度偏差）：
```js
const fg = getComputedStyle(svg).color          // rgb(98,98,106) 浅 / rgb(161,161,170) 深
const bg = getComputedStyle(iconBox).backgroundColor // 已合成色，如 rgba(244,244,245,0.6) 需与 card 底色合成
// 用上述公式算 contrast(fg, composite(bg, card))，断言 >= 3.0
```
不拿 `--border` 当图形色：`border vs card` 仅 1.27:1（浅）/1.34:1（深），不符合 1.4.11。

## 4. 390 / 1280 验收截图规格（与 W695 D6 编号衔接）

### 4.1 编号与命名（沿用 W695 `验收截图规格清单-1220.md:43,52,109`，零冲突）

| 编号 | 视口 | 页面/场景 | 文件路径（建议） | 必含断言 |
|---|---|---|---|---|
| **D6**（原规格） | 1440×2400 | 方案 A 详情页无 favicon，`Compass` 兜底 | `deliverables/design/screenshots/detail-favicon-fallback-a.png` | 大号位 `Compass`、图形对比度 ≥3:1、无单字符色块（W695 :43） |
| **L-D6-390** | 390×844 | 详情页 hero 大号 `Compass`（无 favicon/失败/黑猫 3 态各一屏） | `deliverables/design/screenshots/lucide-d6-390.png` | `Compass` `size=40`、`strokeWidth=1.5`、`text-muted-foreground`、`border-radius=0`、无字母/渐变、无横向溢出 |
| **L-D6-1280** | 1280×900 | 详情页 hero 大号 `Compass` + 同类/相关卡 `Globe` | `deliverables/design/screenshots/lucide-d6-1280.png` | hero `Compass size=48`；相关卡 `Globe size=28`；`border-radius=0` |
| **L-FALLBACK-390** | 390×844 | 首页/分类/搜索卡片兜底（211 并集样例：NULL 1、缺文件 3、外链 45、黑猫 162） | `deliverables/design/screenshots/lucide-fallback-390.png` | 全卡图标位 `Globe`，无字母、无渐变、盒尺寸 40/34/46/24 不变 |
| **L-FALLBACK-1280** | 1280×900 | 首页/分类卡片兜底 + Hover 态 `ExternalLink` | `deliverables/design/screenshots/lucide-fallback-1280.png` | Default `Globe` → Hover `ExternalLink`；焦点可见同 Hover；`strokeWidth=1.5` |
| **L-DARK-390 / L-DARK-1280** | 390×844 / 1280×900 | 深色模式（`html.dark`）兜底双视口 | `deliverables/design/screenshots/lucide-dark-390.png` / `lucide-dark-1280.png` | `text-muted-foreground` 实测 ≥5.81:1；无黑块糊边 |

### 4.2 通用验收断言（每屏必过，设计师一票否决）

1. **零字母**：图标盒内 `svg.lucide` 存在且 `textContent.trim() === ''`；无彩色渐变背景（`backgroundImage === 'none'`）；无 `extractFaviconMonogram`  DOM 节点。
2. **三图标准确**：详情大号位仅 `Compass`；卡片 Default/L2/L3 仅 `Globe`；卡片 Hover/Focus-visible 切 `ExternalLink`（以 `data-lucide="compass|globe|external-link"` 或 `<svg>` 子节点特征核验）。
3. **描边与色彩**：`stroke-width === "1.5"`、`stroke === "currentColor"`、`fill === "none"`、`color === rgb(98,98,106)`（浅）/ `rgb(161,161,170)`（深）；实测对比度 ≥3:1。
4. **直角与尺寸**：图标盒与 `SiteFavicon` 根 `borderRadius === "0px"`；盒 `width/height` 与 W966 基线一致（40/34/46/24/36/64px 依槽位）。
5. **无溢出与触控**：`scrollWidth <= clientWidth`；卡片主 CTA ≥44px（D5/D6 口径不回退），兜底图标为装饰不单独计触控。
6. **无障碍**：根 `aria-label` 保留、SVG `aria-hidden="true"`；Hover 态键盘 focus-visible 可达。

## 5. 可执行验收命令（落地后 owner＝前端实施 / 设计师+测试验收）

| # | 命令 | 期望 | owner |
|---|---|---|---|
| 1 | `node scripts/generate-web-mirror.mjs` | EXIT=0；`apps/web-overlay` → `apps/web` 逐字节一致 | 前端 |
| 2 | `node node_modules/vitest/vitest.mjs run apps/web/test/design-system.test.ts apps/web/test/visual-image-radius-1216.test.ts apps/web/test/site-card.test.ts apps/web/test/layout-1218.test.ts` | EXIT=0；4 文件 55/55（叠加上线后新增 `no-letter` 守卫） | 前端 |
| 3 | `node scripts/check-no-raw-palette.mjs` | 兜底图标无新增裸色、无新增基线豁免（注意 main 基线既有 `search-palette-presentation.tsx 138→111` 收紧漂移，属既有债） | 前端 |
| 4 | `node node_modules/.pnpm/typescript@6.0.3/node_modules/typescript/bin/tsc --noEmit -p apps/web/tsconfig.json` | EXIT=0 | 前端 |
| 5 | Playwright 真实浏览器脚本（390/1280 + 1440×2400，浅/深双风格）：按 §4.2 六组断言 + §3 浏览器对比度公式输出 JSON | 6 屏全绿、对比度 ≥3:1、零字母、零渐变 | 测试 + 设计师 |
| 6 | `node <对比度实算脚本>`（复算 §3 数值） | 浅 ≥5.51:1、深 ≥5.81:1 | 设计师 |
| 7 | D6 视觉签收 `deliverables/design/screenshots/detail-favicon-fallback-a.png` + L-D6-390/1280 | 设计师一票否决权；PASS 方可解阻断 | 设计师 |

## 6. 与既有交付物衔接与未完事项

- **W966**（`fix/dsh-icon-visual-1225 @ f55f4933`，PR #1618）：已落卡片图标区直角 CSS + 211 并集视觉清单；本规范不重复改 CSS，不撞已推分支。
- **W889**（`详情子站图标说明视觉缺口-1225.md:48-57`）：V1 ISSUES（P1，阻断 D6）由本规范给出落地口径，待前端另单替换 `site-favicon.tsx:1955-1975` 后复验 D6。
- **W778 批次 A/C/D/B2**（内容/数据线）：211 并集真实图标补齐独立推进；本规范只管运行时兜底视觉，不重复统计。
- **未完事项**：前端另单落地 `site-favicon.tsx`（移除字母徽标层、接入三图标、同步 `apps/web` 镜像与定向守卫测试）；390/1280/1440×2400 截图由测试/设计师在落地后实测签收；本单不替前端改代码、不部署、不合并。
