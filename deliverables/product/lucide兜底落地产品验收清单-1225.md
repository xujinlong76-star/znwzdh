# V1 lucide 兜底落地产品验收清单（W1065 · 2026-12-25）

> 任务：基于 V1 裁定、W978 视觉规范、W1021 签收清单与 W985 内容治理路线图，产出 V1 lucide 兜底落地的产品验收清单（用户价值、四态语义、图标不得用字母替代红线、P0/P1 分级与可执行验收命令）。
> 边界：只新增本文件；未改任何组件/数据/库/生成物，未碰 W902/W923/W952/W970/W985/W1026 已产文档，未碰干净树；未调用 compress/acp_status。
> 分支 / 基线：`docs/dsh-lucide-product-ac-1225` @ `898b606c44315106f16eafa3007243bb60aba5d5`（独立 worktree `C:\Users\88\Desktop\web\wt-dsh-lucide-product-ac-1225`）。
> 状态口径：V1 选项 B **已裁定**（`deliverables/chief/V1字母图标兜底口径裁定-1225.md:3,10-13`），不是待拍板；前端落地与视觉签收另单，本文为**落地后产品验收门**，不判当前实现已通过。

## 0. 结论：**ISSUES → 待前端落地后验收**

用户红线「真实 favicon 优先，无则 lucide 图标，绝不留字母或首字母色块兜底」已由总管裁定为选项 B，现行 `site-favicon.tsx:1955-1975` 常驻彩色首字徽标属 **P1 缺陷**，并阻断 W695 D6 视觉验收（V1 裁定:3,11；W889 §1.2）。产品验收只核「用户可见语义与红线」，设计/视觉逐项终签以 W1021 G0–G7/V0–V5 为准；两门须同时 PASS 方可解除阻断，任何 INCONCLUSIVE 均不写通过。

## 1. 用户价值与北极星对齐

**北极星=首访成功导航率**。详情页首屏图标承担「这是不是我要找的站」的即时识别：当前 211 个触发站（`icon_key` NULL 1 + 双树缺本地文件 3 + http 外链 45 + 通用 GitHub 黑猫 162）在加载失败、无图标或通用黑猫时显示首字/字母彩色徽标，容易被误读为占位或错站，削弱首访信任（W888:24、W966 裁定:8）。

**落地价值（可验证，不夸大）**：改成中性 lucide 后，211 站不再出现首字母色块，语义统一为「通用站点/探索/外链」；不新增功能、不改变导航路径，也不替代 W985 阶段 1–2 的真实图标内容补齐（211→0）。**不做的代价**：D6 视觉验收持续阻断，用户对 211 站的首访识别可靠性无法保证。

**口径去重**：211 并集=208（DB 三类互斥）+ 3（overlay 单树缺文件）；107 无来源作废（W752:4,8-21）；153 属种子侧、`navigation.json` 与 DB 在架不重叠；6 个 GitHub 系共用 `/brand-icons/final2-rf-github-com.svg` 属同品牌共用，不在 162 内（W890:71）。不重复统计、不与描述 `<30` 3206 / 任一缺口 3377 相加。

## 2. 目标用户与核心用户旅程（5 步）

1. 从首页/分类/搜索/相关站进入 `/site/{id}`，首屏看 hero 大号图标（`site-detail-view.tsx:680-686`）。
2. 浏览首页/分类/搜索卡片图标位（`site-card.tsx:62-70`、`navigation-card.tsx:656-669`、`site-detail-view.tsx:1555-1560,1658-1663`）。
3. 鼠标悬停或键盘 Tab 聚焦卡片，看到外链语义提示（`ExternalLink`）。
4. 切换浅/深主题或 14 套 `data-accent` 皮肤，图标保持清晰可辨。
5. 点击官网入口完成导航；若图标加载失败或无图标，仍应看到诚实的中性兜底，不是字母/渐变块。

## 3. 四态语义与红线（产品规范）

| 状态 | 用户可见语义 | 产品规范 | 禁止 |
|---|---|---|---|
| **空态** | 无 `icon_key` / 通用黑猫置空 | 显示中性 lucide 常驻兜底（卡片 `Globe` / 详情大号 `Compass` / Hover `ExternalLink`），根容器保留 `aria-label` | 不留空白、不显示「0 个图标」、不显示字母 |
| **加载态** | 真实图片尚未解码 | 短暂中性占位（同形同色 lucide 或 `bg-muted/40` 固定尺寸盒），无 CLS | **加载中闪字母/首字/渐变徽标即 V0 一票否决**（W1021:10,39） |
| **异常态** | 图片 `onError` / 5 分钟失败缓存命中 / 外链代理失败 | 回落到与空态一致的中性 lucide，不谎称「图标已加载」；中枢降级文案仍按 W902/W970 诚实口径 | 不把失败伪装成真实图标、不常驻字母 |
| **权限态** | 未登录 / 匿名 | 兜底对所有用户一致可见，不依赖登录态；本单只读验收，不写库、不改组件 | 不因未登录降级为字母或空框 |

