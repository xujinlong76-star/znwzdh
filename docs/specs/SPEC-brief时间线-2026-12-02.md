# SPEC · /brief 时间线（SPEC-BRIEF-TIMELINE-2026-12-02）

> **立项来源**：W272 竞品会批2/3 条目——对照 ai-bot.cn「按日期分组的快讯时间线」的实时性长板，复用站内 `/brief` 做时间线。总管 W311 派单。
> **状态**：待三方签字（架构师公共契约 + 总管范围 + 测试 AC 可测性）；**签字前不得开工**。
> **纪律**：证据驱动（每条结论附 `文件:行号` 或命令+exit code）；契约先行；本次 PRD 只读源码、只写本文件，未改代码、未 commit/push。
> **⚠️ 行号免责声明**：所有 `文件:行号` 均为取证时点锚点（`HEAD=7caae298`，工作树约 1227 项在途），实施以实际源码为准；行号漂移不构成契约变更。

---

## 1. 目标与范围

**用户故事**：作为回访用户，我想在 `/brief` 按日期往下翻「最近每天都更新了什么」（新收录站点、热榜精选、站内动态），而不是只看今天一版、看完就没有回溯入口——这样我隔几天再来也能接上，不觉得站点"没有新东西"。

**目标**：在 `/brief` 现有"今日一版"之外，增加**按日期分组的历史时间线视图**，数据全部来自站内真实落库记录，不编造、不冒充"今日"。

**覆盖范围**：`/brief` 页面（服务端壳 + 客户端岛的展示层）、`GET /api/brief/today` 之外的**一个只读历史列表端点**（复用现有表）、`apps/web-overlay/src/lib/server/brief.ts` 的类型化转发。

**不覆盖**：新建"AI 快讯/百科/教程"内容栏目、外部新闻抓取、会员/积分、收录量铺量（393 vs 1000+ 是收录管道问题，不是本批）。

---

## 2. 验收标准 AC

> 每条可写成一条断言；状态标签：【待实现·可断言】=需写实现，断言已定；【已实现·可断言】=复用现成能力。

### 2.1 数据源与内容真实性

| ID | AC（断言方式） | 证据锚点 |
|---|---|---|
| AC-D1 | 【待实现·可断言】时间线条目按 `date` 分组、每组一条日期头（Asia/Shanghai 的 `YYYY-MM-DD`），**日期取自 `daily_briefs.date`**；断言：测试库造 3 个 date 的 brief 行，时间线 DOM 有 3 个日期头且文本等于各自 `date`。 | `driver.ts:504-510`（`daily_briefs(date TEXT PRIMARY KEY, …)`）、`brief.ts:36-38` `briefDateKey`（Asia/Shanghai） |
| AC-D2 | 【待实现·可断言】时间线**不复用 hotlist_entries 做历史**：断言 repo 新增列表方法只读 `daily_briefs`，源码无 `FROM hotlist_entries` 的时间线查询。 | `hotlist.ts:30-33`（热榜刷新 `DELETE FROM hotlist_entries WHERE source=?` 后重写 → 只有当前快照、无历史）、`hotlist.ts:72-84`（现有查询均按当前） |
| AC-D3 | 【已实现·可断言】"新收录"如实标注日期：今天真有新增才写「今日新收录」，否则写「最近收录」并带每站 `addedOn`；断言沿用现有 `newSitesScope='today'\|'recent'` 行为不回退。 | `server/brief.ts:43-50`、`:73-75`；`brief.ts:7-8` 数据诚实口径 |
| AC-D4 | 【已实现·可断言】开场白/条目不得编造：无真实条目时用模板句；断言 `openingMode='template'` 时开场白为模板而非含虚构站名。 | `brief.ts:11-12`（`anchoredOpening` 不达标丢弃用模板）、`server/brief.ts:71` |

### 2.2 页面四态

| ID | AC（断言方式） | 证据锚点 |
|---|---|---|
| AC-S1 | 【待实现·可断言】空态（无任何历史 brief）：显示"还没有历史简报，明天再来看看"，**不**显示空白列表、不报错；断言 `getByText('还没有历史简报…')` 可见且无 `role=alert`。 | 现状 `/brief` 已有降级文案壳 `brief/page.tsx:208-210`（"每日简报暂时不可用"），时间线空态须另立文案、不复用降级壳 |
| AC-S2 | 【待实现·可断言】加载态：时间线区有骨架占位且带 `aria-busy="true"`；断言加载中断言骨架存在。 | 仓内 `route-skeleton.tsx` 三形态先例（grid/detail/list） |
| AC-S3 | 【已实现·可断言】降级态（中枢不可达）：现有 `/brief` noindex 降级壳不回退——`getByText('每日简报暂时不可用')` 仍可见，时间线区**不**冒充有数据。 | `brief/page.tsx:208-210`；`brief.ts:4-12` 数据诚实口径 |
| AC-S4 | 【待实现·可断言】时间线数据与今日版同源、日期一致：断言时间线某日条目的 `date` 与 `GET /api/brief/today` 返回的 `date`（`server/brief.ts:67`）在同一时区口径下相等。 | `brief.ts:25-38`（Asia/Shanghai 统一）、`server/brief.ts:65-82` |

