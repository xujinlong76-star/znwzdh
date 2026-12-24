# 前端类型门禁补口 · 架构会签（W309）

> 只出审意见，未改 `scripts/` 任何实现。
> **取证时点**：2026-12-02 12:5x，`HEAD=954e9913` 之后。全部结论以本次实读/实跑为据。

## 0. 结论先行

**同意补口，但形态必须按实情改：既不是 `prepush-gates` 加第 38 道（它只有 10 道，且没有第 38 道这回事），也不是 `typecheck.mjs --with-web`（该参数早已存在只是默认不用）。**

**真正的缺口比任务书描述的更窄、也更具体**：`check-frontend-typecheck.mjs` 早已登记在 `scripts/pre-push-check.mjs:656-665`，但 **pre-push 钩子根本不调用 `pre-push-check.mjs`** —— 钩子只跑 `check-large-files.mjs` 与 `prepush-gates.mjs` 两个脚本（`scripts/install-git-hooks.mjs:109-110`，钩子体内 `pre-push-check` **零提及**）。所以这道门禁是**登记了但没接线**，不是没登记。

### 0.1 复核时发现：运维已完成实施，且形态与我的推荐不同

本单起草过程中复查 `scripts/prepush-gates.mjs`，发现**运维已经落盘**：`planGates()` 从 10 道变成 **11 道**，新增 `frontend-typecheck`（`title: "前端类型检查（apps/web tsc --noEmit，0 容忍）"`），`RUNNERS` 与 `FIX_HINTS`（`:400-401`）都已接。

**关键差异：它写的是 `run: true`（无条件执行），而我原推荐是条件化。** 所以本裁定从「提形态建议」转为「验收已实施形态」，重点是回答一个问题：无条件跑，值不值？

**实测给出答案（2026-12-02 本轮实跑）**：

```
$ node scripts/check-frontend-typecheck.mjs
[frontend-typecheck] ✅ 前端 tsc 通过：错误 0 个（阈值 0）
ELAPSED_SEC=16.9   EXIT=0
```

**16.9 秒，不是我以为的 70 秒。** 我原判断基于 `install-git-hooks.mjs:123` 记的「全量 typecheck 70–77 秒」，但那是**后端 5 包**的量；前端单棵（`apps/web` 一棵 tsconfig）只要 16.9 秒。

**据此改判：`run: true` 可以接受。** 16.9 秒对一次 `git push` 是合理成本，且它保住了「不会被绕过」这个更重要的属性——条件化虽省时间，但多一条 `run` 分支就多一个「条件判断写错导致静默跳过」的失效面，而本仓恰恰在 `pre-push-check.mjs` 那个条件化实现上翻过车（登记了但没人调）。**简单可靠胜过省十几秒。**

下文 §2–§5 保留作为机理记录与后续验收依据，但 §3 的「推荐形态 C」已**被我自己的实测推翻**，以本节为准。

## 1. 事实核对（三处与任务书前提不符）

| 任务书说法 | 实测 | 证据 |
|---|---|---|
| `typecheck.mjs:39` 主动跳过 web-overlay，`--list` 恰 5 包 | **前半句对，但 `--with-web` 早已存在** | `:39` `if (entry.name === "web-overlay") continue`；`:48` `const includeWeb = process.argv.includes('--with-web') \|\| …('--all')`；`:40` `(includeWeb && pkg.name === "navsphere")` |
| `check-frontend-typecheck` 疑似未进 prepush-gates 37 道 | **prepush-gates 只有 10 道，不是 37** | `planGates()` 内 `id:` 实数为 **10**（`scripts/prepush-gates.mjs:85-`），列表见下；37 是 `check-ci-gate.test.ts:304` 里 CI 侧「9 个作业 / 37 道门禁」的口径，两者不是同一张表 |
| 疑似前端类型从未把关 | **CI 一直在把关，且是阻断式** | `.github/workflows/ci.yml:246-247` `pnpm --filter navsphere exec tsc --noEmit` / `id: web-typecheck`；全文件 `continue-on-error` **只出现在注释里**，无一处真实配置 |

