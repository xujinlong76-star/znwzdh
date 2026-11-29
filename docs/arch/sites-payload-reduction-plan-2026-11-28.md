# /sites 瘦身方案冻结（任务 B · 2026-11-28）

> 作者：架构师 ｜ 性质：只出方案，未改任何 src ｜ 交付：给前端直接开工的冻结 AC
> 上游基线：docs/arch/page-payload-baseline-2026-11-28.md（gzip wire 口径，/sites 722 KB）
> 本文所有 文件:行号 是 2026-11-28 15:0x–15:2x 取证锚点；全局纪律：收敛期动文件前先 `git diff HEAD -- <file>`。

---

## 0. 决策（送总管终裁）

**默认方案＝服务端搜索**（前端按本文 §2 实现即可开工）。收益上限 ~91%（722 KB → ~80 KB），代价是筛选从「本地 0-RTT」变「200–300ms 防抖 + 一次往返」。

**备选方案＝字段投影**（只在总管裁定「服务端搜索 UX 不可接受」时启用），收益 ~28%（722 KB → ~520 KB），交互零变化。两份量化在 §5 放一起，不藏。

两者**互斥**：不要同时做。字段投影保留全量数组在 DOM 里，服务端搜索则彻底不下发全量；混合做既拿不到 91% 也白改交互。

---

## 1. 根因与消费链（逐行）

| 位置 | 事实 |
|---|---|
| `apps/web-overlay/src/app/sites/sites-directory.tsx:34-40` | `SitesPageData = { all, totalPages, truncated, failed }`，`all` 是**全量 active 站点** |
| 同上 `:43-56` | `loadSitesPage()` 经 `fetchPagedCatalog` 按 1000/块取满最多 10 块（`lib/server/sites-catalog.ts:23,32,49-84`），服务端内存里本就需要全量算总页数 |
| 同上 `:88-90` | `items = all.slice(start, start+60)`：当前页只要 60 条 |
| 同上 `:143-150` | JSON-LD 只用 `items` 的 id/title |
| 同上 `:167-174` | **溢出点**：`initialSites={items}` + `searchableSites={all}` 一起进客户端岛；`totalSites={all.length}` |
| `components/sites-directory-filterable-grid.tsx:22-33` | `searchableSites` 唯一用途＝`filterSitesByQuery` 的 title/url/description/tags 四字段本地匹配 |
| 同上 `:61-73` | `useMemo` 即时筛 + `SEARCH_RESULT_LIMIT=60` 平铺截断 + `useLocalSearchRecorder(filterQuery, hits.length)` |
| 同上 `:75,104-150` | `truncated/failed` 时文案写「已取回」，否则「全站 N 个」；0 命中给出 `/search?q=` 深度搜索按钮 |
| `app/sites/page.tsx:17` / `app/sites/p/[n]/page.tsx:25` | 两壳都是 `revalidate=60`，`p/[n]/page.tsx:16-18` 明写：签名里出现 `searchParams` 会 `DYNAMIC_SERVER_USAGE` 500 —— **筛选必须留在客户端，不能改成 URL 查询参数 SSR** |

实测（`apps/web/.next/server/app/sites.html`，四件套齐全、gzip 724,471 B）：`categoryId` 字面量 4,805 处 = 全量站点对象数；`initialSites` 只有 60 条 flight 引用（`$50:props:initialSites:N`）。即 payload 里 ~4,745 条站点是纯为筛选框运过去的。

---

## 2. 默认方案：服务端搜索（冻结实现路径）

### 2.1 改动点（文件:行）

1. `apps/web-overlay/src/app/sites/sites-directory.tsx:167-174`：删 `searchableSites={all}`，保留 `initialSites={items}` / `totalPages` / `totalSites` / `truncated` / `failed`；`totalSites` 语义**不变**（展示用，服务端已算好）。
2. `apps/web-overlay/src/components/sites-directory-filterable-grid.tsx:35-46`：props 删 `searchableSites`，新增可选 `searchEndpoint?: string`（缺省 `/api/hub/search`）；`:61-73` 的 `useMemo` 本地筛改为「有词→防抖 fetch，无词→`initialSites`」。
3. 同上 `:104-114,122-150`：状态行/空态改为读远端返回的命中数与 loading/error 三态（§4）。
4. `apps/web-overlay/test/sites-directory-filter.test.ts:135-147,176-190`：SSR 用例去掉 `searchableSites` 入参；源码守卫从「必须把 searchableSites 交给 filterSitesByQuery」改成「必须 fetch `/api/hub/search` 且不把全量数组写进 props」。**`filterSitesByQuery` 纯函数本身保留并继续单测**（它是 fallback/语义文档），但不再是主路径。

**不改**：`loadSitesPage()` 的服务端全量取数（总页数/计数需要它，且它不进 HTML）；`api/sites`、`api/search`、`hub-route-policy.generated.ts`、任何 `types/**`、已冻结 SPEC。

