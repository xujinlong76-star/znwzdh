# lucide 兜底前端实施补丁方案（只读方案，不实施代码改动）

**工单：W1045（V1 裁定与 W978 规范落地前置）｜结论：PASS（方案与 diff 锚点齐备，待前端实施单执行）。**
worktree：`C:\Users\88\Desktop\web\wt-lucide-impl-plan-1225`，分支 `docs/dsh-lucide-impl-plan-1225`，基 `898b606c44315106f16eafa3007243bb60aba5d5`。本单只新增本方案 `.md`，未改任何组件/CSS/图标资源/测试/公共契约。

## 1. 依据与冻结口径

| 依据 | 路径:行号 | 口径 |
|---|---|---|
| 总管 V1 裁定 | `deliverables/chief/V1字母图标兜底口径裁定-1225.md:3,11`（13 行 / 2269 B / sha256 `62cf1f600d73f891ab2906b3d7ec2287281ec55a06d567f6d58515188b4b1c4f`） | 采纳 W778 §3 选项 B：卡片 `lucide:Globe`、详情大号 `lucide:Compass`、Hover `lucide:ExternalLink`；`site-favicon.tsx:1955-1975` 常驻字母徽标为 P1 缺陷，须另单替换；同步 `apps/web` 镜像与定向守卫，390/1280 截图由设计师/测试复核 |
| W978 视觉缺口 | `deliverables/design/详情子站图标说明视觉缺口-1225.md:42-57`（V1 行 :48-57） | 现存 Layer 1 彩色渐变首字徽标与 `design-rationale.md:35` 红线直接相反；按 `w-14→w-7` / `w-8→w-4` 缩放、`text-muted-foreground` 对 `bg-muted/60` 核 ≥3:1 图形对比度；加载中允许中性占位，不常驻字母 |
| 图标优先级与验收 | `deliverables/design/favicon替换优先级-1220.md:30-61` | F3/F6/F9 详情大号 `Compass`；F4/F5/F7 卡片 `Globe`；F8 Hover `ExternalLink`；线性风格 **1.5px 描边**，颜色 `text-muted-foreground`（`--color-muted-foreground` ≈5.4:1，≥3:1），**无 no-raw-palette 豁免**；D6 规格 `detail-favicon-fallback-a.png` 大号位显示 `Compass` |
| 红线与对比度 | `deliverables/design/favicon红线落地清单-1220.md:48-61` | 触发：无 favicon / 加载失败 / 为空；严禁单字符字母、首字母色块；小号图标 ≥4.5:1、大号 ≥3:1，禁裸色 |

## 2. 基线源码事实（实读）

- `apps/web-overlay/src/components/site-favicon.tsx`：2021 行 / 125071 B / sha256 `4055187d0100f715d98709bc7f7747c15f9d4c22137e52f663febddebfa0a9a6`。
  - `:1-23` 客户端指令、React import 与 `SiteFaviconProps`（含 `:18-22` `monogramSizeClassName`）。
  - `:145-158` `extractFaviconMonogram`、`:1935` `monogram`、`:1936` `gradient`、`:1937` `shouldRenderImg`。
  - `:1955-1975` **待移除的 Layer 1 常驻字母徽标**：注释 `:1956`、`:1965` 条件 `(!shouldRenderImg || !imgLoaded)`、`:1967-1971` `gradient.cssGradient` / `gradient.textColor` 内联样式、`:1973` `{monogram}` 渲染。
  - `:1976-2018` **Layer 2 真实图片，保持不动**：`handleImgRef`、`:1997-2000` `onError → markIconFailed`、`:2001-2016` `onLoad` 空/1px 判定、`logoTile` / `isCursorSite` / `isWideLogoSite`。
  - `:1959-1963` 根容器 `rounded-xs`、`title`、`aria-label` 保持不动。
