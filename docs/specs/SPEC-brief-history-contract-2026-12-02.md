# 契约冻结 · `GET /api/brief/history`（W313）

> **状态**：待总管范围签（已签）+ 本文架构契约签 + 测试 AC 可测性签。三方齐备前不得开工。
> **取证时点**：2026-12-02 13:0x，只读核查，未改任何代码。
> **上游**：`docs/specs/SPEC-brief时间线-2026-12-02.md`（PRD，11 条 AC）、W311 派单。
> **本文职责**：只冻结**端点契约**。实现（repo 方法 / route / loader / 视图）等三方签字后另派。

## 0. 与 PRD §3 的差异（先声明，避免两处描述打架）

PRD §3 写的是 `GET /api/brief/history?limit=&beforeDate=`，返回 `days[]`。**我冻结时改了两处**，理由如下：

| 项 | PRD 写法 | 冻结写法 | 理由 |
|---|---|---|---|
| 分页参数 | `beforeDate` | **`beforeDate` 保留** + 增 `limit` 上限校验 | `beforeDate` 是对的（按日期游标比 offset 稳：新增一天不会让翻页错位），保留；但必须给 `limit` 设上限，否则一次拉全表 |
| 条目摘要 | `newSiteCount` / `hotPickCount` | **不返回计数，返回 `newSites`/`hotPicks` 的截断摘要** | 计数会诱导前端自己拼「共 N 条」文案，而 N 来自 payload 解析后的数组长度——这正是 W287/W292 元信息纪律要防的「数字与实算脱节」。**不给计数，只给已截断的真实数组**，前端无法编造。 |

> 第二处是**收紧**不是放宽：PRD 的 `newSiteCount` 是一个「可以脱离内容存在的数字」，删掉它，AC-M1/M2 的实现面直接消失一半。

## 1. 端点契约

### 1.1 基本信息

| 项 | 值 |
|---|---|
| 方法 / 路径 | `GET /api/brief/history` |
| scope | **`public`**（只读、无用户维度；`daily_briefs` 表无 identity 列） |
| 鉴权 | **不需要**。与 `/api/brief/today` 同款（`routes/hotlist.ts:83` `config: { scope: "public" }`） |
| 缓存 | `revalidate` 语义由路由实现决定，**契约不承诺秒级新鲜度**（见 §3 粒度红线） |

### 1.2 入参

| 参数 | 类型 | 必填 | 默认 | 约束 |
|---|---|---|---|---|
| `limit` | int | 否 | **14** | `1 ≤ limit ≤ 60`。越界按边界截断（不报错，与既有 `/api/sites?limit=` 的截断风格一致）；`limit > 60` 视为 60 |
| `beforeDate` | string | 否 | 无（即从最新开始） | 必须匹配 `^\d{4}-\d{2}-\d{2}$`，否则 **400**；语义为**严格早于**该日期（不含当日） |

**为什么默认 14**：PRD §4 定「默认渲染最近 14 天」，端点默认值与 UI 默认同值，避免前端不传参时行为不一致。

**为什么 `beforeDate` 不用 `offset`**：`date` 是主键且按天追加，用 offset 时「新增一天」会让第 2 页整体后移一位、跨页重复。日期游标天然免疫。

### 1.3 出参 schema

```ts
interface BriefHistoryResponse {
  ok: true;
  /** 按 date 倒序（最新在前），长度 ≤ limit */
  days: BriefHistoryDay[];
  /** 是否还有更早的记录（用于「加载更早」按钮的显隐） */
  hasMore: boolean;
}

interface BriefHistoryDay {
  /** YYYY-MM-DD（Asia/Shanghai），取自 daily_briefs.date 原值，不做时区换算 */
  date: string;
  generatedAt: number;
  /** 小猫猫开场白（模板或模型，由 openingMode 标明） */
  opening: string;
  openingMode: "ai" | "template";
  /** 新收录摘要，**已截断**（≤ 8，与 brief.ts:189 NEW_SITES_LIMIT 同源） */
  newSites: BriefNewSite[];
  /** 新收录口径：today=当天真有新增；recent=当天无新增、给最近收录 */
  newSitesScope: "today" | "recent";
  /** 热榜精选摘要，**已截断**（每源 ≤ 5，与 brief.ts:188 同源） */
  hotPicks: BriefHotPick[];
}
```

**字段来源纪律**（全部来自既有形状，不另造）：

| 字段 | 来源 |
|---|---|
| `date` / `generatedAt` / `opening` / `openingMode` | `DailyBriefRecord`（`repository/records.ts:256-265`），直接取值，不重算 |
| `newSites` / `newSitesScope` / `hotPicks` | `DailyBriefRecord.payload` 解析后的 `BriefPayload`（`brief/brief.ts:179-186`）中同名字段 |

> **禁止**：不得在端点里重新组装 payload（不查 hotlist_entries、不查 sites 现算）。历史条目是**那一天的快照**，用今天的数据重算等于篡改历史。

### 1.4 错误与空态语义（对齐 `/api/brief/today`）

| 情形 | 状态码 | body | 依据 |
|---|---|---|---|
| 正常（含**空表**） | **200** | `{ ok:true, days:[], hasMore:false }` | 空态是合法状态，**不是 404**。前端据此渲染 AC-S1 文案 |
| `beforeDate` 格式非法 | **400** | 走既有 `badRequest`（`routes/shared.ts:71`），带 `code` + `requestId` | 与全站参数校验同款 |
| 中枢/DB 不可达 | **500** | 既有错误包络 | **不降级成空数组**——空数组会被前端渲染成「还没有历史简报」，这是把故障说成事实 |