**最高红线（V0 一票否决，与 W1021:10,47 对齐）**：任何视口、任何主题、任何 211 触发态下，只要出现 `extractFaviconMonogram` 首字/字母徽标或 `getDeterministicGradient` 彩色渐变底块常驻，即 **整单 FAIL**。同时须满足 W695 D6 图形对比度 ≥3:1（W978 §3 实算浅最低 5.51:1、深最低 5.81:1）、W966 `globals.css:1152-1161` 直角规则与 William 自设尺寸不变、零新增裸色与零 `no-raw-palette` 豁免。

## 4. AC 清单（P0/P1 分级，每条可写成断言）

### P0 · 红线与首屏可信度（必过，命中任一即 FAIL）

| ID | AC（可断言） | 验证方法 / 命令 | Owner |
|---|---|---|---|
| **AC-L0** | 211 并集触发态（NULL 1 / 缺文件 3 / 外链失败 45 / 通用黑猫 162）下，卡片位与详情 hero 图标盒内 `svg.lucide` 存在、`svg.textContent.trim()===''`、`backgroundImage==='none'`，源码无 `extractFaviconMonogram` 常驻调用 | W1021 §1 7 屏截图 + `signoff-lucide-probe.json` 探针；`G0`/`V0`（W1021:34,47） | 设计师终签 + 测试 |
| **AC-L1** | 三图标准确：卡片 `data-lucide="globe"`、详情大号 `compass`、Hover 与键盘 focus-visible `external-link`；`stroke-width="1.5"`、`stroke="currentColor"`、`fill="none"`；根 `aria-label` 保留、SVG `aria-hidden="true"` | W1021 `G1/G2/G5`；W978 §1.2/§2.1 | 测试 + 设计师 |
| **AC-L2** | W695 D6 图形对比度 ≥3:1：浏览器实测 `contrast(fg, composite(bg, card)) >= 3.0`，浅色最低 5.51:1、深色 5.81:1（hero `bg-muted/60` 浅 5.72 / 深 6.71）；不得用 `--border`（1.27/1.34:1）当图形色 | W978 §3 实算脚本 + W1021 命令 6；`G3`/`V1` | 设计师 |
| **AC-L3** | 直角与尺寸零回退：图标盒与 `SiteFavicon` 根 `borderRadius==="0px"`；盒尺寸 40/34/46/24/36/64px 与 W966 基线逐项一致，padding 不变；390/1280/1440×2400 三视口 `scrollWidth<=clientWidth` | W1021 `G4/G6`、`V3`；W966 `globals.css:1152-1161` | 测试 + 设计师 |

### P1 · 交互、无障碍与工程门禁

| ID | AC（可断言） | 验证方法 / 命令 | Owner |
|---|---|---|---|
| **AC-L4** | 七态（Default/Hover/Active/Focus/Loading/Disabled/Empty）无字母占位；Loading 短暂中性占位无 CLS；键盘 Tab 可达、focus-visible 切 `ExternalLink`；CTA 触控 ≥44px（D5 不回退） | W1021 `G5` 命令 5 + 探针 | 测试 |
| **AC-L5** | 浅/深双风格 + 14 套 `data-accent` 皮肤抽检 ≥3:1；`--muted-foreground`/`--muted` 皮肤不变；无黑块糊边 | W1021 `G6` + W978 §3 | 设计师 + 测试 |
| **AC-L6** | 双镜像逐字节一致、定向测试全绿、`no-letter` 守卫非伪（变异双向命中）、`check-no-raw-palette` 0 新增裸色/豁免，正常钩子推送 | W1021 §4 命令 1–4/7；`G7`/`V4`/`V5` | 前端 + 测试 |

## 5. 可执行验收命令（落地分支逐条实跑并贴 exit code）

