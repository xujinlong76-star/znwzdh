# 快讯栏目首批内容定稿（U1 收口 + C 管道新鲜度判据）

> 委派：W356 · 山羊胡网总管（2026-12-05 早会）。本版回应三条上级裁定：
> ① 总管裁定④「C 管道禁用 daily_briefs.newSites 直出，新鲜度判据由产品经理写进内容方案」；
> ② 架构师 AC-C2 裁定「以冻结 Schema 为准，来源名由 sourceUrl 派生 host」；
> ③ 总管裁定①「认 W355 四端点，AC-C5 的 relatedSiteId 改为 siteIds: string[]」。
> 边界：只写本文件，未改代码 / 测试 / 契约 / Schema。取证时点 2026-12-05 09:2x–09:58，只读。

---

## 1. 结论（五行）

1. **首批 10 条全部为人工撰写，派生 0 条**。内容运营师已按本方案交付 `deliverables/content/news-pilot-batch1-2026-12-05.json`（10 条、锚点全部本次实算）。
2. **派生不是「速率低」，是「突发批量」**：近 7 日入库 1964 站 = 12-02 的 1616 + 12-03 的 348，其余日为 0（内容运营师实算）。逐站成条会在导入日一次刷出 348 条，**必须按批次抽样**，判据见 §3.2。
3. **转载 0 条**：SPEC §5 把 B（外部采集）留二期（版权/来源合规），首批出现转载即越过边界。
4. **真阻塞仍是审核人**：`pending → approved` 只能由 admin 凭据调 `POST /api/admin/news/:id/review`，且快讯前端为零、无审核 UI。内容运营师无 admin 权限。
5. **`publishedAt` 不必人为错开**：仓储已按 `published_at DESC, id ASC` 排序（`packages/store/src/repository/news.ts:110`），同毫秒有稳定的次级键，用真实审核通过时刻即可。

---

## 2. 来源分布与依据（实测）

| 管道 | 首批条数 | 定位 | 写入路径 | 是否需审 |
|---|---|---|---|---|
| A 人工撰写 | **10（全部）** | 主力 | `POST /api/news` → `status='pending'`（`apps/api/src/routes/news.ts:54-80`） | 是 |
| C 数据派生 | **0（判据就绪，二期接入）** | 补充 | 现为逐站触发 `recordNewSiteNews()`（`apps/api/src/news.ts:26-47`；`routes/sites.ts:684`、`:709`），需按 §3.2 改为批次式 | 否（有据可查的事实） |
| B 外部转载 | 0 | 不做 | 无 | — |

**为什么首批不排派生**：现行 C 是「每建一个站写一条」，与 §3.2 的批次判据冲突；在改造成批次式之前，首批现场若恰逢导入日，会一次灌入数百条。**先上线 10 条人工内容，派生随后按判据接入**——不做「先接了再补规则」，那会重复 `/brief` 的教训。

**不做的代价**：首批没有「新收录」类实时感，10 条全靠人工节奏——接受，因为 C 一旦失控就是噪声，噪声比没有更伤信任。

---

## 3. 首批 10 条选题（人工，已交付）

> 写法纪律：标题里的站点名与数字全部从库中实算，不预置示例值（预置即造假）。内容运营师已按此执行。

| # | 选题 | 数据锚点 | 状态 |
|---|---|---|---|
| N1 | 本周新收录合集 | 近 7 日 `sites` 新增（实算 1964） | 已写 |
| N2 | 失效站点处置公示 | `status` active/broken/pending 分布（6652/24/1） | 已写 |
| N3 | 分类与标签调整 | `categories` 255 行、一级 15、别名 28、未分类 0 | 已写 |
| N4 | 站点使用技巧 | 真实站点描述原文 | 已写（本批唯一带 `sourceUrl`） |
| N5 | 专题精选 | 专题 16，编辑精选 11、开源替代 10 等 | 已写 |
| N6 | 场景词上新 | `SCENE_PACKS` 24（`sidebar.tsx:618` 互证） | 已写 |
| N7 | 投稿通道与本期采纳 | `scene_submissions` 0 行 | 已写（**定位调整，见下**） |
| N8 | 巡检覆盖与待复核量 | `health_ok` 5221/1228/228 | 已写（**定位调整，见下**） |
| N9 | 版本更新公告 | `scenes.ts:128-135` 登录闸、`favorites-trash.ts:23` 30 天 | 已写 |
| N10 | 数据规模透明度 | 6677 站 / 255 分类 / 6036 标签 / 16 专题 / 22 期 | 已写 |