- 关键调用点：`apps/web-overlay/src/components/site-detail-view.tsx:680-685` hero 大号盒（`w-16 h-16 ... p-2` + `<SiteFavicon ... eager />`，是站点详情页 `eager` 唯一调用点，映射 `Compass`）；首页/分类卡片调用点走默认 `Globe`。全仓库无外部调用者传 `monogramSizeClassName`。
- 存量守卫约束：`apps/web-overlay/test/site-favicon-gradient.test.ts`（91 行 / 4628 B / sha256 `11b8aac5b0db4101934ece36dab0d942c23d54132f07b2b655654722600a56c9`）在 `:4` 直接 import `extractFaviconMonogram` 与 `getDeterministicGradient`，`:81-86` 断言首字提取；**最小补丁只移除渲染层，保留上述纯函数导出**，避免连带改存量守卫。

## 3. 最小 unified diff 预览（逐行锚点）

仅涉及 1 个业务文件 `apps/web-overlay/src/components/site-favicon.tsx`；不触碰 Layer 2、不引入新依赖、不改 `globals.css`。

```diff
--- a/apps/web-overlay/src/components/site-favicon.tsx
+++ b/apps/web-overlay/src/components/site-favicon.tsx
@@ -1,6 +1,7 @@
 'use client'
 
 import React, { useCallback, useState } from 'react'
+import { Compass, ExternalLink, Globe } from 'lucide-react'
 import { cn } from '@/lib/utils'
 import { isAbsoluteHttpUrl, isAllowedHost, parseSiteUrl } from '@/lib/safe-url'
 
@@ -17,10 +18,6 @@ export interface SiteFaviconProps {
   eager?: boolean
-  /**
-   * 无图时首字母徽标的字号类（默认 text-xs=12px，配 24–28px 小盒）。
-   * 32px 行卡图标盒传 text-sm=14px（同行设计 P0-5），避免大盒小字。
-   */
-  monogramSizeClassName?: string
 }
@@ -1872,7 +1869,6 @@
  * @param eager 是否立即加载
- * @param monogramSizeClassName 字母占位字号类名
  * @returns 站点图标
  */
 export const SiteFavicon = React.memo(function SiteFavicon({
@@ -1882,8 +1878,7 @@
   useDefaultIcon = false,
   className = 'w-full h-full object-contain',
   eager = false,
-  monogramSizeClassName = 'text-xs',
 }: SiteFaviconProps) {
@@ -1932,10 +1927,8 @@
-  const monogram = extractFaviconMonogram(displayTitle, url)
-  const gradient = getDeterministicGradient(displayTitle || url || 'navhub')
   const shouldRenderImg = !useDefaultIcon && !imgError && Boolean(effectiveIcon) && !isKnownBadIcon(effectiveIcon)
@@ -1955,21 +1948,38 @@
-  // 2. 双层渲染架构 (Dual-Layer Architecture)：
-  // 底层（Layer 1）：确定性彩色首字母/汉字徽标，常驻存在，零延迟、零灰块
+  // 2. 双层渲染架构 (Dual-Layer Architecture)：
+  // 底层（Layer 1）：V1 选项 B lucide 线性兜底（卡片 Globe / 详情大号 Compass / Hover ExternalLink）
   // 顶层（Layer 2）：真实图片图标，未解码/加载前透明，成功加载后平滑淡入（透明矢量图不透底）
   return (
     <div
-      className={cn('relative w-full h-full flex items-center justify-center overflow-hidden rounded-xs select-none', className)}
       title={displayTitle}
       aria-label={displayTitle ? `${displayTitle} 图标` : '站点图标'}
     >
-      {/* 底层（Layer 1）：图片未加载完成或加载失败时立即呈现确定性彩色首字母徽标，杜绝空白占位；真实图标就绪后卸载以防透明图透底 */}
+      {/* 底层（Layer 1）：无图/加载中/失败时呈现 lucide 线性图标，不渲染字母或渐变色块 */}
       {(!shouldRenderImg || !imgLoaded) && (
-        <div
-          className={cn('absolute inset-0 flex items-center justify-center font-bold rounded-xs shadow-[inset_0_1px_1px_rgba(255,255,255,0.4),0_1px_2px_rgba(0,0,0,0.15)] ring-1 ring-white/20 dark:ring-white/10', monogramSizeClassName)}
-          style={{
-            background: gradient.cssGradient,
-            color: gradient.textColor,
-          }}
-        >
-          <span className="leading-none font-semibold tracking-wider drop-shadow-xs select-none">{monogram}</span>
-        </div>
+        <span
+          data-favicon-fallback="lucide"
+          data-favicon-fallback-icon={eager ? 'compass' : 'globe'}
+          aria-hidden="true"
+          className="group/site-icon absolute inset-0 flex items-center justify-center rounded-xs text-muted-foreground"
+        >
+          {eager ? (
+            <Compass className="h-[62.5%] w-[62.5%] transition-opacity duration-150" strokeWidth={1.5} />
+          ) : (
+            <>
+              <Globe className="absolute h-[62.5%] w-[62.5%] opacity-100 transition-opacity duration-150 group-hover/site-icon:opacity-0" strokeWidth={1.5} />
+              <ExternalLink
+                data-favicon-fallback-icon="external-link"
+                className="absolute h-[62.5%] w-[62.5%] opacity-0 transition-opacity duration-150 group-hover/site-icon:opacity-100"
+                strokeWidth={1.5}
+              />
+            </>
+          )}
+        </span>
       )}
       {/* 顶层（Layer 2）：真实站点图标，解码完成后平滑显现 */}
```

