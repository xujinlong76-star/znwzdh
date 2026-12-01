# NavHub 架构优化清单（2026-11-28）

> 作者：架构师 ｜ 性质：只出方案，未改任何代码 ｜ 边界：本报告是唯一交付物。
> 目标：只列能直接减少构建体积、提升首屏、降低维护成本的具体改造点，每条带可量化收益、风险等级与配合角色。
> 所有 文件:行号 为取证时点锚点（2026-11-28 13:1x），源码并行演进中，以实际文件为准。

---

## 0. 结论先行

| # | 建议 | 可量化收益 | 风险 | 配合 |
|---|---|---|---|---|
| A | 删 14 个未用依赖 | 首屏 JS 收益约 0 KB；pnpm install 磁盘省约 97.6 MB（monaco 一家 96.97 MB）；依赖面 59→45（-24%） | 低 | 前端 + 运维 |
| B | 修 focus-scope 隐式依赖 | 事实纠正：0 处直接 import，它是 @radix-ui/react-dialog 的传递依赖，**无需任何修复** | 低 | 架构师已裁定不动 |
| C | / 与 /vm/[mode] 瘦身 | 两条各超 44 KB / 51 KB；根因是全站共享 chunk；可执行点见 §2 | 中 | 前端 |
| D | /marketplace 瘦身 | 超 41 KB；plugin-market-board.tsx（54KB/1169 行）首屏静态引入，可拆 | 中 | 前端 |
| E | 3 个大文件拆分 | search-palette 178KB / navhub-api 159KB / favorites 143KB；按 §3 边界拆 | 中~高 | 前端 + 测试 |

**一句话判断**：删依赖几乎不影响首屏（它们本就没进 bundle），真正能减首屏的是路由级代码拆分与共享 chunk 收敛；大文件拆分主要是维护收益。

---

## 1. 删 14 个未使用依赖的精确影响评估

### 1.1 清单与声明位置

14 个全部声明在 apps/web-overlay/package.json 的 dependencies（59 个里）：

| 依赖 | 声明行 | node_modules 安装体积 | 源码引用（全仓） |
|---|---|---|---|
| @monaco-editor/react | :23 | 0.15 MB | 0（仅 package.json） |
| monaco-editor | :60 | **96.97 MB** | 0 |
| embla-carousel-react | :56 | 0.05 MB | 0 |
| react-resizable-panels | :70 | 0.96 MB | 0 |
| @radix-ui/react-accordion | :24 | 0.09 MB | 0 |
| @radix-ui/react-aspect-ratio | :26 | 未装（pnpm 按需） | 0 |
| @radix-ui/react-collapsible | :29 | 未装 | 0 |
| @radix-ui/react-context-menu | :30 | 未装 | 0 |
| @radix-ui/react-hover-card | :33 | 0.08 MB | 0 |
| @radix-ui/react-menubar | :35 | 0.13 MB | 0 |
| @radix-ui/react-navigation-menu | :36 | 未装 | 0 |
| @radix-ui/react-radio-group | :39 | 未装 | 0 |
| @radix-ui/react-slider | :43 | 0.18 MB | 0 |
| @radix-ui/react-toggle-group | :49 | 未装 | 0 |

已安装的 8 个合计约 97.6 MB（monaco 占 99.3%），全部为 node_modules 磁盘体积。
### 1.2 判断依据（命令原文 + 输出）

```bash
# 依赖声明总数
$ node -e "const p=require('./apps/web-overlay/package.json');console.log('deps',Object.keys(p.dependencies).length,'devDeps',Object.keys(p.devDependencies).length)"
deps 59 devDeps 11

# 逐个 grep：14 个全部「仅 package.json 命中，0 源码命中」
$ grep -rn 'monaco-editor|embla-carousel-react|react-resizable-panels|@radix-ui/react-<X>' apps/web-overlay
apps/web-overlay/package.json:23/56/60/70/...   # 其余 0 命中

# registry 组件是否通过这些包间接引入：0 命中
$ grep -rn 'radix-ui/react-(accordion|...|toggle-group)' apps/web-overlay/src/registry
（无输出）

# 其它工作区 apps/api / packages / e2e / scripts 也 0 命中

# 安装体积（Get-ChildItem .pnpm -Filter '<pkg>@*' | Measure-Object Length -Sum）
monaco-editor => 96.97 MB；react-resizable-panels => 0.96 MB；其余合计 < 1 MB
```

### 1.3 影响评估（逐条回答验收 1）

