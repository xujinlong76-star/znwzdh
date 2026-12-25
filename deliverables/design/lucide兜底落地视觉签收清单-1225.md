# V1 lucide 兜底落地视觉签收清单（W1021 / 2026-12-25）

> 任务：按 W978 已冻结的 `Globe` / `Compass` / `ExternalLink` 视觉规范与 W695 D6 ≥3:1 图形对比度口径，产出前端落地后的视觉签收清单（含 390/1280/1440×2400 截图规格、逐项 PASS/FAIL 判据与一票否决条件），不执行前端代码。
> 边界：独立 worktree 分支 `docs/dsh-lucide-signoff-1225`（基 `898b606c44315106f16eafa3007243bb60aba5d5`）；只新增本文件；禁改任何组件/CSS/图标资源，禁碰 W966（`fix/dsh-icon-visual-1225`）与 W978（`docs/dsh-lucide-fallback-spec-1225`）已推分支与生产。
> 权威事实源：`deliverables/chief/V1字母图标兜底口径裁定-1225.md:3,11`、`deliverables/design/lucide兜底视觉规范与D6验收清单-1225.md`（W978，15,763B/137 行，head `834cf76645eca38d417abb5057ed5dfb7642b531`，PR #1628 draft）、`deliverables/design/验收截图规格清单-1220.md:43,52,109`、`deliverables/design/favicon替换优先级-1220.md:57-61`、`deliverables/design/字母图标兜底站视觉清单与卡片图标区直角小修-1225.md`（W966，head `f55f4933`，PR #1618 draft）、`deliverables/design/详情子站图标说明视觉缺口-1225.md:38-57`。

## 0. 签收结论规则与红线

- **签收结论只能三选一**：`PASS`（全部 G1–G7 为 PASS，且零一票否决命中）/ `FAIL`（任一必过项为 FAIL 或命任一票否决）/ `INCONCLUSIVE`（证据缺失或 dev/CI 未跑通，**不得写通过**）。
- **最高红线（一票否决 V0）**：**字母徽标不得常驻**——用户红线「真实 favicon 优先，无 favicon 或为空/null 时换真图标（lucide），绝不留字母或首字母色块兜底」；V1 裁定采纳 W778 §3 选项 B。任何视口、任何主题、任何 211 并集触发态下，只要出现 `extractFaviconMonogram` 首字/字母徽标或 `getDeterministicGradient` 彩色渐变底块常驻，即 **V0 一票否决，整单 FAIL，不接受「仅个别站点」「加载中暂留」辩解**。
- **设计师一票否决权**（团队角色红线）：UI 还原度与 V0–V5 判据由设计师终签，前端/测试提供实测证据，不以文字自述替代截图与计算样式。
- **本单此时不判前端落地结果**：前端另单实施 `site-favicon.tsx:1955-1975` 替换前，本清单为「待签收」验收门；下方所有数值为落地后必达阈值，来源 W978 §3 实算。

## 1. 截图绝对路径规格（390 / 1280 / 1440×2400，编号零冲突）

