# 收藏星标对比度测试准备（W159）

## 0. 现场（只读实测 2026-11-30）

- `apps/web-overlay/src/components/favorite-button.tsx:68`：
  `<Star className={... (faved ? 'fill-yellow-400 text-yellow-400' : 'text-muted-foreground')} />`
  当前已收藏态用 Tailwind 的 `yellow-400`（#facc15，S≈0.898 L≈0.51）。
- 星标落在卡片/按钮底上（按钮底 `hover:bg-muted` / `hover:bg-accent`，常态为卡片 `bg-card`；
  见 :43-48）。修复方向「fill-yellow-400 → 待定」的任务是找一个在浅/深两套底上都达标的前景色。
- 同款写法还在 `apps/web-overlay/src/components/search-palette.tsx:3564`，修源码时须一并考虑（本单只准备测试）。

## 1. 对比度断言怎么写（两种口径，推荐 A）

### A. WCAG 比值实算（推荐，Token 改了自动重算，改坏即红）
沿用 `apps/web/test/p2-19-small-text-contrast.test.ts` 已验证的 HSL→RGB→相对亮度→对比度链路：
1. 从 `globals.css` 的 `:root` / `.dark` 读前景 token（修复后的 star 色应落成自定义属性，如 `--star-favorite`，而不是裸 Tailwind 黄）。
2. 从同一块读背景 token（`card`；hover 态若有 `muted`/`accent` 则按 alpha 混合，`over(fg,bg,alpha)`）。
3. 算 `contrast(fg, bg) = (max(L1,L2)+0.05)/(min(L1,L2)+0.05)`。
4. 对浅/深两套 × 常态/hover 两套底各断言 `>= 4.5`（普通 UI 图形/文字 4.5:1；若判定为「大图标/非文字图形」可放宽到 3:1，但必须把判据写进注释并由设计确认口径，不许默认放宽）。

测试文件落点：`apps/web/test/favorite-star-contrast.test.ts`（新增，overlay/test 不在 include，只写镜像侧或同步镜像）。

伪代码骨架：
```
const CSS = readFileSync(join(__dirname, '../src/styles/globals.css'), 'utf8')
function token(name, dark) { /* 同 p2-19：.dark 优先，继承 :root */ }
function hslToRgb/luminance/contrast/over { /* 同 p2-19 */ }
for (const dark of [false, true]) {
  for (const bgName of ['card', 'muted', 'accent']) {
    const ratio = contrast(hslToRgb(token('star-favorite', dark)), hslToRgb(token(bgName, dark)))
    expect(ratio, `${dark?'深':'浅'} star on ${bgName}`).toBeGreaterThanOrEqual(4.5)
  }
}
```

### B. CSS 类/色值直读（辅助，不作唯一守卫）
读 `favorite-button.tsx` 的文本，断言 faved 分支不再含 `fill-yellow-400`，而是引用 A 里的 token 类。
**仅作「修复已落地」的登记**，不能当对比度守卫——文本改对了不代表颜色真的达标。A 才是守卫。

## 2. 变异自检（证明断言真能拦回归）
1. 把 `--star-favorite` token 在 `.dark` 改成一个与卡底近似的低对比色 → 深色用例必须红。
2. 把浅色 token 改回 `yellow-400` 的 HSL 值且该值在卡底上 <4.5 → 浅色用例红（若 yellow-400 实测已达标，则改成一个明确更低的值，如 L 接近卡底）。
3. 删掉 `.dark` 的 token 定义（验证继承回退口径）→ 测试要么仍绿且比值达标（继承正确），要么红（回退错），两种都要贴实测比值说明。
4. 把 hover 底色 token 改到与前景过近 → hover 用例红。
每次改坏→跑红→逐字节还原→跑绿，贴 sha256 三方对拍。**本阶段不改源码，变异只在 %TEMP% 副本/快照上做。**

## 3. 口径确认项（需设计/架构裁定，不自行放宽）
- 星标是「非文字图形」还是当文字处理器？阈值 3:1 还是 4.5:1——写进测试注释，不许为绿临时改阈值。
- 修复色是落 CSS 自定义属性还是直接换 Tailwind 类；若继续用裸 Tailwind 类，A 方案改为解析 Tailwind 色阶表而非 globals.css，并同步说明。

## 4. 证据要求
- 断言代码落点 + 实跑 `npx vitest run apps/web/test/favorite-star-contrast.test.ts` 的 Test Files / Tests / EXIT 原文。
- 变异红/绿两次输出 + 还原 sha256。
- 若源码修复尚未到位（当前仍是 fill-yellow-400），本阶段只交测试与计划，不声称对比度已达标。
