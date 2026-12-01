# 四个肥页面传输体积基线（2026-11-28）

> 取证：山羊胡网总管（run_code 直测）｜性质：只测量，未改任何代码
> 目的：为 /videos/player、/sites、/、/submit 四页瘦身提供可复算的基线，所有数字可用文末命令重跑。

---

## 0. 结论先行

四页的**同一个根因**：Next.js App Router 把 Server Component 传给 Client Component 的 props 全量序列化成 RSC flight payload，内联在 HTML 的 `self.__next_f.push(...)` 脚本块里。页面 HTML 的体积 ≈ 数据体积，不是模板体积。

| 页面 | HTML raw | **gzip wire** | 压缩率 | RSC 块合计 | 最大单块 | 内联的是什么 |
|---|---|---|---|---|---|---|
| `/` | 2.94 MB | **626 KB** | 20.8% | 2.07 MB | 2.07 MB | 全量导航树（4823 站点） |
| `/sites` | 4.43 MB | **722 KB** | 15.9% | 3.92 MB | 3.92 MB | `searchableSites` 全量站点表 |
| `/submit` | 2.84 MB | **572 KB** | 19.6% | 2.47 MB | 2.44 MB | 全量导航树（只为类目下拉） |
| `/videos/player` | 7.58 MB | **1152 KB** | 14.9% | 6.48 MB | 6.46 MB | 全量视频树（6046 条 videoConfig） |
| 合计 | 17.79 MB | **3.00 MB** | — | — | — | — |

**按 wire 体积排序的优先级（不是按 raw）**：/videos/player 1152 KB > /sites 722 KB > / 626 KB > /submit 572 KB。
按「收益 ÷ 风险」排序则相反：/submit 最先（不改任何交互）。

---

## 1. 测量口径（重要，别误读）

- **生产静态口径**：`apps/web/.next/server/app/index.html` `sites.html`（构建四件套齐全：BUILD_ID 21B@06:20:24Z / preview-props 250B@06:21:44Z / export-marker 111B@06:21:44Z / required-server-files 12174B@06:20:21Z）。
- **真实 HTTP 口径**：本机 3005 端口（`next start-server`，Turbopack），带 `accept-encoding: gzip` 实测 wire 字节。该实例 RSC 块内混有 dev 模块清单（约 +0.4 MB raw / +20 KB gzip），数据载荷部分与静态产物一致（静态 index RSC 2.06 MB vs 3005 的 2.07 MB）。
- **`/submit` 与 `/videos/player` 在 `apps/web/.next/server/app/` 顶层没有 .html**：两者 `export const dynamic = 'force-dynamic'`，不预渲染，只能走 HTTP 口径。已在 `server/app/submit/`、`server/app/videos/player/` 子树确认只有 `page_client-reference-manifest.js` / `page.js` / `*.nft.json`，无静态 HTML。

---

## 2. 各页根因与去掉多少

### 2.1 `/submit`（最干净，建议第一刀）

`apps/web-overlay/src/app/submit/page.tsx:36` `const navigationData = await getFileContent<NavigationData>(NAVIGATION_PATH)`，整份传给 `SubmissionForm`（`apps/web-overlay/src/components/submission-form.tsx:…`）。

表单真实只用三样（源码 7 处 `navigationData` 引用全部落在这些）：
1. `navigationData.navigationItems.filter(i => i.enabled !== false).map(i => ({id, title, description}))` —— 类目下拉
2. `navigationItems.find(i => i.id === formData.category)?.subCategories` —— 二级联动
3. `navigationItems.find(it => it.id === cand.category)?.subCategories?.find(s => s.id === cand.subcategory)` —— AI 建议的类目名回显

**站点条目（`subCategories[].items[]`）一次都没用到。** 只把分类骨架传给客户端即可：

| 项 | 字节 |
|---|---|
| 整份 navigationItems（工作树基线，392 站点） | 112 KB |
| 分类骨架（id/title/description/enabled + subCategories 的 id/title） | **4.6 KB** |
| 削减 | -96.1% |

线上中枢实际 4823 站点，故实测 /submit 的 RSC 块 2.44 MB 中 navigationItems 段约占 1.98 MB（与首页同量级）。**预计 wire 522 KB → 80 KB 量级**（-85%），风险极低：props 类型收窄为 `Pick<NavigationData,'navigationItems'> & {navigationItems: 骨架类型}`，客户端行为零变化。

⚠️ 不要顺手改 `NAVIGATION_PATH` 或换取数通道——这是最小改动，只动传给客户端的形状。

### 2.2 `/sites`

`apps/web-overlay/src/app/sites/sites-directory.tsx:157`（`SitesDirectoryFilterableGrid` 调用处）同时传 `initialSites={items}`（当前页 60 条）与 `searchableSites={all}`（全量，线上约 4800 条）。

