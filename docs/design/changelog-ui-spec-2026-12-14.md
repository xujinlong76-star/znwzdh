# 更新日志（/changelog）UI 规范 · 整合版（2026-12-14）

> 设计师交付｜状态：规范冻结，前端按本文件类名与像素实施
> 上游契约：[SPEC-更新日志-2026-12-14.md](../specs/SPEC-更新日志-2026-12-14.md)（架构师冻结：§3.1–3.9、§4、AC-C1..C18）
> 总裁定（山羊胡网总管 2026-12-14）：版本号来源 = **A（changelog 数据模型加 `version` 字段，能表达一天多版本）**；「更新日志」入口插入页脚第二组末尾（「导入书签」之后），不动任何既有顺序。
> 取证时点：2026-12-14 22:40–23:00（本机 `C:\Users\88\Desktop\web\源码镜像`）。本文件整合并取代同日《changelog-version-visual-spec-2026-12-14.md》的版本号视觉部分，其余章节为总管指定交付路径的唯一口径。

---

## 一、顶部统计总览

页面形态：单页 `/changelog`，服务端组件（page.tsx 不得出现 `'use client'`），根 `<main id="main-content">`。文档宽 `max-w-5xl mx-auto`（PageShell `doc` 档，见 [page-shell.tsx:32](../../apps/web-overlay/src/components/page-shell.tsx#L32)），容器内边距移动端 `px-3`、≥sm `px-4`。

### 1.1 页头与顶部版本徽章

```tsx
<header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
  <div className="min-w-0">
    <h1 className="text-2xl font-bold tracking-tight text-foreground">更新日志</h1>
    <p className="mt-1 text-xs text-muted-foreground">
      按天汇总全部开发提交 · 最近更新 <time dateTime={generatedAt}>{formatDate(generatedAt)}</time>
    </p>
  </div>
  {/* 顶部当前版本徽章：全页唯一强调级版本元素 */}
  <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-primary/20 bg-primary px-3 py-1 font-mono text-xs font-bold tabular-nums text-primary-foreground whitespace-nowrap">
    <span className="font-sans text-xs font-medium">当前版本</span>
    <span>v{currentVersion}</span>
  </span>
</header>
```

- 桌面 `h1` 与徽章左右两端对齐；移动端 `flex-wrap` 自动换到 `h1` 下方左对齐，不用绝对定位（防 320px 溢出）。
- 徽章为纯展示 `<span>`：不可聚焦、不是链接、无动画、无阴影、无 `animate-pulse`。
- 文案：`当前版本` 用 `font-sans font-medium`，版本号 `v{x.y.z}` 用 `font-mono font-bold`，三位完整、不截断、不缩写。
- 全页仅此一枚 `bg-primary` 实底版本徽章。

### 1.2 统计卡（数字全部来自 changelog.json，禁止硬编码快照）

字段顺序与文案冻结（SPEC §4）：**总提交数**（`stats.totalCommits`）、**活跃天数**（`stats.activeDays`）、**起止日期**（`stats.range.start – stats.range.end`）、**当前版本**（`v{currentVersion}`）、**类型分布**（新增/修复/优化/安全/其他）、**按月趋势**（`stats.months`）。

```tsx
<section aria-label="开发统计总览" className="grid grid-cols-2 gap-3 sm:grid-cols-3">
  <div className="rounded-xl border border-border/60 bg-card p-4">
    <dt className="text-xs text-muted-foreground">总提交数</dt>
    <dd className="mt-1 font-mono text-2xl font-bold tabular-nums text-foreground">{stats.totalCommits}</dd>
  </div>
  <div className="rounded-xl border border-border/60 bg-card p-4">
    <dt className="text-xs text-muted-foreground">活跃天数</dt>
    <dd className="mt-1 font-mono text-2xl font-bold tabular-nums text-foreground">{stats.activeDays}</dd>
  </div>
  <div className="col-span-2 rounded-xl border border-border/60 bg-card p-4 sm:col-span-1">
    <dt className="text-xs text-muted-foreground">起止日期</dt>
    <dd className="mt-1 font-mono text-sm font-medium tabular-nums text-foreground whitespace-nowrap">
      {stats.range.start} – {stats.range.end}
    </dd>
  </div>
  <div className="rounded-xl border border-border/60 bg-card p-4">
    <dt className="text-xs text-muted-foreground">当前版本</dt>
    <dd className="mt-1 font-mono text-sm font-semibold tabular-nums text-foreground">v{currentVersion}</dd>
  </div>
  <div className="rounded-xl border border-border/60 bg-card p-4">
    <dt className="text-xs text-muted-foreground">类型分布</dt>
    <dd className="mt-1 space-y-1 text-xs text-foreground">
      {(['feat','fix','perf','security','other'] as const).map(g => (
        <span key={g} className="mr-2 inline-flex items-center gap-1 whitespace-nowrap">
          {GROUP_LABELS[g]} <span className="font-mono tabular-nums">{stats.groups[g]}</span>
        </span>
      ))}
    </dd>
  </div>
  <div className="col-span-2 rounded-xl border border-border/60 bg-card p-4 sm:col-span-1">
    <dt className="text-xs text-muted-foreground">按月趋势</dt>
    <dd className="mt-1 space-y-1.5">
      {stats.months.map(m => (
        <div key={m.month} className="flex items-center gap-2 text-xs">
          <span className="w-14 shrink-0 font-mono tabular-nums text-muted-foreground">{m.month}</span>
          <span className="h-2 rounded-full bg-primary/70" style={{ width: `${Math.max(4, Math.round((m.total / maxMonthTotal) * 100))}%` }} aria-hidden="true" />
          <span className="font-mono tabular-nums text-foreground">{m.total}</span>
        </div>
      ))}
    </dd>
  </div>
</section>
```

- 统计卡走 `bg-card` 实底、`border-border/60` 装饰描边（DESIGN-SYSTEM §7 豁免，不计 3:1）；玻璃 `glass-surface` 仅在壁纸场景可选，读卡文字须落 `bg-card` 语义保证对比。
- 类型分布/月趋势条是纯 `<span>` 条形，**不引入图表库**；条形无文字信息由数字承载，`aria-hidden` 不丢语义。
- 不新增客户端组件、不新增依赖（SPEC §3.9）。
- 当前快照（SPEC §1.4 实测）总提交 4019 / 活跃天数 62 / 2026-10-12–2026-12-14，仅用于截图预期核验，**不得硬编码进 page.tsx**。

---

## 二、按天时间线（按天倒序）

默认视图只 SSR **最近 7 个活跃日**（`days.slice(0,7)`，SPEC §3.9），页尾给「更早的更新」月份链接；`?month=YYYY-MM` 为月度视图（整页导航）。全量 4019 条永不一次性进 HTML。

### 2.1 每日 section 结构

```tsx
<section id={`day-${day.date}`} aria-labelledby={`day-${day.date}-title`} className="space-y-3 border-t border-border/60 pt-6">
  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
    <h2 id={`day-${day.date}-title`} className="text-base font-semibold text-foreground">
      <time dateTime={day.date}>{day.date}</time>
    </h2>
    {/* 每日版本标签：常态 1 枚；一天多版本见 §2.2 */}
    {dayVersions.map(v => (
      <span key={v} className="inline-flex shrink-0 items-center rounded-full border border-border/80 bg-muted px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-foreground whitespace-nowrap">
        v{v}
      </span>
    ))}
    <span className="text-xs text-muted-foreground">{day.count} 条更新</span>
  </div>
  {day.summary ? <p className="text-sm leading-relaxed text-foreground">{day.summary}</p> : null}
  {/* 五组固定顺序：新增→修复→优化→安全→其他；other 用原生 details 默认折叠 */}
  {GROUP_ORDER.filter(g => day.counts[g] > 0).map(g => (
    g === 'other' ? (
      <details key={g} className="rounded-lg border border-border/60 bg-card/40 px-3">
        <summary className="flex min-h-11 cursor-pointer items-center gap-1.5 text-sm font-semibold text-foreground">
          其他 <span className="font-mono text-xs tabular-nums text-muted-foreground">{day.counts[g]}</span>
        </summary>
        <ul className="space-y-1.5 pb-3">{rows(day.commits.filter(c => c.g === g))}</ul>
      </details>
    ) : (
      <div key={g}>
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          {GROUP_LABELS[g]} <span className="font-mono text-xs tabular-nums text-muted-foreground">{day.counts[g]}</span>
        </h3>
        <ul className="mt-1.5 space-y-1.5">{rows(day.commits.filter(c => c.g === g))}</ul>
      </div>
    )
  ))}
</section>
```

提交行（`rows()`）：`<li className="flex gap-2 text-sm text-foreground"><code className="shrink-0 font-mono text-xs text-muted-foreground">{c.s}</code><span className="min-w-0 break-words">{c.t}</span></li>`。7 位短 sha 前不加 `#`、不带链接；标题 `break-words` 防 320px 溢出；纯文本转义，禁止 `dangerouslySetInnerHTML`。

- 标题层级：h1（更新日志）→ h2（日期）→ h3（五组）；版本号不做 heading。
- 日期常量：`<time dateTime="YYYY-MM-DD">` 原值输出。
- `other` 组原生 `<details>` 默认折叠，零 JS；summary 最小触控高 `min-h-11`。
- 摘要缺失（`summary === null`）：整块不渲染，不留占位灰条、不显示「无摘要」。
- 不补零：无提交的日历日不出现（`days` 只含有提交日）。
- 动效：本页不新增动画；链接仅 `transition-colors`（`--duration-fast:120ms`，`--ease-out`），`reduced-motion.css` 已统一压到 0.01ms。

### 2.2 版本号来源 A 与「一天多版本」展示（总裁定）

数据模型在 SPEC §3.1 基础上**新增 `version` 字段**（总管裁定来源 A）：

```ts
interface ChangelogCommit {
  s: string; t: string; g: ChangelogGroup;
  version?: string;        // 新增：该提交引入/所属版本，`x.y.z`；缺省回退 day.version / currentVersion
}
interface ChangelogDay {
  date: IsoDate;
  version: Semver;         // 保留：当日主版本（提交里最新/最高版本，供兼容）
  versions?: Semver[];     // 新增：当日出现过的全部版本（升序，去重）；空/缺省 → [day.version]
  summary: string | null; count: number; counts: Record<ChangelogGroup, number>; commits: ChangelogCommit[];
}
```

- `day.versions` 推导：`unique(commits.map(c => c.version ?? day.version))`，按 SemVer 升序；`versions.length >= 2` 即「一天多版本」。
- **页面展示**：日期行渲染 `dayVersions`（= `day.versions ?? [day.version]`）全部版本标签，**每版本一枚**，升序；同版本跨天重复显示是正确的（区间覆盖多天），不折叠。
- **提交行版本的展示规则**：仅当 `dayVersions.length > 1` 时，在提交行标题后追加一枚小型版本标签：`<span className="ml-1 inline-flex shrink-0 items-center rounded-full bg-muted px-1.5 py-px font-mono text-[10px] tabular-nums text-foreground whitespace-nowrap">v{c.version}</span>`；单版本日不在每行重复版本号（避免噪声）。
- 无版本/缺字段回退：`c.version ?? day.version ?? currentVersion`，**永不渲染空徽章**，不显示 `v?`。
- 兼容：旧生成物无 `versions`/`c.version` 时页面按 `[day.version]` 渲染，行为与本规范正常态一致；生成器新增字段须同批更新 `--check` 与单测（SPEC §3.11 schemaVersion 口径）。

### 2.3 版本徽章层级（冻结）

| 级别 | 元素 | 类名 | 对比度（浅/深） |
|---|---|---|---|
| L1 | 顶部当前版本徽章 | `bg-primary text-primary-foreground rounded-full px-3 py-1 font-mono text-xs font-bold` | 16.96:1 / 16.96:1 |
| L2 | 统计卡「当前版本」 | `font-mono text-sm font-semibold text-foreground`（无底色） | 19.90:1 / 19.05:1 |
| L3 | 每日版本标签 | `border-border/80 bg-muted px-2 py-0.5 rounded-full font-mono text-xs font-semibold text-foreground` | 18.11:1 / 14.25:1 |
| L4 | 普通文本（日期/条数/摘要/分组/提交行） | `text-foreground` / `text-muted-foreground` | 19.90/6.05 浅、19.05/7.77 深 |

- 徽章统一 `whitespace-nowrap`，版本号 `v{x.y.z}` 三位完整；`font-mono tabular-nums` 仅视觉，读屏文本即 `v0.1.0`，不加多余 `aria-label`。
- 版本标签不写 `aria-hidden`（是内容）；`border-border/80` 为装饰描边，按 DESIGN-SYSTEM §7 豁免不计 3:1，**信息由 `bg-muted` + 文字承载**。
- 禁止：给版本号加动画/呼吸光效/可点击筛选；不做「每天一个新版本」大标题或版本分隔 banner；版本号不降到 10px。

---

## 三、组件状态规范（七态 + 加载/空/降级/错误）

更新日志是静态 SSR 页面：版本徽章为纯展示 `<span>`，可交互元素只有页脚入口链接、月份/返回链接、`<details>` summary 与站点全局顶栏。

| 状态 | 顶部版本徽章 | 每日版本标签 | 页脚「更新日志」链接 | 月份/返回链接 | 判定标准 |
|---|---|---|---|---|---|
| Default | `bg-primary text-primary-foreground` | `bg-muted text-foreground` | `text-muted-foreground`（页脚 `text-xs` 继承） | `text-link`，`min-h-11` | 基线外观 |
| Hover | 不变（非交互） | 不变（非交互） | `hover:text-foreground` | `hover:underline hover:text-link` | 120ms 过渡 |
| Active | — | — | `active:text-foreground`（可选，不改尺寸） | `active:text-link`（可选） | 有按下反馈，不用 `scale` |
| Focus | 不可聚焦（span） | 不可聚焦（span） | 全局 `:focus-visible`：`outline:2px solid hsl(var(--ring)); outline-offset:2px`（globals.css:214-217） | 同左 | 禁止 `outline-none` 裸奔；forced-colors 走系统 `Highlight`（globals.css:224-228） |
| Disabled | 不适用 | 不适用 | 不适用 | 不适用 | 本页无禁用交互；不得用 disabled 伪装空态 |
| Loading | **无**（静态 SSR，不出现骨架屏/「加载中」） | 无 | 无 | 无 | 月份切换为整页导航（SPEC §4 加载态） |
| Empty | 不渲染空版本徽章 | 不渲染 | 仍可点击 | 不渲染月份 | 见 §3.2 |

### 3.2 空态

触发：`days.length === 0`。顶部统计卡全部显示 0（符合数据），正文复用既有 `EmptyState`（[empty-state.tsx:99-115](../../apps/web-overlay/src/components/ui/empty-state.tsx#L99-L115)）：图标 + `title="暂无更新记录"` + 一句解释 + `action`「回首页」链接按钮；`iconTone="muted"`。不白屏、不报错、不渲染任何空版本徽章。

### 3.3 降级 / 损坏态

触发：`changelog.json` 缺失、JSON 非法、`schemaVersion` 不符、不变量失败。加载函数抛错：**构建期直接失败（fail loud）**，运行时走站点既有 `error.tsx`（SPEC §4）。**绝不静默渲染空列表或陈旧数据**；页面不得兜底成「暂无更新记录」掩盖数据损坏（那会与真实空态混淆）。

### 3.4 错误态 / 非法参数

- 非法或空数据的 `?month=`：回退默认视图（最近 7 日），在统计卡下方给提示条：
```tsx
<p role="status" aria-live="polite" className="rounded-md border border-border/60 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
  未找到该月记录，已显示最近更新
</p>
```
不用 toast、不自动跳转；`text-xs text-muted-foreground`（浅 6.05 / 深 7.77 PASS）。
- 数据处理异常走 §3.3，不在此展示业务文案。

### 3.5 Token 约束（实测）

- 错误文字**只能用 `text-destructive-text`**（浅 #BC1C1C 对白 6.41:1 / 对 `bg-destructive/15` 5.07:1；深 7.07:1 / 6.76:1）；`text-destructive` 当文字深色仅 1.99:1，**禁用**（实测脚本 [contrast-extra.mjs](../../.workbuddy/ui-review/changelog/contrast-extra.mjs)）。
- 信息小字**只能用 `text-info-foreground`**（浅 6.65:1 / `bg-info/10` 5.94:1；深 7.89:1 / 7.23:1）；`text-info` 当小字浅色仅 3.63:1，**禁用**。
- 仓库**没有 `danger` / `warning` token**（globals.css 实测 `--warning`、`--danger` 均不存在），不得引入；需语义色时用 `destructive` / `destructive-text` / `info` / `info-foreground` / `success` / `success-foreground`。
- 零裸色：只允许语义类（`text-foreground`、`text-muted-foreground`、`text-link`、`text-primary-foreground`、`text-success-foreground`、`text-destructive-text`、`text-info-foreground`、`bg-primary`、`bg-muted`、`bg-card`、`bg-success/10`、`border-border`、`border-border-strong`、`border-primary/20` 等）；门禁 `scripts/check-no-raw-palette.mjs` 会拦，本规范不申请任何豁免。
- **禁透明度变体**：`text-muted-foreground/80` 等全站禁用（DESIGN-SYSTEM §7）；需要更弱层级用字号/字重。
- 焦点环 `--ring` 对底色 4.93:1（浅）/ 13.46:1（深）；控件边界 `border-border-strong` 3.22/3.17:1（≥3:1）；装饰分隔线 `border-border` 1.27/1.34:1 按 §7 豁免（EXEMPT 不计 FAIL）。
- 实测主脚本 [contrast-check.mjs](../../.workbuddy/ui-review/changelog/contrast-check.mjs)：`node .workbuddy/ui-review/changelog/contrast-check.mjs` → **RESULT: 28 组，FAIL=0，exit 0**。

---

## 四、响应式与移动端（1440 / 768 / 390 / 360 / 320）

| 视口 | 布局 | 版本号表现 |
|---|---|---|
| ≥1440 | 容器内文档宽 `max-w-5xl mx-auto`；统计卡 3 列（`sm:grid-cols-3`）；h1 与顶部徽章左右两端对齐 | 12px mono，不换行 |
| 768–1023 | 同桌面；统计卡 3 列 | 同上 |
| 390–767 | 容器 `px-3`；统计卡 `grid-cols-2`，起止日期 `col-span-2`、当前版本/月趋势各占 2 列或 1 列自适应；h1 与徽章 `flex-wrap` 换行；每日头 `flex-wrap` | 徽章换到 h1 下方左对齐；每日版本标签与日期同行，空间不足整枚换行，`whitespace-nowrap` 不拆字；12px 不缩小 |
| 360 | 同 390；提交标题 `min-w-0 break-words`；短 sha `shrink-0` | 不截断版本号，不横滚 |
| 320–359（窄屏 <360 复核） | 同 360；统计卡保持 2 列、间距 `gap-3`；`overflow-x: clip` 已有 | 版本徽章仍 ≤ `max-w` 整枚换行，无横向溢出；`document.documentElement.scrollWidth <= innerWidth` |

触控与键盘（WCAG 2.1 AA）：
- 月份/返回链接：`inline-flex min-h-11 min-w-11 items-center justify-center px-3 text-xs`（44×44 触达）。
- `<details><summary>`：`min-h-11` 触控高，原生 Enter/Space 可展开。
- 页脚「更新日志」：按 SPEC §3.9 冻结类名 `inline-flex min-h-9 items-center rounded-md px-2.5 py-1.5 transition-colors hover:text-foreground`（36px——**低于 44px 为全站页脚既有口径，不在本单改**，已记入待办）。
- Tab 顺序：skip link → 全局顶栏 → 主内容（h1/统计/时间线）→ 月份链接 → 页脚；不覆盖全局 `:focus-visible`。

---

## 五、页脚入口（冻结）

- 位置：`apps/web-overlay/src/components/footer.tsx` **第二组 `<ul>`（探索与工具）末尾、「导入书签」之后**（[footer.tsx:71](../../apps/web-overlay/src/components/footer.tsx#L71) 之后、`</ul>` 之前），不动任何既有链接顺序。
- 实态（本轮脚本 [verify-footer.cjs](../../.workbuddy/ui-review/changelog/verify-footer.cjs) 实跑）：第一组 6 项、**第二组实际 12 项**（相似网站发现/技术生态图谱/前沿算法实验室/短剧专区/标签云/站点目录/精选合集/模块化工作台/插件市场/视频资源墙/网站投稿/导入书签），合计 `<li>` 18 项、`min-h-9` **18 次**、`<ul>` 2 个，`has changelog link: false`。
- 新增一行（逐字按 SPEC §3.9）：

```tsx
<li><Link href="/changelog" prefetch={false} className="inline-flex min-h-9 items-center rounded-md px-2.5 py-1.5 transition-colors hover:text-foreground">更新日志</Link></li>
```

- 计数变化：`<li>` 18→19、第二组 12→13、`min-h-9` **18→19，仍 ≥15**（守卫 [mobile-touch-targets.test.ts:117-121](../../apps/web-overlay/test/mobile-touch-targets.test.ts#L117-L121) 为 `min-h-9 ≥15`、`<ul> ≥2`、无 `min-h-6`、含备案号）。
- 不得改：`aria-label="页脚导航"`、三段底垫 `pb-[calc(7rem…)]` / `min-[640px]:max-[1024px]:pb-[calc(6rem…)]` / `lg:pb-[calc(6rem…)]`；源码（含注释）不得出现 `/compare`、`/pub`；保留「设为首页领 +{HOMEPAGE_CLAIM_XP} 经验」文案与备案号链接。
- 文案：仅「更新日志」四字，继承页脚 `text-xs`。

---

## 六、深色模式、高对比与 forced-colors

- 全部颜色走语义 token，零 `dark:` 硬编码、零裸 palette；暗色自动随 `--primary`（近白，globals.css:468）与 `--muted-foreground`（:474）切换。
- 实测暗色：顶部徽章 16.96:1、每日版本标签 14.25:1、正文 19.05:1、次要 7.77:1，均 ≥4.5:1。
- 版本徽章必须用不透明 `bg-primary` / `bg-muted`，**不得压玻璃/壁纸使用透明度变体**；若统计卡用 `glass-surface`（`hsl(var(--card) / 0.88)`，globals.css:784），由 `--card-alpha` 夹取 ≥0.88 兜底（DESIGN-SYSTEM §7）。
- 高对比（`data-high-contrast="on"`）全局规则替换透明度、去 backdrop-blur，本页兼容；不写 `forced-color-adjust:none`；`forced-colors: active` 下文字靠系统色保留、焦点环走 `Highlight`。

---

## 七、无障碍与语义

- h1→h2（日期）→h3（分组）不跳级；版本号不做 heading。
- `<time dateTime="YYYY-MM-DD">`；摘要与提交标题纯文本转义（SPEC §3.9），禁止 `dangerouslySetInnerHTML`。
- 所有数字为文本节点（不拼 HTML、不把数字塞进 aria-label 重复读）。
- `<main id="main-content">` 必在；月份链接用 `<a href="/changelog?month=YYYY-MM">`，不做客户端状态切换。
- 页面不设 `robots: { index: false }` 无条件屏蔽（SPEC AC-C15）。

---

## 八、不做清单（设计边界）

- 不新增色板 / 不新增 token / 不新增组件库与图表库依赖（SPEC §5）。
- 不做「每天一个新版本」版本分隔 banner、不做版本时间轴 tab、不做版本对比页。
- 不给版本号加动画/呼吸光效/可点击筛选。
- 不改页脚底垫、不改页脚守卫阈值、不动插件市场的 `plugin-version-timeline.tsx`。
- 不把 `NAVHUB_APP_VERSION` 同步逻辑塞进前端页面（唯一事实源与 `--check` 归生成器，SPEC §3.6）。
- 不手改生成物 `changelog.json`；不越界改他人目录与 docs 生成物；本单只交付规范文本与只读取证脚本（`.workbuddy/ui-review/changelog/`）。

---

## 九、验收清单（前端落地后逐条贴证据）

| # | 验收点 | 方法 |
|---|---|---|
| D1 | `/changelog` 路由存在、`main id="main-content"`、page.tsx 无 `'use client'` | `Test-Path` + grep；源码守卫 |
| D2 | 顶部有且仅有 1 枚实底 `bg-primary` 当前版本徽章，含 `v{currentVersion}` | DOM 计数 = 1 |
| D3 | 每个活跃日渲染 `day.versions ?? [day.version]` 对应数量的版本标签；多版本日 `versions.length` 与 DOM 标签数一致 | DOM `<section>` 每日头 span.font-mono 计数组对 `changelog.json` |
| D4 | 版本标签 `font-mono tabular-nums whitespace-nowrap`，无截断/换行断字 | `getComputedStyle(el).whiteSpace === 'nowrap'`；`scrollWidth <= clientWidth + 1` |
| D5 | 390/360/320 无横向溢出；顶部徽章换行后左对齐；统计卡 2 列、起止日期跨 2 列 | Playwright 截图 + `scrollWidth <= innerWidth` |
| D6 | 浅/深对比度与 §3.5 一致 | `node .workbuddy/ui-review/changelog/contrast-check.mjs` → `RESULT: 28 组，FAIL=0` exit 0；`contrast-extra.mjs` 的 2 条 FAIL 仅为禁用用法对照项 |
| D7 | 无裸 palette、无 `text-destructive` 当文字、无 `text-info` 当小字、无透明度变体 | `node scripts/check-no-raw-palette.mjs`；源码 grep |
| D8 | 页脚入口在第二组「导入书签」之后；`<li>` 19、`min-h-9` 19、`<ul>` 2；守卫全绿 | `node .workbuddy/ui-review/changelog/verify-footer.cjs`；`node scripts/generate-web-mirror.mjs` 后 `vitest run apps/web/test/mobile-touch-targets.test.ts apps/web/test/compare-page-guard.test.ts apps/web/test/plugin-market-touch-footer.test.ts` |
| D9 | 键盘 Tab 顺序、`:focus-visible` 可见、`<details>` 原生展开 | Playwright Tab 漫游 + computed style |
| D10 | 首屏预算：默认视图新增 HTML ≤160 KB、月视图 ≤640 KB、首屏 JS ≤1,270,784 B（`bundle-budget.json` default 档） | 构建产物字节实测 + `check-bundle-budget.mjs` |
| D11 | reduced-motion 无动画；高对比/forced-colors 文字可读 | DevTools emulate |
| D12 | 空态 `days.length === 0` → 「暂无更新记录」，不渲染空版本徽章 | 夹具/单测（不改生成物） |
| D13 | 一天多版本夹具：`versions` 2 枚标签、行内版本标签仅多版本日出现、缺 `c.version` 回退 `day.version`/不出现空徽章 | 单测 + DOM 断言 |
| D14 | 损坏态 fail loud（缺文件/坏 JSON/schemaVersion 不符抛错走 error.tsx），不渲染假空态 | 单测 + 运行时 |

> 实测前须同步镜像：`node scripts/generate-web-mirror.mjs`，测试运行时读 `apps/web` 镜像（AGENTS.md）。

---

## 十、证据与受阻（诚实标注）

1. **源码级现状（本轮实读/实跑）**：
   - 页脚：[verify-footer.cjs](../../.workbuddy/ui-review/changelog/verify-footer.cjs) 实跑输出 `groups: 第一组 6 项 / 第二组 12 项`、`min-h-9: 18 li: 18 ul: 2`、`has changelog link: false`、`ui-spec exists: false`、`page exists: false`，exit 0。
   - token 存在性：globals.css 含 `--destructive` / `--destructive-text` / `--info` / `--info-foreground`；`--warning` / `--danger` 不存在。
   - 守卫现状：[mobile-touch-targets.test.ts:113-122](../../apps/web-overlay/test/mobile-touch-targets.test.ts#L113-L122) `min-h-9 >= 15`、`<ul> >= 2`、无 `min-h-6`；[footer.tsx:41](../../apps/web-overlay/src/components/footer.tsx#L41) 三段底垫。
2. **程序化对比度（本轮实跑）**：
   ```
   > node .workbuddy/ui-review/changelog/contrast-check.mjs
   RESULT: 28 组，FAIL=0
   EXIT:0
   ```
   ```
   > node .workbuddy/ui-review/changelog/contrast-extra.mjs
   ... FAIL 3.63:1  浅色 · text-info / bg-background（禁止：--info 当小字）
   ... FAIL 1.99:1  深色 · text-destructive / bg-background（禁止：destructive 当文字）
   RESULT: 12 组，FAIL=2
   EXIT:0        # 该脚本仅作对照演示，未以 FAIL 设退出码；两条 FAIL 均为「禁用用法」证据
   ```
   装饰分隔线两项标 `EXEMPT`，未计入 FAIL（依据 DESIGN-SYSTEM §7）；脚本内 token 值与行号注释见 [contrast-check.mjs](../../.workbuddy/ui-review/changelog/contrast-check.mjs)。
3. **证据受阻（如实标注）**：`/changelog` 尚未实施（`apps/web-overlay/src/app/changelog` 不存在）；本机 `http://127.0.0.1:3000/changelog` 与 `/` 探测**操作超时**（此前同端口探测记录为 500/超时）；沙箱下 Playwright 启动 Chrome 报 `spawn EPERM`。**无可用运行页面 → 无页面截图**；本文件是实施前冻结稿，不冒充实测走查。页面落地后须按 §九 D2–D6、D9、D11–D13 补 1440/390/360/320 浅深截图（存 `.workbuddy/ui-review/changelog/`）再验收。

---

## 十一、待办（转前端 / 测试 / 文档，不属设计越界实施）

- [ ] 前端按本规范实施页面与页脚入口（改动文件属前端/组件域，设计师只出规范）。
- [ ] 生成器按版本号来源 A 增加 `c.version` / `day.versions` 并同批更新 `--check` 与单测（架构师/后端域）。
- [ ] `/changelog` 落地后补 §九截图与 D1–D14 实测证据。
- [ ] 页脚 `min-h-9`（36px）低于 44px 为既有守卫口径，若统一提升需同步改 `mobile-touch-targets.test.ts` 与 `plugin-market-touch-footer.test.ts`（另开单）。
- [ ] `docs/specs/README.md` 登记 `SPEC-更新日志-2026-12-14.md`（架构师/文档职责，本稿不越界）。
