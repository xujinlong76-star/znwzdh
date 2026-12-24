# ADR-0008 · 收藏可达性小批的 API/Schema 契约冻结（不新增端点 · 一个 kind + 一个可选字段 · 幂等走无 siteId 部分唯一索引）

- **状态**：accepted（2026-11-30 冻结；2026-12-01 补裁决缺口 A = 选项 3，总管批准。实施由前端 + 后端 + 存储按文件所有权落地）
- **上游**：W142（总管派单，契约冻结只读研究）、W141（会议方向②）、SPEC `docs/specs/SPEC-收藏可达性-2026-11-30.md`（v2）
- **取证时点**：2026-11-30 13:4x，`HEAD=d8bf8eaf`，只读，未改任何源码、未 commit/push。

## 问题

三件事要开干，先把契约钉死，缺一项不算冻结（铁律 3）：

1. 搜索结果卡一键收藏复用现有 `FavoriteButton`——有无契约缺口？
2. `/ask` 入口补齐——有无新端点需求？
3. 首访埋点——`EVENT_KINDS` 要扩哪些值？

## 结论（逐条，先给判定）

| # | 事项 | 要不要新增端点 | 要不要改 Schema | 要不要动生成链 | 判定 |
|---|---|---|---|---|---|
| 1 | 搜索卡收藏 | **否** | **否** | **否** | 复用现成，零契约改动（实现已在工作树） |
| 2 | /ask 入口 | **否** | **否** | **否** | 纯前端链接，`GET /api/ask/status` + `POST /api/ask` 已存在并已入契约 |
| 3 | 首访埋点 | **否**（复用 `POST /api/events`） | **是**：`EVENT_KINDS` +1（`first_visit_navigation`）、请求体 +1 可选字段 `sessionId`、`meta` 构造 +1 键 | **否**：两份生成物都不变（只改请求体，响应仍是 `OkResponse`），但必须跑 `--check` 自证 | 唯一实质契约改动 |

## 逐条证据

### 1. 搜索卡收藏：零契约缺口（但要补一条「客户端岛纯度」说明）

- `FavoriteButton` props 只要 `{ siteId, title, href, icon?, description? }`（`apps/web-overlay/src/components/favorite-button.tsx:12-23`），`HubSearchHit.site` 六字段全覆盖（`apps/web-overlay/src/lib/navhub-api.ts:110` 的 `HubSite`）。
- 收藏态走本机 `localStorage` + `useSyncExternalStore` 单站订阅（`hooks/useFavorites.ts:391-400`），`toggleFavoriteSite` 同步本地、登录态下再 `addFavorite/removeFavorite`（`hooks/useFavorites.ts:409-440` → `lib/navhub-api.ts:1365/1376`）。**全部是既有端点，无新增。**
- 服务端收藏事件本来就由后端自己在 `POST /api/favorites` 里记（`apps/api/src/routes/favorites.ts:141`、`:321` `recordEvent("favorite")`），前端不需要另外发 —— 也就是说「搜索卡收藏」不产生任何新的 events 契约面。
- **一个真实约束（不是缺口，是判据）**：`search-results.tsx` 被守卫钉死为**纯服务端组件**——`apps/web-overlay/test/search-hotwords.test.ts:95-99` 断言源码里不含 `'use client'`。挂 `FavoriteButton`（本身是 `'use client'` 的 memo 组件）不违反这条（RSC 可以渲染客户端组件），但**不得**为此文件加 `'use client'`，否则该守卫立刻红。这是实施红线，写进契约。
- 行为面无现存断言：`apps/web-overlay/test/p3-13-search-result-row.test.ts:66-94` 只断言标题/直达/无 26px 详情按钮，不涉及星标。**需要测试补一条行为级断言**（不是契约改动）。

### 2. /ask 入口：零契约缺口

- 端点早已存在并已冻结：`GET /api/ask/status`、`POST /api/ask`（`apps/api/src/routes/ask.ts`），已进路由策略 `apps/web-overlay/src/lib/hub-route-policy.generated.ts:91-92`（`scope: "public"`），响应类型已进契约 `rest-contracts.generated.ts:3652` `"GET /api/ask/status": AskStatusResponse`。
- 深链预填已实现：`apps/web-overlay/src/app/ask/page.tsx:17-29`（`?q=` → `initialQ`，`slice(0, 500)` 与 `askSchema.question.max(500)` 对齐）。
- **结论**：入口补齐是纯前端 `<Link href="/ask">`，**不新增端点、不改 Schema、不动生成链**。
- **权限边界（必须写进 UI 契约）**：`POST /api/ask` 对匿名一律 401（`apps/api/src/routes/ask.ts:11-12` 注释 + 路由内身份判定），收藏 <5 条不开放（`ASK_MIN_FAVORITES = 5`，`:51`）。所以入口可以常显，但落地页必须自己处理「未登录 / 收藏不足」两态——这属 UI 状态规范，不属 API 契约。

