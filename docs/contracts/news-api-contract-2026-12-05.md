# API 契约 · 快讯栏目（GET/POST /api/news）

> **来源**：SPEC `docs/specs/SPEC-快讯栏目试点-2026-12-04.md` §4（公共契约新增，须双签）。
> **实现**：W355 `apps/api/src/routes/news.ts`（103 行，2026-12-05 10:04 实读）。
> **取证时点**：2026-12-05，只读核对 SPEC §4 与实现在案端点。所有字段照抄 SPEC §2 / §4 与实现代码，未自行推算。
> **状态**：**文档侧已对齐并签署**（§6 签署栏）。四端点范围已由总管 2026-12-05 裁定认可，待架构师把 SPEC §4 文字改为四端点后由架构师签署即冻结。实现侧未达标处（审核幂等类型红、`degraded` 恒 null）已在 §2.4 / §5 如实标注为「契约应然 ≠ 当前实现」。

## 1. 数据模型（SPEC §2 定稿）

**表名 `news_items`，建在 store 域**（迁移 `packages/store/src/migrations/news-items.ts`，仓储 `packages/store/src/repository/news.ts`）。

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | TEXT PK | 主键 |
| `title` | TEXT NOT NULL | 标题 |
| `summary` | TEXT NOT NULL DEFAULT '' | 摘要 |
| `source_url` | TEXT NULL | 原文链接；纯站内编辑无链接时为 NULL |
| `published_at` | INTEGER NOT NULL | 发布时间（unix ms） |
| `tags` | TEXT NOT NULL DEFAULT '[]' | JSON 数组 |
| `status` | TEXT NOT NULL DEFAULT 'pending' | 三态 `pending/approved/rejected`（复用 `scene_submissions` 口径） |
| `derived_from` | TEXT NULL | 派生来源标记：NULL=人工撰写；否则为派生类型（如 `'new-site'`） |
| `site_ids` | TEXT NOT NULL DEFAULT '[]' | 关联站点 id 列表（JSON 数组，可空） |
| `created_at` | INTEGER NOT NULL | 创建时间 |
| `updated_at` | INTEGER NOT NULL | 更新时间 |

索引：`news_items_published_idx ON news_items(status, published_at DESC)`。

**TypeScript 形状**（SPEC §2）：

```ts
interface NewsItem {
  id: string;
  title: string;
  summary: string;
  sourceUrl: string | null;
  publishedAt: number;
  tags: string[];
  status: 'pending' | 'approved' | 'rejected';
  derivedFrom: string | null; // null=人工撰写；非 null=派生来源类型
  siteIds: string[];
}
```

## 2. 端点清单（W355 实现在案）

> 所有端点 scope 口径遵循 W339/W341 成例：登录用户写面声明 `public`、处理器内做身份闸，匿名请求拿带可执行文案的 401；审核面声明 `admin` 走框架前置鉴权。

### 2.1 `GET /api/news` — 公开读列表（SPEC §4 契约）

```
GET /api/news?limit=20
  scope: public
  config: { cache: { maxAge: 60, etag: true } }
  返回: { ok: true, degraded: null|'error', total: number, items: NewsItem[] }
  仅返回 status='approved' 的条目，按 published_at DESC
  limit 默认 20，上限 50（clamp 到 [1,50]，非有限值取默认 20）
```

实现：`routes/news.ts:30-40`。形状与 `GET /api/scenes`（`ok/degraded/total` 三字段 + `cache`）同款，不另造风格。

### 2.2 `GET /api/news/:id` — 公开读单条（W355 扩展）

```
GET /api/news/:id
  scope: public
  config: { cache: { maxAge: 60, etag: true } }
  返回: { ok: true, item: NewsItem }
  仅公开 status='approved' 的条目；待审/驳回条目不可靠猜 id 读到（数据诚实），否则 404
```

实现：`routes/news.ts:42-52`。SPEC §4 未含此端点，属 W355 新增。

### 2.3 `POST /api/news` — A 管道投稿（W355 扩展，登录用户）

```
POST /api/news
  scope: public（处理器内身份闸）
  config: { rateLimit: { max: 10, timeWindow: '1 minute' } }
  请求体: { title, summary?, sourceUrl?, publishedAt?, tags? }
    校验: title 2..80 字、summary ≤240、sourceUrl ≤500 可空、publishedAt 正整可空、tags ≤8 个且每个 ≤24 字
  返回 201: { ok: true, item: NewsItem }   // 新条目 status='pending'
  401: 身份未受信或缺少登录身份（带可执行文案）
  400: 参数无效
```