### 3.1 规格对齐要点

- **1.5px 描边**：三枚 lucide 图标均 `strokeWidth={1.5}`，对齐 `favicon替换优先级-1220.md:60`（现网已有多处 `strokeWidth={1.5}` 先例，如 `related-tags.tsx:34,46,58`、`site-detail-view.tsx:140`）。
- **语义 token、禁裸色**：兜底层仅 `text-muted-foreground`（`--color-muted-foreground`，对 `bg-muted/60` ≈5.4:1；大号 ≥3:1、小号 ≥4.5:1），移除 `gradient.cssGradient` / `gradient.textColor` 内联样式与 `ring-white/20` / `shadow-[inset_...]` 裸色阴影；`node scripts/check-no-raw-palette.mjs` 无需豁免。
- **W966 直角规则兼容**：根容器与兜底层均保留 `rounded-xs`，不新增圆角、不改 William 自设尺寸（40/46/64 盒尺寸不变）。
- **Hover ExternalLink**：用 Tailwind 命名组 `group/site-icon` + `group-hover/site-icon:opacity-0|100` 纯 CSS 切换，无 JS 事件、无键盘焦点副作用；`pointer-coarse` 设备可维持 `Globe`（如需则追加 `pointer-coarse:opacity-100` 到 Globe、`pointer-coarse:opacity-0` 到 ExternalLink）。
- **真实 favicon 优先**：`shouldRenderImg` 与 Layer 2 完全不动，仅当 `!shouldRenderImg || !imgLoaded` 时显示兜底，加载成功后卸载，杜绝透明图透底。
- **a11y**：兜底层 `aria-hidden="true"`，根容器 `title`、`aria-label` 原样保留，不影响 `apps/web-overlay/test/home-card-img-alt.test.ts` 与 `navigation-card-thumbnail.test.ts`。

## 4. 双镜像同步要求

1. 事实源只改 `apps/web-overlay/src/components/site-favicon.tsx`；新增守卫 `apps/web-overlay/test/site-favicon-no-letter-guard.test.ts`。
2. 跑 `node scripts/generate-web-mirror.mjs` 生成 `apps/web/src/components/site-favicon.tsx` 与 `apps/web/test/site-favicon-no-letter-guard.test.ts`，逐字节一致（`check-web-overlay.mjs` 9852 覆盖层一致）。
3. 守卫测试镜像须随同批 commit 并 `git add -f`（`.gitignore:49 apps/web/*` 忽略生成物），满足 `scripts/prepush-gates.mjs:530-558` 测试镜像配对门禁；参照已推单 W927/W950/W971/W992 的同批提交方式。

## 5. no-letter 守卫断言设计（语义结构，不钉字面量）

新增 `apps/web-overlay/test/site-favicon-no-letter-guard.test.ts`，通过 `overlayPath()` 双候选定位 overlay 文件（与 `mobile390-bento*-guard.test.ts` 同族），先断言锚点存在再切片：

