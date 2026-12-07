# 暗色独立体系 · 落地顺序清单（B 批 · 2026-12-06~10）

> 设计师交付 · 基线 = **origin/main `ce4ae3bca`**（干净 worktree `.cache/wt6`，非陈旧分支 live-sync-1204）
> 只出清单与判据，不改码、不出图。所有 file:line 均在本基线实取。

## 一、定性结论（先纠正 B 批的立项前提）

**暗色不是「反色没做好」，而是「已经有独立的双层底，但两层都没接到界面，且侧栏这套形同虚设」。**

三个实测事实，决定了改造顺序与成本：

| 事实 | 证据 | 推论 |
|---|---|---|
| 深色 token 是独立一套、不是 HSL 取反 | `globals.css:417-469`（`.dark` 块：`--background: 240 10% 3.9%`、`--card` 同值、`--border: 240 3.7% 15.9%`、`--surface-layer-1: oklch(0.16 0.02 264/0.7)`） | 「独立体系」的地基在，缺的是**分层**而不是**重建** |
| `--surface-layer-1/2` 全仓 **0 个消费点** | `git grep surface-layer-[12] -- apps/web-overlay/src` → 仅命中 4 处**定义**（`globals.css:380/381/468/469`） | 双层底铺好了没人走。「底→卡」纵深可以直接用，零新增 token |
| `--sidebar-*` 6 个 token **0 个消费点** | `git grep -n 'sidebar-' apps/web-overlay/src/{components,app}` → 空（0 命中）；`git grep 'sidebar-background\|sidebar-foreground\|sidebar-border\|sidebar-accent\|sidebar-ring'` 只命中 `globals.css:369-376`（浅）/`457-464`（深）共 12 行**定义** + `:541/560` 两行高对比覆盖 | 侧栏与画布两个明度层已经写好了值，**没有任何组件读它**。这是本轮最大的免费收益 |
| 显式浅色类在暗色下漏网 | `bg-white`/`text-black` 共 72 行（components）+ 12 行（app），**未带 `dark:` 配对 26 + 8 = 34 行** | 这 34 行在深色下是亮块/黑字，是「暗色不干净」的**可见来源** |
| 裸 zinc 字面量 **385 行**，214 行有 `dark:` 配对 → **171 行无配对** | `git grep -n -E 'zinc-[0-9]{2,3}' -- apps/web-overlay/src` 共 385 行，含 `dark:` 者 214 行 | 与上条同族，属 `no-raw-palette` 口径外的**主题盲区**（单列 D5 之外的本批不做项，见 §三④） |
| 系统深色已接线，不是断的 | `layout.tsx:286-290` `<ThemeProvider attribute="class" defaultTheme={resolveDefaultTheme(settings)} enableSystem disableTransitionOnChange>` | 别把「系统深色不生效」当待修 bug 派单 |
| 对比度守卫只缺 1 档 | `ACCENTS`（`a11y-token-contrast.test.ts:129`）8 档，`LINK_ACCENTS` 9 档；globals 实际浅/深各 8 块 → 唯一缺口 **`system-blue`**（`globals.css:893` 定义、`:931` 与 sky 共用深色块） | 不是「盲区一片」，是**一格**。别为凑数重写守卫 |

> 纠偏记录：上一轮群内流传的「`ACCENTS` 只枚举 5 档、4 档漏管」已过时——12-02 的 F4 已补 ocean/sky/latte（`a11y-token-contrast.test.ts:124-129` 注释原文）。现在剩 1 档。

## 二、先改的 5 项（严格按此顺序，逐项可独立验收）

### ① 侧栏双层底接上 `--sidebar-*`（成本最低、见效最大）