实现：`routes/news.ts:54-80`。写入 `derived_from=NULL`，`status` 默认 `pending`（SPEC §5 A 管道）。

### 2.4 `POST /api/admin/news/:id/review` — admin 审核（W355 扩展）

```
POST /api/admin/news/:id/review
  scope: admin
  config: { rateLimit: { max: 60, timeWindow: '1 minute' } }
  请求体: { decision: 'approved' | 'rejected' }
  仅 pending 可审（UPDATE ... AND status='pending'）；已审/并发重复点击不改写终态（幂等，返回当前态）
  返回: { ok: true, item: NewsItem }   // 或 note 说明未重复修改
```

实现：`routes/news.ts:82-102`。

> **⚠️ 当前实现未达此契约（W356 在修，2026-12-05 10:04 实读）**：`routes/news.ts:100` 为 `const changed = await ctx.repo.run(...)`，而 `repo.run` 返回 `Promise<void>`，`routes/news.ts:104` 的 `if (changed !== 1)` 恒定成立（TS2367）。后果：**审核写入成功也走「未重复修改」分支**，返回 `note` 且回读的是已审终态——响应语义错误。契约条文本节定义的是**应然语义**（幂等保留、二次点击返回当前态、不改终态），落地以 W356 修到 `npx tsc -p apps/api/tsconfig.json --noEmit` exit 0 且测试覆盖幂等为准。

## 3. 缓存 / ISR 形态（SPEC §6）

| 项 | 值 | 依据 |
|---|---|---|
| 快讯 tab 内容 | 随首页 60s，不单独 revalidate | tab 是首页一部分，单独设 revalidate 会引入第二个缓存节奏 |
| `/api/news` | `cache: { maxAge: 60, etag: true }` | 与 `/api/scenes` 同款 |
| 快讯变更后 | 不主动推 IndexNow（本批） | 快讯是首页 tab 非独立 URL |

## 4. 影响面（SPEC §9）

- `packages/store/src/migrations/` 新迁移（建 `news_items` 表）；
- `GET /api/news` 为公共契约新增，`hub-route-policy.generated.ts` 需跑 `gen:hub-policy` 重出（禁手改）；
- `rest-contracts.generated.ts` 若绑定响应 schema，跑生成器重出；
- 本契约文档落 `docs/contracts/`。

**回滚**：删导航 tab + 端点 + 表。已发布快讯条目保留（删表丢内容，应先导出）。

## 5. 未决项（登记不追）

- ~~保留期/数量上限清理入口~~ **已由 W354 落地（2026-12-05 实读 `migrations/news-items.ts:76-120`）**：只清派生行（`derived_from IS NOT NULL`）超 TTL（90 天）内容，人工行（`derived_from IS NULL`）永不删除、谓词写死不可绕；默认 `dryRun=true`（与 W342 同款）。**数量上限仍未定**，仅按时间保留——单批 ≤5 的抽样约束属写入侧，不是清理侧兜底。
- C 管道（`derived_from` 派生内容直接 approved）的触发点属二期实现细节。
- **`degraded` 恒为 `null`（AC-C4 未实现）**：`routes/news.ts:38` 直接 `degraded: null`，中枢不可达时不会置 `'error'`。契约字段已立、语义未落地——前端不得据此字段宣称「降级已实现」，AC-C4 仍为待实现态。
- **C 管道内容质量：禁用 `daily_briefs.newSites` 直出（总管 2026-12-05 裁定④）**。内容运营师实测 22 期（11-12..12-05）`newSites` 恒为同一 8 条（addedOn 全 2026-12-03）；根因见 `brief.ts:229-231`——当天无新站时退到 `"recent"` 返回同一批。派生判据改「首见时间 / 导入批次」：批次键 `derived_from = 'new-site:<Asia/Shanghai 自然日>'`、单批 ≤5 条、`health_ok DESC, featured DESC, created_at ASC` 排序、`UNIQUE(site_ids[0], derived_from)`、只补最近 1 个批次日不回溯。**本契约不定义派生实现，但上线前须按此判据落库，且必须证明「同批重跑 2 次行数不变」。**