1. **锚点**：`export const SiteFavicon = React.memo(function SiteFavicon(`、顶层 `return (` 与 `<img` 锚点；取 `return (` 到 `<img` 之间的 Layer 1 段（锚点缺失即 fail，防 `-1` 静默空串）。
2. **lucide 兜底在位**：Layer 1 段含 `<Compass`、`<Globe`、`<ExternalLink`，三处均 `strokeWidth={1.5}`，容器含 `text-muted-foreground` 与 `data-favicon-fallback="lucide"`；`eager ?` 分支决定详情大号 `Compass`。
3. **no-letter 硬断言**：Layer 1 段**不含** `extractFaviconMonogram(`、**不含** `gradient.cssGradient`、**不含** `{monogram}` 与 `font-bold` 徽标 div；纯函数导出 `extractFaviconMonogram` / `getDeterministicGradient` 仍允许在文件其他位置存在（兼容 `site-favicon-gradient.test.ts:4`）。
4. **真实图标与 a11y 不退化**：根容器 `title={` 与 `aria-label={` 在位；`<img` 段保留 `onError`、`onLoad`、`markIconFailed`。
5. **双镜像逐字节一致**：`apps/web-overlay/src/components/site-favicon.tsx` 与 `apps/web/src/components/site-favicon.tsx` Buffer 相等；守卫测试双镜像 sha256 相等。
6. **变异自检（临时副本，双向）**：恢复 Layer 1 字母徽标 → 断言 3 必须红；移除 `strokeWidth={1.5}` 或 `text-muted-foreground` → 断言 2 必须红；恢复正确写法 → 全绿。变异前/后/恢复后记 sha256，结束跑 `node scripts/check-web-overlay.mjs` exit 0。

## 6. 390 / 1280 验收命令与判据

```powershell
node scripts/generate-web-mirror.mjs
pnpm exec vitest run apps/web/test/site-favicon-no-letter-guard.test.ts apps/web/test/site-favicon-gradient.test.ts --reporter=default
node scripts/check-frontend-typecheck.mjs
node scripts/check-no-raw-palette.mjs
node scripts/check-web-overlay.mjs
git -c http.sslVersion=tlsv1.2 push -u github <实施分支>   # 正常钩子，禁 --no-verify
```

- **390px**：首页/分类/详情三页注入无 favicon 场景（`icon=null` 或 `/api/hub/assets/icon` 404），真 Chrome 390×844 断言：所有 Favicon 位 0 个单字符色块、0 个 `linear-gradient` 背景；兜底层 `stroke-width=1.5px`、`color` 对 `bg-muted/60` 小号 ≥4.5:1 / 详情大号 ≥3:1；`scrollWidth 380 < 390`；详情 hero 大号位显示 `Compass`（W695 D6 `detail-favicon-fallback-a.png`）。
- **1280px**：同场景 1280×800，`scrollWidth 1270 < 1280`；卡片 Hover 态 Favicon 位显示 `ExternalLink`；按 `favicon替换优先级-1220.md:49-61` 输出 1440×2400 截图（首页/分类/详情/Hover/兜底演示）交设计师与测试复核。
- **门禁**：定向 vitest 全绿（含存量 `site-favicon-gradient.test.ts` 91 行不退化）、前端 tsc 0 错、no-raw-palette 0 豁免、check-web-overlay 一致、正常 pre-push 全绿。

## 7. 回滚方案

- 实施单应把 `site-favicon.tsx` + 两份守卫测试作为**单一 commit**（或一组原子 commit）；异常时 `git revert <实施SHA>` 即可完整回退到 Layer 1 字母徽标，保留 Layer 2 与所有其他修复。
- 紧急止血只需恢复 `site-favicon.tsx:1955-1975` 的 Layer 1 JSX 与 `monogram`/`gradient` 两行常量，不触及 W966 `globals.css` 直角规则、W978 视觉清单与 W927/W950/W971/W992 的 390px 修复。
- 回滚后重跑 `node scripts/generate-web-mirror.mjs`、定向 vitest、`node scripts/check-frontend-typecheck.mjs`、`node scripts/check-web-overlay.mjs` 确认双镜像与门禁归位。

## 8. 边界声明

本单只读产方案，未修改 `site-favicon.tsx`、CSS、图标资源、测试或公共契约；未碰 W966/W978 已推分支；未合 main、未部署、未调用 compress/acp_status。后续实施须另起前端单并走正常钩子与设计师/测试视觉复核。

