# 安全评估 · 场景生成面匿名可写 + 4 条写路由 scope 形态（W340）

> 只出评估与契约建议，**未改任何代码、未改门禁、未收紧行为**。
> 取证：2026-12-04 18:1x，本机实读源码。

## 0. 结论

| 问题 | 结论 | 风险 |
|---|---|---|
| (a) `POST /api/scenes/generate` 匿名可写 | **是有意的产品形态，但当前实现有一处真缺口**：`save:true` 时匿名可无界写 `scene_generated` 表，且该表**无任何清理机制**。建议**保持匿名生成（不升 scope:user）**，改为给 `save` 分支加门槛 | **P1**（不是 P0：AI 烧额度已有匿名合池闸；真风险是这处无界写入） |
| (b) 4 条路由 scope 声明与 handler 拦截不一致 | **不应统一上移到 policy 层**，现有「声明 public + handler 拦截」是**刻意的正确形态**，理由见 §3 | **P3**（形态本身无风险，只是需要在文档里说清） |

**与 W339 报告的两处数字更正（都影响结论）**：

1. **限流是 `max: 6`，不是 10/min** —— `routes/scenes.ts:121` 原文 `rateLimit: { max: 6, timeWindow: "1 minute" }`。滥用面测算要按 6/min 算，不是 10。
2. **「临时 detail 不落业务表」只对 `save:false` 成立** —— `scenes.ts:131-138` 的 `if (parsed.data.save)` 分支会调 `saveGeneratedScene` **真落库**，且 `createdBy: identity` 在匿名时是 `null`。W339 的表述漏了这个分支。

## 1. (a) generate 面匿名可写：安全评估

### 1.1 是不是有意的产品形态？—— 是，证据充分

`routes/scenes.ts:114-118` 的路由注释写明产品意图：

> 一句话生成场景包（P2）：模型拆步骤 → 每步站内真实召回。**不落库、不进 sitemap**：返回的是临时 detail（scene.generated=true），前端必须标「AI 生成·未审核」。

`scene-generate.ts:1-14` 的文件头进一步说明「模型不可用一律降级为按原话检索，如实标 `mode:"local"`」——**降级路径是为匿名/无额度场景设计的**，说明「不登录也能用」是预期内的。`scenes.ts:128` 的 `identityTrusted(...) ? requestIdentityOf(...) : null` 是标准形态：**有身份就用，没有就按匿名走**，不是遗漏。

**结论**：匿名生成 → 满意后登录保存，是合理的产品漏斗。不该升 `scope:user`。

### 1.2 AI 配额烧刷风险：**已被闸门覆盖，不是主要风险**

这是本次评估最需要纠正的一点。`scene-generate.ts:149` 明确接了配额闸：

```ts
const quota = await reserveLlmQuota(ctx, identity, { source: llm.source });
if (!quota.ok) degraded = "quota";
```

而 `llm-quota.ts:19-25` 的三档口径里，**匿名流量有独立的「合池」额度**：

> `anonymous`：没有身份（identity 为 NULL）的流量**合池**计数 —— 它不是「每人一份」，而是「所有无法归属的请求共享一份」……
> `system`：过去 24h 内所有非用户自带 key 的消耗合计，即运维者那把 key 的总预算。

**所以匿名刷这个接口，花的是「匿名合池」和「system 总预算」两份有上限的额度**，不是无限烧。`llm-quota.ts:13-17` 还专门记了「先查后写的并发缝」已用事务修掉（SQLite `BEGIN IMMEDIATE` + PG advisory lock），并发刷也会被正确计账。

**额外防线**：`scene-generate.ts:25-27` 有 10 分钟 query 哈希缓存 + `CACHE_MAX = 30`（LRU）。同一句话重复刷不烧额度。

**残余风险（可接受）**：攻击者用**每次不同的 query** 绕过缓存，按 6/min 打满。但每一次都会被 `reserveLlmQuota` 计账，触到上限就降级为 `mode:"local"`（不调模型）。**这是设计好的降级，不是漏洞。**

### 1.3 真正的缺口：`save:true` 的匿名无界写入

这是我在核对时发现的、W339 没提到的问题，也是本次评估唯一建议动手的地方。

**链路**：