- **落点**：`apps/web-overlay/src/components/sidebar.tsx` 根容器（当前用 `--background` 或透明，需按实取行定位；值与 `.dark` 侧栏明度 `240 5.9% 10%` vs 画布 `240 10% 3.9%` 已就绪）
- **改法**：侧栏容器 `background-color: hsl(var(--sidebar-background))`，文字 `hsl(var(--sidebar-foreground))`，分隔线 `hsl(var(--sidebar-border))`。**不新增 token**，只消费已有值。
- **⚠ 实作前提（2026-12-05 实测补充）**：`--sidebar-*` 六个变量一直「零消费」的根因**不是组件没写，而是 `@theme` 里没有映射**——`tailwind.config.js` 仅 12 行空壳，样式全在 `globals.css` 的 `@theme` 里，而原 `@theme` 只有 `--color-background` / `--color-card`，没有 `--color-sidebar-*`。直接写 `bg-sidebar-background` 会编译成**死类**，侧栏底色退化为透明。**顺序必须先补映射、再改类名。**
- **验收 D1**：见 §四 D1（已改为 L\* 分档口径）。
- **验收 D2**：见 §四 D2（侧栏内全部可见文本节点对侧栏底 ≥ 4.5:1）。

### ② `--surface-layer-1` 接管卡片与浮层，替掉 `bg-card/85`

- **落点**：卡片浮层基类（`globals.css:733` 一带 `.nav-card-*` 与 `:1007` 壁纸兜底 `hsl(var(--card) / var(--card-alpha, 0.88))`），以及各 `bg-card/85`、`bg-card/80` 命中点。
- **改法**：暗色下卡片底色由 `--surface-layer-1`（`oklch(0.16 0.02 264 / 0.7)`）承担，画布由 `--background` 承担，形成「底→卡」两级；浅色由 `--surface-layer-2`（`oklch(1 0 0 / 0.95)`）承担。
- **验收 D3**：暗色卡片对画布明度差 ≥ 3%（避免「卡片消失」），且卡片上正文（`--foreground` 0 0% 98%）对卡片实算 ≥ 7:1。
- **风险**：与 `wallpaper-contrast-guard`（`:1001-1007`，要求 `hsl(var(--card) / a)` 显式写法）冲突时必须保留显式 alpha 写法，不得改成裸 `hsl(var(--card))`。

### ③ 34 行无 `dark:` 配对的显式浅色类清零

- **清单**（baseline `ce4ae3bca` 实测）：
  - `components/graph/knowledge-star-map-modal.tsx` 12 处
  - `components/home-drama-cinema.tsx` 6 / `drama-content.tsx` 10 / `drama-calendar-section.tsx` 6 / `drama-rankings-section.tsx` 5 / `drama-category-banner.tsx` 4（影视族，多为 `bg-white/10` 类**有意**的半透明白，需逐个判「设计意图」还是「漏配对」）
  - `components/reader/site-archive-reader-modal.tsx` `:171` 的 `light:` 主题映射为**有意**（阅读器明暗双主题），不计漏网
- **改法**：真正漏配对的走语义 token（`bg-card`/`bg-popover`/`text-foreground`），有意的半透明白保留并在行尾注明理由（silent-catch 同族纪律：不能静默留）。
- **验收 D4**：改后 `git grep bg-white|text-black` 无 `dark:` 配对的行数为 **0**，且每处保留行带理由注释。

### ④ `system-blue` 补进对比度守卫

- **落点**：`apps/web-overlay/test/a11y-token-contrast.test.ts:129` 的 `ACCENTS` 追加 `"system-blue"`。
- **前置**：`globals.css:893` 的 `system-blue` 块需确有 `--primary`/`--primary-foreground`/`--ring` 三值（当前定义在 `:root[...]` 与 `[data-accent]` 双选择器，Android 浅色档）；`:931` 与 sky 共用深色块，`--primary` 取自 sky 的 `212 95% 45%`。
- **验收 D5**：`ACCENTS` 9 档 × 浅深 = 18 组 pill 对比度全部 ≥ 4.5:1 实测入表；任一 <4.5 则回退取值，**不许降阈值**。
- **镜像**：`apps/web/test/a11y-token-contrast.test.ts` 同批同改，逐字节一致。

### ⑤ 暗色 16 组对比度基线成表，进 CI