### 2.3 元信息双口径纪律（W287/W292）

| ID | AC（断言方式） | 证据锚点 |
|---|---|---|
| AC-M1 | 【待实现·可断言】时间线页若输出 description，**数字必须来自实算**（如"共 N 天简报"N 来自历史行数），不得写死字面；断言改 N 不导致文案恒等、删掉实算路径必红。 | W292 纪律 `deliverables/qa/displayed-counts-w294-claim.md:9-11/26-29`：收录数=sites 表在架活跃实算、精选=目录导航计数，**不做数字==实算恒等**，钉语义要素 |
| AC-M2 | 【待实现·可断言】实算计数 ≤0 时**退回**不写数字（不出现"共 0 天简报"或负数）；断言空库时 description 无数字串。 | W287 双口径"≤0 退回"纪律（同上 QA 文件 :26-29；`homeMetaDescription` 实算入口 `displayed-counts-truth.test.ts:77` 对应 src） |
| AC-M3 | 【已实现·可断言】时间线页不得把 `/brief` 现有 metadata（`TITLE`/`DESCRIPTION`，`brief/page.tsx:45-47`）改成含未实算数字；断言现有 title/description 常量逐字不变。 | `brief/page.tsx:45-47` |

### 2.4 性能预算（W301 基线）

| ID | AC（断言方式） | 证据锚点 |
|---|---|---|
| AC-P1 | 【待实现·可断言】改动后 `node scripts/check-first-screen-baseline.mjs` 对 `/`、`/search`、`/category/[slug]`、`/hot` 四页 **EXIT=0**，各页当前 max ≤ 阈值。 | `deliverables/perf/first-screen-baseline-W301.md:9-14`（阈值 /:6306532 /search:490008 /category:706440 /hot:651148）、`:22-29` 门禁命令与输出 |
| AC-P2 | 【待实现·可断言】`/brief` 首屏 HTML 体积不因时间线增长失控：时间线默认只渲染**最近 14 天**（更多走"加载更早"按钮），断言 `/brief` SSR HTML 中位数不超过改造前实测 ×2（改造前实测值实施时先采样入档，本 PRD 不编造）。 | W301 同机 A/B 纪律（`:4/:18` 跨机指纹不符强制重采）；本条在 `/brief` 上套同款方法 |
| AC-P3 | 【已实现·可断言】本批不得为使时间线可索引而移除 `/brief` 现有 noindex 口径（如适用）；断言 robots 口径不被改。 | `docs/seo/SEO-OPTIMIZATION-PLAN-V2-2026-10-21.md:248-256`（同一 URL 不同时 disallow+noindex）；`/brief` 现有口径以 `brief/page.tsx` metadata 实态为准 |

---

## 3. API 与 Schema 契约

> **⚠️ 契约已冻结，本 §3 的端点形状部分被取代（2026-12-02，W313 架构裁定）**：
> 冻结稿为 `docs/specs/SPEC-brief-history-contract-2026-12-02.md`，与本节两处不同：
> ① **删除 `newSiteCount` / `hotPickCount` 两个计数字段**，改为返回已截断的 `newSites` / `hotPicks` 数组——计数是可脱离内容的数字，会诱导前端拼「共 N 条」而 N 与实算脱节，正是 §2.3 AC-M1/M2 要防的；
> ② `limit` 增加上限 60 的硬截断；其余（`beforeDate` 游标、`days[]` 结构、只读 public scope）与本节一致。
> **实施以冻结稿为准**；本节保留作 PRD 原始意图记录。