```
scenes.ts:131   if (parsed.data.save) {
scenes.ts:132     shareId = await saveGeneratedScene(ctx.repo, { ... createdBy: identity });
scene-generated.ts:46-49   INSERT INTO scene_generated (...) VALUES (?,?,?,?,?,?,?,?)
                           createdBy 匿名时为 null
```

**问题三条**：

1. **`save` 是客户端完全可控的布尔值**（`scenes.ts:39` `save: z.boolean().optional()`），匿名请求传 `true` 就落库；
2. **`scene_generated` 表无任何清理机制** —— 我 grep 了 `packages/store/src`，只有建表（`schema-migrations.ts:430` 版本 `20261204_scene_generated`）和 `INSERT`/`SELECT`，**没有 TTL、没有过期删除、没有数量上限**；
3. **写入量受限于两个 pretty loose 的闸**：路由 6/min，但这是**每分钟**不是每天——一天理论上限 `6 × 1440 = 8640` 行/来源；多来源并发则线性放大。每行含 `query`(≤200字) + `title` + `description` + `steps` JSON，量级几百字节到 1KB。

**风险评级：P1**。不是 P0（不会立刻打穿，且没有跨用户数据泄露——`scene_generated` 只有查询词和步骤，不涉隐私），但确实是**无界增长**：一个脚本可以把表写大，且因为无清理，**写入是永久的**。这与本仓「`events` 表要限流限长」是同族问题，而这里连长度上限之外的治理都没有。

### 1.4 建议形态（三条，按优先级）

**S1（推荐，最小改动）· `save:true` 要求可信身份**

把「保存」从匿名可用改为需要身份——**生成仍匿名，保存才要登录**。这正是产品漏斗的自然分界，也符合 `ANON_WRITE_SNAPSHOT:78-79` 已确立的判据「写的是调用者自己的数据？→ 处理器必须有 `userDomainWriteAllowed`/`identityAllowed`」。

```ts
// scenes.ts 的 save 分支前（示意，不在本单实施）
if (parsed.data.save) {
  if (!identity || !identityTrusted(ctx, req as never)) {
    reply.code(401);
    return { error: "UNAUTHORIZED", message: "保存并分享需要登录；生成无需登录" };
  }
  shareId = await saveGeneratedScene(...);
}
```

**成本**：一处 if，~5 行。**行为变更**：匿名带 `save:true` 从 200 变 401——但前端「保存并分享」按钮本来就在登录态才该出现，这是修正而非收紧用户体验。

**S2（配套，防已有数据）· 给 `scene_generated` 加保留期**

参照 `daily_briefs` 之外既有的清理任务模式（`jobs.ts` 有 `retention` 相关任务），加一条按 `created_at` 的过期删除（如 90 天或按行数上限）。**这一步即使 S1 不做也该做**，因为它同时兜住「历史遗留的无主行」。

**S3（可选）· 不加**。**不建议**给 `generate` 本身加登录门槛（升 `scope:user`）——那会砍掉产品的匿名漏斗，与 §1.1 的产品意图冲突，而且 AI 烧额度的问题已被 §1.2 的合池闸覆盖。

## 2. 关于「临时 detail 的内存/存储成本」

**内存**：`scene-generate.ts:27` 的 `cache` 是进程内 `Map`，有 `CACHE_MAX = 30` 硬上限 + LRU 淘汰（`:115-122`），**内存有界，不是风险**。

**存储**：见 §1.3——`save:true` 落库是无界的，这是真成本。**结论：内存侧无问题，存储侧有 P1 缺口。**
## 3. (b) scope 声明与 handler 拦截不一致：**不应统一上移**

### 3.1 现状不是「不一致」，是两套机制在管两件事

提案说「声明 public、handler 401/400 不一致，应统一为声明式 user/admin」。**我不同意这个方向**，理由是本仓已经有一套明确的语义区分，而且写在代码里：

`route-policy.test.ts:74-81` 的 `ANON_WRITE_SNAPSHOT` 判据原文：

> 变红时逐条确认三件事，再决定往哪边改：
> - 写的是调用者自己的数据？ → 处理器必须有 `userDomainWriteAllowed`/`identityAllowed`；
> - 写的是共享实例数据？ → 进 `PUBLIC_INSTANCE_WRITE_ROUTES` 并写清 why；
> - 根本不该匿名可写？ → 把 scope 提成 write/admin。