**N7 / N8 的定位裁定（回答内容运营师的提问）**：
- **不降成 9 条**。删掉一条会让 10 条变成「凑不满」的证据；而「本期 0 条 + 为什么是 0」是诚实且有用的信息，符合仓内「空态不谎称」纪律。
- 但**两者不是「成果公示」，是「口径透明」**，文案必须写明「本期 0 条」及原因（如「投稿通道本月开放，暂无采纳」），不得暗示「本期已采纳若干」。
- **N7 排最后**（`publishedAt` 最晚），避免首屏出现「0 条」公告。
- **N8 保留原位**：它的锚点不是「0」而是健康分布（5221/1228/228），属于有信息量的透明公示，不属凑数。

### 3.1 `publishedAt` 裁定

**用真实审核通过时刻，不做 6 分钟递增错开。** 内容运营师的理由「同毫秒排序不稳定」不成立——仓储 `repository/news.ts:110` 已是 `ORDER BY published_at DESC, id ASC`，同毫秒有确定的次级键。

**代价**：同刻发布的条目顺序由 `id`（随机串）决定，**编辑无法指定首屏顺序**。接受，不为首批加排序字段。若将来确需人工置顶，走契约变更另行立项，不夹带。

---

## 4. 谁写

| 角色 | 职责 | 权限现实 |
|---|---|---|
| 内容运营师 | 10 条唯一作者；每条带数据锚点 | 可调 `POST /api/news`（登录 → `pending`） |
| 总管（admin 凭据持有者） | 审核 `pending → approved / rejected` | 唯一能调 `POST /api/admin/news/:id/review`（`routes/news.ts:82-102`，`scope: "admin"`） |
| 系统 | 派生（二期） | 现接线为逐站触发，需改批次式 |

**⚠️ 硬阻塞**：审核无 UI——`apps/web-overlay/src` 检索「快讯 / news_items / /api/news」仅 2 处命中且都在 `brief/brief-timeline.tsx:19`、`:133` 的禁用词注释里。10 条要人工调 10 次 API。

建议：**总管今日用 admin token 直接审这 10 条**（零开发），不要为第一批做审核 UI；长期再按每周 3 条的量评估是否值得做。

**另一前置（内容运营师已报）**：`data/navhub.db` 116 张表无 `news_items`，本地库需先跑迁移（`migrateNewsItems(db, { dryRun: false })`，默认 dryRun=true 不落库）。总管的判断是「迁移注册正确、重启 dev server 即生效」——**上线前须用真实进程验证一次建表**，不能只凭注册正确。

---

## 5. 更新节奏

| 项 | 定稿 | 理由 |
|---|---|---|
| 人工发布 | 每周 3 条：周一 / 周三 / 周五 10:00 | 首页 `revalidate = 60`，快讯随首页缓存，高频无收益 |
| 派生 | 每日 1 次批次任务（§3.2），不是逐站 | 逐站在导入日会爆量 |
| 首批上线 | 10 条全部 `approved` 后再上 tab | 冷启动 2–3 条会被判定为死栏目 |
| `publishedAt` | 真实审核通过时刻，不回溯、不错开 | 见 §3.1 |

**措辞红线**：`brief/brief-timeline.tsx:19` 已立「禁止实时 / 秒级 / 最新动态」；栏目名「快讯」是拍板保留，但正文不得出现「实时」「秒级」「最新动态」「每小时」。

