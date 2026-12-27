# V1 lucide 兜底落地前设计签收门禁对照表（W1088 · 2026-12-27）

> 任务：合并 W978 视觉规范、W1021 签收清单、W1047 D6 守卫设计、W1055 自动化设计、W1065 覆盖矩阵、W1079（W1065 已验证提交）产品验收与 W1076 V0 FAIL 实测，产出「V1 lucide 兜底落地前设计签收门禁对照表」（V0–V5 一票否决、G0–G7 PASS/FAIL、7 屏与探针规格、责任线与放行判据），不改组件/CSS。
> 边界：独立 worktree 分支 `docs/dsh-design-signoff-gate-1227`（基 `898b606c44315106f16eafa3007243bb60aba5d5`）；只新增本文件；禁改任何组件/CSS/图标资源与已推分支；禁合 main、禁部署；未调用 compress/acp_status。
> **设计师一票否决权有效，不放宽任何判据。**

## 0. 结论：**FAIL（前端落地前 V0 实测阻断；本表为落地后方可执行的终签门禁）**

- **当前实测态**：W1076 旧树 `cf4852df8` 实读 `apps/web-overlay/src/components/site-favicon.tsx:145,1972,1993,2001` 常驻彩色首字/字母徽标（Layer 1），W966 直角规则 `globals.css:1152-1161` 尚未合入本树 → **V0 FAIL（一票否决）**，W695 D6 与 W889 V1 持续阻断。
- **放行原则**：前端另单落地 `site-favicon.tsx:1955-1975` 替换后，必须同时满足 ① G0–G7 全 PASS、② V0–V5 零命中、③ AC-L0..L6 全 PASS、④ 7/7 屏截图与 `signoff-lucide-probe.json` 齐全、⑤ 工程门禁与正/负变异非伪、⑥ 设计师具图目视终签，方可写 `PASS`；缺任一证据写 `INCONCLUSIVE`（禁写通过），任一否决命中写 `FAIL`。
- **口径冻结**：211 并集 = NULL 1 + 双树缺文件 3 + 外链 45 + 通用 GitHub 黑猫 162（W888 :24、W890 :60-71）；107 作废、153 种子侧、6 个 GitHub 系共用品牌标不重复计入；浅/深最差对比度 5.51:1 / 5.81:1（W978 §3 实算），D6 阈值 ≥3:1（WCAG 1.4.11）。

## 1. 证据台账（7 源，分支 / head SHA / PR / 原始路径）

| 源 | 分支 @ head SHA / PR | 原始证据路径 | 字节 / 行数 |
|---|---|---|---|
| **W978** 视觉规范 | `docs/dsh-lucide-fallback-spec-1225 @ 834cf76645eca38d417abb5057ed5dfb7642b531`，PR #1628 | `deliverables/design/lucide兜底视觉规范与D6验收清单-1225.md` | 15,763 B / 137 行 |
| **W1021** 设计签收清单 | `docs/dsh-lucide-signoff-1225 @ 79a1c903fbfe1ba599168c568f4ee30fe9612dec`，PR #1640 | `deliverables/design/lucide兜底落地视觉签收清单-1225.md` | 11,744 B / 86 行 |
| **W1047** D6 守卫设计（性能安全） | `docs/dsh-d6-contrast-guard-1225 @ 26ed138693d72b846cb9b6842ac094585253485e`，PR #1647 | `deliverables/security/lucide兜底D6对比度守卫设计-1225.md` | 8,926 B / 94 行 |
| **W1055** 自动化设计（测试） | `docs/dsh-lucide-signoff-automation-1225 @ 3787aa7a1c18f0d0221c67c928506c24b5394e70`，PR #1655 | `deliverables/qa/lucide签收自动化验收脚本设计-1225.md` | 15,004 B / 178 行 |
| **W1065** 交叉覆盖矩阵（性能安全） | `docs/dsh-d6-guard-coverage-1225 @ ddffbac8109df47c32101bf6e3bded68c206cd38`，PR #1661 | `deliverables/security/D6守卫与签收自动化交叉覆盖矩阵-1225.md` | 11,280 B / 100 行 |
| **W1079** 产品验收（基于 W1065 已验证提交） | `docs/dsh-lucide-product-ac-1225 @ 620851e94c01d3f554259a4eaf0f2efb54ea98b8`，PR #1721 | `deliverables/product/lucide兜底落地产品验收清单-1225.md` | 11,444 B / 96 行 |
| **W1076** V0 FAIL 实测（设计师） | 旧树 `fix/facets-status-scope-1218 @ cf4852df8` | `deliverables/design/详情页子站Top12融合视觉走查-1226.md` | 15,201 B / 100 行 |
| 上游裁定 / 规范 | 旧树 `cf4852df8` | `deliverables/chief/V1字母图标兜底口径裁定-1225.md:3,10-13`、`docs/design/design-rationale.md:35`、W966 `fix/dsh-icon-visual-1225 @ f55f4933`（PR #1618） | 2,269 B |