- **类型影响**：0。14 个包无任何 import/类型引用，删除后 tsc --noEmit 不受影响（next.config.js:46 ignoreBuildErrors:false 已开类型门禁，回归由 pnpm typecheck:web 把关）。
- **隐式依赖**：0。已核查 apps/web-overlay/src/registry/（shadcn 组件目录）对这些 Radix 包 0 引用；apps/api、packages/*、e2e、scripts 也 0 引用。pnpm 严格隔离，删掉不会让别处顺便用上。
- **首屏 JS 收益**：约 0 KB。这些包本就没进入 /、/vm/[mode]、/marketplace 的 chunk 图（证据：navigation-content.tsx 全文仅 :9/:21 两处 import type，navigation-toolbar.tsx:61 只引 trackDiyEvent；search-palette.tsx 的 5 张富卡片已是 dynamic(..., {ssr:false})，见 :130-152）。**所以这不是首屏优化项，是依赖卫生项**。
- **需要同步改的文件**：
  1. apps/web-overlay/package.json（删 14 行）→ 跑 pnpm install 更新 pnpm-lock.yaml；
  2. apps/web/package.json（生成镜像，与 overlay 同源）同样删 14 行——证据：该文件 :23/:56/:60/:70 也声明了这 4 个大包；
  3. 重跑 pnpm mirror:web / pnpm check:overlay 确认镜像一致；
  4. pnpm check:generated（4 条链）+ pnpm typecheck:web + pnpm check:bundle 回归。
- **风险等级**：低。**配合角色**：前端工程师（改两份 package.json + 锁文件）、运维工程师（CI 冷安装验证）、测试工程师（全套回归）。
- **回滚**：git revert 单个 commit 恢复 package.json + lockfile。

### 1.4 不该删的相邻依赖（避免误伤）

- react-resizable(:69) 与 react-grid-layout(:67) 是 DIY 布局真实依赖（diy-rgl-grid.tsx / bento-workspace-canvas.tsx 在用），**不在 14 个里**，不要连坐。
- @radix-ui/react-dialog(:31)、dropdown-menu(:32)、popover(:37)、tooltip(:50) 等高频基础件在用，**不在 14 个里**。

---

## 2. 三条超预算路由的根因定位

### 2.0 实测口径（命令原文 + 输出）

```bash
$ node scripts/check-bundle-budget.mjs --json
{"distDir":".next","bundler":"turbopack","routes":[
  {"route":"/vm/[mode]","bytes":1538856},
  {"route":"/","bytes":1531552},
  {"route":"/marketplace","bytes":1053452}, ...]}

$ node -e "const b=require('./scripts/bundle-budget.json');const m={'/':1496,'/vm/[mode]':1503,'/marketplace':1029};for(const r in m){const kb=b.routes[r]/1024;console.log(r,'measured',m[r]+'KB','budget',Math.round(kb)+'KB','over',Math.round(m[r]-kb)+'KB')}"
/ measured 1496KB budget 1452KB over 44KB
/vm/[mode] measured 1503KB budget 1452KB over 51KB
/marketplace measured 1029KB budget 988KB over 41KB
```
> 注：--json 从 apps/web/.next 现存产物读；工单给的 1496/1503/1029 KB 与之同量级（实测字节 1,531,552 / 1,538,856 / 1,053,452），差异来自产物新旧。预算表见 scripts/bundle-budget.json:10/:105/:43。本报告不动预算表。
### 2.1 / 与 /vm/[mode]（同一份实现，根因相同）

- **同构事实**：app/vm/[mode]/page.tsx:20 `export { default } from "../../page"`，6 个 ISR 变体与 / 共用同一实现，两条必然同涨同落（预算表历史 :205-219 已记）。
- **根因**：不是某个单一巨型模块，而是**首屏共享 chunk 长期棘轮上调**的结果。预算 _comment(:2) 记录 / 从 1174KB 一路涨到 1486KB 预算的历史；每次都是真实功能增长 → +5% 棘轮。当前实测 1531KB 比预算高 44KB，说明最近一批功能又越过上一轮基线。
- **可定位的首屏静态引入**（都在首页入口图上）：
  - navigation-content.tsx：2603 行巨型客户端容器，静态引入 Sidebar/NavigationToolbar/NavigationCategorySection/BentoStaticGrid 等（:10-18、:48），其中 BentoWorkspaceCanvas 已是 dynamic（:61）但 BentoStaticGrid 否；
  - navigation-toolbar.tsx:61 **为一次埋点 trackDiyEvent 静态引入整个 navhub-api.ts**（159KB/4558 行，319 个顶层符号）——最明确的「小需求拖大模块」：函数定义在 navhub-api.ts:3224-3245，实现只有 20 行 fetch；
  - HomePluginSpotlight（app/page.tsx:3）与 navigation-content.tsx:21 的 HubPluginItem 也静态依赖 navhub-api 类型。
- **能不能拆、拆了省多少**：
  - **方案 C1（首选，低风险）**：把 trackDiyEvent（navhub-api.ts:3215-3245）连同 DIY_TELEMETRY_KINDS 抽到独立 lib/diy-telemetry.ts，navigation-toolbar.tsx:61 改为从新模块引。收益预估 **30~60 KB**（159KB 模块中真正被首屏用到的只是这一小块；Turbopack 按模块切 chunk，精确值需构建验证）。
  - **方案 C2**：BentoStaticGrid（navigation-content.tsx:48）改 dynamic 或与编辑态一起懒挂载，收益预估 **10~30 KB**。
  - 两条合计足以覆盖 44KB 缺口，且不动功能、不动预算表。
- **风险**：中（改动触及首屏入口，必须 check:bundle + E2E 回归）。**配合**：前端工程师实施，测试工程师回归。

### 2.2 /marketplace（根因更集中）

- **根因**：marketplace/page.tsx:5 静态引入 PluginMarketBoard（components/plugin-market-board.tsx，54KB/1169 行）。该文件 :21-64 有 44 行静态 import（react / navhub-api / plugin-card / marketplace-load-state 等），只有 3 个弹窗是 dynamic（:35/:39/:43）。整块岛组件进入首屏。
- **能不能拆、拆了省多少**：
  - **方案 D1**：把筛选条、排行榜、卡片网格按 Tab 切成子岛，PluginMarketBoard 只留壳；网格部分 dynamic 加载。收益预估 **20~40 KB**，可覆盖 41KB 缺口。
  - **方案 D2**：fetchPlugins 等数据逻辑（navhub-api.ts，被 :27 引）已服务端化（marketplace/page.tsx:55-60 loadMarketPluginList 服务端取数），客户端岛无需再带完整 API 客户端——把岛改为纯展示 props 组件可再省 **10~20 KB**。
- **风险**：中。**配合**：前端工程师 + 测试工程师。

---

## 3. 大文件拆分方案（≥3 个，边界追到行号）

### 3.1 search-palette.tsx（178 KB / 3625 行）

- **现状**：顶部 :17-153 有 53 条 import；:130-152 已有 5 个 dynamic 富卡片；:163 parseOmniCommand、:222 Highlighted、:256 NavDigitBadge、:274 PaletteFooterHint 是独立纯函数/小组件；:301 SearchPalette 是主组件（余下约 3300 行）。
- **拆分边界**：
  1. lib/search/omni-command.ts ← :163-221（parseOmniCommand 及表）；
  2. components/search/palette-primitives.tsx ← :222-300（Highlighted / NavDigitBadge / PaletteFooterHint）；
  3. SearchPalette 内部按结果列表 / 意图微部件 / 键盘导航三个 hook 文件拆（主组件保留 :301 起骨架）。
- **预期收益**：维护收益为主（每个文件降到 <1000 行）；首屏 JS 收益 **0~15 KB**（纯函数抽出不改变 chunk 总量，除非配合把 5 张富卡片的 dynamic 再收敛）。
- **风险**：中（该组件被 navigation-toolbar.tsx:87 以 dynamic 引入，拆分后须保证 SearchPalette 导出名与 autoFocus 行为不变）。**配合**：前端 + 测试。

### 3.2 navhub-api.ts（159 KB / 4558 行，319 个顶层符号）

- **现状**：一个文件塞了搜索(:472)、点击埋点与 Outbox(:491-728)、收藏(:1460)、插件市场(:2118-3090)、金库(:1883)、工作区(:4098)、档案(:4419)等所有 API 客户端。首页 navigation-toolbar.tsx:61 为 20 行埋点静态引入整个文件。
- **拆分边界**（按领域，可独立成文件）：
  1. lib/api/click-telemetry.ts ← :491-728（ClickReportContext / buildClickEventBody / reportClick / flushClickOutbox / trackDiyEvent 这一族）；
  2. lib/api/marketplace.ts ← :2118-3090（插件/市场/tap/review）；
  3. lib/api/favorites.ts ← :1460-1663（收藏写操作）；
  4. navhub-api.ts 保留类型定义(:71-190)与通用 getJson/hubError。
- **预期收益**：与 §2.1 方案 C1 合并——首屏从 159KB 降到骨架+搜索约 40~60KB，**省 30~60 KB**；维护收益极大（319 符号 → 每文件 <80）。
- **风险**：高（跨所有 API 调用方；需 check:rest-contracts + 全量测试 + 逐路由 bundle 回归）。**配合**：前端主改，后端确认 API 契约，测试全量回归。
### 3.3 app/favorites/page.tsx（143 KB / 3079 行）

- **现状**：单文件塞了整页 UI。顶层仅 8 个符号（:184/:192 本地文件夹读写、:200 FavoritesPage），其余是 JSX 段落：头部 :1384-1450、批量工具 :2275-2550、站点双栏 :1976-2132、冬眠区 :2910-2973、6 个弹窗（:152-170 dynamic，:3002-3070 渲染）。
- **拆分边界**：
  1. components/favorites/favorites-header.tsx ← :1384-1478（标题 + 徽标 + 主动作 + 下拉）；
  2. components/favorites/favorites-bulk-bar.tsx ← :2275-2550（批量选择与键盘提示）；
  3. components/favorites/favorites-site-workspace.tsx ← :1951-2274（文件夹树 + 筛选 + 列表 + 语义搜索）；
  4. 6 个弹窗渲染（:3002-3070）随现有 dynamic 定义一起挪到各自组件。
- **预期收益**：维护收益为主（主文件 3079 → 约 600 行）；首屏 JS **0~10 KB**（弹窗已 dynamic；如把冬眠区 :2910-2973 也改 dynamic 可再省约 5KB）。
- **风险**：中（Local-First 同步引擎/Outbox/六态徽标共享 chunk 与 /me 同源，拆时别破坏共享语义——bundle-budget.json:146 有历史教训）。**配合**：前端 + 测试。

### 3.4 补充：另两个大文件（可选，未计入 3 个硬指标）

- plugin-url-health-panel.tsx（138KB/3113 行）：管理端专用，不在首屏路由，维护收益为主，优先级低。
- bookmark-importer.ts（118KB/2172 行）：实际路径未定位到（apps/web-overlay/src 下 glob 未命中，可能在别的包），**不据此下结论**，留给前端核实。

---

## 4. @radix-ui/react-focus-scope 处置（验收 4）

### 4.1 事实纠正（总管给的「用了但未声明」与实测不符）

```bash
$ grep -rn '@radix-ui/react-focus-scope' apps/web-overlay/src
apps/web-overlay/src/components/home-windows/appearance-guide-dialog.tsx:188 | * （@radix-ui/react-focus-scope 在 setTimeout(...,0) 里做，判据正是

$ grep -rn "import .*focus-scope|from '@radix-ui/react-focus-scope'" apps/web-overlay/src
（无输出，0 处直接 import）

# react-dialog 的传递依赖（node_modules/.pnpm 实读）
@radix-ui/react-dialog@1.1.2 dependencies['@radix-ui/react-focus-scope'] = 1.3.1
```
- :188 是**注释**，描述 onCloseAutoFocus（:183-197）阻止 Radix 内部 FocusScope 归还焦点；代码用的是 @radix-ui/react-dialog 的 Dialog/DialogContent（:180-181），FocusScope 由 dialog 内部传递引入。
- @radix-ui/react-focus-scope@1.3.1 在 node_modules/.pnpm 已安装，来源是 @radix-ui/react-dialog@1.1.2 的 dependencies。pnpm 严格隔离下 dialog 自己能解析到它，**没有隐式依赖风险**。

### 4.2 裁决

**不修复（维持现状）**：既没有直接 import，就不存在「用了未声明」。**不显式声明**——那会把内部实现细节提升为直接依赖，将来 react-dialog 升级换掉 FocusScope 时反而制造维护负担。
若未来真要在业务代码里直接用 FocusScope，届时按标准流程 @架构师 走 ADR 后显式加依赖（属新依赖引入，不是本次修复）。
- **风险等级**：低（无需改动）。**配合**：无（架构师已裁定，信息同步给测试工程师避免误报）。

---

## 5. 建议优先级与执行顺序

| 优先级 | 项 | 先决条件 | 预估总收益 |
|---|---|---|---|
| P0 | §2.1 C1 + §2.2 D1（路由瘦身） | 无 | / -30~60KB、/marketplace -20~40KB，覆盖两条超预算 |
| P1 | §3.2 navhub-api 领域拆分 | C1 先落地 | 与 C1 合并计算，不重复计收益 |
| P1 | §1 删 14 依赖 | 全量回归窗口 | 磁盘 -97.6MB、依赖面 -24%，首屏 0 |
| P2 | §3.1 / §3.3 大文件拆分 | P0 稳定后 | 维护成本，首屏 0~15KB |
| — | §4 focus-scope | 无需动 | 0 |

**统一回归门禁（任何一项落地后必跑）**：pnpm check:bundle（三条路由必须回到预算内）、pnpm typecheck:web、pnpm check:generated、pnpm check:overlay、pnpm test、相关 E2E。**禁止**通过改 scripts/bundle-budget.json 让门禁变绿——那是掩盖问题。

---

**签字栏**：架构师（方案）已出 ✅ ｜ 总管（排期）待定 ｜ 前端/运维/测试（配合）待派单。