### 3. 首访埋点：唯一实质契约改动（且有幂等缺口）

**为什么不能复用现成 kind**：现有 `EVENT_KINDS`（`apps/api/src/routes/telemetry.ts:36-54`）只有 `click/favorite/unfavorite/impression/dismiss/plugin_*/vault_*/diy_*/settings_handoff/click_delivery` 十一组，**没有任何 first-visit 类事件**：`git grep -n 'first_visit|session_start' -- apps/web-overlay/src` 0 命中，`apps/api/src` 亦 0 命中。北极星（首访成功导航率）当前不可计算。

#### 3.0 先裁定：两份稿子的命名冲突，以及 SPEC 的两事件模型有一处会让北极星算错

冻结前必须先解决，否则「冻结」的是两套互斥字典：

| 稿子 | 事件模型 | 命名 | 状态 |
|---|---|---|---|
| `docs/specs/SPEC-收藏可达性-2026-11-30.md:57-58` | **两个 kind** | `first_visit_session` + `first_visit_nav_success` | 待冻结 |
| `docs/contracts/first-visit-navigation-telemetry-2026-11-30.md:12-14` | **一个 kind + `navigated` 布尔** | `first_visit_navigation`（+ `sessionId`/`navigated`） | 待冻结 |

**裁定：采用契约稿的单 kind + `outcome`，共 1 个新 kind，理由有两条，且都不是口味问题**：

1. **两份文档都没有给对方留位置，同时冻结就是双模型**。必须二选一，否则前端常量数组与守卫测试必然两侧漂移（`telemetry.ts:25-26` 要求逐字一致）。
2. **SPEC 的两事件模型会让北极星分母漏算一半**。SPEC 定义「`first_visit_session` 在首访会话首次加载首页**且 brand 内容水合后**才发」（`:57`）。而首访用户完全可能直接落在 `/search?q=…`、`/hot`、`/site/:id`（外链分享点进来）——**这些会话永远不发分母事件**，但它们可能发出「成功导航」事件。结果是分子里出现分母没有的会话，比率 >100%，指标从第一天起不可信。单 kind + 会话基线（无论落地哪一页都发一条）才闭得上。

**因此冻结形态为：`first_visit_navigation` 单个 kind，用既有 `outcome` 区分两态**：

- `outcome: 'success'` = 分子：该会话首次完成「有结果搜索」或「打开站点/详情」；
- `outcome: 'empty'` = 会话基线（分母）：任何页面落地即发一次，**不是「失败」终态**，而是「这个会话存在」的证据；
- 复用 `EVENT_OUTCOMES`（`:57-59`）里已有的 `success` 与 `empty`，**不扩 outcome 词表**。语义上把 `empty` 读作「尚未发生成功导航」在本字典里是成立的（该词已用于 vault_* 的「无数据」态）；若要更严格，可在 `docs/contracts/` 里写清「first_visit_navigation 的 empty = 会话基线」，不必动枚举。

> 若总管坚持 SPEC 的两 kind 形态，**必须同时把 `first_visit_session` 的触发点从「首页水合后」改为「任意页面首个客户端渲染后」**，否则上面的分母漏算照旧存在。这是对 SPEC 的实质修正，需要产品经理回签。

#### 3.1 冻结的改动清单（全部集中在 `apps/api/src/routes/telemetry.ts`，加前端一处常量数组）

1. `EVENT_KINDS`（`:36-54`）追加**一个**值：

   ```ts
   // 首访成功导航率（北极星）：一个会话一条基线 + 成功后一条，用 outcome 区分
   "first_visit_navigation",
   ```

2. 请求体 z.object（`:73-106`）追加**一个**可选字段：

   ```ts
   /** 会话级标识：sessionStorage，关标签即失效（不能用设备级 anonId 代替） */
   sessionId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
   ```

   > **只要 `sessionId` 一个字段**。`navigated` 布尔**不采纳**：用 `outcome` 表达同一件事，多一个字段就是多一套需要逐字对齐的词表（`navigated:true` 与 `outcome:'success'` 并存，必然出现两者矛盾的脏行）。
   > 字符集与长度必须与 `eventId`（`:103`）同口径 —— 它会进 `meta LIKE ?` 预筛，不能带 `%`/`_`。

