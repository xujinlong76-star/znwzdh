# V1 lucide 签收 G0–G7 自动化验收脚本设计（W1055 · 2026-12-25）

> **只读方案设计，不实施脚本、不执行前端代码、不截图造图**。
> 工作树：`C:\Users\88\Desktop\web\wt-dsh-lucide-signoff-automation-1225`，分支 `docs/dsh-lucide-signoff-automation-1225`，基 `github/main 898b606c44315106f16eafa3007243bb60aba5d5`；只新增本文件；未改任何组件/CSS/测试/W1021 已推分支、未改 CI 门禁、未调 compress/acp_status。
> 事实源：W1021 `79a1c903fbfe1ba599168c568f4ee30fe9612dec`（`deliverables/design/lucide兜底落地视觉签收清单-1225.md`，86 行，PR #1628 邻单）与 W978 `834cf76645eca38d417abb5057ed5dfb7642b531`（`deliverables/design/lucide兜底视觉规范与D6验收清单-1225.md`，137 行，PR #1628 draft）；W695 `deliverables/design/验收截图规格清单-1220.md:43,52,109`；W966 `fix/dsh-icon-visual-1225 @ f55f4933`（PR #1618）；W695 D6 口径 `deliverables/design/favicon替换优先级-1220.md:57-61`；W891 K3；总管裁定 `deliverables/chief/V1字母图标兜底口径裁定-1225.md:3,11`。

## 0. 结论与自动化边界

- 本设计把 W1021 人工签收表 G0–G7 映射为**可执行 Playwright 采集 + 断言规格**：七屏截图、`signoff-lucide-probe.json`、V0 自动化断言、深浅对比度实算、命令与失败升级路径。
- **签收结论三选一**（W1021 §0）：`PASS`（G1–G7 全 PASS 且零一票否决）/ `FAIL`（任一必过项 FAIL 或命任一 V0–V5）/ `INCONCLUSIVE`（证据缺失或 dev/CI 未跑通，**禁写通过**）。设计师持一票否决权。
- **前置条件**：前端另单落地 `site-favicon.tsx:1955-1975` 替换前，本脚本只作验收规格，不判落地结果；落地后在前端分支运行 §5 命令产物才算实测证据。
- **不实施**：本文件只给规格与模板（伪代码/TypeScript 断言模板），不新增 `.spec.ts`、不改 `playwright.config.ts`、不碰 CI。

## 1. 七屏视口与截图路径规格（与 W1021 §1、W978 §4.1 零冲突）

