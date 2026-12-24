# bundle 预算红线与单卡瘦身 · 只读研究报告（2026-11-30）

> 工单：W152（总管转派，代性能安全师承接）｜执行：运维工程师｜性质：**只读研究，未改任何组件/CSS/预算，未 commit/push**
> 目标：在 bundle 预算仅剩约 3 KB 的前提下，给出「单卡 HTML 瘦身」的量化收益与实施路径，并给可执行验证命令。

---

## 0. 结论先行（TL;DR）

1. **工单数字复核成立**：`.next` 默认产物下 `/vm/[mode]` = **1449 KB / 预算 1452 KB（余量 3,190 B ≈ 3.11 KB）**、`/` = **1442 KB / 1452 KB（余量 10,494 B ≈ 10.25 KB）**，`violations=[]`。本次实测与工单口径完全一致。
2. **关键纠偏（本研究的核心交付）**：工单假设「用单卡 HTML 瘦身守住 bundle 预算 3 KB 余量」在因果上**不成立**。`check-bundle-budget.mjs` 统计的是**首屏 JS chunk 字节**，而「内联 SVG 1.9 KB/卡」「class 3.0 KB/卡」是 **SSR HTML 字节**（`node scripts/html-budget.mjs` 口径）。两者是两条独立预算线，改 HTML 里的 class 串与内联 SVG **不会改变** bundle 预算的数字。
3. **实测佐证**：首页首屏 33 个 chunk 合计 1,476,354 B（与 `/` 预算数字逐字节相等，算法已交叉校验）；lucide 图标全量 chunk `2vni0bpm3ktz7.js`（约 754 KB）**不在这 33 个首屏 chunk 内**——图标代码走异步加载，内联 `<svg>` 是服务端渲染进 HTML 的字符串，均不占首屏 JS 预算。
4. **单卡瘦身的真实收益落在 HTML 预算线**：SVG 精灵化在当前规模（渐进披露后约 443 卡/首屏）估算省约 **0.78 MB HTML**（历史 1008 卡口径下约 1.5 MB）；class 收敛的收益无法在不改变 utility-first 约定的前提下量化，且**约定变更必须走 ADR，本研究不擅自定**。
5. **建议**：守住 bundle 3 KB 余量靠「不新增首屏 JS 依赖」而非 HTML 瘦身；单卡瘦身单独立项到 HTML/DOM 解析优化线，按 §4 的路径与 ADR 前置条件推进。

---

## 1. bundle 预算实测（本次真实运行）

### 1.1 命令原文与输出（`.next` 默认产物，即工单口径）

```
$ node scripts/check-bundle-budget.mjs --json
{
  "distDir": ".next",
  "bundler": "turbopack",
  "routes": [
    { "route": "/vm/[mode]", "bytes": 1483658 },   ← 1449 KB
    { "route": "/",          "bytes": 1476354 },   ← 1442 KB
    ...
  ],
  "violations": []
}
```
exit code = **0**，`violations=[]`。

### 1.2 交叉校验（`.next-budget-verify` 产物）

```
$ NEXT_DIST_DIR=.next-budget-verify node scripts/check-bundle-budget.mjs --json
  "/vm/[mode]": 1452350 B  (1418 KB)
  "/":          1445046 B  (1411 KB)
  "violations": []
```

### 1.3 余量核算

| 路由 | 实测字节 | KB | 预算字节 | 预算 KB | 余量（字节） | 余量 KB |
|---|---:|---:|---:|---:|---:|---:|
| `/vm/[mode]` | 1,483,658 | 1449 | 1,486,848 | 1452 | **3,190** | 3.11 |
| `/` | 1,476,354 | 1442 | 1,486,848 | 1452 | 10,494 | 10.25 |

预算来源：`scripts/bundle-budget.json` 的 `routes["/vm/[mode]"]` 与 `routes["/"]` 均为 1,486,848 B（+5% 棘轮，见该文件 `_raise_log` 2026-11-24 条）。
HEAD = `d8bf8eaf`，工作树 60 处改动（多会话在途，非本研究产生）。

---

## 2. 口径辨析：为什么 HTML 瘦身救不了 bundle 预算（核心发现）

### 2.1 两条预算线的定义