**第一条判据说的正是「声明 public + 处理器内拦截」这种形态。** 这是三条判据里的**合法答案之一**，不是缺陷。

### 3.2 为什么「声明 public + handler 拦截」是对的

两条机制管的是不同层面，把它们合流会丢信息：

| 机制 | 管什么 | 谁能配 |
|---|---|---|
| `scope` 声明 | **网关联邦与鉴权前置**：这条路由在 route-policy 里算什么级别、BFF 要不要带票 | 注册期，静态 |
| handler 内 `identityTrusted` / `userDomainWriteAllowed` | **业务语义**：这条请求操作的是谁的数据、只读令牌够不够 | 运行期，能看 body |

**关键在于**：`scope` 是**加载路由时**决定的静态属性，它看不见请求体。以 `scenes/submissions` 为例——

- 它 handler 里先 `requestIdentityOf` 拿身份、再 `identityTrusted` 验签、再 `userDomainWriteAllowed(req, "write")` 查令牌是否只读（`scenes.ts:165-177`）；
- **这三步里有一步（`userDomainWriteAllowed`）只有在拿到请求上下文后才能判断**——`scope` 是静态声明，无法表达「只读令牌要 403」。

如果把 `scope` 提成 `user`：

1. **会提前挡掉匿名请求，但挡法变了**——now 是 handler 返回 `400 MISSING_IDENTITY`（带可执行文案「先登录或在当前浏览器生成匿名身份后再投稿」，`scenes.ts:168`）；改成 scope 拦截就变成框架层的 `401`，**丢了那句指导用户怎么做的文案**。
2. **`userDomainWriteAllowed` 的 403 分支会变成死代码**——因为 scope=user 时只读令牌已经被框架挡在外面了，`readonly` 用户拿不到那个「当前令牌为只读，无法投稿」的精确提示。

### 3.3 正确做法：不改 scope，把「为什么」写进快照

这 4 条**已经**在 `ANON_WRITE_SNAPSHOT` 里登记了，且写了理由（`route-policy.test.ts:267-278`）：

> // - POST /api/scenes/submissions → 400 MISSING_IDENTITY：handler 内要求身份，
> //   公开级只表示「登录前可见入口」，真正闸在处理器（与快照内用户域写面同口径）。

**「公开级只表示『登录前可见入口』」这句话就是契约本身。** 它与快照里另外几十条用户域写面（favorites / search-history / wanted / public-pages 等）**完全同款**——这次 4 条没有任何特殊性。

**结论：P3，不需要工单。** 现有形态正确，唯一建议是在 `docs/` 里把「scope 是前置声明、handler 是业务闸」这条区分补一句系统性说明（见 §5 工单 3，可选）。

### 3.4 一个必须澄清的例外

`generate` 与另外 3 条**不是同一类**，不能一起处理：

| 路由 | 匿名结果 | 是否写库 | 定性 |
|---|---|---|---|
| `POST /api/scenes/generate`（`save:false`） | 200 | **否** | 纯计算，匿名合理 |
| `POST /api/scenes/generate`（`save:true`） | 200 | **是** | **P1 缺口，见 §1.3** |
| `POST /api/scenes/submissions` | 400 | 否（被挡） | 正确 |
| `POST/DELETE /api/me/scene-favorites` | 401 | 否（被挡） | 正确 |

所以「4 条一起评估」这个前提本身要拆开：**3 条无问题，1 条有分支问题**。

## 4. 若仍要统一 scope 的迁移成本（供总管权衡）

虽然我不建议做，但若决策要做，成本清单如下——**这不是一处改动**：

