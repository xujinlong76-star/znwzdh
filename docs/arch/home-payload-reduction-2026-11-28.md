# 首页 + 10 个展示模式变体的传输体积分解（2026-11-28）

> 取证：山羊胡网总管（run_code 直测产物）｜性质：只测量，未改任何代码
> 复算前提：`apps/web/.next` 是**真实数据构建**（navigationItems 13 类 / 4823 站点 / 6046 视频，仓库快照只有 392 站点 ⇒ 非基线贫化构建）。BUILD_ID mtime 2026-11-28T09:05:58Z。preview-props.json 为 0 字节（该次构建如此，不影响 HTML 体积口径）。

---

## 0. 结论先行（三条）

1. **首页的体积几乎全是数据，不是模板**。`navigationItems` 段占解码后 RSC 文本的 **76.2%**；把这段清空，整页 gzip 从 630,182B 掉到 83,471B（-86.8%）。模板 + 脚本 + 样式合计只占 13%。
2. **11 个页面共用这一份实现**：`apps/web-overlay/src/app/vm/[mode]/page.tsx:20` 是 `export { default } from "../../page"` 的同源重导出，产物里 index.html 与 10 个 vm/*.html 的 gzip 全部落在 613–622KB 区间。**这 11 页合计 gzip 6,955,679B = 6.633MB，占全站 316 份预渲染 HTML 的 gzip 总量 15,245,530B = 14.539MB 的 45.62%**。
3. **单个字段的边际成本排序**：description 226,879B（36.0%）≫ title 68,138B ＞ icon 34,086B ＞ href 30,132B ＞ hubId 29,952B ＞ tags 28,923B ＞ 五个冗余/$undefined 字段合计 27,291B。**只删三个 `$undefined` + hubId 全部加起来只省 41KB（6.5%），而 description 一项就是 227KB**。

---

## 1. 基线（三档压缩口径并列）

| 产物 | raw | gzip -9 | brotli |
|---|---|---|---|
| `server/app/index.html` | 3,019,030 B (2.88 MB) | **630,182 B (615 KB)** | 470,698 B (460 KB) |
| 压缩率 | — | 20.9% | 15.6% |

最长行 #36 单行 2,661,607B（占全文 88%），就是那段 `self.__next_f.push([1,"…"])` 的 RSC flight。

**全站分布（316 份预渲染 HTML）**：raw 合计 85.00MB、gzip 合计 14.54MB。按 gzip 降序前 11 位全是同源首页：

| gzip KB | raw KB | 文件 |
|---|---|---|
| 622.4 | 3257.5 | vm\list.html |
| 621.9 | 3235.4 | vm\rich.html |
| 619.8 | 3104.1 | vm\bento.html |
| 619.4 | 3093.0 | vm\magazine.html |
| 618.3 | 3175.3 | vm\compact.html |
| 618.1 | 3036.5 | vm\directory.html |
| 615.9 | 3050.6 | vm\terminal.html |
| **615.4** | **2948.3** | **index.html** |
| 614.3 | 2961.8 | vm\glass-dock.html |
| 613.9 | 2945.0 | vm\minimal.html |
| 613.4 | 2949.3 | vm\icon-wall.html |

第 12 位才是 sites.html 508.4KB（本轮已瘦身）。Top20 合计占全站 gzip 52.8%，其中这 11 页独占 45.62%（6.633MB / 14.539MB）。

> ⚠️ **口径纠正（我自己先写错后改的，必须标明）**：45.62% 是**构建产物总量**口径，影响的是构建耗时、部署体积与 CDN 存储，**不是任何单个用户的传输量**。`apps/web-overlay/src/proxy.ts:39-46` 只在 `nav_view_mode` Cookie 命中非 standard 模式时才重写到 `/vm/[mode]`，一个用户一次只拿其中一份。**单用户首屏传输量是 615KB（index.html），不是 6.63MB。**
>
> 这不改变优先级（首页 615KB 仍是全站最肥的单页传输，仍高于已瘦身的 sites 508KB），但改变收益归属：C 方案对**单用户**省 615KB→246KB；对**构建/部署**省 11 份 ×约 370KB。两个收益都在，别混为一谈。

---

## 2. 字段边际成本（逐步删除，真实产物实测）

在解码后的 RSC 明文上按顺序逐字段删除，每步都重新序列化回 HTML 并重算 gzip -9：

| 步骤 | 删除项数 | 本步省 gzip | 累计 |
|---|---|---|---|
| 基线 | — | — | 630,182 B (615 KB) |
| + description | 5,055 | **226,879 B** | 403,303 B（-36.0%） |
| + href | 4,823 | 30,132 B | 373,171 B（-40.8%） |
| + tags | 4,823 | 28,923 B | 344,248 B（-45.4%） |
| + icon | 4,836 | 34,086 B | 310,162 B（-50.8%） |
| + title | 5,059 | 68,138 B | 242,024 B（-61.6%） |
| + useDefaultIcon/videoConfig/health/parentId/harvestPolicy | 14,920 | 27,291 B | 214,733 B（-65.9%） |

单独测的几项（不同批次，不可与上表相加）：hubId 4,823 项省 29,952B；`videoConfig:"$undefined"` 4,823 项省 4,113B；`health:"$undefined"` 3,573 项省 2,527B；`useDefaultIcon:"$undefined"` 4,823 项省 4,227B。

**注意 gzip 与 raw 严重不成比例**：description raw 省 267,700B 但 gzip 省 226,879B（压缩器吃不掉，因为中文简介彼此不重复）；而 `href` raw 省 190,301B 只换来 gzip 30,132B（URL 前缀高度重复，压缩器几乎全吃掉）。**今后一律用 gzip 口径做决策，raw 只作参考**。

### 已否定的方向（不要再花时间）

**「删三个 $undefined + hubId」共省约 41KB（6.5%）**，raw 看着有 755KB+246KB 很诱人，但 gzip 只有 6.5%。而且要动 `apps/web-overlay/src/lib/data-loader.ts:59-86` 的白名单构造，还必须同步改 `apps/web-overlay/test/data-loader-hub-id.test.ts`（现在明确锁「hubId 原样透传，没有时保持 undefined」）。**改交互契约换 6.5% 是负收益，不做。**

---

## 3. 三个减肥变体的实测收益

| 变体 | 做法 | raw | gzip | br | 功能影响 |
|---|---|---|---|---|---|
| **A** | 全量保留，只删站点级 description | -17.8% | **394 KB（-36.0%）** | 313 KB（-33.5%） | 卡片简介、工作区匹配双失效 |
| **E** | 前 4 类全量，后 9 类删 description | -12.3% | **465 KB（-24.4%）** | 355 KB（-22.7%） | 后 9 类展开后无简介 |
| **C** | 只保前 4 类（= SSR 需要的），后 9 类只留骨架 | -54.9% | **246 KB（-60.0%）** | 192 KB（-59.3%） | 展开后 9 类时需一次网络往返 |

A 与 E 都会造成**可见的功能降级**（卡片没简介），不是可接受选项。C 不降级（数据按需取回），代价是交互语义变更。

---

## 4. 为什么 C 不是「为了省字节牺牲体验」

**决定性事实：今天爬虫本来也只能拿到前 4 类。**

`apps/web-overlay/src/app/page.tsx:147` `HOME_INITIAL_SSR_CATEGORIES_DEFAULT = 4`（环境变量 `NAVHUB_HOME_INITIAL_SSR_CATEGORIES` 可调，0 = 全量 SSR），`:370` 传给 `NavigationContent` 的 `initialCategoryLimit`。`apps/web-overlay/src/components/lazy-mount-section.tsx:21-26` 的注释写明：

> 本组件挂载的是「客户端第二次渲染」，改变不了服务端 HTML：爬虫拿到的首字节仍然包含 `initialCategoryLimit` 个分类的全部卡片链接，与改动前**完全一致**。未挂载分类的站点详情页由 `/sitemap.xml`（实测 5,193 条 `<loc>`）与分类页内链兜底发现，不存在「减少收录」的问题。

⇒ **后 9 类的数据从构建那一刻起就只服务客户端水合，对 SEO 零贡献。** C 把「SSR 不需要、SEO 不需要、但被迫序列化」的那 9 类改成按需取，是把这个既成事实落到传输上，不是新引入降级。

### 后 9 类数据的真实消费方（全查过）

| 消费点 | 文件:行 | 读哪些字段 |
|---|---|---|
| 工作区筛选 | `src/lib/modular/workspace-matching.ts:36` | `${title} ${description} ${tags}` |
| 分类展开渲染卡片 | `src/components/navigation-card.tsx:712/:1069` | description（`showDescription` 默认 true，见 `feature-mask-store.ts:211`）、title、icon、href |
| 场景索引 | `src/components/navigation-content.tsx:945` `buildSceneSiteIndex(navigationData.navigationItems, …)` | 整树 |
| 编辑态（DIY 拖拽） | 同文件 | 必须全量可见 |

⇒ 按需加载**必须**在这四处之前完成，否则就是功能缺失。这是本方案的唯一真实复杂度。

---

## 5. 能力已具备（不需要新建数据通路）

`apps/web-overlay/src/lib/navigation-catalog-read.ts:13` 已导出 `loadNavigationCategoryById()`——**单个分类按需读，只读该分类的分片**。头部注释 :7 说明中枢侧 `apps/api/src/navigation-shards.ts` 每次写导航后派生「索引 + 按一级分类分片」。

现有 API `apps/web-overlay/src/app/api/navigation/[id]/route.ts:8` 的 GET 也是「读整包再找一条」（`:14` `getFileContent('src/navsphere/content/navigation.json')`）——**这条路不能直接用**：每个分类展开都触发一次 2MB 整包读，会打穿中枢 Data Cache 2MB 上限（`navigation-catalog-read.ts:4-7` 记录过 2026-11-05 真实事故）。必须改走分片单读。

---

## 6. 裁定

**做 C，不做 A/E/F。** 目标：首页与 10 个展示模式变体单页 gzip 从 615KB 降到 **≤300KB**（-51%+）。

分三步，每步单独验收、可单独回滚：

| 步 | 内容 | 预期 gzip | 风险 |
|---|---|---|---|
| C1 | 新增分片单读的分类 API（走 `loadNavigationCategoryById`，public + s-maxage） | 不变 | 低（新增路由，不动既有） |
| C2 | 首页只下发前 4 类完整 + 其余类骨架；`LazyMountSection` 展开时拉取，含骨架屏/失败重试 | ≤300KB | 中（交互语义变更） |
| C3 | 编辑态进入时并行拉全量；搜索/工作区筛选确认不依赖未加载分类 | ≤300KB | 中 |

回滚位：`NAVHUB_HOME_INITIAL_SSR_CATEGORIES=0` 可直接退回全量 SSR（`page.tsx:151-153` 已支持），不需要回滚代码。

---

## 7. 复算命令

```powershell
# 基线三档
node -e "const f=require('fs'),z=require('zlib');const b=f.readFileSync('apps/web/.next/server/app/index.html');console.log(b.length, z.gzipSync(b,{level:9}).length, z.brotliCompressSync(b).length)"

# 全站 316 份 gzip 排行
node -e "const f=require('fs'),p=require('path'),z=require('zlib');const w=(d,o=[])=>{for(const e of f.readdirSync(d,{withFileTypes:true})){const q=p.join(d,e.name);e.isDirectory()?w(q,o):e.name.endsWith('.html')&&o.push(q)}return o};const a='apps/web/.next/server/app';const r=w(a).map(x=>{const b=f.readFileSync(x);return{rel:p.relative(a,x),raw:b.length,gz:z.gzipSync(b,{level:9}).length}}).sort((x,y)=>y.gz-x.gz);console.log(r.slice(0,20).map(x=>(x.gz/1024).toFixed(1)+'KB  '+x.rel).join('
'))"
```

字段边际成本需要解码 flight chunk（`JSON.parse` 那段 `self.__next_f.push([1,"…"])` 的字面量）后在明文上删字段、重新序列化、重算 gzip——脚本较长，需要时我现写。

---

## 8. 另发现一笔独立收益：内联海报占用 5.11%

首页 flight 载荷的第 48 行是 `48:T9ec3,data:image/webp;base64,UklGR…`——**一张 30,464 字节的 webp 海报以 base64 内联**，长度前缀 `T9ec3`（0x9ec3 = 40643）就是它的字符数，base64 膨胀 4/3 后占 **40,650 字符**。

我实测删掉这一段后：

```
首页 gzip 630,182 -> 597,995   省 32,187B = 5.11%
```

来源：`apps/web-overlay/src/lib/server/cinema-media.ts:5-7` 的注释写明了这是有意为之：

> 首张海报是 data URI（约 40KB），只把这一张当 prop 传下去，首张 `<img>` 直接进 SSR HTML；其余 5 张图留在客户端懒加载，不进 RSC payload（整份 JSON 约 216KB，全传会把首页 flight 撑大）。

**这个取舍在上游是对的**（避免 216KB 进 flight），但 base64 内联到 HTML 有两个代价：① 压缩器吃不掉（二进制转 base64 后熵更高，gzip 只省掉 5.11% 里的 79%，即 32,187 / 40,650 = 79.2%）；② 它阻塞不了 LCP——首屏第一张卡片图在 `/sites` 之后，海报根本不在首屏（我拉的 SSR `<img>` 顺序：`/logo.png` → `/brand-icons/*` 若干 → 无海报）。

**LCP 疑虑已排除（我查完了，动手前不必再问）**：`apps/web-overlay/src/components/home-drama-cinema.tsx:1` 是 `'use client'`；它在 SSR HTML 里以 data URI 作为 `<img src>` 出现的次数是 **0**（data URI 全页只出现 1 次，且只在 flight payload 的 prop 里）。⇒ 海报的 `<img>` 是**水合后才渲染**的，不可能是 LCP 元素。把它改外链不会增加 LCP 往返。

**建议**（不在本轮 C 方案范围内，单独立项）：把首张海报落成 `public/` 下的静态 webp 文件，SSR 只输出 `<img src="/drama-first.webp" fetchpriority="high">`。收益 31.4KB gzip（5.11%），风险低（静态素材，内容不随请求变，`cinema-media.ts:10-11` 已说明「改图要重新部署，本就是静态资源同一节奏」）。

资产已核：`apps/web-overlay/public/drama-media.json` 216,342B，`posters` 2 张——poster[0] `poster-urban` 440×784 / 二进制 30,464B（29.8KB）、poster[1] `poster-costume` 440×784 / 二进制 43,952B（42.9KB），两张都是 RIFF/WEBP。**只有 posters[0] 进 flight**（`cinema-media.ts:42` `getFirstDramaPoster()` 只取 `posters[0]`）。

11 页逐页实测（每页都删自己那份内联 webp 后重算 gzip -9）：

| 文件 | gzip 基线 | 删内联后 | 省 | % |
|---|---|---|---|---|
| index.html | 630,182 | 597,995 | 32,187 | 5.11% |
| vm/bento.html | 634,656 | 602,664 | 31,992 | 5.04% |
| vm/compact.html | 633,153 | 600,938 | 32,215 | 5.09% |
| vm/directory.html | 632,933 | 600,711 | 32,222 | 5.09% |
| vm/glass-dock.html | 629,027 | 596,823 | 32,204 | 5.12% |
| vm/icon-wall.html | 628,113 | 595,937 | 32,176 | 5.12% |
| vm/list.html | 637,318 | 605,112 | 32,206 | 5.05% |
| vm/magazine.html | 634,289 | 602,226 | 32,063 | 5.05% |
| vm/minimal.html | 628,583 | 596,408 | 32,175 | 5.12% |
| vm/rich.html | 636,791 | 604,616 | 32,175 | 5.05% |
| vm/terminal.html | 630,634 | 598,342 | 32,292 | 5.12% |
| **合计** | **6,955,679** | **6,601,772** | **353,907** | **5.09%** |

单用户收益 = 其中一份 ≈ **32KB（-5.1%）**；产物总量收益 = 353,907B。

**本轮不做，先记着。** 因为 C 方案做完后首页会降到 246KB，届时这 31.4KB 的占比从 5.11% 升到 12.8%，价值反而更高。

---

## 9. 我在这份文档里纠正过自己的两处口径

1. **「11 页合计 6.63MB」是产物总量，不是单用户传输量**（见 §1 的口径纠正框）。单用户一次只拿其中一份。
2. **字段收益必须用 gzip 口径**：我第一次看到 `href` raw 省 190,301B 时以为它值钱，实测 gzip 只值 30,132B。后续所有「省多少」的结论都以 gzip -9 为准。

---

## 10. 中枢分片已实测可用（C 方案的前提条件成立）

我直接打中枢（`http://127.0.0.1:8787`，**live**，`/api/health` 报 `sites=4824 / categories=232 / navSnapshot.version=1881747`）：

```
GET /api/storage?path=src/navsphere/content/navigation-index.json     -> 200, 17,983B (gzip 5,571B = 5.4KB)
GET /api/storage?path=src/navsphere/content/navigation-cat-reg-ai-tools.json -> 200, 165,927B
GET /api/storage?path=src/navsphere/content/navigation.json           -> 200, 2,602,919B
```

索引结构（`navigation-index.json`）：`kind / sourceVersion=1881747 / totalItems=4823 / replacementHistory（空，2B）/ categories[13]`；每个 category 带 `id / title / shardPaths / itemCount / subCategories[{id,title,itemCount}]`。**13 个分类全是单页分片**（`pages=1`），没有触发按页拆分。

### 13 片逐片体积（实测，全部落盘后本地重算）

| 分片 | raw | gzip -9 |
|---|---|---|
| reg-backend-and-cloud | 283,714 | 69,420 |
| reg-consumer-life | 301,645 | 67,961 |
| reg-content-creation | 266,745 | 64,454 |
| reg-entertainment | 263,521 | 62,163 |
| reg-learning-growth | 223,038 | 52,739 |
| reg-ai-tools | 165,927 | 37,182 |
| reg-office-productivity | 152,111 | 37,044 |
| reg-jobs-and-career | 142,446 | 36,170 |
| reg-frontend-development | 136,229 | 33,536 |
| reg-finance-and-investing | 144,863 | 32,962 |
| reg-developer-resources | 116,033 | 29,531 |
| reg-design-and-creative | 114,764 | 27,719 |
| cat-uncategorized | 314 | 265 |
| **13 片合计** | **2,311,350（2.20MB）** | **551,146（538KB）** |

**分组汇总（决定 C 方案是否成立的关键数字）**：

- **前 4 类（SSR 需要的）分片 gzip 合计 169,669B = 165.7KB**
- 剩余 9 类分片 gzip 合计 381,477B = 372.5KB

⇒ **C 方案下首页 gzip ≈ 246KB（我前面按树删减算的）+ 索引 5.4KB ≈ 251KB**，与「≤300KB」目标一致，余量约 49KB。这个目标不是拍脑袋，是由分片实测倒推出来的。

### 一处必须提前知道的坑

`apps/web-overlay/src/lib/github.ts:190-196` 的 `baselineFor()` **只登记了整包 `navigation.json` 的构建期基线**，没有分片基线：

```ts
if (name === "navigation.json" || name === "navigation-default.json") return baselineNavigation;
if (name === "site.json") return baselineSite;
if (name === "videos.json") return baselineVideos;
```

而本地 `apps/web-overlay/src/navsphere/content/` 目录里**只有 `navigation.json`（210,861B / 392 站点）与 `navigation-default.json`，没有 `navigation-index.json`、没有任何分片**。

⇒ **CI 上（`test-web` 作业不注入 `NAVHUB_SITE_URL`）分片一定是 404**：`loadNavigationCategoryById()` 会返回 null，C1 新接口会对每个分类都返回失败态。这不是 bug（回退逻辑本来就该回整包），但**C1 的验收必须区分「中枢可达」与「中枢不可达」两种口径**，不能只在中枢可达的环境下测就宣布通过。C1 派单里我已经写了这条要求。

**另一个同等重要的事实**：CI 上首页本来就只有 392 站点（`navigation.json` 基线），所以 CI 的 html-budget 门禁看的是 392 站点版本——这与本次量测的真实数据（4823 站点）差 12.3 倍。这也是我先前记录的 `html-budget.mjs` provenance 缺陷的同一根因。

---

## 11. 索引 itemCount 与分片实际条数 13/13 全一致（骨架构想的前提）

逐片核对（非抽样）：

```
OK  reg-ai-tools                 索引 341   分片实际 341
OK  reg-frontend-development     索引 287   分片实际 287
OK  reg-backend-and-cloud        索引 592   分片实际 592
OK  reg-developer-resources      索引 240   分片实际 240
OK  reg-design-and-creative      索引 242   分片实际 242
OK  reg-office-productivity      索引 314   分片实际 314
OK  reg-learning-growth          索引 465   分片实际 465
OK  reg-content-creation         索引 559   分片实际 559
OK  reg-jobs-and-career          索引 281   分片实际 281
OK  reg-finance-and-investing    索引 303   分片实际 303
OK  reg-entertainment            索引 550   分片实际 550
OK  reg-consumer-life            索引 649   分片实际 649
OK  cat-uncategorized            索引 0     分片实际 0
```

子分类级同样一致（`reg-ai-tools` 16 个子类全对）。

**意义**：`navigation-index.json`（5.4KB gzip）自带 `itemCount`（分类级）与 `{id,title,itemCount}`（子分类级），而数据树里**没有**这个字段（`navigation.json` 的 subCategory keys 实测是 `[id,title,description,parentId,enabled,items]`）。

⇒ C2 骨架屏**可以首帧就显示真实条数**，不必等分片到达，也不必显示「加载中…」。这是本方案里少见的「降级后体验反而更准」的点：现状是首屏只渲染前 4 类，其余分类要等客户端水合挂载后才知道条数。

⇒ 因此 C1 接口应当回报条数（或让首页直接从索引取），不要只返 category 本身——否则客户端拿不到子分类条数。

---

## 12. 更正 §6 的裁定目标：锚点必须带 id+title，目标从 246KB 改为 ≤370KB

**修正原因**：架构师的 C2 契约（`docs/arch/home-payload-lazy-contract-2026-11-28.md` §0）发现一条我漏掉的**数据损坏级回归**。我逐链核实成立：

- `apps/web-overlay/src/lib/modular/scene-apply.ts:396-413` `buildSceneSiteIndex` 从整棵树建 `Map<id, {id,title,categoryId}>`，`:401-410` 的 `add(category.id, category.items)` 里 **categoryId 取自外层分类，不取自 item**。
- `apps/web-overlay/src/lib/modular/user-scenes.ts:607-630` `derivePinnedSites` 里 `:618` `const entry = siteIndex.get(id)`；`:619-622` `if (!entry) { removed.push({ id }); continue }`。
- `scene-apply.ts:79` 预检阶段就调它；`scene-switcher.tsx:163-168` 切换后 toast「其中 N 个站点已不存在，已从场景中移除」。

⇒ **后 9 类若下发纯壳，用户在这 9 类里置顶过的站点会在切场景时被判为「已删除」并从场景里真删掉**（`dockIds` / `byCategory` 都没有它，`result.doc` 随后被 `opts.save` 落盘）。这是**写入了错误数据**，不是少显示一块。**§6 的「C 变体 246KB」因此不可用。**

### 锚点形态与成本实测（真实数据 4823 站点，每次序列化回 HTML 重算 gzip -9）

| 形态 | gzip | 相对现状 | 锚点成本 |
|---|---|---|---|
| ① 现状（全量树） | 615KB | 0.0% | — |
| ② 纯壳（后 9 类 items 清空） | **254KB** | **-58.8%** | — |
| ③ 锚点 仅 id | 329KB | -46.6% | +75KB |
| ④ **锚点 id+title（采用）** | **369KB** | **-40.0%** | **+116KB** |
| ⑤ 锚点 id,title,tags | 385KB | -37.5% | +131KB |
| ⑥ 锚点 id,title,description | 506KB | -17.7% | +252KB |
| ⑦ 锚点 id,title,description,tags | 520KB | -15.5% | +266KB |
| ⑧ 六字段（+workspaces+enabled） | 522KB | -15.1% | +268KB |

两个决定性事实：

1. **`workspaces` 在真实数据里一条都没有。** 全部 4823 条站点的字段实测：`id / title / href / description / icon / useDefaultIcon / enabled / tags / health / hubId / videoConfig`——没有 `workspaces`。`workspace-matching.ts:20` 声明成可选、`:35` 判 `item.workspaces?.includes(...)`，实际永远走 `:36` 的关键词匹配。锚点带它是带恒空字段。
2. **`description` 一项吃掉 252KB**（§2 已测：description 是首页最贵字段，占 36%）。锚点带 description ⇒ -58.8% 掉到 -17.7%，比**已瘦身的 /sites（508KB）只少 2KB**，整个 C 方案失去意义。

### 裁定

**锚点只带 `Pick<NavigationSubItem, 'id' | 'title'>`，C 的真实目标改为 gzip ≤370KB（-40%）。**

- `id + title` 足以完整重建 `SceneSiteEntry`：`categoryId` 来自外层分类（已核实），`title` 用于 `scene-switcher.tsx:164` 的点名 toast 与 `scene-apply.ts:404` `title: item.title ?? item.id` 的回退。
- **工作区切换不靠锚点**：改为切工作区 / 展开分类时按需拉完整分片（C1 接口），命中数 0 的分类不发请求。理由：切工作区是低频交互，让它多等一次 180ms 请求，远比让**每个首访用户**多下 266KB 划算。

### 顺带纠正架构师一处口径

契约里写「按快照比例锚点约为完整树的 24%，线上 4823 站点预计额外 50–70KB」。实测 `id+title` 锚点在 4823 站点上是 **+116KB、占完整树 18.9%**——站点数放大 12.3 倍后 gzip 有摊薄效应（大量重复 id 前缀被压缩器吃掉），所以**比例降了但绝对值升了**。这正是「账必须按真实数据算，不许拿快照比例外推线上」的又一例。

**最终验收线**：以上 369KB 是在我这份「树删减」口径上算的。C1 接口出来后的**真实混合树**（前 4 类来自分片 + 后 9 类骨架锚点）必须重新实测，不许拿本表当最终验收数字。

---

## 13. 必须如实记录：按需加载的盈亏平衡点是「展开第 7 类」

先前 §6/§12 的比较都是「首屏 369KB vs 现状 615KB，省 40%」。这个比较**只在用户不展开后 9 类时成立**。把分片按需拉取的累积成本算进来：

| 展开进度 | 本步成本 | 累计下载 | vs 现状 615KB |
|---|---|---|---|
| 不展开 | — | 369KB | 省 246KB（-40%） |
| +1 类 reg-design-and-creative | 27.1KB | 396KB | 省 219KB |
| +2 类 reg-finance-and-investing | 32.2KB | 428KB | 省 187KB |
| +3 类 reg-jobs-and-career | 35.3KB | 464KB | 省 151KB |
| +4 类 reg-office-productivity | 36.2KB | 500KB | 省 115KB |
| +5 类 reg-learning-growth | 51.5KB | 551KB | 省 64KB |
| +6 类 reg-entertainment | 60.7KB | 612KB | 省 3KB（几乎打平） |
| **+7 类 reg-content-creation** | 62.9KB | **675KB** | **✗ 贵 60KB** |
| +8 类 reg-consumer-life | 66.4KB | 741KB | ✗ 贵 126KB |
| 全部展开（9 类） | — | **739KB** | **✗ 贵 124KB（+20%）** |

分片 gzip 全部实测：`reg-backend-and-cloud` 67.8KB / `reg-consumer-life` 66.4KB / `reg-content-creation` 62.9KB / `reg-entertainment` 60.7KB / `reg-learning-growth` 51.5KB / `reg-ai-tools` 36.3KB / `reg-office-productivity` 36.2KB / `reg-jobs-and-career` 35.3KB / `reg-frontend-development` 32.8KB / `reg-finance-and-investing` 32.2KB / `reg-developer-resources` 28.8KB / `reg-design-and-creative` 27.1KB，平均 41.4KB/类。

### 仍然判 C2 该做的三个前提（缺一不做）

1. **C1 接口必须可缓存**：`Cache-Control: public, s-maxage=300, stale-while-revalidate=3600`（与 `app/api/home/navigation/route.ts:18` 同款）。同一会话切回来不重复下载。
2. **锚点让「未展开分类」的置顶站解析 / 工作区匹配零请求**——这是 id+title 锚点的价值，已含在 369KB 里。
3. **展开必须由用户动作显式触发，不许滚动触发拉取。** 现状 `LazyMountSection` 是**视口触发自动挂载**（`rootMargin` 默认提前 800px）。**若 C2 把挂载动作直接接到分片拉取上，用户滚一遍页面就等于展开全部 9 类 → 739KB → 比现状还费。** 这是方案从正收益翻成负收益的唯一开关，必须写进契约。

⇒ 由此产生一处**可见的交互降级**，必须让用户知道：滚动到后 9 类时看到的是骨架（带真实条数），要点一下才出卡片。

### 验收口径（改准确，不留模糊）

- **首屏（不展开后 9 类）：≤370KB** —— 主指标，覆盖绝大多数访问
- **展开 1 类的边际成本 ≤70KB**（最大类 67.8KB），且可缓存
- **不设「全部展开」的体积目标**（它一定比现状贵，设了就是自欺）；改为 **全部展开总下载 ≤ 现状 615KB 的 1.25 倍（≤770KB）**，实测 739KB 合格

### 留痕说明

如果将来有人拿「全部展开更贵」质疑 C2，答案：现状是**每一个用户**无条件付 615KB；C2 是**绝大多数用户**付 369KB、少数深度用户付 739KB，按访问分布算期望值明显下降。**但不假装它「全面更省」——那是假的。**

---

## 14. 一个被忽略的功能正确性问题：切工作区不能「粗判剪枝」

C2 契约 rev2 原写法是「骨架只带 id+title（无 description/tags）→ 切工作区时先按锚点粗判命中 → 精确命中 0 的分类不发请求直接折叠」。**这条会造成 31% 站点在工作区筛选下消失。**

我在真实 4823 条站点上，按 `apps/web-overlay/src/lib/modular/workspace-matching.ts:36` 的规则逐条跑：

```
真实数据 4823 条站点：
  只 title 命中、description/tags 不命中:     59 条
  title 不命中、但 description/tags 命中:  1493 条  ← 只按 title 粗判会全部漏掉
  全不命中:                                2932 条
```

`workspace-matching.ts:36` 的匹配式是 `${item.title} ${item.description || ''} ${(item.tags || []).join(' ')}`——三路并列。只取 title 一路做**先决剪枝**（判不命中就止步），会漏掉只在 description/tags 里命中关键词的 **1493 条 = 31.0%**。

**反方向只是多发请求，不影响功能**（粗判命中、精确不命中 → 折叠，正确）。**粗判不命中就止步，是真丢功能。** 这两个方向必须分开看。

### 裁定

**切工作区时对全部骨架分类并行发请求，不做「粗判 0 命中就不请求」的先决剪枝；用 `AbortSignal` 支持「用户再切一次就取消上一次」。**

理由：切工作区是低频动作（一天几次），9 个并行请求在 HTTP/2 下走一个连接复用，成本远小于「漏 31% 站点」这种用户可见错误。

**唯一可剪的**：索引里 `itemCount === 0` 的分类（真 0 站，实测 13 类里只有 `cat-uncategorized` 一类）。**必须把「真 0」与「粗判 0」区分开**——前者是事实，后者是判据不足。