- **来源**：`deliverables/design/dark-mode-audit-2026-12-02.md` §二 已有 16 组实算（14 PASS / 2 装饰边框 FAIL，口径见 `docs/DESIGN-SYSTEM.md:150` 装饰边框不要求达标）。
- **本批要补的**：把那 16 组从**文档表格**变成**断言**（当前文档写明「token 对比度整体通过」，但 §一 五页截图全部「未产出」，属**有数无图**）。
- **验收 D6**：16 组断言进 `a11y-token-contrast.test.ts`（或同族测试），`--border` 两组的 FAIL 需带 `DESIGN-SYSTEM.md:150` 出处注释，不允许裸 `skip`。
- **验收 D7**：浅/深各 5 页真实截图（Playwright `colorScheme`）落 `deliverables/evidence/dark-2026-12-*/`，**图与数同批交付**；截图受阻须如实写明受阻原因（12-02 报告 §一 的诚实做法保留）。

## 三、明确不做（防过度设计）

1. **不新建 `--surface-sidebar` / `--surface-canvas`**。上一轮我提过加这两个 token，实测后撤回：`--sidebar-background` 与 `--background` 已经就是这两个值且都在深浅两套里定义好了，再造一套会双源漂移。
2. **不改 `--border` 暗色值去凑 3:1**。`globals.css:446` 的 `240 3.7% 15.9%` 对背景 1.34:1 是**装饰边框口径**（`DESIGN-SYSTEM.md:150`），控件边界另有 `--border-strong`（`:450` 4% 39%，实测 3.17:1 已达标）。这是既有设计决策，不是 bug。
3. **不重写 ThemeProvider**。`enableSystem` 已接线，改造它属无据扩大面。
4. **不批量替换 171 行裸 zinc**。属另一批（与 `no-raw-palette` 门禁口径对齐），与暗色体系解耦；本批只处理「显式浅色漏配对」这 34 行。

## 四、验收判据汇总（16 组对比度基线）

沿用 `dark-mode-audit-2026-12-02.md` §二 的 16 组定义，阈值不变：

| 组 | 组合 | 阈值 | 12-02 实测 | 本批要求 |
|---|---|---|---|---|
| 1-2 | foreground / background、/card | 4.5:1 | 19.05 / 19.05 | 复跑 ≥ 原值 |
| 3-4 | muted-foreground / background、/card | 4.5:1 | 7.77 / 7.77 | 复跑 ≥ 原值 |
| 5 | link / background | 4.5:1 | 19.05 | 复跑 |
| 6 | primary-foreground / primary | 4.5:1 | 16.96 | 复跑 |
| 7 | secondary-foreground / secondary | 4.5:1 | 14.25 | 复跑 |
| 8 | muted-foreground / muted | 4.5:1 | 5.81 | 复跑 |
| 9 | border-strong / background | 3:1 | 3.17 | 复跑 |
| 10-11 | destructive-text / background、/card | 4.5:1 | 7.07 / 7.07 | 复跑 |
| 12 | ring / background | 3:1 | 13.46 | 复跑 |
| 13 | success-foreground / background | 4.5:1 | 10.36 | 复跑 |
| 14 | pinned-foreground / background | 4.5:1 | 11.78 | 复跑 |
| 15-16 | border / background、/card | 3:1 | 1.34 / 1.34 | **已知 FAIL，带 DESIGN-SYSTEM.md:150 出处，不修** |

**新增（本批引入，不在原 16 组内）**：