| 步骤 | 内容 | 风险 |
|---|---|---|
| 1 | 4 条路由 `scope: "public"` → `"user"` | 低 |
| 2 | 从 `ANON_WRITE_SNAPSHOT` 移除这 4 条 | 低（快照是精确列表） |
| 3 | **`hub-route-policy.generated.ts` 重生成** | 走 `gen:hub-policy`，禁手改 |
| 4 | **`rest-contracts.generated.ts` 可能受影响** | 走生成器复核 |
| 5 | **前端 BFF 转发要带票**：`apps/web-overlay/src/app/api/hub/[...path]/route.ts` 的 public 路由清单若含这 4 条，匿名请求会开始 401 | **中**——匿名用户点「生成」直接失败，这正是 §1.1 说的产品意图冲突 |
| 6 | e2e / api 测试里所有「匿名调用这 4 条」的用例全部要改期望 | 中 |
| 7 | handler 内已有的 `identityTrusted` / `userDomainWriteAllowed` 变成冗余，需决定删不删 | 低但**会丢 §3.2 说的精确错误文案** |

**成本结论**：中改（7 处 + 2 个生成物 + e2e 期望），且**主要代价是产品行为回退**而非工程复杂度。收益是「声明与行为字面一致」这个**形式上的整洁**——不值得。

## 5. 风险汇总与建议工单

| # | 项 | 评级 | 说明 |
|---|---|---|---|
| 1 | `save:true` 匿名无界写 `scene_generated` | **P1** | 表无清理机制，写入永久；建议 S1+S2 |
| 2 | AI 配额烧刷 | **P3** | 已被 `reserveLlmQuota` 匿名合池 + system 总预算双重覆盖，且有 10min 缓存 |
| 3 | 4 条路由 scope 形态 | **P3** | 刻意设计，符合 `ANON_WRITE_SNAPSHOT` 判据第一条 |
| 4 | 内存缓存 | **P3** | `CACHE_MAX=30` + LRU，有界 |

### 工单 1（建议开）：`save:true` 匿名写入加身份门槛 + 表保留期

```
标题：场景生成「保存并分享」匿名可无界写入 scene_generated，需加身份门槛与保留期
归属：后端（apps/api/src/routes/scenes.ts）+ 存储（scene_generated 清理任务）
优先级：P1

现状（实测）：
  routes/scenes.ts:131-138    save:true 时调 saveGeneratedScene，createdBy 匿名时 null
  routes/scenes.ts:39         save: z.boolean().optional() —— 客户端完全可控
  scene-generated.ts:46-49    INSERT INTO scene_generated，无上限
  grep scene_generated 全仓    只有建表 + INSERT/SELECT，无 TTL / 无删除 / 无数量上限
  scene_generated 建表        schema-migrations.ts:430 (20261204_scene_generated)

改动（两步）：
  1) save 分支前加身份校验：无 identityTrusted 时 401，文案说明「生成无需登录，保存需要」
  2) 给 scene_generated 加保留期清理（按 created_at 过期 或 行数上限），
     参照 jobs.ts 既有 retention 任务形态；须同时覆盖 layout 里无主的存量行

验收：
  - 匿名 POST /api/scenes/generate（不传 save 或 save:false）→ 200，行为不变
  - 匿名 POST /api/scenes/generate {save:true} → 401
  - 已登录 {save:true} → 200 且 shareId 非空
  - 清理任务跑完后，超期行被删除且 GET /api/scenes/generated/:id 对已删 id 返回 404
  - ANON_WRITE_SNAPSHOT 重跑 route-policy.test.ts 仍绿（generate 仍在快照内，因为生成仍匿名）
```

### 工单 2（不建议开）：4 条路由 scope 上移

见 §4 成本清单。**我的意见是不开**。若总管坚持要形式一致，按 §4 逐步做，并接受 §3.2 说的错误文案退化。

### 工单 3（可选，文档）：把 scope/handler 双层语义写进 docs

`route-policy.test.ts:74-81` 的三条判据目前只活在测试注释里。建议在 `docs/` 补一节，说清「`scope` 是注册期静态声明、handler 是运行期业务闸，两者不要求字面一致」。**零代码改动，防止下一次又被当成缺陷报上来。**

## 6. 一句话给总管

**(a) 匿名生成是对的，不要升 scope；但 `save:true` 有一条真的无界写入缺口，P1，建议单独开工单。**
**(b) 声明 public + handler 拦截是刻意设计，符合仓内既有判据，P3，不建议统一上移。**

**顺带纠正 W339 两个数字**：限流是 **6/min 不是 10**；「不落业务表」只对 `save:false` 成立，`save:true` 会落库。