### 2.2 新 props 契约（Pick，不另造后端结构）

```ts
// 组件本地类型，写在 sites-directory-filterable-grid.tsx 内；
// 不修改 types/**（架构师所有），不需要仲裁。
type SitesGridProps = {
  initialSites: HubSite[]              // 当前页 60 条，SSR 下发
  totalPages: number
  totalSites: number                   // 展示口径：已取回 / 全站，由父级的 failed/truncated 决定文案
  truncated: boolean
  failed: boolean
  searchEndpoint?: string              // 默认 '/api/hub/search'
}

// 远端响应只取需要的字段；hits[].site 是现成 HubSite，不新增 DTO。
type RemoteHits = { hits?: Array<{ site?: HubSite | null }> }
```

端点事实（已核实，不用重查）：
- `apps/web-overlay/src/lib/hub-route-policy.generated.ts:296` → `GET /api/search` scope=**public**，匿名可用；`hub-route-policy.generated.ts:309` 的 `/api/sites` 与 `:392` 的 `/api/videos` 才是 read（管理员会话）。**必须用 `/api/hub/search`，不要用 `/api/hub/sites`。**
- `apps/api/src/routes/search.ts:32-52` 支持 `q/categoryId/status/limit(≤100)/offset(≤1000)/facets`；`:104` GET 限流 600/min；`:291-299` 返回 `{hits, items, ...}`，`hits[].site` 可能为 null。
- 既有客户端范式：`components/similar-hub-client.tsx:145-176`（180ms 防抖 + AbortController + `if (!res.ok) return`），照抄其生命周期，不要另写。

### 2.3 AC（逐条可执行）

| # | AC | 验证方式 |
|---|---|---|
| A1 | `/sites` 与 `/sites/p/2` gzip wire **≤ 120 KB**，且 HTML 内不再出现 `searchableSites` 字面量 | 生产构建四件套齐全 + 脏文件计数后，跑 §3 的 wire 命令；`grep -c 'searchableSites' <(curl ...)` 应为 0 |
| A2 | 输入关键词能命中**原第 3 页以后**的站点（服务端搜索覆盖全库，不是只筛当前 60 条） | 挑一条只在第 3 页的站名，DOM 断言命中；`sites-directory-filter.test.ts:97-103` 的语义在远端 mock 下继续通过 |
| A3 | 清空/点「重置」立刻恢复当前页 60 条，且不发请求 | 请求计数断言：清空后 fetch 次数不增；SSR 用例 `:161-167` 原样通过 |
| A4 | 查询词 ≤ `MAX_SEARCH_QUERY_LENGTH`（超长由服务端 400，前端不得 5xx 或白屏） | 发超长 q，断言展示错误态而非空数据 |
| A5 | 不产生**双重搜索历史**：远端 `/api/search` 在 `:232-289` 会记 events.search/history，本地 `useLocalSearchRecorder`（`lib/local-search-record.ts:27,29-44`，800ms）必须**从该组件移除** | 源码守卫：`sites-directory-filterable-grid.tsx` 不再出现 `useLocalSearchRecorder`；一次输入只发一次 history 写请求 |
| A6 | 既有诚实文案不回退：`truncated/failed` 仍写「已取回」，0 命中仍有 `/search?q=` 深搜入口 | `empty-vs-failure-honesty.test.ts:101-114` 与 `sites-directory-filter.test.ts:169-173,186-190` 通过（断言随文案位置调整，语义不许删） |
| A7 | 不新增依赖、不改 `types/**`、不改生成物；`pnpm typecheck` exit 0；`check:generated` 绿 | 命令原文 + exit code 入群 |

### 2.4 交互降级与 UI 状态（冻结）

| 状态 | UI | 数据 |
|---|---|---|
| 无词（默认） | 原网格 + 分页条，零请求 | SSR 的 `initialSites` 60 条 |
| 输入中（<180ms 或请求未回） | FilterBar 显示「搜索中…」，**保留上一批结果**（不清屏、不闪空白） | AbortController 取消上一次 |
| 有结果 | 平铺前 60 条，状态行「在全部 N 个站点中找到 M 个，显示前 60 个」 | `hits[].site` 非空过滤；M 取 `hits.length`（≤100 上限内） |
| 0 命中 | 保留 `/search?q=` 深搜按钮；文案不谎称「已取回」 | 服务端可能返回 suggestions/popular，可忽略 |
| 请求失败 / 非 200 | 状态行「筛选服务暂时不可用，请先按分类浏览」，**不清空当前页** | 不 fallback 到本地全量（全量已不下发） |
| truncated/failed（SSR 取数不完整） | 计数口径仍是「已取回 N 个」；远端搜索覆盖全库这件事照实说「搜索会查全站，目录只列出已取回部分」 | 文案新增一行，不许把两者混成一个数 |