## 6. 契约状态与签署

**端点范围裁定（总管 2026-12-05 裁定①，已裁决，不再是待确认项）**：SPEC §4 原写「新增一个只读端点（本批唯一契约新增）」，W355 实际落 4 个端点。总管判定：**这不是超范围，是 SPEC §5 A 管道的必然产物（投稿必有审核面）**；处理方式为「契约先行、文字同步」——SPEC §4 由架构师改为四端点契约（含 scope / rateLimit / 幂等语义），本文档与之对齐后**由架构师 + 文档工程师双签**才算冻结。双签前前端只做骨架、测试只写 API 层四断言。

**AC-C2 来源显示名裁定（架构师 2026-12-05）**：不加 `source_name` 列。`news_items` 仅 `source_url`（`migrations/news-items.ts:24`），`NewsItem` 仅 `sourceUrl`（`repository/news.ts:14-24`）。条目渲染 `title/summary/publishedAt` + **来源显示名由 `sourceUrl` 派生 host**（`new URL(sourceUrl).host`）；`sourceUrl` 为空则不渲染来源区，不硬凑「来源：未知」。`sourceUrl` 必须过 `safeHref` 拦 `javascript:`；解析失败按无来源处理、不抛错。因此 `rest-contracts.generated.ts` 无需因本条重出。

**AC-C5 关联站点（总管 2026-12-05 裁定①）**：按冻结 Schema 为 `siteIds: string[]`（一条快讯可关联多站），**不是**单值 `relatedSiteId`。

**签署栏**：

| 角色 | 状态 |
|---|---|
| 架构师（公共契约终裁） | **已签（2026-12-05）· 有条件通过**：SPEC §4 已改为四端点契约（scope/rateLimit/幂等齐备），与本文档 §2 逐条一致；§2.4 幂等判定必须用 `repo.runCount`（`repo.run` 返回 `Promise<void>`，与 1 比较恒真，会把「审核成功」回成「未重复修改」）。**唯一条件**：§5 的 `UNIQUE(site_ids[0], derived_from)` 在冻结 Schema 上不可实现（`site_ids` 是 JSON 文本列；SQLite 无表达式唯一索引，PG 可 `jsonb->>0` 表达式但双方言不统一），派生写入实现前须二选一——改为「事务内先查后插」，或另开一次加列迁移（属独立契约变更批） |
| 文档工程师（文档侧对齐） | **已对齐并签署（2026-12-05）**：本文档端点清单、scope、rateLimit、缓存、Schema 字段均与 `apps/api/src/routes/news.ts` 实读及 SPEC §2/§4 冻结内容一致；实现侧未达标处（§2.4 类型红、§5 `degraded` 恒 null）已如实标注，未按「已实现」登记 |
| 测试工程师（AC 可测性） | 待签 |


**架构师签署附注（2026-12-05）**

1. **派生唯一性约束（对 §5 的修正意见）**：`UNIQUE(site_ids[0], derived_from)` 作为**DDL 唯一索引**不可在冻结 Schema 上落地。理由：`site_ids TEXT NOT NULL DEFAULT '[]'`（`migrations/news-items.ts:29`）是 JSON 文本列，SQLite 不支持表达式唯一索引；PG 虽可 `((site_ids::jsonb)->>0)` 建表达式唯一索引，但双方言无法共用同一条 DDL。**结论**：本批用「事务内先查后插 + `derived_from` 批次键」实现幂等（无 Schema 变更）；若要求数据库级强约束，须新增实际列（如 `primary_site_id`）并走迁移——那是**另一次契约变更**，需重新双签，不夹带进本批。产品经理「唯一索引算不算契约变更」的提问，答案：**算存储层变更、不算 API 契约变更**；但本批不应做。

2. **`degraded` 与本契约的关系**：字段保留在响应形状中（与 `/api/scenes` 同款），但截至 W356 实现恒为 `null`、无 `'error'` 分支。**契约层面允许该字段存在**，但 **AC-C4 仍是待实现**，前端与测试都不得据此宣称「降级已实现」。本次签署不因此阻断四端点冻结——字段语义落地属 W356+ 实现批。

3. **测试可写范围（与总管裁定一致）**：双签前测试只写 API 层四断言（列表只返 approved / 单条 404 / 投稿落 pending / 审核幂等）；依赖 UI 或降级语义的断言待 AC 落地后再写。