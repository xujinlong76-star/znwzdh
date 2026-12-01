# 契约研究 · 首访成功导航率埋点（W145，2026-11-30）

> **⚠️ 本文已被 `docs/adr/0008-favorite-reachability-contract-freeze.md` 取代（2026-11-30，架构裁定）。**
> 取代要点：① 保留本文的**单 kind `first_visit_navigation`** 模型（否决 SPEC 的两 kind 形态，理由见 ADR §3.0）；
> ② **否决本文的 `navigated` 布尔字段**——同一件事用既有 `outcome: 'success' | 'empty'` 表达，多一个字段就多一套要逐字对齐的词表；
> ③ `sessionId` 的来源裁定为「复用 `navhub_crdt_client_id`，不存在就生成并写回同一个键」，不新造存储键；
> ④ 本文未覆盖的**幂等缺口**（`site_id IS NULL` 时唯一索引失效）已列为 ADR 缺口 A，裁决前不得合入。
> 实施口径以 ADR-0008 为准；本文保留作为研究记录。

> 状态：**已被 ADR-0008 取代的研究稿**（原文如下），供实现方按清单落地；本轮不改代码、不改 generated、不提交。
> 依据：PRD-首访信任-2026-11-27.md:14、SPEC-首访信任-2026-11-27.md:19（北极星「首访成功导航率」当前未度量，P1 埋点缺口）。
> 证据均为本次实测（grep / read），每条带文件:行号。

## 0. 结论先行

**不新增端点**。复用既有 `POST /api/events`（`apps/api/src/routes/telemetry.ts:68`），它是公开写、限流 120/min（测试 10000）、bodyLimit 16KB，字段已足够表达「首访会话 + 成功导航」，加端点只会多一个需要契约登记/网关策略/守卫的面。

需要的改动只有两类：
1. **EVENT_KINDS 加 1 个值** `first_visit_navigation`（事件字典唯一真相源，telemetry.ts:36-54）；
2. **body schema 加 2 个可选字段** `sessionId` 与 `navigated`（telemetry.ts:73-106），二者都进 `meta`（telemetry.ts:127-137）。

`source` 枚举（`telemetry.ts:89`，现有 `search | copilot_citation`）**不需要扩**。它与 site-reports 的 source（`site-reports.ts:26` = `site-detail|search|peek`）是两套不同语义：前者是"点击发生在哪种结果里"，后者是"纠错上报来自哪个页面"。首访埋点的来源维度用新增的 `navigated` 表达（成功方式：打开站点 / 有结果搜索），不要把 `peek` 混进点击 source。

## 1. 现状证据（grep 实测）

| 事实 | 证据 |
|---|---|
| 事件字典唯一真相源 | `apps/api/src/routes/telemetry.ts:36` `const EVENT_KINDS = [`，:74 `kind: z.enum(EVENT_KINDS)` |
| 现有 kind 全集 | telemetry.ts:37-53：click / favorite / unfavorite / impression / dismiss / plugin_view / plugin_install_click / plugin_uninstall_click / plugin_share / vault_status / vault_sync / vault_pull / vault_delete / diy_appearance_click / diy_open_click / diy_shortcut_e / settings_handoff / click_delivery |
| outcome 词表 | telemetry.ts:57-59：success / failed / conflict / empty / deleted / absent / no_identity |
| 点击 source 枚举仅两值 | telemetry.ts:89 `source: z.enum(["search","copilot_citation"])` |
| meta 组装处 | telemetry.ts:127-137（identity / slug / outcome / code / position / source） |
| 全局模型身份硬门槛 | telemetry.ts:159-167：`req.auth.ownerIdentity || (signature?.mode==="v3" && signature.purpose==="user")` 才进 `recordFeedback` |
| 匿名身份解析 | `apps/api/src/routes/shared.ts:373` `identityOf`；:443 `requestIdentityOf`（owner 优先）；telemetry.ts:108-113 取身份并 `resolveCanonicalIdentity` |
| telemetry 关闭开关 | telemetry.ts:114-123：`getUserSettings().telemetryEnabled===false` → `recordedIdentity=null`（事件仍落库，只是无主） |
| 前端投递入口 | `apps/web-overlay/src/lib/navhub-api.ts:3097` `trackPluginEvent`、:530 `buildClickEventBody`、:567 `deliverClickEvent`（:568 `hubUrl('/api/events')`） |
| 前端事件字典须与服务端逐字一致 | `navhub-api.ts:3131` 注释 + 守卫测试 `apps/web-overlay/test/vault-telemetry-contract.test.ts` 等（grep EVENT_KINDS 12 命中） |
| 已有会话级 id 可复用 | `apps/web-overlay/src/hooks/use-crdt-roaming.ts:64-68`：sessionStorage `navhub_crdt_client_id`，按标签页隔离；`crdt-presence.ts:12` 说明"一个 clientId 就是一个标签页" |
| 首访引导键（本机） | `apps/web-overlay/src/lib/onboarding.ts:15` `navhub:onboarding:v1`（localStorage，跨会话；**不是**会话维度，不能当 sessionId） |

## 2. 事件与字段契约（建议冻结形态）

### 2.1 EVENT_KINDS 新增 1 项

`apps/api/src/routes/telemetry.ts:53` 之后、`] as const`（:54）之前追加：

```ts
  /**
   * 首访成功导航率（北极星，PRD:14 / SPEC:19）：一次会话内完成
   * 「打开站点 ∨ 有结果搜索」即分子。分母 = 同 sessionId 的 first_visit_navigation
   * 其中 navigated=false 的那条（会话落地即报一次"未成功"基线）。
   * 只按 sessionId 去重，不依赖身份：首访多为匿名。
   */
  "first_visit_navigation",
```