- **新增只读端点**（须架构师冻结）：`GET /api/brief/history?limit=&beforeDate=`，返回 `{ ok:true, days: Array<{ date, generatedAt, opening, openingMode, newSiteCount, hotPickCount }> }`；字段全部来自 `daily_briefs`（`driver.ts:504-510`）与既有 `DailyBriefRecord`（`repository/hotlist.ts` `rowToDailyBrief`）。
- **repo 新增方法**（后端活）：`listDailyBriefs(repo, {limit, beforeDate})`——按 `date DESC` 取 `daily_briefs`，**不查 hotlist_entries**（AC-D2）。
- **前端转发**（`lib/server/brief.ts`）：新增 `loadBriefHistory()`，同款 `hubGet` 类型化转发、不拼第二份数据（`:3-9` 现有纪律）。
- **不新增表**：`daily_briefs` 已存在（`driver.ts:504-510`）；新库 DDL 与 `migrate.ts` 均无需改表。
- **响应 schema**：与既有 `HubBrief`（`server/brief.ts:65-82`）同风格；`date` 一律 `YYYY-MM-DD`（Asia/Shanghai，`brief.ts:36-38`）。

---

## 4. UI 状态规范

| 态 | 表现 |
|---|---|
| 命中 | 按 `date` 倒序分组，每组日期头 + 当日新收录/热榜精选摘要；默认最近 14 天，"加载更早"分页 |
| 空 | 「还没有历史简报，明天再来看看」，不显示空白列表（AC-S1） |
| 加载 | 时间线骨架 + `aria-busy="true"`（AC-S2） |
| 降级 | 中枢不可达 → 现有「每日简报暂时不可用」壳保留，时间线区不冒充数据（AC-S3、`brief/page.tsx:208-210`） |
| 权限 | 公开数据（daily_briefs 无用户维度），无需登录；在追提醒仍由客户端岛带身份单独取（`server/brief.ts:8-9`） |

**诚实文案红线**：不写"实时快讯/最新动态"暗示秒级更新——daily_brief 是**按天**落库（`jobs.ts:219` 86_400_000；`:568` DAILY5AM），时间线粒度是"天"，不是分钟级快讯。

---

## 5. 不做清单

1. **不做 ai-bot.cn 式 1000+ 工具/内容栏目铺量**——收录管道问题，另立内容运营项目。
2. **不用 hotlist_entries 做历史时间线**——它是当前快照（DELETE 重写，`hotlist.ts:30-33`），无跨日历史。
3. **不把粒度包装成"实时快讯"**——daily_brief 按天，文案如实写"每日"。
4. **不改 /brief 现有 noindex / metadata 口径**（AC-M3/AC-P3）。
5. **不做数字恒等断言**（W292 教训：`displayed-counts-w294-claim.md:26` 换文案假红），只钉语义要素。
6. **不碰业务代码、不在本 PRD 阶段 commit/push**。

---

## 6. 影响面与回滚

**改动面**（实施时，均非本 PRD 落地）：`apps/api/src/brief/` 或新 route 暴露 history、`packages/store/src/repository/hotlist.ts` 加 `listDailyBriefs`、`apps/web-overlay/src/lib/server/brief.ts` 加转发、`app/brief/` 视图与类型；测试 `apps/api/test/brief-history.test.ts`（新增，镜像规则同 vitest.config.ts:52-66）。

**回滚**：删除新端点与 repo 方法、恢复 `/brief` 视图为"今日一版"；`daily_briefs` 表与既有数据**不动**（审计数据保留）。元信息与 robots 口径保持原样，回滚零残留。

**风险**：① `daily_briefs.payload` 是 JSON 字符串（`driver.ts:509`），时间线摘要需解析而非整包下发，否则首屏 HTML 膨胀（AC-P2）；② 若工作树 1227 项在途中有他人改 `brief/`，实施前须 `git diff HEAD -- <file>` 确认方向（文件所有权锁）。

---

## 附：实态引用抽验（命令原文 + exit code）

```
$ git grep -n 'daily_briefs' -- packages/store/src/driver.ts
  → :504 CREATE TABLE IF NOT EXISTS daily_briefs (date TEXT PRIMARY KEY, generated_at, opening, opening_mode, payload)
$ git grep -n 'DELETE FROM hotlist_entries' -- packages/store/src/repository/hotlist.ts
  → :30 DELETE FROM hotlist_entries WHERE source = ?（证明无历史）
$ git grep -n 'generateMetadata' -- apps/web-overlay/src/app/category/[slug]/page.tsx → :69（对照：元信息在服务端页面层）
$ node -e 读 navigation.json → navigationItems=18（规模口径，不做铺量）
  HEAD=7caae298  PORCELAIN=1227（本次只读 + 只写本 SPEC）
```

**自检三问**：①已有能力能否实现——数据源 `daily_briefs` 与 repo 现成，缺的只是列表方法与视图（中改）；②能删哪项——删掉 hotlist_entries 历史化（无数据）、删掉内容栏目铺量（伪需求）；③不做的代价——用户隔几天回访看不到更新、误判站点停滞，正是竞品"实时性"长板打我们的点。
