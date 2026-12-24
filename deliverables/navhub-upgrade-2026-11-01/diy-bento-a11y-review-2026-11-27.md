# DIY Bento 工作台｜视觉一致性与移动端适配 · 设计师验收

> 产出人：设计师（体验设计）｜日期：2026-11-27｜只读审计，未改产品代码
> 依据：`docs/DESIGN-SYSTEM.md`（§7 对比度配方、§2 状态矩阵、暗色红线）、
> `deliverables/navhub-upgrade-2026-11-01/phase2-ux-spec.md`（F3 触控基线 / F4 壁纸护栏 / P7 / V13）、
> `docs/TESTING-CONVENTIONS.md`（§4 a11y 门禁）。
> 证据标注：**按代码确认**＝源码行号；**门禁候选**＝需跑门禁确认；未跑浏览器实测的项目已注明。

## 总评（Verdict）

| 维度 | 判定 | 说明 |
|---|---|---|
| 视觉一致性（token 契约） | **有条件合格** | 主体走 L2 token；但卡片 alpha 突破 F4 护栏、存在裸 palette 候选违规 |
| 移动端布局 | **合格** | 容器宽度断点 + 4 列单列堆叠 + 容器查询，策略正确 |
| 触控 / a11y | **不合格** | 3 项阻断：alpha < 0.88、hover-only 操作、24–28px 触达 |

**总判定：不合格（阻断项修复后复验）。** 按硬约束「a11y 不达标就是不合格，不接受视觉优先妥协」，
视觉再统一也不能抵掉触控与对比度缺口。

---

## 一、做得对的部分（正面确认，勿在修复中破坏）

- **容器宽度断点而非 window**：`workspace-layout-v2.ts:141-158` 用 ResizeObserver 测父容器，
  lg=960 / md=640 / sm=0，侧栏展开收起不错位。
- **移动端单列堆叠策略正确**：`sm=4` 列，区块 `minW=4`（`workspace-layout-v2.ts:174-183`）
  使手机端每块占满整行；`bento-static-grid.tsx:74` grid-flow-dense 紧凑排版。
- **卡内响应式用容器查询**：`@md:grid-cols-2`（`bento-block-widgets.tsx:254`）、
  `@[420px]:col-span-2`（`bento-folder-card.tsx:89`）、`@sm:inline-flex`（:176）——
  按区块自身宽度而非视口响应，方向现代且正确。
- **拖拽与控件三层隔离**：`bento-workspace-canvas.tsx:425-430` `handle` 仅标题栏抓手，
  `cancel` 排除 button/a/input/select/卡片，`activeDragLayer` 全局互斥锁——
  控件可独立点击/聚焦，符合「单 tab stop」的交互隔离目标。
- **无 CLS 首帧**：SSR 默认 lg + `hasSettledMeasure` 下一帧才放开过渡（:198-203）；
  `content-visibility: auto` + `fixed-scroll` 性能护栏（`bento-static-grid.tsx:105-107`）。
- **可访问名齐全**：resize 手柄 `aria-label`（:439-440）、文件夹操作 `aria-label`
  （`bento-folder-card.tsx:118,128,224,232,250,297`）。

---

## 二、阻断项（必须修，否则不合格）

### B1｜卡片 alpha 突破 0.88 可读性下限 — 违反 DESIGN-SYSTEM §7 F4
- **证据**：`bento-block-widgets.tsx:76` `bg-card/85`（0.85）；
  `bento-folder-card.tsx:84` `bg-card/85`、`:263` 站点行 `bg-card/80`（0.80）。
- **依据**：`DESIGN-SYSTEM.md:157-163`「卡片不透明度下限 0.88，读写两端 clamp；
  卡片/玻璃面板底色 alpha ≥0.88」；`phase2-ux-spec.md:328` F4 同口径。
  写死的 `/85`、`/80` 绕过了 `--card-alpha` 注入的护栏。
- **改法**：统一用无 alpha 的 `bg-card`，或消费 `--card-alpha`（≥0.88）；
  站点行去掉 `/80`。不得引入新色值。
- **验收**：自定义壁纸（黑白测试图）+ 滑杆拉到最左，卡片标题/描述实测 ≥4.5:1。

### B2｜文件夹操作胶囊 hover-only，触屏不可达 — P7/V13 同类
- **证据**：`bento-folder-card.tsx:108` `opacity-0 … group-hover/card:pointer-events-auto
  group-hover/card:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100`。
- **分析**：键盘用户 Tab 可经 `focus-within` 显现（可用）；**触屏无 hover，且按钮初始
  `pointer-events-none`，没有可点的触发器 → 重命名/隐藏在触屏上完全不可达**。
- **改法**：`@media (hover:none)` 下强制 `opacity-100 + pointer-events-auto`，
  或把「重命名」常显为主操作。沿用 DESIGN-SYSTEM §2 hover 态标准，不改 token。
- **验收**：触屏仿真（hasTouch）首次进入未 hover 时可见至少 1 个文件夹操作。