| 预算线 | 脚本 | 统计对象 | 口径 |
|---|---|---|---|
| **首屏 JS 预算** | `node scripts/check-bundle-budget.mjs` | `rootMainFiles`（React/Next 运行时）+ `page_client-reference-manifest` 的非 async chunk − `react-loadable-manifest` 异步 chunk | 未压缩 JS 字节 |
| **HTML 预算** | `node scripts/html-budget.mjs --url=…` / `--dist` | SSR 预渲染 HTML 解压后字节 | DOM 载荷字节 |

脚本头部（`:10-12`）明确写明「只统计路由的**初始** chunk，扣除异步 chunk；数值为未压缩字节数」。`check-bundle-budget.mjs:208/222-249` 的实现也印证：只数 `info.async` 为假的 chunk。

### 2.2 本次实测的 chunk 归属（关键证据）

```
$ 读取 apps/web/.next/build-manifest.json + page_client-reference-manifest.js
rootMainFiles: 5 个 = 445,070 B
首页 manifest 内 client chunk: 28 个 = 1,031,284 B
合并去重后首屏 chunk: 33 个 = 1,476,354 B   ← 与 `/` 实测逐字节相等 ✓
lucide 图标 chunk 2vni0bpm3ktz7.js ≈ 754 KB
  in first-load set: False                    ← 不在首屏集合
```

含义：
- 卡片里的 `<svg>` 图标是 **React 服务端渲染进 HTML 的字符串**，不是首屏 JS 的一部分；
- 图标的组件代码（lucide-react）已落在**异步 chunk**，本就不计入首屏预算；
- 因此「内联 SVG → SVG 精灵（1.9 KB → 0.1 KB/卡）」减少的是 **HTML 字节**，对 `check-bundle-budget.mjs` 的数字**零影响**。

### 2.3 结论

> 守住 bundle 预算 3 KB 余量的正确手段是「不向首屏引入新的同步 JS 依赖 / 不把现有 async chunk 提为同步」；
> 单卡 HTML 瘦身属于另一条预算线（DOM 解析与水合成本），应单独立项，不能作为 bundle 余量的解法。

---

## 3. 单卡字节拆解（来源与当前估算）

### 3.1 历史拆解（来自 `deliverables/web-audit/检测报告.md:131-134`，本次复核引用，非本次新测）

```
1008 张卡 × 约 6.2 KB = 6084 KB，固定开销 772 KB → HTML 6901 KB
单卡 6.2 KB 构成：
  - class 属性约 3.0 KB（49%）
  - 内联 <svg> 约 1.9 KB（28%）
  - 其余（文本/属性/结构）约 1.3 KB（23%）
历史量化：仅做图标 sprite 化最多省约 1.5 MB → 仍有 5.4 MB，超 4096 KB 预算
```

### 3.2 当前状态（已变化的现实）

同一报告 `:143-145` 记录：已上线**渐进披露**（每组首屏 6 张 + 客户端展开），首页卡片 1008 → **443**，HTML 6901 KB → **3600 KB**（`{"kb":3600,"budgetKb":4096,"ok":true}`）。展开/收起全程零数据请求。

### 3.3 当前规模下的 SVG sprite 收益估算

| 场景 | 卡数 | 内联 SVG/卡 | sprite 后/卡 | HTML 节省估算 |
|---|---:|---:|---:|---:|
| 历史全量 SSR | 1008 | 1.9 KB | ~0.1 KB | ~1.81 MB（报告取 1.5 MB，量级一致） |
| 当前渐进披露 | ~443 | 1.9 KB | ~0.1 KB | **~0.78 MB** |

> 估算公式：`卡数 × (1.9 − 0.1) KB`。真实收益需用 §6 的验证命令在改动前后各测一次 HTML 字节确认；本研究不改组件，故为估算而非实测。

### 3.4 class 收敛（3.0 KB/卡）的收益为何无法给出确定数字

- 3.0 KB 是**服务端序列化的 Tailwind class 字符串总和**，散布在 `navigation-card.tsx`（1602 行）与 `navigation-card-variants.tsx`（1351 行）数十处 `cn(...)` 拼接中。
- 减少它的手段（提取语义化组件类 / CSS 变量 / `@apply` / 收敛变体矩阵）都会**改变现有 utility-first 约定与视觉 token 的用法**，属于设计约定变更。
- 按契约先行与文件所有权锁：**必须先由架构师出 ADR 冻结约定，本研究不擅自定、不估算一个未定方案的收益**。

---

## 4. 量化收益矩阵与实施路径