**已知语义变化（必须让总管知情）**：服务端搜索是 hybrid/拼音/语义，命中集合**宽于**原来的四字段 substring。这不是 bug，是能力升级；A2 只要求「至少不漏」，不要求逐字等价。

---

## 3. 复算命令（报数字必须一起贴）

```bash
# 生产构建四件套（ADR-0007）
Get-Item apps/web/.next/BUILD_ID, apps/web/.next/server/preview-props.json, \
  apps/web/.next/server/export-marker.json, apps/web/.next/server/required-server-files.json | Select Name,Length,LastWriteTime

# 脏文件数（全局要求）
git status --porcelain --untracked-files=all -- apps/web-overlay/src | Measure-Object -Line

# gzip wire（需生产构建 + 本地服务在 3005）
node -e "const h=require('http'),z=require('zlib');for(const p of ['/sites','/sites/p/2']){h.get({host:'127.0.0.1',port:3005,path:p,headers:{'accept-encoding':'gzip'}},r=>{const c=[];r.on('data',d=>c.push(d));r.on('end',()=>{const b=Buffer.concat(c);console.log(p,b.length+'B',r.headers['content-encoding'],b.includes('searchableSites')?'HAS_FULL_PROP':'CLEAN')})})}"

# 测试
npx vitest run apps/web-overlay/test/sites-directory-filter.test.ts apps/web-overlay/test/empty-vs-failure-honesty.test.ts --reporter=dot
```

**变异证明（新增测试非伪）**：把 `searchableSites={all}` 加回 `:167-174` → A1 的 `HAS_FULL_PROP` 必须变红；把 fetch 端点改成 `/api/hub/sites` → A2/端点守卫必须红。

---

## 4. 备选方案：字段投影（只在总管否决服务端搜索时启用）

### 4.1 量化对比（同一份实测，放一起给总管终裁）

| 方案 | wire（/sites） | 收益 | 交互代价 | 改动面 |
|---|---|---|---|---|
| 服务端搜索（默认） | ~80 KB | **~89–91%** | 筛选多一次往返 + 180–300ms 防抖；命中语义变宽 | 网格组件 + 测试，2 文件 |
| 字段投影（备选） | ~520 KB | ~28% | **零** | `sites-directory.tsx:167-174` + 网格 props/卡片，2 文件 |

字段投影的证据（本次实测，`sites.html` 解码后 3,798,674 字符，单遍扫描 115,464 个字段标记）：
- 保留 `id/title/url/description/tags/iconKey` 六字段跨度合计 1,051,886 B（**27.8%**）；
- 丢弃 `titleEn/descriptionEn/iconKey 之外的 screenshotKey/categoryId/subCategoryId/status/enabled/sort/weight/featured/source/visitCount/lastVisitedAt/trendScore/deletedAt/health/facets/createdAt/updatedAt` 等跨度 2,726,119 B（**72.2% raw**）；
- 注意：gzip 会吃掉大量重复键名，raw 72.2% ≠ wire 72.2%。按总管基线口径 wire 只省 ~28%（722→~520 KB），**以 28% 为对外数字**，不要用 raw 数字夸大。
- 必须保留 `iconKey`（`SiteFavicon` 用）、`safeHref(site.url)`（外链）、`description/tags`（原四字段匹配语义）。`id/title` 用于 key 与卡片。

### 4.2 若启用，冻结的改动与 AC

- 改动点同上，但把 `searchableSites={all}` 换成 `searchableSites={all.map(pickSiteForFilter)}`；投影函数写在 `sites-directory.tsx` 服务端（**服务端投影，RSC 只序列化六字段**），客户端 `filterSitesByQuery` 一行不改。
- 投影类型：`type FilterSite = Pick<HubSite, 'id'|'title'|'url'|'description'|'tags'|'iconKey'>`，组件本地声明，不碰 `types/**`。
- AC：wire ≤ 560 KB；A2/A3/A5/A6 全部照过（本地筛选语义逐字不变，A5 不需要改——`useLocalSearchRecorder` 保留）；`filterSitesByQuery` 测试原样绿。
- 变异：把投影改成 `all.map(s => s)` → wire 守卫必须红。

---

## 5. 影响面与回滚

- **影响面**：`/sites` 与 `/sites/p/[n]`（共用 `SitesDirectory`）；`sites-directory-filter.test.ts` / `empty-vs-failure-honesty.test.ts` / `local-search-record*.test.ts` 相关断言。
- **跨边界**：服务端搜索用到 `GET /api/hub/search`（public，**无需改 BFF 策略、无需后端配合**）；`/api/search` 的限流 600/min 对单页筛选足够；不改 `apps/api/**`。
- **回滚**：前端只回滚 2 个文件 + 测试，无需数据迁移；字段投影方案回滚更快（1 个 map）。
- **不变量**：`loadSitesPage` 的服务端全量取数、分页 URL/308/canonical/noindex 口径、revalidate=60 —— 一概不动。