3. `meta` 构造（`:127-137`）追加 `...(body.data.sessionId ? { sessionId: body.data.sessionId } : {})`，并把条件头（`:128`）补上 `|| body.data.sessionId`（见缺口 B）。

> **不需要**改 `EVENT_OUTCOMES`（`:57-59` 已有 `success`/`empty`），**不需要**改 `source` 枚举（`:89` 已有 `search`），**不需要**新表（`events` 表足够，DDL `packages/store/src/driver.ts:305-309` 无外键约束）。

#### 3.2 `sessionId` 从哪来：不要新造，但也不能直接用 CRDT 的

- **可复用的现成会话键**：`sessionStorage['navhub_crdt_client_id']`（`apps/web-overlay/src/hooks/use-crdt-roaming.ts:64-68`，格式 `client_xxxxxxxx`，符合正则；`lib/crdt-sync.ts:39` 已声明「复用不新建」）。
- **但它是惰性生成的**：只在 `useCrdtRoaming()` 挂载时才写（`hooks/use-crdt-roaming.ts:61-68`，调用方仅 `components/crdt/crdt-sync-status-pill.tsx:30` 与 `hooks/use-handoff-cloud-sync.ts:93`）。首访埋点不能假设它已存在。
- **裁定**：抽一个 `lib/visit-session.ts` 的 `getVisitSessionId()`，内部**先读 `navhub_crdt_client_id`，没有就生成并写回同一个键**。这样：① 不新增存储键，不与 CRDT presence 的「一个 clientId 就是一个标签页」语义冲突（`crdt-presence.ts:12`）；② 首访埋点与 CRDT 共用同一个会话身份，未来对齐漏斗不需要再映射一张表。
- **已知局限（接受，必须写进验收）**：sessionStorage 按标签页隔离，且**复制标签页会连 id 一起复制**（`crdt-presence.ts:22-23` 已记录同一局限）。这意味着同一个 sessionId 可能对应两个标签页的两次「首访」。首访样本里这种情况占比极低，且与 CRDT presence 的既有取舍一致——不为它引入更强设备指纹（那是隐私面扩张，本批明确不做）。

**生成链影响（必须跑，不许手改）**：

| 生成物 | 是否受本次影响 | 依据 |
|---|---|---|
| `apps/web-overlay/src/lib/rest-contracts.generated.ts` | **否** | `POST /api/events` 的响应 schema 是 `OkResponse`（`packages/core/src/rest-responses.ts:2910`，#487 拆分前行号；实体现位于 `rest-responses/` 目录），本次只改**请求**体；`buildContractTypesText` 只由响应 schema 派生 |
| `apps/web-overlay/src/lib/hub-route-policy.generated.ts` | **否** | 未新增路由路径；`POST /api/events` 已在 `:139`（`scope: "public"`） |
| 前端事件联合类型 | **是（手写，非生成）** | `lib/navhub-api.ts:3139-3149`（vault）/ `:3217-3219`（settings_handoff）同款：kind/outcome 常量数组 + 派生类型 + `*TelemetryVocabulary`，守卫测试两侧逐字比对 |

**仍要跑一次复核命令**（不是因为它会变，而是禁止「以为不会变就没跑」）：
```
node scripts/generate-rest-contract-types.mjs --check
node scripts/gen-hub-route-policy.mjs --check
node scripts/check-rest-contract-coverage.mjs
```
三者 exit 0 才允许合入。手改生成物 = 契约事故（铁律）。

## ⚠️ 冻结时发现的两个缺口（必须随本批一起决定，不许带病上线）

### 缺口 A：`sessionId` 幂等——当前唯一索引拦不住

端侧「点击出箱」会重放（`repository/events.ts:38-45` 注释），所以首访事件必须幂等，否则分母被灌水。但现有唯一索引是：

```
packages/store/src/migrate.ts:727
CREATE UNIQUE INDEX IF NOT EXISTS events_event_id_uniq
  ON events(kind, site_id, event_id, event_day) WHERE event_id IS NOT NULL
```

**`site_id IS NULL` 的行在 SQLite 与 PG 上都不互斥**（`migrate.ts:725-726` 已明说：「没有 siteId 就没有『同一站点的重复点击』语义，交给应用层判断」）。而 `first_visit_navigation` 的**会话基线**天然没有 `siteId`（它描述会话，不描述站点）——**唯一索引对它完全失效**。

同理「有结果搜索」路径的 `success` 事件也没 `siteId`（只有 `query`）；只有「打开站点详情」那条带 `siteId`。也就是说：**同一个 kind 的两条分支，一条受索引保护、一条不受**，这是最容易漏测的形态。