**保留期（W354，不改）**：派生行 90 天清理；人工行永不删除（`news-items.ts:10-12`、`:107` 谓词写死 `derived_from IS NOT NULL`）。

---

## 6. C 管道新鲜度判据（总管裁定④落地方案）

> 总管裁定：禁用 `daily_briefs.newSites` 直出；以站点 `created_at` 的导入批次为界、按 `health_ok`/`featured` 抽样、`derived_from` 记批次标识；同 `site_id` 同 `derived_from` 唯一必须有。

### 6.1 为什么不能复用 `daily_briefs.newSites`

- 该值是**快照**：`apps/api/src/brief/brief.ts:229-231` 在「当天无新站」时 `newSitesScope` 从 `"today"` 掉到 `"recent"`，返回同一批 newest。内容运营师实测 22 期同 8 条、`addedOn` 全为 2026-12-03，即该现象。
- 快讯若照抄，会**每天重复同一批**，直接打穿「有真实信息量」。

### 6.2 判据（可直接落成 SQL / 仓储参数）

| 项 | 判据 | 理由 |
|---|---|---|
| **批次键** | `derived_from = 'new-site:' + 批次标识`，批次标识 = 该站所属**导入批次**（见 §6.2.1），**不是自然日** | 同一导入跨午夜时，按自然日会被切成两批，正好是总管否掉的「按 created_at 逐日直出」 |
| **首见时间** | 站点首次入库时刻 = `created_at`，仅用于同批内排序，**不直接当批次边界** | 一次导入的 `created_at` 集中在数秒到数分钟，用它切日会切碎同一批 |
| **触发** | 每批一次任务（**不逐站触发**） | 现行 `sites.ts:684/:709` 是逐站，导入日会一次写数百条 |
| **抽样上限** | 单批最多 **5** 条 | 12-03 单日 348 站；不设上限等于把库变更日志搬到首页 |
| **抽样排序** | `health_ok DESC, featured DESC, created_at ASC` | 先保可用、再保精选，最后按收录顺序稳定 |
| **唯一性** | `UNIQUE(site_ids[0], derived_from)` | 同批重跑不新增；对应总管「同 site_id 同 derived_from 唯一必须有」 |
| **补跑范围** | 只补最近 1 个批次日，**不回溯历史** | 否则上线首日会灌入 1964 条 |
| **状态** | 派生直批 `approved`（SPEC §5） | 内容是「收录了 X 站」的事实，不是编辑观点 |
| **保留期** | 90 天清理（W354） | 已定，不改 |

### 6.2.1 批次标识怎么来（仓内无批次列，三个可选实现）

实测：`sites` 表**没有**任何批次列（`packages/store/src/driver.ts:73-95` 全字段清单）；`audit()` 返回 `Promise<void>`（`packages/store/src/repository.ts:860`），拿不到审计行 id。所以批次标识必须由下面三选一产生：

| 方案 | 做法 | 改动面 | 评价 |
|---|---|---|---|
| **① 写进 `sites.source`（推荐）** | 批量导入时把批次 id 写进既有 `sites.source` 列，值形如 `import:2026-12-02T13:20`；派生时 `derived_from = 'new-site:' + sites.source` 的批次段 | **零 Schema 变更**：`source TEXT`（`driver.ts:86`）无 CHECK 约束，且 `sites.ts:886` 已在写该列（`item.source ?? "import"`） | 天然唯一、可追溯、不用猜；缺点是要改导入写入路径一处 |
| ② `created_at` 聚类切批 | 相邻站点 `created_at` 间隔 ≥ 6h 视为新批 | 零改动 | 启发式；跨午夜的同一导入会被切成两批，正是总管否掉的口径 |
| ③ 用审计行 `site.batch` 时间窗 | 以 `audit_logs` 中 `action='site.batch'` 的时间窗做批次边界 | 零改动（`sites.ts:913-919` 每批写一行） | `audit()` 不回 id，只能按时间近似；并发导入会混窗 |

