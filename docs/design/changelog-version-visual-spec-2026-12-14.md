# 更新日志（/changelog）视觉与交互规范 · 版本号展示

> 设计师交付 · 2026-12-14 · 文字级规范（前端可直接照类名实现）
> 上游契约：[SPEC-更新日志-2026-12-14.md](../specs/SPEC-更新日志-2026-12-14.md)（契约已冻结，§3.5–3.9、§4、AC-C10..C18）
> 需求追加（2026-12-14）：更新日志要显示「更新版本号」。本规范覆盖：顶部当前版本徽章、每个更新日的版本号标签、版本号与时间线的层级关系、移动端与深色模式表现。
> 现状核对时点：2026-12-14（HEAD 见 SPEC；页面 `/changelog` 尚未实施，本规范为实施前冻结稿）。

## 一、现状实态（带 file:line，供复验）

| 项 | 现状 | 证据 |
|---|---|---|
| `/changelog` 路由 | **尚不存在**（SPEC 列为新增，状态【待实现】） | `Test-Path apps/web-overlay/src/app/changelog` → `False`；`apps/web-overlay/src/app` 目录无 `changelog` |
| 页脚入口 | 第二组 `<ul>` 末尾为「导入书签」，**无「更新日志」链接**；页脚共 18 个 `<li>`、18 处 `min-h-9` | [footer.tsx:59-72](../../apps/web-overlay/src/components/footer.tsx#L59-L72)、[footer.tsx:71](../../apps/web-overlay/src/components/footer.tsx#L71)；正则计数 `18 / 18` |
| 页脚底垫与挂件安全区 | 三段底垫（`pb-[calc(7rem…)]`、`min-[640px]:max-[1024px]:pb-[calc(6rem…)]`、`lg:pb-[calc(6rem…)]`）被守卫钉死，**不得改动** | [footer.tsx:41](../../apps/web-overlay/src/components/footer.tsx#L41)、[plugin-market-touch-footer.test.ts:122-124](../../apps/web-overlay/test/plugin-market-touch-footer.test.ts#L122-L124) |
| 页脚守卫约束 | `aria-label="页脚导航"` 在位、`<ul>` ≥2、`min-h-9` ≥15、禁止 `min-h-6`、footer 不得含 `/compare` | [mobile-touch-targets.test.ts:117-121](../../apps/web-overlay/test/mobile-touch-targets.test.ts#L117-L121)、[compare-page-guard.test.ts:71](../../apps/web-overlay/test/compare-page-guard.test.ts#L71) |
| 版本号现状来源 | 根 `package.json:4` = `0.1.0`；`NAVHUB_APP_VERSION = "0.1.0"`；仓库**无 `v*` SemVer tag**（仅 `pre-upgrade-20261019`、`wip/2026-11-08` 两个非版本 tag） | [package.json:4](../../package.json#L4)、[plugin-manifest.ts:24](../../packages/core/src/plugin-manifest.ts#L24)；`git tag` 输出 |
| 版本号契约（已冻结） | 格式 `^\d+\.\d+\.\d+$`；唯一事实源根 `package.json.version`；`releases[]` 连续区间、一天只属一个版本、一版本可覆盖多天；`days[].version` 非空、无区间回退 `currentVersion`；页面不显示预发布/build 元数据 | SPEC §3.5–3.7（L204–246）；AC-C10/C11/C12 |
| 页面结构契约（已冻结） | 顶部 `h1` + 当前版本 `v{currentVersion}` + 统计总览；按天倒序时间线，每日 `<section aria-labelledby>`、`<time datetime>`、`v{day.version}` 徽标、当天条数、摘要（可缺省不渲染）；组序 新增→修复→优化→安全→其他（other 原生 `<details>` 默认折叠）；标题层级 h1→h2(日期)→h3(分组) | SPEC §3.9（L275–292）、§4（L307–322） |
| 体积预算（已冻结） | 默认视图最近 7 个活跃日，新增 HTML ≤160 KB；月视图 ≤640 KB；首屏 JS 落 `default` 档 ≤1,270,784 B；**不新增客户端组件/图表库/日期库** | SPEC §3.9（L279–283） |
| 现有视觉语言（可复用） | 玻璃卡 `glass-surface rounded-2xl border-border/80 shadow-xs`；圆形 pill 徽章 `rounded-full border border-primary/20 bg-primary/10 px-1.5 … text-primary`；页脚链接 `inline-flex min-h-9 items-center rounded-md px-2.5 py-1.5 transition-colors hover:text-foreground`；`EmptyState`「图标 + 一句解释 + 一个主行动」；文档型页宽 `max-w-5xl mx-auto` | 模板见 [bookmark-importer.tsx:1832](../../apps/web-overlay/src/components/bookmark-importer.tsx#L1832)、[footer.tsx:62](../../apps/web-overlay/src/components/footer.tsx#L62)、[footer.tsx:68](../../apps/web-overlay/src/components/footer.tsx#L68)、[empty-state.tsx:102-111](../../apps/web-overlay/src/components/ui/empty-state.tsx#L102-L111)、[page-shell.tsx:32](../../apps/web-overlay/src/components/page-shell.tsx#L32) |
| 版本号已存在的同类版式（只作语言参考，**不复用逻辑**） | 插件版本时间线：`font-mono text-sm font-bold text-foreground` 的 `v{x}` + 「当前最新上架」pill；时间线竖线 `before:bg-border/60`、节点图标；每日简报历史：`rounded-xl border bg-card p-4` 卡片 + `<time dateTime>` | [plugin-version-timeline.tsx:330](../../apps/web-overlay/src/components/plugins/plugin-version-timeline.tsx#L330)、[:350](../../apps/web-overlay/src/components/plugins/plugin-version-timeline.tsx#L350)、[:358-359](../../apps/web-overlay/src/components/plugins/plugin-version-timeline.tsx#L358-L359)、[:362](../../apps/web-overlay/src/components/plugins/plugin-version-timeline.tsx#L362)；[brief-timeline.tsx:55-60](../../apps/web-overlay/src/app/brief/brief-timeline.tsx#L55-L60) |

## 二、Design Tokens 与对比度实测

只允许引用既有语义 token（不新增色板、不写裸 palette 类；否则 `scripts/check-no-raw-palette.mjs` 拦截，且不追加豁免）。

相关 token 定义位置（[globals.css](../../apps/web-overlay/src/styles/globals.css)）：浅色 `--background/--foreground/--card` :306-308、`--primary/--primary-foreground` :312-313、`--muted` :320、`--muted-foreground` :323、`--success` :336、`--success-foreground` :337、`--border` :361、`--border-strong` :365、`--ring` :367；深色 :460-474、:484、:497、:501-502。`glass-surface` :781（`background-color: hsl(var(--card) / 0.88)`、`backdrop-filter: blur(14px)`、`border-color: hsl(var(--border) / 0.6)`）。

对比度实测（独立脚本 [contrast-check.mjs](../../.workbuddy/ui-review/changelog/contrast-check.mjs)，HC 相对亮度公式；运行：`node .workbuddy/ui-review/changelog/contrast-check.mjs` → **28 组，FAIL=0，exit 0**）：

| 用途（本页） | 前景 / 底色（语义类） | 浅色 | 深色 | 判定 |
|---|---|---|---|---|
| 正文/提交标题 | `text-foreground` / `bg-background` | 19.90:1 | 19.05:1 | PASS |
| 次要说明/元信息 | `text-muted-foreground` / `bg-card` | 6.05:1 | 7.77:1 | PASS |
| 版本号文本（中性底） | `text-foreground` / `bg-muted` | 18.11:1 | 14.25:1 | PASS |
| 版本号文本（卡片底） | `text-foreground` / `bg-card` | 19.90:1 | 19.05:1 | PASS |
| **顶部当前版本徽章** | `text-primary-foreground` / `bg-primary` | 16.96:1 | 16.96:1 | PASS（7 皮肤 pill 注释见 globals.css:937/945/952 ≥4.69:1） |
| **每日版本标签** | `text-foreground` / `bg-muted` | 18.11:1 | 14.25:1 | PASS |
| 最新/已发布标签 | `text-success-foreground` / `bg-success/10`（卡片底） | 5.07:1 | 9.30:1 | PASS |
| 页脚次要文字 | `text-muted-foreground` / `bg-muted/10` | 5.99:1 | 7.63:1 | PASS |
| 链接文字 | `text-link` / `bg-background`（默认皮肤 `--link` 与 `--primary` 同值） | 17.72:1 | 19.05:1 | PASS（多皮肤改用 `text-link` 而非 `text-primary`，见 globals.css:314-316） |
| 焦点环 | `--ring` / `bg-background` | 4.93:1 | 13.46:1 | PASS（≥3:1） |
| 控件边界 | `border-border-strong` / `bg-background` | 3.22:1 | 3.17:1 | PASS（≥3:1） |
| 装饰性分隔线 | `border-border` / `bg-background` | 1.27:1 | 1.34:1 | **EXEMPT**（DESIGN-SYSTEM §7：装饰边框非内容元素，维持 `border-border`，不加重） |

结论：**版本号的所有文字组合在浅/深色均 ≥4.5:1；不得使用 `text-primary` 作 12px 文字（多皮肤 8/14 格不达标，见 globals.css:314-316），版本号文字只用 `text-foreground`（中性底）或 `text-primary-foreground`（实底 primary 徽章）。**

## 三、页面信息架构与版本号层级

### 3.1 桌面（≥1024px）

```
┌─ Container（max-w-5xl 文档档，mx-auto）────────────────────────────┐
│  h1 更新日志                                 [ ● 当前版本 v0.1.0 ]  │ ← 顶部版本徽章（实底 primary，唯一强强调）
│  一句说明（text-sm text-muted-foreground，可选）                     │
│  ┌────────┐ ┌────────┐ ┌──────────────┐ ┌────────┐ ┌────────────┐  │ ← 统计总览（数字卡，字段顺序冻结）
│  │总提交数│ │活跃天数│ │起止日期       │ │当前版本│ │类型分布/月趋势│  │
│  └────────┘ └────────┘ └──────────────┘ └────────┘ └────────────┘  │
│  ── 时间线（按天倒序）────────────────────────────────────────────  │
│  2026-12-14  [v0.1.0]  12 条更新                                    │ ← h2 日期 + 每日版本标签（次级 tag）
│    摘要段落（text-sm text-foreground）／无摘要则不渲染              │
│    h3 新增 (n)                                                      │
│      abc1234  提交标题…（text-sm text-foreground，可断词）          │
│    h3 修复 (n) …   h3 优化 / 安全 / 其他（<details> 折叠）           │
│  2026-12-13  [v0.1.0]  8 条更新                                     │
│    …                                                                │
│  ── 更早的更新 ──                                                   │
│  [ 2026-12 ] [ 2026-11 ] [ 2026-10 ]      ← 月份链接（<a>，44px 热区）│
└────────────────────────────────────────────────────────────────────┘
```

### 3.2 移动端（390px / 360px / 320px）

```
┌─ 屏宽 390（Container px-3 → 12px，内容 366px）──────────┐
│ 更新日志                                  │
│ [ ● 当前版本 v0.1.0 ]                     │ ← 换到 h1 下一行，左对齐，不与标题挤一行
│ ┌──────────┐ ┌──────────┐                │ ← 统计卡 2 列
│ │ 总提交数  │ │ 活跃天数  │                │
│ └──────────┘ └──────────┘                │
│ ┌────────────────────────┐               │ ← 起止日期 col-span-2（单行放得下）
│ │ 起止日期 2026-10-12 → 2026-12-14      │
│ └────────────────────────┘               │
│ ┌──────────┐ ┌──────────┐  …             │
│ 2026-12-14  [v0.1.0]  12 条更新           │ ← 日期与版本标签同一行；不够则版本标签整体换行（whitespace-nowrap 不被拆）
│ 摘要…                                     │
│ h3 新增 (n) → 行：abc1234 标题（break-words）│
│ 更早的更新：月份链接 44px 热区             │
└───────────────────────────────────────────┘
```

### 3.3 版本号与时间线的层级关系（冻结口径）

1. **版本号是「发布区间标签」，不是「每天一个新版本」**。SPEC §3.7：一天只属一个版本、一个版本可覆盖多天，当前 `0.1.0` 覆盖 2026-10-12..2026-12-14（62 个活跃日）。因此**不在每天渲染「新版本」大标题，也不为版本区间画分隔 banner**——每日 h2 头只挂次级版本标签，顶部只强调一次「当前版本」。
2. **视觉层级（从强到弱）**：
   - L1 顶部当前版本徽章：实底 `bg-primary text-primary-foreground`，页面唯一强调级版本元素；
   - L2 统计总览「当前版本」字段：普通文本 `font-mono text-foreground`，不再放第二枚实底徽章（避免与顶部抢层级）；
   - L3 每日版本标签：中性 `bg-muted text-foreground` 描边 pill，`text-xs` mono；
   - L4 日期、条数、摘要、分组、提交行按 DESIGN-SYSTEM 常规文本层级，不给版本号更高权重。
3. **文案格式**：一律 `v{version}`（小写 v 无空格，如 `v0.1.0`）；`font-mono tabular-nums whitespace-nowrap`；**不截断、不拆行、不缩写**（三位都必须显示，禁止只显示 `0.1`）。版本号区不放 `aria-hidden`，因为它是内容。
4. **同版本跨天**：连续多天显示相同 `v{x.y.z}` 是正确表现，不折叠、不省略；若未来进入新版本区间，仅文本变化，样式/尺寸/位置不变（零布局跳动 CLS）。
5. **无版本/缺区间**：SPEC §3.7 已规定生成期回退 `currentVersion`，`days[].version` 非空；页面**永不渲染空徽章**，也不显示占位 `v?`。

## 四、顶部当前版本徽章（规范）

位置：`h1` 同行右侧（`flex flex-wrap items-center justify-between gap-x-3 gap-y-2`）；移动端自动换到第二行左对齐（不靠绝对定位，避免 320px 溢出）。

```tsx
{/* 顶部当前版本徽章 · 唯一强调级版本元素 */}
<span
  className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-primary/20 bg-primary px-3 py-1 font-mono text-xs font-bold tabular-nums text-primary-foreground whitespace-nowrap"
>
  <span className="font-sans text-xs font-medium">当前版本</span>
  <span>v{currentVersion}</span>
</span>
```

- 尺寸：高约 26px（`text-xs` 12px + `py-1` 4px×2 + 边线）；触控非交互、**不可聚焦**（用 `<span>` 不用 `<button>`）；
- 字重：中文标签 `font-sans` + `font-medium`；数字 `font-mono font-bold`。**中文 12px 下限**（DESIGN-SYSTEM §8.1），不得为了塞进一行降到 10px；
- 圆角：`rounded-full`（全站 pill 语言，见 footer.tsx:62）；
- 背景实底 `bg-primary` 而非 `bg-primary/10`：顶部要求「显眼」，实底是 7 皮肤下 `--primary` 的唯一达标用法（globals.css:937/945/952 的 pill 注释）；默认浅/深实测 16.96:1；
- 禁止：把徽章做成链接、加动画脉冲、加 `shadow` 浮起、加 `animate-pulse`（首屏静态信息，勿制造假动态）。

## 五、每日版本号标签（规范）

位置：每日 `<section>` 的头部行，紧邻 `<time>` 之后；**不放进 h2 内**（保持 h2 文本为日期，方便 `aria-labelledby` 指向）；行结构：

```tsx
<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
  <h2 className="text-base font-semibold text-foreground">
    <time dateTime={day.date}>{day.date}</time>
  </h2>
  <span className="inline-flex shrink-0 items-center rounded-full border border-border/80 bg-muted px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-foreground whitespace-nowrap">
    v{day.version}
  </span>
  <span className="text-xs text-muted-foreground">{day.count} 条更新</span>
</div>
```

- `text-xs` 12px、`font-mono tabular-nums`：符合 DESIGN-SYSTEM §8.2「版本号属 mono 数字白名单」，但本规范**仍用 12px**（不使用 10px），窄屏可读优先；
- 描边 `border-border/80` 属装饰性边界（依据 §7 豁免不计 3:1），信息由 `bg-muted` + 文字承载；
- 当前版本日（`day.version === currentVersion`）**不额外加「最新」徽章**——顶部徽章已表达当前版本；如后续要区分，仅允许加 6px 圆点 `bg-success` 并配 `aria-label`，不得新增彩色级联（待产品确认，非本单必需）；
- 摘要缺失：按 SPEC §4 `day.summary === null` 不渲染摘要块，不留占位灰条；版本标签照常显示；
- 空态：`days.length === 0` 顶部统计为 0、正文 `EmptyState`（见 §七）；**不渲染任何空版本徽章**。

## 六、组件状态矩阵（七态齐全）

更新日志页是静态 SSR 页面：**版本徽章为纯展示（span）**，可交互元素只有页脚入口链接、月份链接、「返回最近更新」、`<details>` 摘要、以及站点全局顶栏（不属本页）。状态按元素分别冻结：

| 状态 | 顶部当前版本徽章（span） | 每日版本标签（span） | 页脚「更新日志」链接 | 月份/返回链接 | 判定标准 |
|---|---|---|---|---|---|
| Default | `bg-primary text-primary-foreground` | `bg-muted text-foreground` | `text-muted-foreground`（与现有页脚一致） | `text-link`，`min-h-11` | 基线外观 |
| Hover | 不变（非交互） | 不变（非交互） | `hover:text-foreground` | `hover:underline` `hover:text-link` | 桌面 hover 微反馈（`--duration-fast` 120ms） |
| Active | — | — | `active:text-foreground`（可选，不改变尺寸） | `active:text-link`（可选） | 有可感知按下态，不用 `scale` 引起抖动 |
| Focus | 不适用（不可聚焦） | 不适用（不可聚焦） | 全局 `:focus-visible`：`outline: 2px solid hsl(var(--ring)); outline-offset: 2px` | 同左 | 禁止 `outline-none` 裸奔；`forced-colors: active` 自动换 `Highlight`（globals.css:214-228） |
| Loading | 无（静态 SSR，不出现「加载中」/骨架） | 无 | 无 | 无 | 页面切换为整页导航，无客户端 loading 态（SPEC §4 加载态） |
| Disabled | 不适用 | 不适用 | 不适用 | 不适用 | 本页无禁用交互；不得用 disabled 伪装空态 |
| Empty | 不渲染假版本徽章 → `EmptyState` 三件套（图标+解释+主行动） | 不渲染 | 仍可点击（页脚不受影响） | 不渲染月份 | 空态文案「暂无更新记录」，行动「回首页」；不白屏不报错（SPEC §4 空态） |

补充：降级/损坏态（`changelog.json` 缺失或非法）由加载函数抛错走站点 `error.tsx`（SPEC §4），**不静默渲染空列表**；非法 `?month=` 回退默认视图并在统计下方给提示「未找到该月记录，已显示最近更新」（`role="status"`，`text-xs text-muted-foreground`）。

## 七、空态与提示（复用既有样板）

- 空态：复用 `EmptyState`（[empty-state.tsx:102-115](../../apps/web-overlay/src/components/ui/empty-state.tsx#L102-L115)）：`icon` 语义图标 + `title="暂无更新记录"` + 一句解释 + `action`「回首页」按钮；`iconTone="muted"`；
- 非法 month 提示：`role="status"` + `aria-live="polite"`，`text-xs text-muted-foreground`（6.05/7.77 PASS），不用 toast、不自动跳转；
- 不引入「加载中」骨架：这是静态 SSR 页面，骨架反而制造假加载（SPEC §4 加载态冻结）。

## 八、响应式与触控

| 视口 | 布局 | 版本号表现 |
|---|---|---|
| ≥1440（桌面） | `Container`（最大 `--breakpoint-2xl`）+ 内容文档宽 `max-w-5xl mx-auto`（PageShell `doc` 档，[page-shell.tsx:32](../../apps/web-overlay/src/components/page-shell.tsx#L32)）；h1 与顶部徽章左右两端对齐 | 顶部徽章 12px mono；每日标签 12px mono；不换行 |
| 768–1023（平板） | 统计卡 `sm:grid-cols-3`；h1 与徽章同行 | 同上 |
| 390–767（手机） | 容器左右 12px（`px-3`）；统计卡 `grid-cols-2`，起止日期 `col-span-2`；h1 与徽章允许换行（`flex-wrap`） | 徽章换行到 h1 下方左对齐；`whitespace-nowrap` 保证 `v0.1.0` 完整；每日标签随日期同行、空间不足整枚换行 |
| 320–359（窄屏） | 同一移动端布局；不允许横向滚动（`overflow-x: clip` 已有）；提交标题 `min-w-0 break-words` | 不缩字号（最小值 12px）；不截断版本号；统计卡数字 `tabular-nums` |

触控与键盘：
- 月份链接 / 「返回最近更新」：`inline-flex min-h-11 min-w-11 items-center justify-center px-3 text-xs`（44px，WCAG 2.5.5）；
- 页脚「更新日志」：严格按 SPEC §3.9 冻结类的 `inline-flex min-h-9 items-center rounded-md px-2.5 py-1.5 transition-colors hover:text-foreground`（36px，页脚守卫 `min-h-9 ≥15` 锁定；**现状 36px 低于 44px 推荐值，属全站页脚遗留项，不在本单改动**，记入待办）；
- `<details><summary>`：summary 本身为触控目标，补 `min-h-11`（`flex items-center`），键盘 Enter/Space 原生可展开；
- 键盘漫游顺序：skip link → 站点顶栏 → 主内容（h1/统计/时间线）→ 月份链接 → 页脚；`main id="main-content"` 必须存在（SPEC AC-C15）；
- Tab 可见：不覆盖全局 `:focus-visible`；`<details>` 展开后新出现的行无需 `tabindex`（非交互文本）。

动效：本页**不新增动画**；仅月份/返回链接 hover 过渡用 `transition-colors`（已有 `--duration-fast: 120ms`、`--ease-out`，globals.css:439-442）；`reduced-motion.css:21-35` 已全局把时长压到 0.01ms，无需逐组件处理。

## 九、深色模式、高对比与 forced-colors

- 全部颜色走语义 token（`bg-primary` / `text-primary-foreground` / `bg-muted` / `text-foreground` / `text-muted-foreground` / `text-link` / `border-border` / `bg-success/10` / `text-success-foreground`），**零 `dark:` 硬编码、零裸 palette**；暗色自动随 `--primary`（近白，globals.css:468）与 `--muted-foreground`（:474）切换；
- 实测暗色：顶部徽章 16.96:1、每日标签 14.25:1（浅色 18.11:1）、正文 19.05:1、次要 7.77:1；全部 ≥4.5:1；
- 玻璃卡（若统计卡使用 `glass-surface`）：`bg-card/0.88` 对默认浅/深同为 card 色，`muted-foreground` 6.05/7.77 PASS；壁纸场景由 `--card-alpha` 夹取 ≥0.88 兜底（DESIGN-SYSTEM §7）；**版本徽章必须用不透明 `bg-primary`/`bg-muted`，不得压在玻璃/壁纸上用透明度变体**；
- 高对比模式（`data-high-contrast="on"`）：全局规则会去掉 backdrop-blur、用实底替换透明度（globals.css:655+），本页样式天然兼容；不得写 `text-muted-foreground/80` 这类透明度变体（全站禁用，DESIGN-SYSTEM §7）；
- `forced-colors: active`：背景色被系统剥离时文字仍在（徽章是文字不是图形符号），焦点环由全局 `outline: 2px solid Highlight` 接管（globals.css:224-228）；不额外写 `forced-color-adjust: none`。

## 十、无障碍与语义

- 标题层级：`h1`（更新日志）→ `h2`（每日日期）→ `h3`（五组分类）；不跳级、不把版本号做成 heading；
- `<time dateTime="YYYY-MM-DD">` 原值输出（日期即内容，不进标题文案）；
- 版本号 `font-mono` 仅视觉；读屏文本为 `v0.1.0`，无需 `aria-label` 重复；
- 摘要/提交标题：纯文本转义，**禁止 `dangerouslySetInnerHTML`**（SPEC §3.9）；`<code>` 7 位短 sha 前不加 `#`；
- 月份分组链接用 `<a href="/changelog?month=YYYY-MM">`（整页导航，SPEC §4），不包在 `<button>` 里做客户端切换；表格化无、无图表库；
- 页面不得 `robots: { index: false }` 无条件屏蔽（SPEC AC-C15）。

## 十一、页脚入口规范

- 位置：`apps/web-overlay/src/components/footer.tsx` 第二组 `<ul>`（探索与工具）**末尾**、「导入书签」之后（[footer.tsx:71](../../apps/web-overlay/src/components/footer.tsx#L71) 后）；
- 结构（逐字按 SPEC §3.9 FR-3.9 行，勿改类名顺序，守卫按键名计数）：

```tsx
<li><Link href="/changelog" prefetch={false} className="inline-flex min-h-9 items-center rounded-md px-2.5 py-1.5 transition-colors hover:text-foreground">更新日志</Link></li>
```

- 回归约束：`<li>` 18 → 19、`min-h-9` 18 → 19（守卫阈值 ≥15，仍过）；`aria-label="页脚导航"`、两个 `<ul>`、无 `min-h-6`、不含 `/compare` 与 `/pub`（注释也不得出现）不变；页脚三段底垫 `pb-[calc(7rem…)]` / `min-[640px]:max-[1024px]:pb-[calc(6rem…)]` / `lg:pb-[calc(6rem…)]` 一字不改；
- 文案：仅「更新日志」四字（≤12px 中文需 `text-xs`，页脚整体 `text-xs` 已满足，见 footer.tsx:50）。

## 十二、验收清单（前端落地后逐条贴证据）

| # | 验收点 | 方法 |
|---|---|---|
| D1 | `/changelog` 路由存在、`main id="main-content"`、非客户端组件 | `Test-Path` + grep `id="main-content"`；`page.tsx` 无 `'use client'` |
| D2 | 顶部有且仅有 1 枚实底 `bg-primary` 当前版本徽章，文本含 `v{currentVersion}` | 浏览器 DOM `document.querySelectorAll('span.bg-primary')` 计 1；读 `textContent` 含 `v0.1.0` |
| D3 | 每个更新日（最近 7 个活跃日）各含 1 枚 `v{day.version}` 标签 | DOM `section h2 + span.font-mono`；与 `changelog.json` 的 `days[i].version` 逐日相等 |
| D4 | 所有版本标签 `font-mono tabular-nums whitespace-nowrap`，无截断/换行断字 | `getComputedStyle(el).whiteSpace === 'nowrap'`、`fontFamily` 含 mono；`el.scrollWidth <= el.clientWidth + 1` |
| D5 | 390/360/320 无横向溢出；顶部徽章换行后左对齐；统计卡移动端 2 列、起止日期跨 2 列 | Playwright 截图 + `document.documentElement.scrollWidth <= innerWidth` |
| D6 | 浅/深色对比度与 §二表一致（关键 4 组 ≥4.5:1） | `node .workbuddy/ui-review/changelog/contrast-check.mjs` → `RESULT: 28 组，FAIL=0`，exit 0 |
| D7 | 无裸 palette：changelog 页面/相关组件零 `text-(red|blue|…)-[0-9]` 等 | `node scripts/check-no-raw-palette.mjs` exit 0 |
| D8 | 页脚入口位置（第二组末尾）、不回归守卫 | `node node_modules/vitest/vitest.mjs run apps/web/test/mobile-touch-targets.test.ts apps/web/test/compare-page-guard.test.ts apps/web/test/plugin-market-touch-footer.test.ts` 全绿（镜像测试须先 `generate-web-mirror`） |
| D9 | 键盘焦点可见、Tab 顺序、`<details>` 原生展开 | Playwright `Tab` 漫游 + `getComputedStyle(:focus-visible).outlineStyle === 'solid'` |
| D10 | 首屏预算不超：默认视图新增 HTML ≤160 KB、月视图 ≤640 KB、首屏 JS ≤1,270,784 B | 构建产物实测（`du`/字节计数）与 `scripts/check-bundle-budget.mjs` |
| D11 | `reduced-motion` 下无动画；高对比/forced-colors 文字仍可读 | DevTools emulate `prefers-reduced-motion: reduce`、`forced-colors: active` |
| D12 | 空态：`days.length === 0` 时显示 EmptyState 文案「暂无更新记录」，不渲染空版本徽章 | 临时夹具/单测（不改生成物） |

> 实测前须同步镜像：`node scripts/generate-web-mirror.mjs` 后跑 `apps/web/test/...`（测试运行时读 `apps/web` 镜像，见 AGENTS.md）。

## 十三、证据与受阻说明（诚实标注）

**本规范是实施前冻结稿**，`/changelog` 尚未落地，因此没有页面截图。证据状态分三类：

1. **源码级现状（已实读）**：见 §一全部 `file:line`；行号以本文件成稿时（2026-12-14）的 `apps/web-overlay` 为准，实施时行号漂移不构成契约变更；
2. **程序化对比度（已实跑）**：
   ```
   > node .workbuddy/ui-review/changelog/contrast-check.mjs
   RESULT: 28 组，FAIL=0
   EXIT=0
   ```
   脚本内 token 值与行号注释见 [contrast-check.mjs](../../.workbuddy/ui-review/changelog/contrast-check.mjs)；装饰分隔线两项标 `EXEMPT`，未计入 FAIL（依据 DESIGN-SYSTEM §7「装饰性卡片边框继续 `--border`，不要为『看得见』一律加重」）；
3. **截图取证受阻**：本机 `http://127.0.0.1:3000/algorithms` 探测返回超时（此前同端口返回 500），且沙箱下 Playwright 启动 Chrome 报 `spawn EPERM`；**无可用运行页面 → 截图待页面实施后补**。实施落地后必须按 §十二 D4–D6 补 1440/390/360/320 浅/深色截图，存 `.workbuddy/ui-review/changelog/`，不得以本文字规范冒充实测走查。

## 十四、不做清单（设计边界）

- 不新增色板 / 不新增 token / 不新增组件库依赖 / 不加图表库（SPEC §5）；
- 不做「每天一个新版本」的版本分隔 banner、不做版本时间轴单独 tab、不做版本对比页；
- 不给版本号加动画、不加 badge 呼吸光效、不把徽章做成可点击链接（版本不可筛选，点它无目标）；
- 不改页脚底垫、不改页脚守卫阈值、不改插件市场的 `plugin-version-timeline.tsx`（SPEC §5）；
- 不把 `NAVHUB_APP_VERSION` 的同步逻辑塞进前端页面（唯一事实源与 `--check` 归生成器，见 SPEC §3.6）；
- 不修改生成物 `changelog.json`、不改他人目录；本单只交付规范文本 + 对比度脚本。

## 十五、待办（转前端 / 测试，不属设计越界实施）

- [ ] 版本号来源 = 根 `package.json.version`（SPEC §3.6 方案 A，已冻结；非本稿拍板）
- [ ] 落地后补截图与 §十二 D1–D12 实测证据
- [ ] 页脚 36px（`min-h-9`）触控目标低于 44px 是既有守卫口径，若未来统一提升到 44px 需同步改 `mobile-touch-targets.test.ts` 与 `plugin-market-touch-footer.test.ts`（另开单）
- [ ] `docs/specs/README.md` 登记 `SPEC-更新日志-2026-12-14.md`（架构师/文档职责，本稿不越界改）