**根目录**：`C:\Users\88\Desktop\web\源码镜像\deliverables\design\screenshots\`（前端落地分支的实际工作树根对应替换；截图必须由真实浏览器 Playwright/Edge 在落地分支运行产出，不接受设计稿或合成图）。

| 编号 | 视口 | 场景 / 触发态 | 绝对路径 | 必过判据 |
|---|---|---|---|---|
| **D6**（W695 原规格） | 1440×2400 | 方案 A 详情页无 favicon，`Compass` 兜底 | `C:\Users\88\Desktop\web\源码镜像\deliverables\design\screenshots\detail-favicon-fallback-a.png` | 大号位 `Compass`、≥3:1 对背景、无单字符色块（W695 :43） |
| **SGN-390-HERO** | 390×844 | 详情页 hero 大号 `Compass`（NULL 1、外链失败 45、通用黑猫 162 三态各一屏） | `...\screenshots\signoff-lucide-390-hero.png` | `Compass size=40`、`strokeWidth=1.5`、`text-muted-foreground`、`border-radius=0`、`scrollWidth<=clientWidth` |
| **SGN-1280-HERO** | 1280×900 | 详情页 hero 大号 `Compass` + 同类/相关卡 `Globe` | `...\screenshots\signoff-lucide-1280-hero.png` | hero `Compass size=48`；相关卡 `Globe size=28`；直角与对比度 |
| **SGN-390-CARDS** | 390×844 | 首页/分类/搜索卡片兜底（211 并集样例） | `...\screenshots\signoff-lucide-390-cards.png` | 全卡图标位 `Globe`，盒尺寸 40/34/46/24px 不变，零字母/零渐变 |
| **SGN-1280-HOVER** | 1280×900 | 首页/分类卡片 Default `Globe` → Hover / Focus-visible `ExternalLink` | `...\screenshots\signoff-lucide-1280-hover.png` | Hover 与键盘焦点均切 `ExternalLink`，`strokeWidth=1.5` |
| **SGN-390-DARK** | 390×844 | 深色模式（`html.dark`）卡片 + hero 兜底 | `...\screenshots\signoff-lucide-390-dark.png` | `text-muted-foreground` 实测 ≥5.81:1，无黑块糊边 |
| **SGN-1280-DARK** | 1280×900 | 深色模式卡片 + Hover + hero 兜底 | `...\screenshots\signoff-lucide-1280-dark.png` | 同上；14 套皮肤抽检 ≥3:1 |

**截图命名与验收记录**：每屏附 `getComputedStyle` JSON 探针落 `...\screenshots\signoff-lucide-probe.json`（含视口、主题、URL、图标 `data-lucide`、颜色、描边、对比度、盒尺寸、borderRadius、scrollWidth/clientWidth）。**无探针 JSON 对应截图视为 INCONCLUSIVE**。

## 2. 逐项 PASS / FAIL 判据（G1–G7）

| 门禁 | 判据（全部量化，来自 W978 §1–§4） | PASS 条件 | FAIL 条件 |
|---|---|---|---|
| **G0 · 红线 V0** | 字母徽标不得常驻 | 全 7 屏 + 211 并集触发态，图标盒内 `svg.lucide` 存在、`svg.textContent.trim()===''`、`backgroundImage==='none'`，源码无 `extractFaviconMonogram` 常驻调用 | 任一屏出现字母/首字/彩色渐变徽标，或源码仍常驻 Layer 1 首字徽标 → **一票否决** |
| **G1 · 三图标准确** | 卡片 `Globe` / 详情大号 `Compass` / Hover·Focus-visible `ExternalLink`（W778 §2 :26-42） | `data-lucide` 为 `globe` / `compass` / `external-link` 且与槽位一一对应 | 三图标错位、Hover 不切 `ExternalLink`、键盘 focus-visible 不切 |
| **G2 · 描边与色彩 token** | `strokeWidth={1.5}`、`stroke="currentColor"`、`fill="none"`、`text-muted-foreground`（W978 §2.2） | 计算样式 `stroke-width === "1.5"`、`color === rgb(98,98,106)`（浅）/ `rgb(161,161,170)`（深）；无裸色新增、无新增 `no-raw-palette` 豁免 | 描边仍为默认 2、用裸色或渐变、新增基线豁免 |
| **G3 · 图形对比度（W695 D6）** | WCAG 2.1 §1.4.11 ≥3:1；W978 §3 实算浅最低 **5.51:1**、深最低 **5.81:1** | 浏览器实测 `contrast(fg, composite(bg, card)) >= 3.0`（hero `bg-muted/60` 浅 5.72 / 深 6.71 为基准） | 任一触发态 <3.0:1，或拿 `--border`（1.27/1.34:1）当图形色 |
| **G4 · 直角与尺寸不变** | W966 `globals.css:1152-1161` 直角规则 + William 自设尺寸不动 | 图标盒与 `SiteFavicon` 根 `borderRadius === "0px"`；盒尺寸 40/34/46/24/36/64px 与 W966 基线逐项一致，padding 不变 | 任一图标区出现圆角，或盒尺寸/padding 被改动 |
| **G5 · 七态与无障碍** | Default/Hover/Active/Focus/Loading/Disabled/Empty 无字母占位；根 `aria-label` 保留、SVG `aria-hidden="true"`；焦点环可见 | Loading 短暂中性占位不闪字母、无 CLS；键盘 Tab 可达且 focus-visible 切 `ExternalLink`；CTA 触控 ≥44px（D5 口径不回退） | 加载中闪字母、焦点丢失、CTA 触控 <44px 回退 |
| **G6 · 溢出与双主题** | 390 / 1280 / 1440×2400 三视口 + 浅/深双风格 + 14 套 `data-accent` 抽检 | `scrollWidth <= clientWidth`；深色图标清晰可辨；`--muted-foreground`/`--muted` 皮肤不变（W978 §3） | 任一视口横向溢出、深色糊边、皮肤下 <3:1 |
| **G7 · 工程门禁** | mirror + tsc + 定向测试 + no-raw-palette + 正常钩子 | W978 §5 命令 1–4 全 exit 0；`no-letter` 守卫测试通过且非伪（变异双向命中） | 任一门禁红、跳钩子、手改生成物、变假绿 |

## 3. 一票否决条件（命中任一即整单 FAIL，设计师终签）

| 编号 | 一票否决条件 | 证据判法 |
|---|---|---|
| **V0** | **字母徽标常驻**（真实 favicon 失败/无图/通用黑猫/加载中任何情形显示首字汉字或字母、彩色渐变底） | 7 屏截图 + 探针 `svg.textContent === ''` + 源码 `site-favicon.tsx` 无 `extractFaviconMonogram` 常驻调用；可见首字即否决 |
| **V1** | D6 图形对比度 <3:1（浅/深任一主题） | W978 §3 浏览器公式实算值 <3.0 |
| **V2** | 三图标语义错位或 Hover / 键盘 focus-visible 不切 `ExternalLink` | `data-lucide` 断言失败或交互录屏/截图缺失 |
| **V3** | 破坏 William 直角定则或自设尺寸（图标盒圆角回潮、尺寸被改） | `borderRadius !== "0px"` 或盒尺寸与 W966 基线不符 |
| **V4** | 引入裸色或新增 `no-raw-palette` 豁免 | `check-no-raw-palette.mjs` 出现本次新增豁免/裸色 |
| **V5** | 证据不全 / INCONCLUSIVE 充通过（缺截图、缺探针 JSON、dev/CI 未跑通、以文字自述代替实测） | 文件缺失或命令 exit 非 0 即判 INCONCLUSIVE/FAIL |

## 4. 可执行验收命令（落地分支逐条实跑并贴 exit code）

| # | 命令 | 期望 | owner |
|---|---|---|---|
| 1 | `node scripts/generate-web-mirror.mjs` | EXIT=0，overlay→web 逐字节一致 | 前端 |
| 2 | `node node_modules/.pnpm/typescript@6.0.3/node_modules/typescript/bin/tsc --noEmit -p apps/web/tsconfig.json` | EXIT=0 | 前端 |
| 3 | `node node_modules/vitest/vitest.mjs run apps/web/test/design-system.test.ts apps/web/test/visual-image-radius-1216.test.ts apps/web/test/site-card.test.ts apps/web/test/layout-1218.test.ts` | EXIT=0，4 文件 55/55；叠 `no-letter` 守卫全绿且变异双向命中 | 前端 / 测试 |
| 4 | `node scripts/check-no-raw-palette.mjs` | 本次 0 新增裸色、0 新增豁免（注意 main 基线 `search-palette-presentation.tsx 138→111` 既有收紧漂移，不属本单） | 前端 |
| 5 | Playwright 7 屏截图脚本（390×844 / 1280×900 / 1440×2400 × 浅深双风格，211 并集触发态注入）→ 输出 §1 绝对路径 PNG + `signoff-lucide-probe.json` | EXIT=0，7/7 屏 + 探针齐全 | 测试 |
| 6 | `node <W978 §3 对比度实算脚本>` 复算 `contrast(fg, composite(bg, card))` | 浅 ≥5.51:1、深 ≥5.81:1，且浏览器探针逐屏 ≥3.0 | 设计师 |
| 7 | `git -c http.sslVersion=tlsv1.2 push -u github <前端落地分支>` | EXIT=0，正常钩子全绿 | 前端 |

## 5. 签收表与流转

| 项 | 结论 | 证据（绝对路径 / 命令 exit code / 探针值） | owner | 签字 |
|---|---|---|---|---|
| G0 红线 V0 | 待签收 | | 设计师 | |
| G1 三图标 | 待签收 | | 设计师 + 测试 | |
| G2 描边/token | 待签收 | | 设计师 | |
| G3 D6 对比度 | 待签收 | | 设计师 | |
| G4 直角/尺寸 | 待签收 | | 设计师 | |
| G5 七态/无障碍 | 待签收 | | 测试 + 设计师 | |
| G6 溢出/双主题 | 待签收 | | 测试 + 设计师 | |
| G7 工程门禁 | 待签收 | | 前端 + 测试 | |
| **总判定** | **待签收** | PASS / FAIL / INCONCLUSIVE（禁写「已上线」） | **设计师（一票否决权）** | |

**流转**：前端另单落地 `site-favicon.tsx` → 测试跑 §4 命令 1–7 产出 7 屏 + 探针 JSON → 设计师按 §2/§3 逐项签收并给 PASS/FAIL/INCONCLUSIVE → 通过后解除 W695 D6 / W889 V1 阻断；FAIL 则退回前端，不合并、不部署。

## 6. 与既有交付物衔接

- **W966**（`fix/dsh-icon-visual-1225 @ f55f4933`，PR #1618）：卡片图标区直角 CSS（`:1152-1161`）与 211 并集视觉清单；G4 直接验收其不被回退。
- **W978**（`docs/dsh-lucide-fallback-spec-1225 @ 834cf766`，PR #1628）：三图标映射、1.5px 描边、`text-muted-foreground` token、浅 5.51:1 / 深 5.81:1 实算、D6/L-D6-390/1280/L-FALLBACK-390/1280/L-DARK-390/1280 截图规格；本清单为其落地后的执行签收门，编号与数值零漂移。
- **W889 / W695**：V1 ISSUES（P1）与 D6 视觉验收由本清单 G0/G3 终结；211 并集真实图标补齐仍由内容/数据线按 W778 批次推进，本单不重复统计、不改图标资源、不执行前端代码。
