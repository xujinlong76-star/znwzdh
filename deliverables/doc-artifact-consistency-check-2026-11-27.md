# 文档与产物一致性清单（2026-11-27）

> 执行者：文档工程师（文档 Bot）
> 工作区：`C:\Users\88\Desktop\web\源码镜像`（多会话共享，取证期间仍有并行改动落盘）
> 取证时间：2026-11-27T14:02–14:07Z（北京时间 22:02–22:07）
> 环境：Node `v24.22.2`（实测 `node --version`）
> 原则：不手写应由脚本生成的产物；时间/版本一律以 git 历史与脚本实测为准；不虚构数字。

---

## 0. 结论速览

| # | 对象 | 问题 | 处置 | 状态 |
|---|---|---|---|---|
| 1 | `docs/metrics.json` | `generatedAt` 时间倒退（工作树 11-26 < HEAD 11-27） | 跑真实生成脚本重生成 | ✅ 已修复 |
| 2 | `apps/web/UPSTREAM.md` | `Vendored at` 被手工回退（11-27 → 11-12） | 恢复 HEAD 的真实 re-vendor 记录 | ✅ 已修复 |
| 3 | 其它文档 | 过期/历史时点/口径差异共 7 处 | 分级标注，不擅自改写 | 📋 见 §3 |

---

## 1. 修复 1：`docs/metrics.json` 时间倒退

### 证据链

| 来源 | `generatedAt` |
|---|---|
| HEAD（`git show HEAD:docs/metrics.json`） | `2026-11-27T07:39:40.215Z` |
| 修复前工作树 | `2026-11-26T16:29:03.567Z` ← **比 HEAD 倒退约 15 小时** |
| 修复后工作树 | `2026-11-27T14:02:35.935Z` |

`docs/metrics.json` 第 2 行自述「由 `scripts/gen-docs-metrics.mjs` 生成」，
生成器 `scripts/gen-docs-metrics.mjs:100` 写的是 `generatedAt: new Date().toISOString()`。
工作树里那个 11-26 的值**不是脚本产出的**（脚本永不写过去时间），是外部回退写回的。

### 执行的命令（真实跑过）

```bash
# 生成前校验（基线）
node scripts/gen-docs-metrics.mjs --check
#   [docs-metrics] ✅ 数字在容差内：50807 行 api / 389 路由 / 1958 测试文件
#   提示：testFiles 1953→1958、apps/api/src.lines 50796→50807、
#         apps/web-overlay/src.files 1139→1140、… （正常演进，重跑生成即可刷新基线）

# 重生成（本次修复动作）
node scripts/gen-docs-metrics.mjs

# 生成后校验
node scripts/gen-docs-metrics.mjs --check
#   [docs-metrics] ✅ 数字在容差内：50807 行 api / 389 路由 / 1958 测试文件
```

复验（`node -e "console.log(require('./docs/metrics.json').generatedAt)"`）：
`2026-11-27T14:02:35.935Z`。倒退消除，`--check` 退出码 0。

> 生成时点的规模快照（会随并行会话漂移，仅作留痕）：
> api `182 文件 / 50807 行`、web-overlay `1140 文件 / 282910 行`、
> `restRoutes=389`、`bffRoutes=56`、`pages=94`、`tables=55`、`docsMd=105`、
> `testFiles=1958`、`node=v24.22.2`。

---

## 2. 修复 2：`apps/web/UPSTREAM.md` 的 vendored at 回退

### 证据链

| 来源 | `Vendored at` | `Upstream commit` |
|---|---|---|
| HEAD 提交 `1e3c8ec9`（2026-11-27 07:26 UTC，`chore(vendor): re-vendor apps/web after log patch 65bd5a1f`） | `2026-11-27T07:25:24.313Z` | `6ba74fab…acc0a` |
| 修复前工作树 | `2026-11-12T21:25:18.284Z` ← **被回退约 15 天** | `6ba74fab…acc0a`（**未变**） |
| 修复后工作树 | `2026-11-27T07:25:24.313Z` | `6ba74fab…acc0a` |

关键判据：**两边的 upstream commit 完全相同**，说明 vendored 底座根本没有换版本，
只是 `Vendored at` 这一行时间戳被独立改旧。`git diff` 显示工作树相对 HEAD 仅此一行不同：

```diff
-- Vendored at: 2026-11-27T07:25:24.313Z
+- Vendored at: 2026-11-12T21:25:18.284Z
```

`11-12T21:25:18.284Z` 也不是凭空捏造的值——它是历史提交 `1265b5a2`（2026-11-12，
DIY best-in-class build）写入的旧记录（当时是 `2026-11-12T12:15:28.110Z`，另有 21:25 变体），
说明是把旧时间从历史里搬回来冒充最新 vendoring 时间。

`scripts/vendor-web.mjs:224` 写的是 `Vendored at: ` + `new Date().toISOString()`：
该字段只应由 re-vendor 脚本写入，不应手工回退。

### 执行的命令（真实跑过）

```bash
git checkout HEAD -- apps/web/UPSTREAM.md     # 撤销手工回退，恢复真实 re-vendor 记录
node scripts/check-upstream-ref.mjs
#   [upstream-ref] 3 处声明一致：6ba74fab9f86aa6ba4e276c002128a8f5a0acc0a
#   [upstream-ref] 已 vendored 产物未漂移：6ba74fab9f86aa6ba4e276c002128a8f5a0acc0a
#   ✅ [upstream-ref] 上游 ref 一致性校验通过
```