## 2. V0–V5 一票否决对照表（命中任一即整单 FAIL）

| 编号 | 一票否决内容 | 自动断言（来源/命令） | 人工终签 | 证据路径 | 责任线 | 当前态（前端落地前） |
|---|---|---|---|---|---|---|
| **V0** | **字母徽标不得常驻**（首字/字母/彩色渐变底，含 Loading 闪现） | W1047 §2 G2 `no-letter` 源码零调用 + W1055 §3 DOM 三层断言（`svg.lucide` 存在、`svgText===''`、`backgroundImage==='none'`）+ M2 负例变异；W1021 §1 探针 `v0MonogramFound` | 设计师 7 屏具图目视终签（W1021 §3 V0） | W1076 §2 `site-favicon.tsx:145,1972,1993,2001`；W1021 :10,39,47；W1055 :64-95 | 前端修复 → 测试跑守卫 → **设计师终签** | **FAIL（实测常驻）** |
| **V1** | D6 图形对比度 `<3:1`（浅/深任一主题） | W1047 §2 G3 从 `globals.css` 读 HSL + W978 §3 公式实算（浅最差 5.51 / 深 5.81）+ W1055 §4 浏览器 `getComputedStyle` 合成公式；禁拿 `--border`（1.27/1.34:1） | 设计师复算并签收 | W978 §3（`node %TEMP%\w978-contrast.mjs` EXIT=0）；W1055 §4；W1079 AC-L2 | 测试探针 → 设计师复算 | 待落地（阈值已冻结） |
| **V2** | 三图标语义错位或 Hover/focus-visible 不切 `ExternalLink` | W1047 §2 G1 锚点先行 + 槽位语义关系 + M1 负例；W1055 §2 `dataLucide` 断言 | 设计师交互终签（Hover/键盘 Tab） | W978 §1.2；W1021 §2 G1；W1079 AC-L1 | 测试断言+录屏 → 设计师 | 待落地 |
| **V3** | 直角或 William 自设尺寸回退 | W1047 §2 G1 直角/尺寸不变量 + M5 负例（删 `globals.css:1152-1161`）；W1021 G4 `borderRadius==='0px'` | 设计师目视终签 | W966 `globals.css:1152-1161`；W1021 §2 G4；W1079 AC-L3 | 前端保基线 → 测试 → 设计师 | 待 W966 合入 |
| **V4** | 引入裸色或新增 `no-raw-palette` 豁免 | `node scripts/check-no-raw-palette.mjs`；`WIP_HOT_EXEMPT=[]`（`a11y-token-contrast.test.ts:137-138`）；M3 负例 | 设计师核豁免清单 | W1065 §3 V4；W978 §2.2；W1079 AC-L6 | 前端 → 设计师 | 待落地（main 基线 `search-palette-presentation.tsx 138→111` 既有漂移不属本单） |
| **V5** | 证据不全 / INCONCLUSIVE 充通过（缺截图、缺探针 JSON、dev/CI 未跑通、以文字自述代替实测） | W1055 §2「无探针 JSON 对应截图视为 INCONCLUSIVE」+ `summary.verdict` 三选一；W1021 §0 | 设计师终签（证据缺失即 FAIL/INCONCLUSIVE） | W1021 §0/§5；W1055 §0/§2；W1065 §3 V5 | 测试产证 → 设计师终签 | 待落地 |

## 3. G0–G7 PASS/FAIL 门禁对照表（自动 / 人工 / 一票否决）