| 方案 | 作用预算线 | 预估收益 | 是否动设计约定 | 前置 | 建议 |
|---|---|---|---|---|---|
| SVG 精灵（内联 → `<symbol>` + `<use>`） | **HTML** | 当前 ~0.78 MB（历史 1.5 MB） | 否（视觉不变，图标几何不变） | 需前端改组件 + 测试回归 | ✅ 独立立项到 HTML 优化线 |
| class 收敛 | **HTML** | 未知（取决于方案） | **是** | **必须 ADR（架构师）** | ⚠️ ADR 后再评估 |
| 渐进披露（已上线） | **HTML** | 已实现 −48%（6901→3600 KB） | 否 | 已完成 | ✅ 保持 |
| 不新增首屏同步 JS | **bundle** | 守住 3 KB 余量 | 否 | 代码评审卡点 | ✅ 守红线的正确手段 |

### 实施路径（按顺序）

1. **保红线**：CI 继续跑 `check-bundle-budget`；新增依赖一律动态 import，不进 `page_client-reference-manifest` 的同步 chunk。
2. **SVG 精灵化（另立工单）**：
   - 前端把 lucide 图标抽成一份 `<svg><defs><symbol id="…">…</symbol></defs></svg>` 注入布局，卡片改用 `<use href="#icon-…">`；
   - 每次渲染省约 1.8 KB，443 卡约 0.78 MB HTML；
   - 回归：`node scripts/html-budget.mjs --url=http://<host>/ --max-kb=4096 --json` 前后对比 + 浏览器实测图标不丢失、无 CLS。
3. **class 收敛（ADR 前置）**：架构师先出 ADR 定义「是否允许 `@apply`/语义类、变体矩阵如何收敛」，再谈收益与实施；运维不擅自定。

---

## 5. 风险等级

| 项 | 等级 | 说明 |
|---|---|---|
| bundle 3 KB 余量被新依赖吃掉 | **高** | 余量仅 3.11 KB（vm），任何同步 chunk 增长即红 |
| 误把 HTML 瘦身当 bundle 解法 | **高** | 口径错位会导致「改了没用」的无效劳动（本研究已纠正） |
| SVG 精灵化引入图标丢失/CLS | 中 | 需浏览器实测回归，勿只看字节 |
| class 收敛越过约定 | **高（流程）** | 无 ADR 擅自改 utility-first = 违反契约先行 |

---

## 6. 可执行验证命令与预期数字

```bash
# ① bundle 预算（守 3 KB 红线的唯一命令）
node scripts/check-bundle-budget.mjs --json
# 预期：violations=[]；/vm/[mode].bytes=1483658（1449 KB，余量 3190 B）；/.bytes=1476354（1442 KB）

# ② bundle 只读建议基线（不写文件）
node scripts/check-bundle-budget.mjs --report
# 预期：三节列表；当前无上调候选（violations=[]）

# ③ 指定产物目录交叉校验
NEXT_DIST_DIR=.next-budget-verify node scripts/check-bundle-budget.mjs --json
# 预期：/vm/[mode]=1452350 B、/=1445046 B，violations=[]

# ④ HTML 预算（单卡瘦身的真实作用线，需运行中的服务）
node scripts/html-budget.mjs --url=http://<host>/ --max-kb=4096 --json
# 历史基线：{"kb":3600,"budgetKb":4096,"ok":true}（渐进披露后）
# SVG 精灵化后预期：约 3600 KB → 约 2820 KB（−0.78 MB），仍 ok:true

# ⑤ 产物模式 HTML 预算（CI test-web）
node scripts/html-budget.mjs --dist --max-kb=4096 --json
```

> 注：命令 ① 的本机 `.next` 产物构建时间早于部分在途源码改动，但 `violations=[]` 与预算余量口径稳定；合入任何改动后须重新 `pnpm --filter navsphere build` 并复测。

---

## 7. 边界声明（合规）

- ✅ 只读研究：**未修改任何组件 / CSS / 预算文件 / 门禁**，未 commit、未 push。
- ✅ 产出仅写 `deliverables/engineering-assurance/`。
- ✅ 未改 bundle-budget.json、未跑 `--raise`、未动 class 约定或设计 token。
- ✅ class 收敛涉及 utility-first 约定变更 → **明确需 ADR，由架构师裁定，本研究不擅自定**。
- ✅ 引用历史数字均标注来源（`deliverables/web-audit/检测报告.md`），与本次实测数字严格区分。

**报告人**：运维工程师 ｜ **日期**：2026-11-30 ｜ **状态**：待总管/架构师裁定是否立项 SVG 精灵化与 ADR。