复验：`apps/web/UPSTREAM.md:7` 为 `Vendored at: 2026-11-27T07:25:24.313Z`；
该文件已不再出现在 `git status --short` 中（与 HEAD 一致），退出码 0。

---

## 3. 一致性清单：其余时间/版本倒退或过期点

分级说明：
- **历史快照**＝文档自带扫描/报告时点，数字是当时实测，如实保留才诚实，**不应改写**；
- **结构性过期**＝生成器写死常量或上游文档未随底座更新，**需决策是否修**，本次不擅自改；
- **口径差异**＝两处记录指向不同对象，看似矛盾实则一致，需说明避免误读。

| # | 文件与位置 | 现象 | 分级 | 建议 |
|---|---|---|---|---|
| 3.1 | `docs/wiki/03-web.md:235` | `vendored at 2026-10-12T15:50:42.169Z`、`ref main` | 口径差异 | 它引用的是 `apps/web-overlay/UPSTREAM.md`（overlay 说明卡，自 10-14 起未更新），**不是** `apps/web/UPSTREAM.md`。与修复 2 不是同一对象，无需改；但读者易误读为底座版本旧，建议后续在 wiki 补一行区分两份 UPSTREAM.md |
| 3.2 | `apps/web-overlay/UPSTREAM.md:7` | `Vendored at 2026-10-12T15:50:42.169Z`，`ref main` | 结构性过期 | overlay 侧历史登记卡，HEAD 提交 `236de4a2`（10-14）后未更新；`vendor-web.mjs:19` 的 `DEFAULT_REF` 已是 pinned sha `6ba74fab…`。`check-upstream-ref.mjs` 只校验 40 位 sha 一致性（此处通过），不校验时间。若追求口径统一，应由维护者决定是否把 ref 也改成 pinned sha；不要手改时间戳 |
| 3.3 | `docs/docs-index.json:4` | `generatedAt: "2026-11-06"` | 结构性过期 | 来自 `scripts/gen-docs-index.mjs:46` 写死常量 `const GENERATED_AT = "2026-11-06"`，**不是运行时钟**，所以永远停在 11-06。脚本 11-27 被 revert 过（`5e3a6d7e`），实物已有变化；`--check` 虽过，但 stderr 有告警：`check-*.mjs 登记 49，实物 50`。要修应改生成器并补登记缺的那 1 份，属生成器改动，本次不越权 |
| 3.4 | `docs/COMPREHENSIVE-COMMERCIAL-UPGRADE-AUDIT-2026-11-24.md:23` | 自述「该指标文件生成时间为 2026-11-15，不能视为 11-24 的实时计数」 | 历史快照（已诚实标注） | 文档已自己声明过期，无需改；引用数字请转指向 `docs/metrics.json` |
| 3.5 | `docs/UPGRADE-EXECUTION-2026-10-27.md`、`docs/PROJECT-PROGRESS-SCAN-2026-10-28.md` | 标题即带日期；内含「271 端点 / 69 表 / 142 脚本 / 816 提交」等当时实测值 | 历史快照 | 保留原文。扫描文件开头已写「扫描时点 main@bba56a6b」，是诚实的历史记录，不是当前事实 |
| 3.6 | `docs/acceptance-report.md` | Node `v24.21.0`、Next 15.5.21、测试 `117/117` 等，均为各轮验收当时结果 | 历史快照 | 保留。文件按「第一轮/第二轮…第七轮」分节，本身就是时序记录；「已知未完成项」里 2026-10-14 的更正也已注明 |
| 3.7 | `apps/web/README.md:81,93-102,109` | 写 Next.js `15.5.7` / React `18.2.0` / Zod `3.25.76` / Node `20.0+`，与当前 `16.4.2 / 19.3.1 / 4.6.7 / ≥24` 不符 | 结构性过期（上游 vendored 文档） | 这是 vendored 底座自带的上游 README，不是 NavHub 自有文档（`.github/pull_request_template.md:75` 明确「生成物 `apps/web/src`、`apps/web/test` 不得手改」，README 同属 vendored 内容）。改写会在下次 re-vendor 时被覆盖；如要维护应在 overlay 侧加说明卡，不要直接改 apps/web/README.md |

---

## 4. 未改动项与越界说明

- 未改 `scripts/gen-docs-index.mjs` 的 `GENERATED_AT` 常量、`check-*.mjs` 登记清单：属生成器逻辑改动，超出「文档 Bot 重生成产物」授权；已在 §3.3 标注。
- 未改 `apps/web-overlay/UPSTREAM.md`、`docs/wiki/03-web.md`、`apps/web/README.md`：分别为 overlay 历史卡、指向 overlay 的 wiki、上游 vendored 文档，改它们要么破坏口径、要么被 re-vendor 覆盖。
- 未触碰其它并行会话的在途文件：取证末期 `--check` 显示 `testFiles 1958→1959`、`scripts.files 260→261`，证明工作区仍在变动；本次只改用户点名的两个产物 + 新增本报告。

## 5. 提交前提醒

工作区为多会话共享，规模类数字持续漂移。`docs/metrics.json` 的 `--check` 是容差设计
（结构性数字全等、规模数字回退 >10% 才判红，增长只提示），因此当前版本可用；
若要让数字精确对齐提交时刻，提交前再跑一次 `node scripts/gen-docs-metrics.mjs` 即可。
时间倒退问题（本次核心）已由生成器的真实时钟修复，不依赖手动维护。
