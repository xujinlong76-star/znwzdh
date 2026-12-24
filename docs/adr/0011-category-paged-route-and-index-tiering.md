# ADR-0011 · 分类页分层路由与不可索引层（`/category/{slug}` 与 `/category/{slug}/p/{n}`）

- **状态**：accepted（2026-12-02，架构裁定；**本文是对既有实现的追认与固化，不是新设计**）
- **上游**：竞品讨论会（12-02）架构域建议三「分类页能否镜像分类树」、W296 派单、W299 修正（L1 前提）
- **取证时点**：2026-12-02 11:56 初稿 / 12-02 12:2x W299 修正，`HEAD=954e9913`（初稿误写 7caae298，批 2 已推至 954e9913），只读核查，未改任何业务代码

## 0. 先声明：开工实证纠正了一个前提

竞品会发言里我提的是「109 个扁平分类对爬虫是 109 个同级落地页，建议做 `/category/<top>/<sub>` 两段式」。**这句话里有两处事实错误，W299 已实测更正**：

**错处一：数据不是扁平，是两层树。**实测（`navigation.json` 按 `parentId` 去重）**18 个一级根 → 109 个二级叶**，每个 sub 都带 `parentId` 指向 root（如 `reg-agents-and-automation` parent=`reg-ai-tools`）；注册库 `categories` 表同为两层。我初稿写「109 个叶子分类、0 个父子层级」是**只数了节点、没看 parentId**，属取证疏漏。

**错处二：「中间层内容为空」不成立。**根 hub 页早已存在且有聚合内容：`sitemap.ts:182` 原文「根页也要进 sitemap：新树里它是一级导航入口，站点数来自子树聚合」，`:187` 实际调用 `descendantSiteCounts(...)`；`category-site-filter-bar.tsx:28` 的「本分类共收录 X 个」同样是子树聚合计数（W289 立的回归钉子钉的正是这条语义）。

**那么本文到底记的是什么？**记的是**按页分层**（`/category/{slug}` 与 `/category/{slug}/p/{n}`），这与「分类层级的两段树」是**两个不同维度**：前者是「一个分类的内容翻页」，后者是「分类树是否镜像进 URL 段」。本文固化前者，后者见 §6-L1（决策不变，理由已更正）。

这与 W286 同源：上次我扫 `includes('/category/')` 判定「sitemap 不含分类」，实际早就做了。**扫字符串/数节点猜行为是本域的高频失效点**（W273 一次、本条一次），本文所有结论均以 `read` 实读代码与**带 parentId 的实测**为据。

## 1. 现状（实读，非推断）

| 层 | 路由文件 | 承载 |
|---|---|---|
| 分类总览 | `src/app/category/page.tsx` | 全部达阈分类入口 |
| 第 1 页 | `src/app/category/[slug]/page.tsx` | 分类正文，可索引 |
| 第 2 页起 | `src/app/category/[slug]/p/[n]/page.tsx` | 分页正文，`noindex, follow` |

关键实现（逐条带 file:line）：

- **URL 归一化单一入口**：`src/lib/seo/category-url.ts:40-44` 的 `categoryHref(category, page)`。第 2 页起产出 `/category/{slug}/p/{n}`，否则裸 `/category/{slug}`。
- **slug 优先、无 slug 退 id**：`category-url.ts:27-30` `categoryUrlKey`。注释 `:4-6` 写明「slug 是对外标识、uuid 只是内部主键；改名换 uuid，slug 一旦发布就当资产」。
- **uuid → slug 的 301**：`category-url.ts:15` 的 `UUID_SHAPE` + `[slug]/page.tsx:127` `if (isCategoryUuidRef(safeRef) && urlKey !== safeRef) permanentRedirect(categoryHref(urlKey, 1))`。分页层同款在 `p/[n]/page.tsx:122-124`。
- **`?page=N` 的兼容跳转**：`next.config.js:174-182` 把 `/category/:slug?page=N`（N≥2）永久重定向到路径段形态；`:177` 明确 `?page=1` 不拦（裸 URL 忽略多余 query，canonical 自指归一）。
- **门槛与 404 同源**：`MIN_SITES_FOR_CATEGORY_INDEX = 5`（`lib/seo/thresholds.ts:23`）。分类页在 `[slug]/page.tsx:64` 用它判 `qualifies`，不达标 `notFound()`；sitemap 在 `app/sitemap.ts:188` 用同一个常量过滤条目。**同一条门槛同时管「页面能不能看」与「要不要提交」，不是两套阈值。**
- **sitemap 只收第 1 页**：`lib/seo/sitemap-entries.ts:181` 产出的是 `/category/${key}`，**不含 `/p/` 段**（实测该函数内无 `categoryHref(…, n≥2)` 调用）。