**三个候选（已裁决，2026-12-01）**：

1. **给首访事件硬塞一个合成 `siteId`**（如 `'__session__'`）来蹭现有索引 —— **否决**：语义污染，`site_id` 会被后续漏斗查询当真站点连表，且 `bumpVisit` 分支只对 `click` 生效但查询侧不会知道。
2. **把幂等键收进 `meta` 后由应用层保证**：客户端以 `sessionId` 为幂等键生成 `eventId = 'fv-' + sessionId`（`^[A-Za-z0-9_-]{1,64}$` 内），依赖 `recordEvent` 的 `meta LIKE` 预筛去重——但该预筛被 `if (eventId && payload.siteId && eventDay !== null)`（`events.ts:84`）挡住，无 `siteId` 直接跳过。**它要求改业务判定逻辑（去掉 `payload.siteId` 守卫）**，等于把「有没有 siteId」这条语义从存储层挪走，影响所有现存调用方。**否决**：修复面比缺陷本身大。
3. **（采用）新增无 `siteId` 的部分唯一索引**：
   ```sql
   CREATE UNIQUE INDEX IF NOT EXISTS events_event_id_null_site_uniq
     ON events(kind, event_id)
     WHERE event_id IS NOT NULL AND site_id IS NULL
   ```
   与现有 `events_event_id_uniq`（`migrate.ts:727`，条件 `site_id` 参与键）**互补而不重叠**：带 `siteId` 的事件走旧索引，首访这类无站点的事件走新索引，两边的键都不再出现「NULL 不互斥」的空洞。PG / SQLite 双方言都支持部分索引（已有先例：`users_email_unique_idx`，`migrate.ts:717`）。

   > **索引键为什么不含 `event_day`（2026-12-01 修正，原定义含该列，实测拦不住）**：`repository/events.ts:82` 的 `eventDay = eventId && payload.siteId ? … : null` —— 无 `siteId` 时 `event_day` **恒为 NULL**，而 NULL 在唯一索引里彼此不互斥。也就是说把 `event_day` 放进键，等于在修 `site_id` NULL 空洞的同时，又用另一列 NULL 造出同一个空洞。这与 `site_id` 的问题是**同一个陷阱换了个列**，不是两件事。

**裁决状态：选项 3 已定（2026-12-01，架构裁定 + 总管批准；索引键同日修正去 `event_day`）。** 落地约束四条：

- 走 `packages/store/src/migrations/schema-migrations.ts` 的**新版本号**（不动 `migrate.ts:727` 的既有条目，也不改 `driver.ts` 的新库 DDL——新库同样经由迁移补齐，避免两处定义漂移）；
- 迁移必须**幂等可重放**（`IF NOT EXISTS`）。**不做自动删除**：建索引前先探测存量重复，有重复则拒绝建索引并把明细抛给人工判断（`CREATE UNIQUE INDEX` 本身也会失败，但报错难读）；
- 回滚：`DROP INDEX IF EXISTS events_event_id_null_site_uniq`，**不动数据行**——索引只是约束，删掉即回到当前行为，已落库事件全部保留；
- **这是无 `siteId` 事件的唯一兜底**：`repository/events.ts:82` 让无 siteId 行的 `event_day` 恒 NULL，同文件 `:84` 的预筛守卫 `if (eventId && payload.siteId && eventDay !== null)` 也一样要求 `siteId` —— 两条 app 层去重路径对无站点事件**同时失效**。索引不是在预筛之上再加一层保险，它是**仅有的一层**。这也意味着索引一旦失效，缺口会以「静默重复落库」的形式回归，不会有任何报错。

**跨天语义（刻意更严，非缺陷）**：索引键去掉 `event_day` 后，同一个 `(kind, event_id)` 在无 `siteId` 下**跨天也只允许一行**，而不是像带 `siteId` 的旧索引那样按日桶重置。这是刻意的——首访会话、`vitals` 这类事件本就是「一次发生一条」的语义，按天重置会让端侧隔天重放绕过约束。代价是客户端**必须每次会话生成新的 `eventId`**（如 `fv-<sessionId>`，`sessionId` 过 `^[A-Za-z0-9_-]{1,64}$`，与 `telemetry.ts:103` 的 `eventId` 同口径，因为它会进 `meta LIKE` 预筛）；复用旧键会被正确拦下，这正是想要的。

**落地前 `first_visit_navigation` 仍不得合入**（否则无 siteId 的事件没有幂等保护，分母会被端侧重放灌水，北极星从一开始就是错的）。索引迁移与事件字典**必须同一批提交**，不允许「先上埋点、索引下个迭代补」。