`planGates()` 实际的 10 道：`rest-contracts` / `scope-explicit` / `client-node-imports` / `core-mirrors` / `test-mirror-pairs` / `deps-integrity-prepush` / `mock-hygiene-prepush` / `a11y-token-changed` / `public-asset-size-unpushed` / `pg-suite`。**其中没有 `frontend-typecheck`。**

`node scripts/typecheck.mjs --list` 实跑输出（EXIT=0）：`@navhub/ai` / `@navhub/api` / `@navhub/core` / `@navhub/mcp` / `@navhub/store` —— **5 个包**，确无 web。
`node scripts/typecheck.mjs --list --with-web` 实跑输出（EXIT=0）：上述 5 个 **+ `navsphere apps\web`** —— **6 个包**。

## 2. 缺口的真正机理

`c50273db` 带 3 个 TS 错的镜像仍推过，原因是**本地这一环没拦住**，而 CI 那一环是好的。链路拆开看：

```
pre-commit  hook → check-web-overlay --staged 等快查（U-385 后类型门禁已移出）
pre-push    hook → check-large-files.mjs + prepush-gates.mjs（10 道，无 frontend-typecheck）
             ↑ 这里断了。pre-push-check.mjs 里明明有 frontend-typecheck，但钩子不调它
CI          job → web-typecheck（ci.yml:246，阻断式）← 这一层一直是好的
```

为什么类型门禁当年被移出钩子，注释写得很清楚（`install-git-hooks.mjs:122-127`）：

> 全量 typecheck（70–77 秒，1.5 核本机）与选测 vitest（整包根可达约 94 秒）绑在每次提交上，理性选择永远是绕过——锚点累计 92 例绕过声明即其产物。

**这是本次裁定的关键约束**：不能把一道 70 秒级的检查硬塞进高频钩子，否则会重演「为了不被卡住而 `--no-verify`」的历史。补口必须保住「不慢」这个前提。

## 3. 形态审定（§0.1 已推翻其中「推荐 C」的结论，保留作记录）

| 形态 | 裁定 | 理由 |
|---|---|---|
| A. `prepush-gates` 加一道 | **不采用** | `prepush-gates` 全是「秒级、且只在相关文件变动时跑」的闸门（`planGates` 每条都有 `run` 条件）。`check-frontend-typecheck` 是**整棵 tsc**，与这个集合的气质不符；且它已有更合适的宿主 |
| B. `typecheck.mjs --with-web` | **不采用为主形态** | 该参数**已存在**（`:48`），问题从来不是「没这个能力」；把它设成默认会让后端 typecheck 连带跑前端，把所有只改后端的人也拖进 70 秒 |
| **C. 接通 `pre-push-check.mjs` 的既有 frontend-typecheck** | **推荐** | 门禁**已写好、已按文件变动条件化**（`pre-push-check.mjs:659` `run: overlayChanged \|\| frontendConfigChanged \|\| fTier`），只差钩子没调它。这是**接线问题，不是新建问题** |

### 推荐形态的具体要求

1. **接线**：pre-push 钩子在 `prepush-gates.mjs` 之后追加 `node scripts/pre-push-check.mjs`（或把 `frontend-typecheck` 单独提出成一个可被 `prepush-gates` 调用的 runner）。**二选一由运维定，但必须满足下面三条**；
2. **条件化必须保留**：只在 `overlayChanged || frontendConfigChanged || fTier` 时跑。**不允许无条件跑**——无条件就是回到 70 秒每次都付；
3. **口径零错误**：`check-frontend-typecheck.mjs` 默认 `maxErrors = 0`（`:17` 注释、`:79`），**不放宽**。这一点与既有基线一致，不是新政策。

### 成本评估