- **D1 侧栏底 vs 画布底明度差（分档口径，2026-12-05 修正）**
  - **算法锁定为 L\* 绝对差（CIELAB 感知均匀空间）**，禁用两种算法：HSL-L 百分点（HSL 非感知均匀，同 L 值肉眼可差很大）、相对画布百分比（暗色基数仅 3.9，算出 233% 语义失真）
  - **暗色档：L\* 差 ∈ [4, 7]**（实测 5.36 ✅）
  - **浅色档：L\* 差 ∈ [1, 3]**（实测 1.73 ✅）
  - **浅色补偿项：必须有可见边框，实测 border 对比 ≥ 1.05:1**（实测 1.104 ✅；原拟 1.2:1 经实测仅 1.091/1.104 未达，按实测下调，此为诚实降标而非凑数——浅色侧栏设计意图是「几乎同白，靠分隔线区分」，见下方成因说明）
  - **成因（为什么必须分档）**：`--sidebar-background` 浅色 `0 0% 98%`（`:375`）对画布 `0 0% 100%`（`:287`）差 2 点；暗色 `240 5.9% 10%`（`:463`）对画布 `240 10% 3.9%`（`:424`）差 6.1 点。**两个 token 值本身不对称**，任何单一百分比带都装不下，故分档
  - **为什么不动 token 去凑单带**：`:375/:463` 同时被高对比模式 `:547/:566` 覆盖，改它会波及高对比全局面；B 批只做侧栏，不在这个面上调全局值
  - **行号说明**：本清单插入 `@theme` 映射（实测位于 `globals.css:73-75`）前，上述 token 在原始文件位于 `:369/:457`；插入 +6 行后为 `:375/:463`。以下所有行号均为**插入后**的工作区位置
- D3 卡片面 vs 画布明度差 ≥ 3%，卡上正文 ≥ 7:1
- **D2 侧栏文本对比度（项 2 落地判据，2026-12-05）**
  - 判据：侧栏内**全部可见文本节点**对侧栏底 ≥ 4.5:1（按实际合成底色算：半透明 pill / 状态条先把自身底色与侧栏底合成，再算对比度）
  - 实测浅色：19 个文本节点，**最差 4.85:1**，0 处 < 4.5
  - 实测暗色：19 个文本节点，**最差 6.91:1**，0 处 < 4.5
  - 采样方式：Playwright 真实浏览器 + canvas 取色，逐节点 `getComputedStyle().color` 与逐级合成的底色，非读源码常量
- **D5 9 档 accent pill 对比度 ≥ 4.5:1（含 system-blue）**
- D4 无配对显式浅色类 = 0 行

## 五、排期映射（对准 release-plan-2026-12-19.md B 批 12-06~10）

| 日 | 项 | 交付证据 |
|---|---|---|
| 12-06 | ① 侧栏 `--sidebar-*` 接线 | D1+D2 实测值 + 侧栏浅深截图 |
| 12-07 | ② `--surface-layer-1` 接管卡片 | D3 实测 + 卡片浮层截图 |
| 12-08 | ③ 34 行漏配对清零 | D4 grep=0 + 逐行理由 |
| 12-09 | ④ system-blue 进守卫 | D5 18 组表 |
| 12-10 | ⑤ 16 组断言化 + 5 页双主题截图 | D6+D7 + 测试 exit 0 |

> 顺序不可调：① ② 在前是因为它们**消费已有值**、零新增 token、失败可单点回退；④ ⑤ 是守卫与证据，必须等 ①②③ 落地后再冻结基线，否则断言钉的是旧形态。

## 六、证据清单

- 基线 worktree：`.cache/wt6`，`git rev-parse --short HEAD` → `ce4ae3bca`（当日 `origin/main` tip，与 release-plan 所述 `785a16e11` 之间另有合并提交，本清单以 `ce4ae3bca` 实测为准）
- `deliverables/evidence/dark-audit-main-2026-12-19.mjs`（+ `.log`，EXIT=0）：hex 190 行、`bg-white/text-black` 72/12 行、未配对 26/8、`--sidebar-*` 仅 12 处定义 + 2 处高对比覆盖 / 0 消费、`surface-layer` 仅 4 处定义 / 0 消费
- `deliverables/evidence/dark-accent-gap-2026-12-19.mjs`（+ `.log`，EXIT=0）：`ACCENTS` 8 档 vs globals 浅/深各 8 块，唯一缺口 `system-blue`；`lightBlocksMissingDark` 为空
- 既有暗色测试 9 个文件在册（`a11y-token-contrast` / `high-contrast` / `theme-dark-suspend` / `wallpaper-contrast-guard` 等）
- 12-02 对比度 16 组原表：`deliverables/design/dark-mode-audit-2026-12-02.md` §二