`sites-directory-filterable-grid.tsx` 里 `searchableSites` 只服务一件事：本地关键词过滤 `filterSitesByQuery(searchableSites, filterQuery)`（`useMemo`，输入框即时筛）。**这是把一张全表塞进 HTML 换「即时筛选」**。

已具备的替代能力（无需新建）：`apps/web-overlay/src/app/api/videos/route.ts:128` 同款 `search` 参数模式；站点侧 `hubGet('/api/sites?status=active&limit=&offset=')` 已支持分页。
**代价**：筛选从「本地即时」变成「服务端往返」（需 200–300ms 防抖）。这是交互语义变更，必须先冻结 AC 再动。

预计 wire 722 KB → 100 KB 量级。

### 2.3 `/videos/player`（收益最大）

`apps/web-overlay/src/app/videos/player/page.tsx:22` `getData()` 取整份 `videos.json`（基线 2.79 MB、2265 条；中枢实际 6046 条）→ `getProcessedData` → `VideoPlayerPageLazy navigationData={navigationData}`。

播放器组件**真实消费全量树**，不是死 props：`video-player-page.tsx:287-302` flatten `allVideos` 做上下集切换、`:1499` `VideoPlaylistTree`、`:1644` AI 学习弹窗。

现成分片能力（无需新建）：
- `apps/api/src/video-shards.ts:31-46` 已派生 `videos-index.json`(~16 KB) + `videos-cat-<id>.json`(331–457 KB) + `videos-idmap.json`
- `apps/web-overlay/src/app/api/videos/route.ts:92` 支持 `compact=1`（剥 chapters/transcript）、`:93` `categoryId`、`:94-95` `limit/offset`、`:157` 签名代理
- web 侧 `lib/video-catalog-read.ts` 配套

预计 wire 1152 KB → 150 KB 量级，代价是「展开分类才加载」（中风险）。

### 2.4 `/`（收益最小，别先做）

首页 RSC 最大块 2.07 MB，navigationItems 段 1.98 MB / 4823 站点 ≈ **430 B/站点**。

冗余字段量化（未压缩字节）：

| 字段 | 次数 | 字节 | 说明 |
|---|---|---|---|
| `useDefaultIcon:"$undefined"` | 4823 | 137 KB | 全量 `$undefined` 占位 |
| `videoConfig:"$undefined"` | 4823 | 122 KB | 全量 `$undefined` 占位 |
| `health:"$undefined"` | 3623 | 81 KB | 全量 `$undefined` 占位 |
| `hubId` | 4823 | 226 KB | 与 `id` 逐条相同（`{"id":"f0ca…","hubId":"f0ca…"}`） |
| 合计 | — | 566 KB | 占段 27.9% |

**但 gzip 后收益只有约 10 KB**（571 KB → 561 KB）——这些是高度重复的模式，gzip 已经吃掉了。所以首页瘦身对 wire 体积几乎无效，只能省内存与 HTML 解析，优先级最低。

字段完整分布（供剔除决策参考，占段百分比）：id 10.8% / hubId 11.1% / description 12.0% / icon 10.1% / href 8.4% / useDefaultIcon 7.2% / videoConfig 6.5% / title 5.2% / health 4.0%。

---

## 3. 复算命令

```bash
# 生产静态口径（四件套 + gzip）
node -e "const fs=require('fs'),z=require('zlib');for(const f of ['index','sites']){const b=fs.readFileSync('apps/web/.next/server/app/'+f+'.html');console.log(f,(b.length/1048576).toFixed(2)+'MB',(z.gzipSync(b,{level:9}).length/1024).toFixed(0)+'KB')}"

# 真实 HTTP wire 口径（需 3005 在跑）
node -e "const h=require('http'),z=require('zlib');for(const p of ['/','/sites','/submit','/videos/player']){h.get({host:'127.0.0.1',port:3005,path:p,headers:{'accept-encoding':'gzip'}},r=>{const c=[];r.on('data',d=>c.push(d));r.on('end',()=>{const b=Buffer.concat(c);console.log(p,b.length+'B',r.headers['content-encoding'])})})}"
```

## 4. 口径陷阱（下次别踩）

1. **`apps/web/*` 被 `.gitignore:39` 忽略**，由 `scripts/vendor-web.mjs:187` 从 `apps/web-overlay` 覆盖生成。判「文件缺失」要看 overlay 源侧。
2. **`/submit`、`/videos/player` 无静态 HTML**（`dynamic='force-dynamic'`），别去 `server/app/` 顶层找。
3. **工作树基线 ≠ 线上数据量**：`navigation.json` 基线 392 站点，中枢实际 4823；`videos.json` 基线 2265 条，中枢实际 6046。任何「按基线算收益」的结论都会低估 12 倍。
4. **RSC 序列化会双重转义**：JSON 里的 `"` 变成 `\"`，同一份数据在 flight payload 里比原 JSON 大。按原 JSON 体积估 HTML 体积会严重低估。