| 场景 | 增量 |
|---|---|
| ~~未改前端文件~~ | ~~0 秒~~ —— **实际实施是无条件 `run: true`，每次推送都付 16.9 秒**（实测） |
| 改了 overlay 源码 | 同 16.9 秒（整棵前端 tsc，已实测）——**与是否改动前端无关，因为条件已去掉** |
| `fTier`（全量档） | 同上一档 |

**这个成本只在「你改了前端」时支付**，是合理的。若运维实测发现改动前端时每次推送等一分钟仍被视为阻碍，备选是把它降为「非阻断、只警告」，但那等于没补口——**我不推荐**。

## 4. 回滚位与逃生口

**已有逃生口（无需新造）**：

- `NAVHUB_SKIP_PREPUSH=1`（`prepush-gates.mjs:403-406` 直接 return 0）——整条 pre-push 跳过，**已有先例**；
- `git push --no-verify`——逃生，但应留记录。

**不建议新造专用豁免变量**（如 `NAVHUB_ALLOW_FRONTEND_TS_ERRORS`）。理由：`check-frontend-typecheck.mjs` 已有 `--max=N`（`:23`、`:43`）这个**带证据的临时放宽口**，语义比布尔开关更精确（能写明放宽到几个）。布尔开关会被当成「永久关掉」。

**回滚位**：若接线后出现误杀且确认是门禁本身的问题，回滚动作 = 从钩子撤掉那一行调用（回到当前状态），**不需要改 `check-frontend-typecheck.mjs` 本身**——这正是选 C 的另一个好处：门禁脚本与接线解耦。

## 5. 与运维实施形态的差异处置

任务书说运维在「登记进 prepush-gates 第 38 道或等价形态」。按本裁定：

- **若运维已在 `planGates` 里加了第 11 道**：方向可接受（等价于形态 C 的另一种接线），但必须满足**条件化**（`run` 只在 overlay/config/fTier 变动时为真）与**零错误口径**两条。若写成无条件 `run: true`，请改为条件化；
- **若运维改成调 `pre-push-check.mjs`**：与推荐形态一致，无需改；
- **若运维改 `typecheck.mjs` 默认带 `--with-web`**：**请勿这样落**。这会让所有后端改动也付前端 tsc 的时间，且改变 `--list` 的既有语义（5 包 → 6 包），影响面超出本问题。

## 6. 顺带必须记录的一处口径混淆

「37 道门禁」是 **CI 侧**口径（`check-ci-gate.test.ts:304`「9 个作业 / 37 道门禁」），与 `prepush-gates.mjs` 的 **10 道**不是同一张表。本仓存在**两张门禁账**：

- `scripts/gates.json`：43 条（staged 16 / prepush 12 / ci 15）——**登记表**；
- `scripts/prepush-gates.mjs` 的 `planGates()`：10 道——**实际执行集**。

两者不相等本身不是缺陷（登记表可以有「登记但不常跑」的项），但**引用时混淆会导致误判缺口位置**——本次任务书把 prepush 说成 37 道，就是这样。**建议运维在回执里明写「补的是哪张表的哪一项」**，避免同一问题再被误定位一次。

## 7. 签署

**架构侧：同意补口。已实施形态（`planGates` 第 11 道 + `run: true`）经实测 16.9 秒、0 容忍、CI 侧同款口径，予以认可。**

原推荐的「条件化」被实测推翻，理由见 §0.1——16.9 秒不值得为省它引入条件分支的失效面。

**追加一条要求（运维回执请包含）**：`run: true` 意味着**未改前端的推送也要付这 16.9 秒**。若后续用户抱怨推送变慢，正确的优化方向是「按 `overlayChanged` 条件化」，而**不是**放宽阈值或加豁免开关。请把这条写进 `prepush-gates.mjs` 的注释，避免后人以「太慢」为由拆掉门禁。

**待：总管第二签 + 运维实施回执（含实测耗时）**