```text
# ① 工程门禁（W1021 §4 命令 1–4/7）
node scripts/generate-web-mirror.mjs
node node_modules/.pnpm/typescript@6.0.3/node_modules/typescript/bin/tsc --noEmit -p apps/web/tsconfig.json
node node_modules/vitest/vitest.mjs run apps/web/test/design-system.test.ts apps/web/test/visual-image-radius-1216.test.ts apps/web/test/site-card.test.ts apps/web/test/layout-1218.test.ts
node scripts/check-no-raw-palette.mjs
node scripts/check-web-overlay.mjs

# ② 视觉实测与探针（W1021 §4 命令 5–6，7 屏 + signoff-lucide-probe.json）
# Playwright：D6 1440×2400、SGN-390-HERO/1280-HERO/390-CARDS/1280-HOVER/390-DARK/1280-DARK
# 断言：svg.lucide 存在、textContent===''、data-lucide 映射、stroke-width=1.5、borderRadius=0px、contrast>=3.0、scrollWidth<=clientWidth

# ③ 产品侧口径只读复核（211 并集，不重复统计）
node %TEMP%\w923-probe.mjs        # 基线 EXIT=0：icon_gap_208=208, desc_lt30=3206, desc_lt30_OR_icon_gap=3377
node %TEMP%\w923-filecheck.mjs    # 基线 EXIT=0：overlayMissing=3 webMissing=0 doubleMissing=0 → 208+3=211
```

**签收口径**：`PASS`（AC-L0..L6 全 PASS 且零 V0/V1/V2/V3/V4/V5 命中，设计师终签）/ `FAIL`（任一必过项 FAIL 或命任一票否决）/ `INCONCLUSIVE`（缺截图/探针 JSON、dev/CI 未跑通，**不得写通过**）。总判定与 W1021 §5 签收表合并归档，通过后解除 W695 D6 与 W889 V1 阻断；FAIL 退回前端，不合并、不部署。

## 6. 不修项边界（含「不做的代价」）

1. **不新增功能、不改导航路径与盒尺寸/padding**（W978 §1.2、W1021 G4）：只换兜底图形语义；代价=无。
2. **不把 lucide 兜底当成真实图标内容补齐**：211 并集仍由 W985 阶段 1（S1-A 3 缺文件、S1-B 162 黑猫）与阶段 2（S2-B 45 外链）按内容/数据线推进；代价=兜底期间用户看到中性通用图标，直到真实图标补齐。
3. **不重复统计 107/153/45/162/211**：107 作废、153 属种子侧、211 与 208 差在 3 个单树缺文件；代价=无。
4. **不新增色板/裸色/豁免，不回退 W966 直角规则**：只用既有 `text-muted-foreground`、`bg-muted/*`；代价=无。
5. **不在本单改组件、数据、库或生成物，不碰 W902/W923/W952/W970/W985/W1026 已产文档与干净树**：文件所有权锁；代价=需前端另单落地后再验收。
6. **不覆盖 W902 G1 中枢 502、W970 重试实现、V3/V4/V5 视觉单**：归外单，避免撞车；代价=详情页 28px 重试与裸色由既有 D2/D5 单消解。

## 7. 证据小节（引用路径与行号）

- 裁定 `deliverables/chief/V1字母图标兜底口径裁定-1225.md:3,8,10-13`：选项 B 已裁定、211 并集、字母徽标列 P1 缺陷并阻断 D6、另单由前端替换。
- W978 `deliverables/design/lucide兜底视觉规范与D6验收清单-1225.md`（`docs/dsh-lucide-fallback-spec-1225 @ 834cf766`，PR #1628）`:9-11,15-24,26-34,38-48,52-58,60-96,98-109`：三图标映射、尺寸/描边/token、浅最低 5.51:1 / 深最低 5.81:1 实算、D6/L-D6/L-FALLBACK/L-DARK 截图规格。
- W1021 `deliverables/design/lucide兜底落地视觉签收清单-1225.md`（`docs/dsh-lucide-signoff-1225 @ 79a1c903`，PR #1640）`:7-12,14-28,30-41,43-52,54-64,66-80`：G0–G7/V0–V5、7 屏绝对路径与 `signoff-lucide-probe.json`、签收表与流转。
- W985 `deliverables/product/内容治理季度路线图-1225.md`（PR #1629 @ `b3caa0119`）§3 阶段 2 S2-A；W1026 `内容治理W1至W12验收用例-1225.md`（PR #1642 @ `99ee6a07`）TC-04/C6。
- W888 `详情子站图标说明缺口-1225.md:11-24,26-38`；W890 `详情子站图标说明数据缺口-1225.md:60-71`；W889 `详情子站图标说明视觉缺口-1225.md:38-57,127-149,151-173`；W752 `图标字母兜底107清单核对-1221.md:4,8-21`。
- 口径基线（W923/W952 实跑 EXIT=0）：`node %TEMP%\w923-probe.mjs` → `active=6671, icon_gap_208=208, desc_lt30=3206, desc_lt30_OR_icon_gap=3377`；`node %TEMP%\w923-filecheck.mjs` → `overlayMissing=3 webMissing=0 doubleMissing=0`。
- 边界：只新增本文件，未改组件/数据/库/生成物、未提交推送、未调用 compress/acp_status。