| 门禁 | 量化 PASS 判据 | 自动断言 / 命令 | 人工终签 | 对应一票否决 | 产品 AC | 覆盖缺口（W1065 §5） |
|---|---|---|---|---|---|---|
| **G0** | 211 并集全触发态 `svg.lucide` 存在、`svgText===''`、`backgroundImage==='none'`；源码 `extractFaviconMonogram`/`getDeterministicGradient` 零常驻调用 | W1047 G2 + M2；W1055 §3 三层断言；W1021 §4 命令 3 | 设计师 7 屏目视 | **V0** | AC-L0 | G-G7（守卫尚未落地） |
| **G1** | 卡片 `Globe`、详情大号 `Compass`、Hover/focus-visible `ExternalLink`；`strokeWidth=1.5`、`stroke=currentColor`、`fill=none`、`aria-hidden=true` | W1047 G1 锚点先行 + 槽位语义 + M1；W1055 §2 `dataLucide` | 设计师交互终签 | **V2** | AC-L1 | G-G5（交互自动化） |
| **G2** | `text-muted-foreground`（浅 `#62626A` / 深 `#A1A1AA`）继承，零裸色/零新增豁免 | W1047 G1 token 关系 + M3；`check-no-raw-palette.mjs` | 设计师核色 | **V4** | AC-L1/L6 | — |
| **G3** | WCAG 1.4.11 ≥3:1；浅最差 5.51:1 / 深 5.81:1；hero `bg-muted/60` 浅 5.72 / 深 6.71；14 皮肤不变 | W1047 G3 + W1055 §4 浏览器公式；`node %TEMP%\w978-contrast.mjs` | 设计师复算签收 | **V1** | AC-L2/L5 | G-CONTRAST（脚本未入库）、G-G6（14 皮肤运行时抽检） |
| **G4** | 图标盒与 `SiteFavicon` 根 `borderRadius==='0px'`；盒尺寸 40/34/46/24/36/64px 与 padding 不变 | W1047 G1 不变量 + M5；W1021 命令 3 `visual-image-radius-1216.test.ts` | 设计师目视终签 | **V3** | AC-L3 | — |
| **G5** | 七态（Default/Hover/Active/Focus/Loading/Disabled/Empty）无字母占位、无 CLS；键盘 focus-visible 切 `ExternalLink`；CTA ≥44px | W1055 §3 七态 + 211；W1047 G1/G2 部分；W1021 §4 命令 5 | 测试逐态人工验收 + 设计师终签 | **V0/V2** | AC-L4 | G-G5（七态/CTA 44px 自动化） |
| **G6** | 390/1280/1440×2400 三视口 + 浅/深双风格 + 14 皮肤抽检；`scrollWidth <= clientWidth` | W1055 §2 `docOverflow`；W1047 G3 静态皮肤不变；W1021 §4 命令 5 | 测试产 7 屏 + 设计师抽检皮肤 | **V1/V5** | AC-L3/L5 | G-G6（14 皮肤运行时抽检）、G-PLAYWRIGHT |
| **G7** | mirror + tsc + 定向测试 + no-raw-palette + check-web-overlay + 正常钩子 + 正例 GREEN/5 负例全 RED 且 sha256 还原 | W1021 §4 命令 1–4/7；W1047 §3/§4 变异自检（P1/M1–M5） | 总管核钩子；测试核变异 | **V4/V5** | AC-L6 | G-G7（守卫/变异脚本未落地） |

## 4. 7 屏与 `signoff-lucide-probe.json` 规格（W1021 §1 / W1055 §1-2）