## 2. 为什么分页要独立成路径段，而不是 `?page=N`

这不是审美选择，是框架约束下的唯一可行解。`category-url.ts:35-38` 原文：

> `/category/[slug]` 带 `revalidate` + `generateStaticParams`，页面签名一读 `searchParams`，未预渲染的 slug 在按需生成阶段就抛 `DYNAMIC_SERVER_USAGE`（生产构建实测 500）。

即：**要保住 ISR（可预渲染 + 周期再验证），就不能让页面签名依赖 `searchParams`**。路径段把页码编进 `params`，是唯一既保留 ISR 又能分页的形态。这条约束反过来决定了 §1 的 `next.config.js` 重定向必须存在——老的 `?page=N` 已被收录，不能断链。

## 3. 备选方案与裁决

| 备选 | 否决/采用理由 |
|---|---|
| A. `?page=N` 分页 | **否决**。读 `searchParams` 破坏 ISR，实测 500（§2）。且 `?page=1` 与裸 URL 是同内容多形态 |
| B. 分页路径段 `/category/{slug}/p/{n}` | **采用**。保 ISR、可静态预生成、URL 形态唯一 |
| C. 一次性渲染全部分页（不分页） | **否决**。达阈分类单页站点数可达数百，一次性输出会把首屏 payload 与 DOM 推爆（首屏瘦身的反向操作） |
| D. 分类做「顶级/次级」两段树 `/category/<top>/<sub>` | **本次不做**，见 §6 |

## 4. 决策（固化为契约）

**D1 · 分类正文只有两层 URL：`/category/{slug}` 与 `/category/{slug}/p/{n}`（n≥2）。** 任何新增分类页形态必须先改本节。

**D2 · slug 是对外标识，uuid 入参一律 301 到 slug。** 依据 `category-url.ts:15`、`[slug]/page.tsx:127`、`p/[n]/page.tsx:122-124`。**不新增第二条归一化路径**——`categoryHref` 是唯一产出口。

**D3 · 索引口径（分页层）**：

| 情形 | robots | canonical | 依据 |
|---|---|---|
| `n === 1` | — | 301 回 `/category/{slug}` | `p/[n]/page.tsx:122` |
| `n ≥ 2`，正常 | `index:false, follow:true` | **自指**（不回指第 1 页） | `p/[n]/page.tsx:110` |
| 中枢 degraded | **不加 noindex**（保持可索引） | 同左 | `p/[n]/page.tsx:110` 的 `!data.degraded` 条件 |

> `n≥2` 用自指而非回指第 1 页，是刻意的：回指会让第 2 页之后的站点**永远不被单独收录**（`p/[n]/page.tsx:28-29` 注释原文）。`degraded` 时不降档，是为了「不因一次上游抖动把整批分页打成 noindex」。

**D4 · 不可达页码必须 404，不许渲染成 200 空页。** `p/[n]/page.tsx:63` 用 `categoryPageOffsetIsReachable(n, PAGE_SIZE)` 先过闸——中枢 `/api/search` 的 offset 上限是 1000，`PAGE_SIZE=60` 时第 18 页起必被 zod 400。`:59-62` 写明：这类页「不是上游抖动，是根本不存在的页」，无论计数取不取得到都必须 404。

**D5 · 页码形态严格**：`p/[n]/page.tsx:51` 只接受 `/^[1-9][0-9]*$/`。`/p/01`、`/p/0`、`/p/2%20` 一律 404——接受就等于自己造重复页。