### B3｜触控目标 24–28px，低于 44px 基线（连 F3 的 36px 都不到）
- **证据（按代码确认）**：
  - `bento-folder-card.tsx:119,129` `h-6 w-6`（24px）胶囊按钮；`:298` `h-6`（24px）移出；
    `:231,251` `h-7 w-7`（28px）保存/关闭。
  - `bento-block-widgets.tsx:116` `h-6`（24px）检查按钮。
  - `diy-drag-kit.tsx:1015` `h-7 w-7`（28px）拖拽手柄。
  - `bento-workspace-canvas.tsx:402` resize 手柄 `w-6 h-6`（24px，靠 CSS after 伪元素扩区，**需实测**）。
- **依据**：`phase2-ux-spec.md:271` F3 触达 `h-9 w-9`（36px）起步；44px 为平台 HIG / WCAG 2.5.5 AAA。
- **改法**：移动端交互按钮提到 `h-9 w-9`（36px）起步，理想 `h-11 w-11`（44px）；
  拖拽/resize 手柄扩大伪元素命中区到 ≥36px。只改尺寸类，不动配色。

---

## 三、重要项（应修，不阻断发布但影响体验分）

| # | 问题 | 证据 | 改法 |
|---|---|---|---|
| I1 | 可见中文 11px < 12px 基线 | `bento-folder-card.tsx:178` 描述 `text-[11px]`；`bento-block-widgets.tsx:287` 热榜链接；`bento-block-inspector.tsx` 多处按钮 `text-[11px]` | 可见文案改 `text-xs`（12px）；仅 mono 数字徽章留 `text-[10px]` 并写白名单 |
| I2 | 焦点环局部弱化 | `bento-folder-card.tsx:144` `focus-visible:ring-primary/50`（透明度变体） | 去掉局部覆盖，走全局 `:focus-visible`；`--ring` 浅色 4.93:1 已达标 |
| I3 | 视觉顺序可能≠DOM 顺序 | `bento-static-grid.tsx:74` `grid-flow-dense` + RGL `verticalCompactor` | dense 重排会打乱 Tab 顺序；键盘走查确认，必要时关 dense 或让 DOM 顺序跟随布局 |
| I4 | 裸 palette 候选违规（门禁核验） | `bento-block-widgets.tsx:245` `text-orange-500`；`diy-drag-kit.tsx:783` `bg-rose-600 … text-white`；`home-diy-share-confirm-dialog.tsx:98` `text-violet-500` | 换 L2 token（`text-primary` / `text-destructive-text`）；跑 no-raw-palette / a11y-contrast 门禁确认 |
| I5 | 断点注释与实现矛盾 | `workspace-layout-v2.ts:143` 注释「sm=0（4列单列）」，但 `WORKSPACE_GRID_COLS.sm=4` | 注释改为「sm=4 列，手机端由 minW=4 形成单列堆叠」 |

---

## 四、移动端适配补强建议（不改变现有布局策略）

1. **触屏优先的操作可见性**：B2 落地后，文件夹「重命名 / 隐藏」在 hasTouch 下常显；
   桌面仍走 hover 微反馈，保持 §2 状态矩阵。
2. **嵌套滚动防陷阱**：`fixed-scroll` 区块 `overflowY:auto`（`bento-static-grid.tsx:103`）
   在手机上与页面滚动叠加，建议给滚动容器 `overscroll-behavior: contain` 与可感知的滚动条。
3. **resize 手柄在 ≤4 列禁用**：`bento-workspace-canvas.tsx:383` 已 `totalCols > 4` 才开放 resize，
   即手机端不可缩放区块——**方向正确，保持**；只修手柄命中区（B3）。
4. **浮层在窄屏**：文件夹 popover `max-w-md p-4`（`bento-folder-card.tsx:203`）在 375px 下
   需确认左右留白 ≥16px；`grid-cols-2`（:257）在 375px 可能偏挤，建议 sm 档降为 1 列。
5. **键盘/读屏回归**：跑 field-names / keyboard-activation / nested-interactive / a11y-contrast / design-system
   五个门禁（见 `TESTING-CONVENTIONS.md:56-61`），重点看 B2 修复后是否引入 nested-interactive。

---

## 五、复验命令（修复后）

```bash
node node_modules/vitest/vitest.mjs run \
  apps/web/test/field-names.test.ts \
  apps/web/test/nested-interactive.test.ts \
  apps/web/test/keyboard-activation.test.ts \
  apps/web/test/a11y-contrast.test.ts \
  apps/web/test/design-system.test.ts
# 设计系统门禁 no-raw-palette（若仓库有对应脚本，按 scripts/ 下实际名字执行）
```

> 本轮未跑浏览器实测；B1 的壁纸对比度、B3 的 getBoundingClientRect 触达、
> I3 的 Tab 顺序需在修复后由前端/QA 在 375 / 768 / 1440 三档复测。