**为什么空表返回 200 而不是 404**：`/api/brief/today?date=X` 用 404 是因为「**你指定的那一天**不存在」是个明确的否定回答（`hotlist.ts:95` `notFound(reply, 这一天还没有简报：...)`）。而 `/history` 问的是「最近有什么」，回答「没有」本身是完整答案。两者语义不同，不可照抄。

## 2. 分页与上限（防一次拉全表）

| 防线 | 机制 |
|---|---|
| 单次上限 | `limit` 硬截断 60。`daily_briefs` 每天至多 1 行，60 ≈ 两个月 |
| 游标 | `beforeDate` 严格早于，每次翻页窗口不重叠 |
| `hasMore` | 由「取到 limit+1 条则说明还有更多」判定，**不额外 COUNT**（避免全表扫描） |
| 无 `offset` | 明确不提供。offset 在按天追加的表上会跨页错位 |

## 3. 口径红线（必须遵守）

**R1 · 粒度是天，不是实时。**

`daily_brief` 任务按 **86,400,000ms** 落库（`apps/api/src/jobs.ts:219`），每天一版。因此：

- 契约描述、端点名、前端文案**一律禁止**「实时 / 快讯 / 秒级 / 最新动态」等暗示高频更新的词；
- 正确表述：「每日简报」「按天」「最近 N 天」；
- 端点**不承诺**「今天的 brief 已生成」——当天未跑任务时 `days` 里就没有今天，这是正常的。

**R2 · 不返回可脱离内容的计数**（见 §0）。文案里的数字若必需，只能由前端数 `newSites.length`，且 ≤0 时不写（AC-M2）。

**R3 · AC-D2 禁令写进契约**（PRD 要求）：

> **`listDailyBriefs` 及 `/api/brief/history` 的实现，源码中不得出现 `FROM hotlist_entries`。**

依据：热榜刷新是 `DELETE FROM hotlist_entries WHERE source = ?` 后重写（`repository/hotlist.ts:30`，PRD 已抽验），该表**只有当前快照、无跨日历史**。用它做时间线等于把今天的热榜贴到昨天的日期上，是伪造历史。**测试须有一条源码级断言钉住这一点。**

## 4. 回滚位

| 项 | 回滚动作 |
|---|---|
| 端点 | 删除路由注册即可，**无表结构变更、无数据迁移** |
| repo 方法 | 删除 `listDailyBriefs`，既有 `getDailyBrief`/`getLatestDailyBrief` 不受影响（`repository/hotlist.ts:97-106` 只读方法，无副作用） |
| 数据 | **`daily_briefs` 表与既有行一律不动**——它是审计数据，删了无法重建（历史天数的 payload 已不可复现） |
| 前端 | 视图回退到「今日一版」，loader 删除 |

**回滚零残留**：因为不新增表、不改既有列、不动 metadata 与 robots 口径。

## 5. PRD 11 条 AC → 契约映射

| AC | 契约落点 | 可测性 |
|---|---|---|
| AC-D1 按 date 分组、日期取自 `daily_briefs.date` | §1.3 `days[].date` 直接取原值 | 造 3 天数据 → 断言 3 个 `days[].date` 等于插入值 |
| AC-D2 **不复用 hotlist_entries** | §3 **R3 禁令**（明文写入契约） | 源码断言：`listDailyBriefs` 与 route 实现文件内无 `FROM hotlist_entries` |
| AC-D3 新收录如实标注日期 | §1.3 `newSitesScope` 原样透传 | 既有 `today`/`recent` 行为不回退 |
| AC-D4 开场白不编造 | §1.3 `openingMode` 原样透传 | `openingMode='template'` 时断言开场白为模板 |
| AC-S1 空态文案 | §1.4 **空表 200 + `days:[]`** | 空库请求 → 200 且 `days.length===0`；前端渲染指定文案 |
| AC-S2 加载态骨架 | 纯前端，**不涉契约** | — |
| AC-S3 降级不冒充数据 | §1.4 **500 不降级为空数组** | 模拟 DB 故障 → 断言非 200（不得返回 `days:[]`） |
| AC-S4 时间线与 today 同源同日期 | §1.3 `date` 与 `/api/brief/today` 的 `date` 同格式同源 | 同一天断言两处 date 相等 |
| AC-M1 数字必须实算 | §3 **R2 不返回计数** | 契约层面消除该风险；前端只能用 `newSites.length` |
| AC-M2 实算 ≤0 退回 | §3 R2 同上 | 前端断言：空数组时不输出数字串 |
| AC-M3 不改现有 metadata | **契约不触碰 metadata** | 断言 `brief/page.tsx:45-47` 常量逐字不变 |
| AC-P1/P2/P3 性能与 robots | **不涉本契约** | 由实施期门禁验 |

> 覆盖 8/11 条；其余 3 条（S2 骨架、P1/P2 性能、P3 robots）属前端实现与门禁范畴，契约不越界规定。

## 6. 待定与风险（不阻塞冻结）

**U1 · payload 解析成本**：`daily_briefs.payload` 是 JSON 字符串（`records.ts:264`），14 天 × 解析一次可接受；若未来 `limit` 提到 60，须实测解析耗时。**契约不承诺性能**，由 AC-P2 在实施期把关。

**U2 · 当日未生成 brief 时的 `hasMore`**：`hasMore` 只看「是否有更早的」，不看「今天有没有」。今天没有属于正常（任务可能还没跑），**不得据此返回 404**。

**U3 · PG 侧**：`daily_briefs` 是普通表（无 FTS/JSON 特殊列），`ORDER BY date DESC` + `WHERE date < ?` 双方言同款，**无需 PG 特殊验证**。这与 W305 的可达性治理不同（那个涉及 FTS 表达式索引）。