理由：不拆成 `first_visit_success` / `first_visit_fail` 两个 kind——同一行为的不同结局用 outcome/navigated 表达，与 vault_* 的"分支不拆 kind"纪律一致（telemetry.ts:32-34）。

### 2.2 body schema 新增 2 字段（`telemetry.ts:73-106` 内）

```ts
  /** 首访会话 id：复用 sessionStorage 的 navhub_crdt_client_id，长度受限（会进 meta LIKE） */
  sessionId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  /** 本次首访是否完成成功导航：true=打开站点或有结果搜索；false=会话基线 */
  navigated: z.boolean().optional(),
```

- `sessionId` 字符集/长度照抄 `eventId`（telemetry.ts:103），因为它会被拼进 `meta LIKE ?` 的匹配模式，不能放任意字符。
- `navigated` 用 boolean 而非 string，避免"true"/"1"/"yes" 多种写法污染聚合。

### 2.3 meta 组装（telemetry.ts:127-137）

在 meta 条件与对象里各加一行：

```ts
  ...(body.data.sessionId ? { sessionId: body.data.sessionId } : {}),
  ...(body.data.navigated !== undefined ? { navigated: body.data.navigated } : {}),
```

并把条件头（:128）补上 `|| body.data.sessionId || body.data.navigated !== undefined`，否则只带这两个字段的事件 meta=undefined，落库后无法按 sessionId 查询。

### 2.4 身份口径（关键，不改 159-167 的全局模型门槛）

- **首访埋点一律不进 `recordFeedback`**。`telemetry.ts:165-167` 的触发条件是 `kind === click|favorite|dismiss`，新增 kind 不在其中，天然不会污染 LinUCB 全局模型；不要为了"给首访加分"去扩这个条件——telemetry.ts:159-164 明确全局模型只认真实 owner / v3 user 签名，匿名签名不可背书，而首访绝大多数是匿名。
- **匿名也要能落库**：`identity` 为空时（telemetry.ts:113）`recordedIdentity=null`，但 `recordEvent` 照常执行（:141），meta 里只是没有 identity。首访成功率按 `sessionId` 聚合，不按 identity，因此匿名访客完整计入。
- **telemetryEnabled=false 的用户**：`recordedIdentity=null`（:125），但事件仍落库、sessionId/navigated 照常进 meta——北极星是站点运营指标，不是个性化数据，不受用户画像开关影响。若产品要求"关了遥测就完全不记"，则需改 :125 的语义，那是**独立决策**，不在本单最小方案内。

## 3. 落点清单（可直接交实现）

| # | 文件 | 行号 | 动作 |
|---|---|---|---|
| 1 | `apps/api/src/routes/telemetry.ts` | :53-54 | EVENT_KINDS 追加 `"first_visit_navigation"` |
| 2 | 同上 | :89 后 | body schema 加 `sessionId` / `navigated` 两个可选字段 |
| 3 | 同上 | :128 / :136 | meta 条件与对象各加两行 |
| 4 | `apps/api/test/telemetry.test.ts`（或同域测试） | 新增 | POST 一条 `{kind:"first_visit_navigation", sessionId:"abc", navigated:true}` → 200；`SELECT meta FROM events WHERE id=...` 回读含 `sessionId:"abc"` 与 `navigated:true`；非法 sessionId（含空格/超 64）→ 400；不带身份匿名可写成功 |
| 5 | `apps/web-overlay/src/lib/navhub-api.ts`（前端域，本单不改） | :3139 附近 | 若前端要加 kind 联合，须与服务端 EVENT_KINDS 同步；守卫测试 `apps/web-overlay/test/*telemetry*.test.ts` 会逐字比对 |
| 6 | 前端首访埋点调用（W124/前端域） | `use-crdt-roaming.ts:64` | 复用 `navhub_crdt_client_id` 作 sessionId，经 `hubUrl('/api/events')` 投递；基线 navigated=false 在首屏发出，成功事件（打开站点/有结果搜索）发 navigated=true |

**不需要**：新端点、新表、新 migration、REST 契约生成（`rest-contracts.generated.ts:3742` 的 `"POST /api/events": OkResponse` 不随 body 变化，响应仍是 `{ok:true}`）、hub-route-policy 变更（路径不变）、site-reports 的 source 枚举。

## 4. 校验方式（实现后验收命令）

- `npx vitest run apps/api/test/telemetry.test.ts` → 新断言全绿（含匿名写入、meta 回读、非法 sessionId 400）。
- `node scripts/check-generated-all.mjs` → 4/4（证明没碰契约生成链；本单不应产生任何 generated 漂移）。
- `node scripts/typecheck.mjs` → exit 0。
- 变异自检（改 kind 白名单/字段名后再跑必红，还原必绿）按团队 byte-safe 纪律：用 Node fs + 临时副本，`git hash-object` 前后一致。

## 5. 口径提醒（给产品/测试）

- 分母定义要写进验收：**同一 sessionId 只要在会话内任一时刻发出过 `navigated=true`，该会话计入分子**；`navigated=false` 是会话落地基线，不是"失败"终态。按 sessionId 去重，一个会话多条 true 只算一次。
- sessionStorage 按标签页隔离且复制标签页会复制 id（`crdt-presence.ts:22-23` 已知局限），与 CRDT presence 接受同一局限，可接受。
- 该指标当前**无法从既有 events 反推**（历史数据无 sessionId/navigated），上线后从零累积，不要承诺"回看历史趋势"。