**根目录**：`C:\Users\88\Desktop\web\源码镜像\deliverables\design\screenshots\`（落地分支对应替换；必须真实浏览器 Playwright/Edge 产出，不接受设计稿/合成图）。

| 编号 | W978 编号 | 视口 | 场景 / 211 触发态 | 绝对路径 | 必过判据 |
|---|---|---|---|---|---|
| **D6** | D6 | 1440×2400 | 方案 A 详情页无 favicon `Compass` | `...\screenshots\detail-favicon-fallback-a.png` | `Compass`、`strokeWidth=1.5`、≥3:1、零字母 |
| **SGN-390-HERO** | L-D6-390 | 390×844 | hero `Compass`（NULL 1 / 外链失败 45 / 黑猫 162 三态） | `...\screenshots\signoff-lucide-390-hero.png` | `size=40`、`strokeWidth=1.5`、`text-muted-foreground`、`borderRadius=0`、`scrollWidth<=clientWidth` |
| **SGN-1280-HERO** | L-D6-1280 | 1280×900 | hero `Compass` + 相关卡 `Globe` | `...\screenshots\signoff-lucide-1280-hero.png` | hero `size=48`、相关卡 `Globe size=28`、直角/对比度 |
| **SGN-390-CARDS** | L-FALLBACK-390 | 390×844 | 首页/分类/搜索卡片兜底（211 样例） | `...\screenshots\signoff-lucide-390-cards.png` | 全卡 `Globe`、40/34/46/24px 不变、零字母/零渐变 |
| **SGN-1280-HOVER** | L-FALLBACK-1280 | 1280×900 | Default `Globe` → Hover/Focus-visible `ExternalLink` | `...\screenshots\signoff-lucide-1280-hover.png` | Hover 与键盘焦点切 `ExternalLink`、`strokeWidth=1.5` |
| **SGN-390-DARK** | L-DARK-390 | 390×844 | `html.dark` 卡片 + hero | `...\screenshots\signoff-lucide-390-dark.png` | `text-muted-foreground` ≥5.81:1、无黑块糊边 |
| **SGN-1280-DARK** | L-DARK-1280 | 1280×900 | 深色卡片 + Hover + hero + 14 皮肤抽检 | `...\screenshots\signoff-lucide-1280-dark.png` | 同上；14 皮肤 `--muted-foreground`/`--muted` 不变 |

**探针 JSON**（W1055 §2 `schema: "w1055-lucide-signoff-v1"`，路径 `...\screenshots\signoff-lucide-probe.json`）：含 `head`（落地分支 HEAD）、`at`、`screenshots[7]`（每屏 `viewport/theme/url/trigger/path/bytes/sha256/iconCount/icons[]/docOverflow/ctaTouchMinHeight/assertions.G0..G6`）、`summary`（`screenshots:7`、`pass:7`、`fail:0`、`inconclusive:0`、`v0MonogramFound:false`、`verdict`）。**无探针 JSON 对应截图视为 INCONCLUSIVE**。

## 5. 责任线与放行判据

| 责任线 | 交付物 / 动作 | 门禁 |
|---|---|---|
| **前端工程师** | 另单落地 `site-favicon.tsx:1955-1975`（移除 Layer 1 字母徽标、接三图标、`strokeWidth=1.5`、`text-muted-foreground`）、同步 `apps/web` 镜像、补 `no-letter` 守卫与定向测试、正常钩子推送 | G0–G4、G7；V0/V2/V3/V4 |
| **测试工程师** | 按 W1055 §5 跑 7 屏 + 探针 JSON、按 W1047 §3 跑 P1/M1–M5 变异（sha256 还原）、七态与 14 皮肤抽检、CTA 44px 复核 | G5–G7；V0–V5 证据 |
| **设计师（一票否决权）** | 具图目视 7 屏（不只信断言）、复算深浅对比度、核对直角/尺寸/语义/七态，签 W1021 §5 表并给 PASS/FAIL/INCONCLUSIVE | **G0–G7 终签；V0–V5 一票否决** |
| **产品经理** | 按 W1079 AC-L0..L6 做用户价值与四态语义验收（空态/加载态/异常态/权限态），与视觉门同时 PASS | AC-L0..L6 |
| **性能安全师** | 按 W1047 G1–G3 / W1065 矩阵核守卫非伪、零豁免（`WIP_HOT_EXEMPT=[]`），闭合 G-G7/G-G6/G-CONTRAST | G2/G3/G7；V1/V4 |
| **总管** | 核 CI 全绿、正常钩子、PR 合并流水线（Claude）；本轮不合 main、不部署 | 放行审批 |

**放行判据（全部同时成立才写 PASS）**：
1. `V0–V5` 零命中，其中 `summary.v0MonogramFound === false` 且 7 屏无首字/渐变徽标；
2. `G0–G7` 全 PASS，`AC-L0..L6` 全 PASS；
3. 7/7 PNG + `signoff-lucide-probe.json` 齐全（含 `head`、`sha256`、`contrast`、`assertions`），`summary.pass === 7`；
4. 浅 ≥5.51:1 / 深 ≥5.81:1 离线复算与浏览器逐屏 ≥3.0 双口径同时达标；
5. 定向 vitest 全绿、`check-no-raw-palette` 0 新增裸色/豁免、`WIP_HOT_EXEMPT=[]`、P1 GREEN + M1–M5 全 RED 且 `BEFORE_SHA256 === RESTORED_SHA256`；
6. 设计师具图目视终签（不读图不得写 PASS）；通过后解除 W695 D6 与 W889 V1 阻断，FAIL 退回前端、INCONCLUSIVE 不写通过、不合 main、不部署。

## 6. 可执行验收命令（落地分支逐条实跑贴 exit code）

```powershell
# ① 工程门禁（W1021 §4 / W1047 §4 / W1079 §5）
node scripts/generate-web-mirror.mjs
node node_modules/.pnpm/typescript@6.0.3/node_modules/typescript/bin/tsc --noEmit -p apps/web/tsconfig.json
node node_modules/vitest/vitest.mjs run apps/web/test/design-system.test.ts apps/web/test/visual-image-radius-1216.test.ts apps/web/test/site-card.test.ts apps/web/test/layout-1218.test.ts
node scripts/check-no-raw-palette.mjs
node node_modules/vitest/vitest.mjs run apps/web/test/a11y-token-contrast.test.ts   # WIP_HOT_EXEMPT 仍 []
node scripts/check-web-overlay.mjs