**裁定**：主用 ①，实现不了再用 ② 兜底，③ 只在排障时参考。是否改导入写入路径由后端/存储定，本判据只要求「批次标识能稳定区分两次导入」。

### 6.3 交接给下游

- **存储算法师**：派生仓储接口按上表留参数（`batchId`、`maxItems=5`、`orderBy`）。
  **防重复的可落地实现（不增列、不改冻结 Schema）**：`site_ids` 是 JSON 文本列，无法直接对 `site_ids[0]` 建普通唯一索引，但可建**表达式唯一索引**：
  - SQLite：`CREATE UNIQUE INDEX news_items_derived_uniq ON news_items(derived_from, json_extract(site_ids,'$[0]')) WHERE derived_from IS NOT NULL;`
  - PG：同义写法 `(derived_from, (site_ids::jsonb->>0)) WHERE derived_from IS NOT NULL`。
  这样索引本身就是判重闸（并发安全），应用层无需先查后插；若方言对表达式索引有不支持项，退化为「事务内先查后插 + 索引兜底」两步，任一成立即可。
- **后端工程师**：把 `recordNewSiteNews` 的逐站调用改为批次任务调用；批次 id 按 §6.2.1 方案 ① 写进 `sites.source`。改造前**不要**扩大逐站触发范围。
- **测试工程师**：可断言「同批重跑 2 次，行数不变」「单批 ≤ 5」「`derived_from` 形如 `new-site:YYYY-MM-DD`」。
- **本判据不改冻结 Schema**：`derived_from` 是既有 TEXT 列，批次标识只是取值约定；唯一索引属索引新增，不是列变更——若架构师认为索引也需走契约，以其裁定为准。

---

## 7. 验收标准 AC（每条可写成一条断言）

| ID | 断言 | 验证方法 |
|---|---|---|
| AC-N1 | `GET /api/news?limit=50` 中 `status==='approved'` 且 `publishedAt >= now-7d` 条数 ≥ 10 | 过滤后 `expect(length).toBeGreaterThanOrEqual(10)` |
| AC-N2 | `derivedFrom !== null` 的条数 ≤ 总条数 × 0.3（上限，非目标） | 数组计数断言 |
| AC-N3 | 人工条目 `derivedFrom === null` 且 `title` 非空 | 逐条断言 |
| AC-N4 | 公开 API 不返回 `pending`/`rejected` | 已有：`apps/api/test/news-routes.test.ts:55-73`（复用） |
| AC-N5 | 前端渲染文本不含「实时」「秒级」「最新动态」「每小时」 | `expect(text).not.toMatch(/实时|秒级|最新动态|每小时/)` |
| AC-N6 | 空库显示「暂无快讯」，不显示 `0` 条计数 | 空态断言（SPEC AC-C3） |
| AC-N7 | 有 `sourceUrl` 时来源文本 === `new URL(sourceUrl).host`；为空时来源节点不存在 | 两态断言（架构师 AC-C2 裁定口径） |
| AC-N8 | `sourceUrl` 为 `javascript:` 时被 `safeHref` 拦截，不进入 `href` | 注入用例断言 |
| AC-N9 | 派生条目 `siteIds` 非空时可链到 `/site/:id`，为空时不渲染链接 | 对齐 AC-C5（`siteIds: string[]`） |
| AC-N10 | 派生同批重跑 2 次，`SELECT COUNT(*) WHERE derived_from='new-site:<日>'` 不增加 | 幂等断言（二期接入后启用） |

---

## 8. 不做清单

1. **不做转载（B）**——SPEC §5 留二期。
2. **不做实时更新**——每周 3 条，任何「实时/秒级」文案都是虚假承诺。
3. **不做 AI 自动撰写**——无锚点的生成内容＝编造。
4. **不复用 `daily_briefs.newSites` 作派生源**——快照会重复（§6.1）。
5. **不做逐站派生**——导入日会爆量（§6.2 抽样上限）。
6. **不加排序字段**——同刻发布顺序由 id 决定，接受；置顶需求另行立项。
7. **不做无限加载**——SPEC §7 已定默认 20 条。
8. **不做人工内容自动过期**——W354 已裁。