**根目录**：`C:\Users\88\Desktop\web\源码镜像\deliverables\design\screenshots\`（前端落地分支实际工作树根对应替换；必须由真实浏览器 Playwright/Edge 在落地分支产出，不接受设计稿或合成图）。

| 编号 | W978 对应编号 | 视口 | 场景 / 触发态 | 绝对路径（W1021 §1 权威） | 必过判据（G0–G7 映射） |
|---|---|---|---|---|---|
| **D6** | D6（原规格） | **1440×2400** | 方案 A 详情页无 favicon，`Compass` 兜底 | `...\screenshots\detail-favicon-fallback-a.png` | 大号位 `Compass`、`strokeWidth=1.5`、≥3:1 对背景、无单字符色块 |
| **SGN-390-HERO** | L-D6-390 | **390×844** | 详情页 hero 大号 `Compass`（NULL 1、外链失败 45、通用黑猫 162 三态各一屏） | `...\screenshots\signoff-lucide-390-hero.png` | `Compass size=40`、`strokeWidth=1.5`、`text-muted-foreground`、`borderRadius=0`、`scrollWidth<=clientWidth` |
| **SGN-1280-HERO** | L-D6-1280 | **1280×900** | 详情页 hero 大号 `Compass` + 同类/相关卡 `Globe` | `...\screenshots\signoff-lucide-1280-hero.png` | hero `Compass size=48`；相关卡 `Globe size=28`；直角与对比度 |
| **SGN-390-CARDS** | L-FALLBACK-390 | **390×844** | 首页/分类/搜索卡片兜底（211 并集样例） | `...\screenshots\signoff-lucide-390-cards.png` | 全卡图标位 `Globe`，盒尺寸 40/34/46/24px 不变，零字母/零渐变 |
| **SGN-1280-HOVER** | L-FALLBACK-1280 | **1280×900** | 首页/分类卡片 Default `Globe` → Hover / Focus-visible `ExternalLink` | `...\screenshots\signoff-lucide-1280-hover.png` | Hover 与键盘焦点均切 `ExternalLink`，`strokeWidth=1.5` |
| **SGN-390-DARK** | L-DARK-390 | **390×844** | 深色模式（`html.dark`）卡片 + hero 兜底 | `...\screenshots\signoff-lucide-390-dark.png` | `text-muted-foreground` 实测 ≥5.81:1，无黑块糊边 |
| **SGN-1280-DARK** | L-DARK-1280 | **1280×900** | 深色模式卡片 + Hover + hero 兜底 | `...\screenshots\signoff-lucide-1280-dark.png` | 同上；14 套 `data-accent` 抽检 ≥3:1 |

**211 并集触发态注入**（W978 §4.1、W966 视觉清单）：NULL 1、缺文件 3、外链失败 45、通用黑猫 162；通过路由/数据夹具或 `page.route` 拦截图标请求返回 404/空 SVG，只对测试实例生效，不改生产数据。

## 2. `signoff-lucide-probe.json` 字段规格

每屏一个 `screenshots` 条目 + 全局 `summary`，**无探针 JSON 对应截图视为 INCONCLUSIVE**（W1021 §1）：

```json
{
  "schema": "w1055-lucide-signoff-v1",
  "head": "<落地分支 git rev-parse HEAD>",
  "at": "2026-12-25T...+08:00",
  "screenshots": [{
    "id": "SGN-390-HERO", "w978Id": "L-D6-390",
    "viewport": { "width": 390, "height": 844 }, "theme": "light",
    "url": "/site/<sample>", "trigger": "null-favicon|broken-link|generic-cat|hover|focus-visible|dark",
    "path": "C:\\...\\screenshots\\signoff-lucide-390-hero.png",
    "bytes": 0, "sha256": "<截图字节 sha256>",
    "iconCount": 0,
    "icons": [{
      "slot": "detail-hero|card-default|card-hover|related-card",
      "dataLucide": "compass|globe|external-link",
      "svgTextContent": "", "backgroundImage": "none",
      "strokeWidth": "1.5", "stroke": "currentColor", "fill": "none",
      "color": "rgb(98, 98, 106)", "borderRadius": "0px",
      "box": { "width": 40, "height": 40 }, "ariaHidden": "true",
      "rootAriaLabel": "<站点名> 图标",
      "contrast": { "fg": "#62626A", "surface": "#F8F8F9", "ratio": 5.72, "method": "wcag-2.1-1.4.11" }
    }],
    "docOverflow": { "scrollWidth": 390, "clientWidth": 390, "ok": true },
    "ctaTouchMinHeight": 44,
    "assertions": { "G0": "PASS", "G1": "PASS", "G2": "PASS", "G3": "PASS", "G4": "PASS", "G5": "PASS", "G6": "PASS" }
  }],
  "summary": { "screenshots": 7, "pass": 7, "fail": 0, "inconclusive": 0, "v0MonogramFound": false, "verdict": "PASS|FAIL|INCONCLUSIVE" }
}
```

## 3. V0「字母徽标不得常驻」自动化断言（一票否决）

W1021 §0/§3 V0 最高红线：用户原话「真实 favicon 优先，无 favicon 或为空/null 时换真图标（lucide），绝不留字母或首字母色块兜底」。自动化须**三层同时断言**：

1. **DOM 层（每屏每图标盒）**：
   ```typescript
   const probe = await page.evaluate(() => {
     const boxes = Array.from(document.querySelectorAll<HTMLElement>('[data-icon-slot], [aria-label$="图标"]'));
     return boxes.map(box => {
       const svg = box.querySelector('svg.lucide');
       const cs = getComputedStyle(box);
       return {
         hasLucide: Boolean(svg),
         svgText: (svg?.textContent ?? '').trim(),          // 必须 === ''
         backgroundImage: cs.backgroundImage,              // 必须 === 'none'
         dataLucide: svg?.getAttribute('data-lucide') ?? null,
         gradientLike: /gradient/i.test(cs.backgroundImage), // 必须 false
       };
     });
   });
   expect(probe.length, 'V0 图标盒缺失').toBeGreaterThan(0);
   for (const p of probe) {
     expect(p.hasLucide, `V0 缺 svg.lucide: ${JSON.stringify(p)}`).toBe(true);
     expect(p.svgText, 'V0 出现首字/字母徽标').toBe('');
     expect(p.backgroundImage, 'V0 出现彩色渐变底').toBe('none');
     expect(p.gradientLike).toBe(false);
   }
   ```
2. **源码层（防常驻调用回潮）**：只读扫描 `apps/web-overlay/src/components/site-favicon.tsx` 与 `apps/web-overlay/src/lib/**`，从 `extractFaviconMonogram(` 与 `getDeterministicGradient(` 的定义段之后按调用点匹配；**零常驻调用**才算 PASS（`backgroundImage` 仍可能被业务非图标区使用，故只约束图标盒 DOM 与函数常驻调用，不误杀全站渐变背景）。
3. **七态 + 211 并集**：Default / Hover / Active / Focus / **Loading** / Disabled / Empty 中 Loading 短暂中性占位不得闪字母；每屏至少覆盖 1 个 NULL/外链失败/黑猫触发态。

命中任一 → `V0 = FAIL`，`summary.verdict = 'FAIL'`（一票否决，不接受「仅个别站点」「加载中暂留」辩解）。

## 4. 深浅对比度计算口径（W695 D6 / W978 §3）

**算法（WCAG 2.1 §1.4.11 图形对象 ≥3:1）**：`getComputedStyle(svg).color` 取前景；`getComputedStyle(iconBox).backgroundColor` 为带 alpha 合成色（如 `rgba(244,244,245,0.6)`），与卡片底色 `bg-card`（浅 `#FFFFFF` / 深 `#09090B`）做 alpha 合成 → HSL→sRGB→线性化 → `L = 0.2126R + 0.7152G + 0.0722B` → `contrast = (L1+0.05)/(L2+0.05)`。

| 主题 | `--muted-foreground` | `--muted` | `bg-card` | 最差基准（`bg-muted/100`） | Hero `bg-muted/60` | PASS 阈值 |
|---|---|---|---|---|---:|---:|
| 浅 | `#62626A` | `#F4F4F5` | `#FFFFFF` | **5.51:1** | 5.72:1 | ≥3.0（且复算 ≥5.51 校核口径） |
| 深 | `#A1A1AA` | `#27272A` | `#09090B` | **5.81:1** | 6.71:1 | ≥3.0（且复算 ≥5.81 校核口径） |

- Hover `text-foreground` / `text-info-foreground`：浅最差 18.11 / 6.05，深最差 14.25 / 5.90（W978 §3 实算）。
- **禁止拿 `--border` 当图形色**：仅 1.27:1（浅）/ 1.34:1（深），不符合 1.4.11。
- 14 套 `data-accent` 皮肤仅改 `--primary/--ring/--link`，`--muted-foreground`/`--muted` 不变；抽检每套 ≥3:1。
- 浏览器探针逐屏断言 `contrast(fg, composite(bg, card)) >= 3.0`；另跑 W978 §3 离线实算脚本校核浅 ≥5.51、深 ≥5.81，两份数值同时记录。

## 5. 可执行命令、PASS/FAIL 判据与失败升级路径

### 5.1 验收命令序列（在前端落地分支逐条实跑并贴 exit code，W1021 §4 / W978 §5）

| # | 命令原文 | 期望 exit / 输出 | owner |
|---:|---|---|---|
| 1 | `node scripts/generate-web-mirror.mjs` | EXIT=0，overlay→web 逐字节一致 | 前端 |
| 2 | `node scripts/check-frontend-typecheck.mjs` | EXIT=0，前端 tsc 0 错 | 前端 |
| 3 | `node node_modules/vitest/vitest.mjs run apps/web/test/design-system.test.ts apps/web/test/visual-image-radius-1216.test.ts apps/web/test/site-card.test.ts apps/web/test/layout-1218.test.ts` | EXIT=0，4 文件 55/55；叠 `no-letter` 守卫全绿且变异双向命中 | 前端/测试 |
| 4 | `node scripts/check-no-raw-palette.mjs` | EXIT=0，本次 0 新增裸色/豁免（main 基线 `search-palette-presentation.tsx 138→111` 既有收紧漂移不属本单） | 前端 |
| 5 | `npx playwright test e2e/lucide-signoff.spec.ts --project=mobile-narrow --project=desktop-chromium`（本设计建议，落地单实现） | EXIT=0，7/7 屏 PNG + `signoff-lucide-probe.json` 齐全，V0/G1–G6 全 PASS | 测试 |
| 6 | `node <W978 §3 对比度实算脚本>` | EXIT=0，浅 ≥5.51:1、深 ≥5.81:1，且与探针逐屏 ≥3.0 一致 | 设计师 |
| 7 | `git -c http.sslVersion=tlsv1.2 push -u github <前端落地分支>` | EXIT=0，正常钩子全绿 | 前端 |

> e2e 用 `playwright.config.ts:262-288` 的 `mobile-narrow`（390×844，isMobile:false）与 `desktop-chromium`（1440×900）；**1440×2400 与 1280×900 用 `page.setViewportSize` 显式设置**，深/浅用 `page.emulateMedia({ colorScheme })` 或 `html.dark` 注入。移动端触屏语义另由 `mobile-touch` project 覆盖，不把 `mobile-narrow` 当真机结论。

### 5.2 G0–G7 可执行断言模板（落地单实现用，本单仅规格）

```typescript
// e2e/lucide-signoff.spec.ts（规格模板，本单不落文件）
import { test, expect } from '@playwright/test'

const SCREENS = [
  { id: 'D6', w: 1440, h: 2400, theme: 'light', url: '/site/<no-favicon>', expect: 'compass' },
  { id: 'SGN-390-HERO', w: 390, h: 844, theme: 'light', url: '/site/<no-favicon>', expect: 'compass' },
  { id: 'SGN-1280-HERO', w: 1280, h: 900, theme: 'light', url: '/site/<no-favicon>', expect: 'compass' },
  { id: 'SGN-390-CARDS', w: 390, h: 844, theme: 'light', url: '/', expect: 'globe' },
  { id: 'SGN-1280-HOVER', w: 1280, h: 900, theme: 'light', url: '/', expect: 'external-link' },
  { id: 'SGN-390-DARK', w: 390, h: 844, theme: 'dark', url: '/site/<no-favicon>', expect: 'compass' },
  { id: 'SGN-1280-DARK', w: 1280, h: 900, theme: 'dark', url: '/', expect: 'external-link' },
] as const

for (const s of SCREENS) {
  test(`W1021 ${s.id}`, async ({ page }) => {
    await page.setViewportSize({ width: s.w, height: s.h })
    await page.emulateMedia({ colorScheme: s.theme })
    await page.goto(s.url, { waitUntil: 'networkidle' })
    if (s.id === 'SGN-1280-HOVER' || s.id === 'SGN-1280-DARK') {
      await page.locator('[data-icon-slot]').first().hover()
    }
    // V0 / G0：详见 §3 三层断言
    // G1：data-lucide 槽位对应；G2：stroke-width=1.5 / currentColor / fill=none / token 色
    // G3：contrast(fg, composite(bg, card)) >= 3.0（§4）
    // G4：borderRadius === '0px' 且盒尺寸在 40/34/46/24/36/64 基线内
    // G5/G6：无横向溢出、CTA ≥44px、aria-label 与 aria-hidden 保留
    await page.screenshot({ path: `deliverables/design/screenshots/signoff-${s.id}.png`, fullPage: true })
    // 每屏 getComputedStyle 探针写入 signoff-lucide-probe.json.screenshots[]
  })
}
```

### 5.3 失败升级路径（W1021 §2/§3）

| 命中 | 等级 | 处置 |
|---|---|---|
| **V0** 字母徽标/渐变底常驻 | 一票否决 | 整单 **FAIL**，退回前端，不合 main、不部署；不接受「个别站点/加载中暂留」 |
| **V1** 对比度 <3:1 | 一票否决 | 整单 **FAIL**，退回前端校色 token（禁裸色凑绿） |
| **V2** 三图标错位或 Hover/Focus-visible 不切 `ExternalLink` | 一票否决 | 整单 **FAIL**，退回前端 |
| **V3** 圆角回潮或盒尺寸被改 | 一票否决 | 整单 **FAIL**，回退 W966 直角与自设尺寸 |
| **V4** 裸色或新增 `no-raw-palette` 豁免 | 一票否决 | 整单 **FAIL**，撤豁免/裸色 |
| **V5** 缺截图/缺探针 JSON/dev/CI 未跑通 | **INCONCLUSIVE** | **不得写通过**，补齐证据后复跑；不得以文字自述替代实测 |
| G1–G7 单项 FAIL（未命 V0–V5） | FAIL | 对应项退回前端，设计师终签 |
| G0–G7 全 PASS 且零 V0–V5 | PASS | 设计师终签后解除 W695 D6 / W889 V1 阻断；仍不合 main、不部署（上线另按审批流水线） |

## 6. 证据索引与边界

- **引用原始证据**（git 实读 `git show <sha>:<path>`，exit 0）：W1021 `79a1c903f:deliverables/design/lucide兜底落地视觉签收清单-1225.md`（86 行，§0–§6）；W978 `834cf7664:deliverables/design/lucide兜底视觉规范与D6验收清单-1225.md`（137 行，§1–§6、§3 实算原文）；W695 `deliverables/design/验收截图规格清单-1220.md:43,52,109`；`playwright.config.ts:262-288`（本单 898b606c4 实读）；`deliverables/chief/V1字母图标兜底口径裁定-1225.md:3,11`。
- **本单新增**：`deliverables/qa/lucide签收自动化验收脚本设计-1225.md`（唯一新增文件）；未实施脚本、未执行前端代码、未截图、未改组件/CSS/测试/CI/生成物、未提交他枝、未调 compress/acp_status。