### 缺口 B：`meta` 构造的前置条件

`:127-128` 的 `meta` 只在「identity ∨ pluginSlug ∨ outcome ∨ code ∨ position ∨ source」任一存在时才构造对象。冻结形态下首访事件会带 `outcome`（`success` 或 `empty`），所以这条**当前恰好成立**；但这是一条隐式依赖——一旦有人把 `outcome` 设为不发（例如只发纯基线），`meta` 就变 `undefined`，`sessionId` **写不进去且不报错**。

**修复**：`:128` 的条件里追加 `|| body.data.sessionId`。这是必须随本批一起改的一行，否则「带 sessionId」这条契约形同虚设。

## 代价 / 回滚 / 影响面

- **代价**：后端 `telemetry.ts` 一处 2 行改动（1 个 kind + 1 个字段）+ 1 行 meta 条件；前端新增 `lib/visit-session.ts`（复用/生成 `navhub_crdt_client_id`）+ 两处上报调用 + 常量数组；选项 3 已定，故必含一次 store 迁移（新版本号 + 部分唯一索引 + 历史重复清理）。
- **回滚**：从 `EVENT_KINDS` 删 `first_visit_navigation`、schema/meta 删 `sessionId`、前端删上报。**历史 events 行保留**（审计数据不删）；灰度期用 `kind = 'first_visit_navigation'` 查残留消费方。
- **影响面**：`apps/api/src/routes/telemetry.ts`、`apps/web-overlay/src/lib/navhub-api.ts`、新增 `lib/visit-session.ts`、`packages/store/src/migrations/schema-migrations.ts`（缺口 A 选项 3 的索引迁移）。守卫测试三处（`home-diy-vault-telemetry-guard.test.ts:126/149`、`me-overview-settings-parity-guard.test.ts:223`、`plugin-funnel-denominator-guard.test.ts:259`）都是 `toContain` 逐值检查，**追加 kind 不会让它们变红**（已实测：6 个相关套件 106 个测试全绿）。
- **不新增依赖、不新增表、不新增路由。**

## 元规则：裁决变更的回写顺序（2026-12-01 立，W215）

**这条规则源于同一类事故的第 4 次复发，而且第 4 次漏的就是源头文档本身。**

事故链条：缺口 A 的索引键从「含 `event_day`」改成「不含」，裁定由总管与架构师讨论后变更，存储侧按新定义实施了，但 ADR 正文还写着旧 DDL。下游（SPEC / CHECK 四处）此前也各漏过一次。合计五处，其中一处就是本文件。

**规则**（裁决一旦变更，按此顺序执行，不得跳步）：

1. **先改 ADR 自身**。ADR 是裁决的源头，不是事后总结。源头没改，下游照着旧值改只会扩大不一致面。
2. **再 `grep` 全 docs 找下游**，逐处回写：
   ```bash
   node -e "const{execSync}=require('child_process');console.log(execSync('git grep -n \"<被改的判定文本>\" -- docs',{encoding:'utf8'}))"
   ```
   注意搜的是**被改的具体文本**（旧 DDL、旧字段名、旧 kind 名），不是议题名——搜议题名会命中所有「提到过这件事」的地方，搜文本才命中「还写着旧值」的地方。
3. **回写完成前，该裁决视为未生效**。下游还写着旧值，就是有人会照着旧值实现。

**为什么必须写进 ADR 而不是只写进群规**：群消息会被冲掉、新人不会回读；ADR 是同一条裁决的唯一长期载体。写在正文里，下次有人改这条裁决时会先看到它。

**自检方法**（可机械化）：本文件里 `event_day` 只应出现在「解释为何不含它」的说明句中，不应出现在任何 DDL 定义行。这条判断可以写成断言，见下方证据段。

## 本次实测证据

```
$ node scripts/check-web-overlay.mjs
[check] OK：2310 个覆盖层文件与 apps/web 一致（反向候选 334 个，仅告警）   EXIT=0

$ npx vitest run apps/web/test/{p3-13-search-result-row,search-category-scope,search-hotwords,
    search-engine-switch,home-diy-vault-telemetry-guard,plugin-funnel-denominator-guard}.test.ts
Test Files  6 passed (6)
     Tests  106 passed (106)
  Duration  6.75s
```

（说明：overlay/test 不在 vitest 收集面，按 ADR-0005:25-33 一律跑镜像 `apps/web/test/**`；两棵树内容一致已核对 —— `search-results.tsx` 两侧 sha1 同为 `83670de4…`、54305 字节。）