---

## 9. 已裁定事项（本版收口）

| 事项 | 裁定 | 出处 |
|---|---|---|
| AC-C2 `sourceName` 不存在 | 不加字段；来源名由 `sourceUrl` 派生 host，空值不渲染；必须走 `safeHref`、`new URL()` 失败按无来源处理 | 架构师 2026-12-05 裁定 |
| AC-C5 `relatedSiteId` | 改为 `siteIds: string[]`（一讯多站） | 总管裁定① |
| 快讯端点数 | 认 4 个端点（读/单条/投稿/审核），SPEC §4 由架构师改为四端点契约后双签 | 总管裁定① |
| C 管道来源 | 禁 `daily_briefs.newSites`，改批次判据（本文 §6）；批次标识按导入批次、不按自然日 | 总管裁定④ |
| `publishedAt` 错开 | 不需要，用真实时刻（`repository/news.ts:110` 已有 id 次级键） | 本文 §3.1 |

---

## 10. 证据小节

| 结论 | 证据 |
|---|---|
| 人工写 pending、需登录 | `apps/api/src/routes/news.ts:54-80` |
| 审核仅 admin | `apps/api/src/routes/news.ts:82-102` |
| 派生直批 approved | `packages/store/src/repository/news.ts:94-97` |
| 排序有 id 次级键 | `packages/store/src/repository/news.ts:110`（`ORDER BY published_at DESC, id ASC`） |
| 逐站触发（待改批次） | `apps/api/src/routes/sites.ts:684`、`:709` |
| 简报快照会重复 | `apps/api/src/brief/brief.ts:229-231`；内容运营师 22 期实测同 8 条 |
| 入库是突发批量 | 内容运营师实算：近 7 日 1964 = 12-02 的 1616 + 12-03 的 348，其余 0 |
| 人工行永不删 | `packages/store/src/migrations/news-items.ts:10-12`、`:107` |
| 快讯前端为零 | `grep "快讯\|/api/news\|news_items" apps/web-overlay/src` → 2 命中，均在 `brief-timeline.tsx` |
| 措辞红线 | `apps/web-overlay/src/app/brief/brief-timeline.tsx:19` |
| 仓内无批次列 | `packages/store/src/driver.ts:73-95`（sites 全字段，无 batch/import 列） |
| `sites.source` 可承载批次 id | `packages/store/src/driver.ts:86`（`source TEXT`，无 CHECK）；`apps/api/src/routes/sites.ts:886`（已在写该列） |
| 审计不回 id | `packages/store/src/repository.ts:860`（`audit(...): Promise<void>`） |
| 每批一行审计 | `apps/api/src/routes/sites.ts:913-919`（`action: "site.batch"`，diff 含 total/created/duplicates） |
| 转载留二期 | `docs/specs/SPEC-快讯栏目试点-2026-12-04.md:106-113` |

---

## 11. 自检三问

1. **能否用已有能力实现？** 首批 10 条全走已冻结的 A 管道，零新代码；C 判据只用到既有 `derived_from` / `site_ids` / `created_at` 三列，不需要 Schema 变更（唯一索引除外）。
2. **能删掉哪项？** 删掉了：转载（二期）、AI 撰写（造假）、逐站派生（爆量）、`publishedAt` 人为错开（理由不成立）、排序字段（暂不需要）。派生首批直接不排，避免「先接再补规则」。
3. **不做的代价？** 不做派生＝首批无「新收录」实时感；不做审核 UI＝10 条靠人工调 API；不加排序字段＝编辑无法定首屏顺序。三者的代价都小于「灌噪声」和「造假」。

---

**交付状态**：内容定稿 + C 判据。上线前置：①总管裁决审核人并审完 10 条（§4）；②架构师改 SPEC §4 四端点与 AC-C2/AC-C5 措辞后双签；③真实进程验证 `news_items` 建表（§4）；④前端 tab 落地后按 AC-N1~N10 验收。