**D6 · sitemap 只提交第 1 页。** 第 2 页起是 `noindex`，提交它等于自相矛盾；且分页内容高频变动，提交会制造抓取预算浪费。依据 `sitemap-entries.ts:181`。

**D7 · 门槛单一事实源。** `MIN_SITES_FOR_CATEGORY_INDEX`（当前 5）同时决定「分类页 404 与否」与「sitemap 是否收录」。**禁止为 SEO 目的单独写第二套阈值**——那会让「页面 200 但不进 sitemap」或反之，两种都是自伤。

## 5. 后果与代价

- **代价**：`?page=N` → 路径段的重定向规则必须长期保留（`next.config.js:174-182`），这是历史 URL 的兼容债，删掉会让已收录的 `?page=N` 断链。
- **代价**：分页层多一份 `generateStaticParams` 空数组声明（`p/[n]/page.tsx:36-38`），意为「全部首次请求时生成」——这是动态段进按需 ISR 的必要条件，不是遗漏。
- **收益**：分类正文可 ISR 缓存、页码唯一、uuid 权重一次性交接、第 2 页之后可索引但不像主页那样争权重。

## 6. 遗留（本次不实现，如实记录）

**L1 · 分类树的两层结构已存在，但 URL 段并不镜像分类树（暂不做 `/category/{top}/{sub}`）。**

**事实更正（W299）**：初稿写「109 个分类是扁平的、0 个父子层级、属数据模型变更」——**全错**。实测：`navigation.json` 按 `parentId` 去重是 **18 个一级根 → 109 个二级叶**（如 `reg-agents-and-automation` parent=`reg-ai-tools`）；注册库 `categories` 表同为两层（W289 的回归钉子钉的正是「一级根靠后代聚合计数」这条语义）。**层级数据早就有，根 hub 页也有聚合内容**，不存在「没有数据可依」或「中间层为空」。

**那么为什么仍然暂不做两段 URL？理由换成正解三条**：

1. **slug 是已发布的 URL 资产。**这是本文 **D2** 自己定的：slug 一旦发布就当资产，改名换 uuid 也不重写 slug（`category-url.ts:4-6`）。把 `/category/{slug}` 改成 `/category/{top}/{sub}` 等于对 109 条已收录 URL 做**全量迁移 + 301**，成本与权重损失都不小，而收益是「URL 更好看」。
2. **层级信息已经传达给爬虫了。**根 hub 页存在并进 sitemap（`sitemap.ts:182-188`，含 `descendantSiteCounts` 聚合），子分类页与根页之间已有内链。爬虫不需要靠 URL 段推断层级就能看到这棵树。
3. **两段化会与分页层叠加成四层 URL。**`/category/{top}/{sub}/p/{n}` 比现在的 `/category/{slug}/p/{n}` 多一层，而分页层已因 ISR 约束不能改（§2）。层级越多，canonical 与 301 的组合越容易出错。

**定性**：这不是**数据缺口**，是**可选的信息架构（IA）优化**。若产品侧确实想让 URL 镜像分类树，应当单独立项、以「URL 迁移 + 301 全量清单 + 权重过渡方案」为交付物，而不是夹在分类页相关改动里顺手做。**本次不做。**

**L2 · 分页层的 sitemap 策略未定。** 当前第 2 页起完全不进 sitemap。若未来站点量增长到单分类数十页，可考虑「仅提交前 N 页」，但那是基于抓取预算的权衡，需实测数据支撑，不在本次裁定范围。

## 7. 引用清单（可逐条 grep 复验）

```
src/lib/seo/category-url.ts:15,27-30,40-44      归一化与 301 判定
src/app/category/[slug]/page.tsx:64,127         门槛 404 / uuid 301
src/app/category/[slug]/p/[n]/page.tsx:36,51,63,110,122  分页层全部约束
src/lib/seo/thresholds.ts:23                     MIN_SITES_FOR_CATEGORY_INDEX = 5
src/app/sitemap.ts:188                           sitemap 复用同一门槛
src/lib/seo/sitemap-entries.ts:181               只产出第 1 页 URL
next.config.js:174-182                           ?page=N 兼容重定向
```