# ② 视觉实测与探针（W1055 §1-2：7 屏 + signoff-lucide-probe.json）
# Playwright：D6 1440×2400 + SGN-390-HERO/1280-HERO/390-CARDS/1280-HOVER/390-DARK/1280-DARK
# 断言：svg.lucide 存在、svgText===''、backgroundImage==='none'、dataLucide 映射、
#       strokeWidth=1.5、borderRadius=0px、contrast>=3.0、scrollWidth<=clientWidth、ctaTouchMinHeight>=44

# ③ 对比度离线复算（W978 §3 / G-CONTRAST：脚本需固化进仓内）
node <对比度实算脚本>   # 期望浅最低 5.51:1 / 深最低 5.81:1

# ④ 守卫非伪变异自检（W1047 §3，自包含 spawnSync + finally 还原）
node <D6-guard-mutation-script>   # P1 GREEN + M1–M5 全 RED，BEFORE_SHA256===RESTORED_SHA256

# ⑤ 7 屏与探针存在性核（缺一即 INCONCLUSIVE）
Get-ChildItem '<落地分支>\deliverables\design\screenshots' -File | Select-Object Name,Length

# ⑥ 211 并集口径只读复核（W1079 §5，不重复统计）
node %TEMP%\w923-probe.mjs        # active=6671, icon_gap_208=208, desc_lt30=3206, OR=3377
node %TEMP%\w923-filecheck.mjs    # overlayMissing=3 webMissing=0 doubleMissing=0 → 208+3=211
```

## 7. 覆盖缺口台账与边界声明

| 缺口 | 状态（W1065 §5 对照 W1055） | 闭合条件 |
|---|---|---|
| G-W1051 | **已闭合**（W1055 @ `3787aa7a`，PR #1655 已交 7 屏 + 探针 + V0 三层断言规格） | 前端落地后运行脚本产证 |
| G-PLAYWRIGHT | 待闭合 | 7/7 PNG + 探针 JSON 齐全 |
| G-G7 | 待闭合（W1047 仅设计） | `no-letter` 守卫与 P1/M1–M5 变异脚本落地且单向命中 |
| G-G5 | 待闭合 | 七态与 Hover/focus-visible/CTA 44px 自动化断言落地 |
| G-G6 | 待闭合 | 14 套 `data-accent` 皮肤 × 浅深运行时抽检 ≥3:1 |
| G-CONTRAST | 待闭合 | `%TEMP%\w978-contrast.mjs` 固化进仓内并输出浅 ≥5.51 / 深 ≥5.81 |

**边界**：本单只新增本对照表；未改组件/CSS/图标资源/测试/CI 门禁与已推分支；未碰 `docs/metrics.json`、`docs/docs-index.json`、`AGENTS.md`、`.github/workflows/*` 等合并流水线在途文件；未合 main、未部署；不放宽任何判据、不写「已上线」。
