# 首页 C2/C3 交互契约冻结（任务 C2 · 2026-11-28 · rev3）

> 作者：架构师 ｜ 性质：只出契约、未改任何代码 / 测试 / 门禁 ｜ 交付：前端拿到即可动页面
> 上游量测：docs/arch/home-payload-reduction-2026-11-28.md（variant C：前 4 类完整 + 后 9 类骨架）
> rev2 变更：按总管真实数据（4823 站点）实测数字重定锚点形态与成本目标；rev1 的「额外 50–70KB / 24%」是 392 站点快照外推，低估约 5 倍，已作废。
> rev3 变更：补三处硬要求——countCategorySites 只读 .length（计数不构成锚点加字段的理由，但可走索引）/ title 必需三条论证 / M7 加载期禁一切写路径含 beforeunload flush；补 C2 硬约束「视口触发只渲染骨架、不拉数据」与展开体积口径（首屏 ≤370KB / 展开单类边际 ≤70KB / 全展 ≤770KB）。
> rev4 变更（功能正确性）：删除「0 命中不发请求」——锚点只有 id/title，`matchesWorkspace` 依赖 description/tags，按锚点粗判不命中就止步会漏站点。改为切工作区时对 `itemCount > 0` 的全部骨架分类并行拉分片、精确判定后折叠，AbortSignal 取消上次；仅 `itemCount === 0` 不发请求。涉及 §0.1 裁法/切换瞬间、M4、C2-4、C3-3。
> 取证锚点：2026-11-28 17:27–17:4x。所有 文件:行号 为取证时点，收口前以实际文件为准。

---

## 0. 结论先行：一条硬约束 + 一条成本红线

### 0.1 硬约束：后 9 类骨架必须带 id + title 锚点，不能是纯壳

理由链（全部实测，非推测）：
- `apps/web-overlay/src/lib/modular/scene-apply.ts:396-413` buildSceneSiteIndex 从整棵树建 `Map<siteId, {id,title,categoryId}>`；:401-406 逐条 index.set(item.id, …)。
- `apps/web-overlay/src/lib/modular/user-scenes.ts:605,609,618` 注释明写「已删 id 剪掉并计数，不静默、不阻断」：:619-622 `if (!entry) { removed.push({ id }); continue }`。
- `scene-apply.ts:79` 预检阶段就调它，`scene-switcher.tsx:163-168` 切换后 toast「其中 N 个站点已不存在，已从场景中移除」。

⇒ 后 9 类若下发纯壳，用户在这 9 类里置顶过的站点会在切场景时被判为「已删除」并真删掉（dockIds 与 byCategory 都没它，result.doc 随后被 opts.save 落盘）。这是写入了错误数据，不是少显示一块。

锚点不需要 categoryId 字段：`scene-apply.ts:401-406` 的 `add(category.id, category.items)` 里 categoryId 取自外层分类，不取自 item。所以锚点形态定为 `Pick<NavigationSubItem, 'id' | 'title'>`，两个字段足矣（title 用于 `scene-switcher.tsx:164` 的置顶点名 toast 与 `scene-apply.ts:404` 的 `item.title ?? item.id` 回退）。

锚点字段逐条论证（钉死，防后人「省掉 title」）：

**countCategorySites 不构成加字段的理由**：`apps/web-overlay/src/lib/modular/category-counts.ts:20-26` 的 `countCategorySites` 只读 `category.items?.length` 与 `sub.items?.length`，接口 `CountableCategory.items?: unknown[]` 连 item 形状都不要求。⇒ 锚点带 id+title 还是仅 id，计数结果一样；「计数」不能用来论证锚点多带字段。反过来，纯壳（items 清空）会让后 9 类计数变 0，被 `navigation-content.tsx:969` 的 `countCategorySites(cat) > 0` 过滤掉整类消失——但 `cat-uncategorized` 本来 0 站且 :969 另判 `cat.title !== '未分类'`，本来就被排除，不构成新回归。

**title 必需（三条，不接受「仅 id + 索引计数」省 40KB 的路）**：
1. `scene-apply.ts:404` `index.set(item.id, { id: item.id, title: item.title ?? item.id, categoryId })` —— 没有 title 置顶坞回落成 36 字符 hash。
2. `scene-switcher.tsx:163-168` 的 toast「其中 N 个站点已不存在，已从场景中移除」会 `filter(r => r.title).map(r => r.title)` 点名；没 title 只剩数字，用户不知道删了什么。
3. 更关键：`derivePinnedSites` 的 `removed` 里 title **恒为 undefined**——`user-scenes.ts:620` 只 `push({ id })`，所以那个 toast 的点名分支今天就是死的。**这是既有缺陷、不是本方案引入**，另记待办，不在本单改。

⇒ 省 40KB（仅 id 329KB vs id+title 369KB）换「置顶坞显示一串 hash」不值。锚点保留 id+title。

### 0.2 成本红线：锚点只带 id + title，目标 gzip ≤370KB（-40%）

总管在真实数据产物（4823 站点）上，把后 9 类 items 换成不同锚点形态，逐次序列化回 HTML 重算 gzip -9：

| 形态 | gzip | 相对现状 | 相对纯壳 |
|---|---|---|---|
| ① 现状（全量树） | 615KB | 0.0% | — |
| ② 纯壳（后 9 类 items 清空） | 254KB | -58.8% | — |
| ③ 锚点仅 id | 329KB | -46.6% | +75KB |
| ④ 锚点 id+title（本契约采用） | 369KB | -40.0% | +116KB |
| ⑤ 锚点 id,title,tags | 385KB | -37.5% | +131KB |
| ⑥ 锚点 id,title,description | 506KB | -17.7% | +252KB |
| ⑦ 锚点 id,title,description,tags | 520KB | -15.5% | +266KB |
| ⑧ 六字段（+workspaces+enabled） | 522KB | -15.1% | +268KB |

两个致命事实（决定锚点不能多加一个字段）：
1. workspaces 在真实数据里一条都没有。4823 条站点的实际字段只有 id / title / href / description / icon / useDefaultIcon / enabled / tags / health / hubId / videoConfig；`workspace-matching.ts:20` 把它声明成可选、:35 判 `item.workspaces?.includes(...)`，实际永远走 :36 的关键词匹配。带 workspaces 是带一个恒空字段。
2. description 一项就吃 252KB。带它方案从 -58.8% 掉到 -17.7%，比已瘦身的 /sites（508KB）只少 2KB，整个 C 方案失去意义。

成本目标：gzip ≤370KB（-40%）。最终验收以 C1 接口出来后用真实混合树实测为准，不许拿上表（树删减口径）或快照比例当最终验收线。上表与「前 4 类分片 165.7KB + 后 9 类 372.5KB」是两套不同口径，不要相加。

验收三口径（不是「全面更省」，账算清楚）：
- **首屏（不展开后 9 类）≤370KB**：主指标，覆盖绝大多数访问。
- **展开单类边际 ≤70KB**（最大类 reg-consumer-life 66.4KB），且响应带 `public, s-maxage=300, stale-while-revalidate=3600` 可缓存（同会话切回不重复下载）。
- **全部展开总下载 ≤770KB**（现状 615KB × 1.25）；实测展开 8 类累计 741KB 合格。展开第 7 类起累计超过现状（675KB vs 615KB），这是事实，不隐瞒。现状是**每个用户**无条件付 615KB；C2 是**绝大多数用户**付 369KB、少数深度用户付 739KB，按访问分布期望值明显下降。

口径纪律：rev1 我写「锚点约占完整树 24%，线上额外 50–70KB」是按 392 站点快照外推，低估约 5 倍；真实 4823 站点上 id+title 锚点是 +116KB、占完整树 18.9%（站点数放大 12.3 倍后 gzip 有摊薄效应，比例降但绝对值升）。账一律按真实数据算。

锚点字段的消费面（收窄后）：

| 消费点 | 文件:行 | 需要字段 | 收窄后如何满足 |
|---|---|---|---|
| 场景索引 | scene-apply.ts:396-413 | id, title（categoryId 来自外层） | 锚点直供，首帧完整 |
| 分类计数 | category-counts.ts:14-25 | 数组长度 | 锚点数组长度 = 站点数 |
| 骨架条数 | navigation-index.json itemCount | id → itemCount | 索引 5.4KB，首帧可得（见 Q4） |
| 工作区过滤 | workspace-matching.ts:16-21,32-38 | title/description/tags/workspaces | 不再由锚点承担 → 切工作区按需拉完整分片（见 Q1） |

---

## 1. 四个问题的裁法（总管点名要答）

### Q1 工作区切换：后 9 类会消失还是保留骨架？

裁法（rev4）：骨架只带 id+title 锚点；**展开分类**时才按需拉完整分片（用户显式动作，见下方硬约束）；**切工作区**时对全部 `itemCount > 0` 的骨架分类并行拉分片、精确判定后再折叠——锚点只有 id/title，`matchesWorkspace` 依赖 title+description+tags（workspace-matching.ts:36），按只有 title 的粗判「不命中」就止步会**永远漏掉 title 无关键词但 description/tags 有关键词的站点**，是真丢功能，故「0 命中不发请求」作废。

**硬约束（C2 必须写进实现）**：`LazyMountSection` 的视口触发**只负责渲染已有骨架，不负责拉取数据**。分片拉取只能由「用户点击展开/进入该分类」触发。现状 `lazy-mount-section.tsx:64` 的 rootMargin 实际默认值是 `360px`（`:10` 注释写「800px」与实现不一致，属既有小缺陷、另记待办，C2 单不改此值）；`:99-101` 已有 `__navhub_programmatic_scroll` 保护——程序化跳转时不挂载，证明「挂载」与「滚动」在现实现里已非无条件绑定。但桌面滚两屏即可掠过后 9 类，若把挂载接到分片拉取，滚一遍＝9 次拉取＝739KB，方案变负收益。⇒ 分片拉取必须挂在「用户显式动作」上，不挂在 `setMounted(true)` 路径：把 `loadCategory(id)` 写在骨架块自己的「展开」按钮 onClick 内，**不许**写在 IntersectionObserver 回调、也不许写在 mounted 的 useEffect 里。滚动到后 9 类看到的是骨架（带真实条数），**点一下才出卡片**，这是可见交互降级，UI 必须有明确提示，不能静默。

rev1 我说「锚点带齐 title/description/tags/workspaces，本地过滤即可无需网络」——撤回。代价实测 +266KB（表⑦），而工作区切换是低频交互（导航站一天几次）：让它多等一次并行分片请求（约 180ms）远比让每个首访用户多下 266KB 划算。

切换瞬间（rev4 修正）：
- **禁止用只有 id/title 的锚点做「粗命中」预筛**——`matchesWorkspace`（`workspace-matching.ts:36`）读 `title + description + tags`，锚点缺 description/tags，粗判「不命中」会漏站点（用户可见功能错误）。反方向（粗判命中但精确不命中，多拉一次）只费流量不丢功能，两者不可混为一谈。
- 正确做法：对**索引 `itemCount > 0` 的全部骨架分类**并行发 `loadNavigationCategoryById(id)`（C1 接口），拿到完整条目后按 `matchesWorkspace` 精确判定；`AbortSignal` 支持「用户再切一次就取消上一次」；`itemCount === 0` 的分类是真 0 站，不发请求（这是唯一例外，与「粗判 0 命中」不是一回事）。
- 精确命中数为 0 的分类 → 折叠（与现有 `navigation-content.tsx:806-809` 的 toCollapse 语义一致）。
- 命中数 > 0 → 保留分区，占位块显示 `N 个站点匹配当前场景 · 正在载入卡片…`，分片到达后原地换真实卡片；
- 请求失败 → `N 个站点匹配 · 载入失败 · 重试`，绝不渲染成空分区。

### Q2 场景索引：buildSceneSiteIndex 读哪些字段？未加载分类不参与会怎样？

读 category.id + 每条 item.id/item.title（scene-apply.ts:386-390,401-410）。后果见 §0.1：置顶站点被静默剪掉，这是硬回归。核心用途是「置顶站点即使分类被隐藏也能解析」（scene-apply.ts:394 注释），必须在首帧就完整。

裁法：骨架的 items 数组装 id+title 锚点，使 buildSceneSiteIndex 首帧即拿到全量站点索引；无需等待分片。这就是表④相对表②多付的 +116KB，认。

### Q3 编辑态：force 时数据还没加载怎么办？

现状事实：`lazy-mount-section.tsx:30-32` 注释「编辑态必须全量可见，走 force」；但 `navigation-content.tsx:1615` 的 eagerCount = isEditingLayout ? 3、:968-975 renderedCategories 在编辑态返回全部、:1660 force={false} —— 当前靠 DOM 层全量揭示而非 force 属性。C 之后骨架分类没有卡片 DOM，这套机制失效。

裁法：进入编辑态 = 显式触发全量加载，加载完成前不允许编辑。
1. isEditingLayout 变 true 的 effect：对所有仍为骨架态的分类并行 loadNavigationCategoryById。
2. 加载期间：编辑按钮 / 拖拽手柄禁用（disabled={!allCategoriesHydrated}），顶部进度条 `正在载入全部 N 个分类的编辑卡片（x/N）…`。
3. 任何一类失败：进度条变 `M 个分类载入失败 · 重试全部 / 仅重试失败项`，不进入可编辑态——对空骨架拖拽会写坏 pinnedSiteIdsByCategory（crdt-sync.ts:281-295 按 categoryId 写插槽）。
4. 全部成功后才置 allCategoriesHydrated=true，恢复现有 eagerCount/isEditingLayout 行为逐字不变。
5. 本地草稿不因等待加载而丢失：**加载期间禁止任何写路径，含 beforeunload 的 flush**——`scene-apply-live.ts:56-62` 的 commitDiy 与页面卸载自动保存都必须门控在 `allCategoriesHydrated` 之后，否则用户在加载中关页面会保存一份残缺布局。effect 本身只读不写。退出编辑态（Ctrl/Cmd+E）是安全的，不禁用。

### Q4 失败与加载态 + 骨架真实条数（新增独立 AC 的依据）

骨架条数首帧就显示真实 N，来源是 `navigation-index.json` 的 itemCount，不等分片。总管逐片核过 13/13 分类与子分类的 itemCount 全部与实际条数一致；索引本身 17,983B（gzip 5,571B = 5.4KB）。

反过来，数据树里没有这个字段——navigation.json 的 subCategory keys 是 [id,title,description,parentId,enabled,items]，没有 itemCount。所以条数只能从索引取，不能靠数分片 items。

总纪律：「未加载」与「无站点」必须在视觉与 aria 上可区分。骨架占位块首帧就显示索引算出的真实计数 N；失败态显示错误与重试；只有 N===0 且已加载完成才允许「此分类暂无站点」。

条数传输形态按总管给前端的二选一执行（C1 响应带 counts，或首页直接读索引），前端在报告里说明选了哪条、为什么；字段名必须沿用索引已有的 itemCount，不许造新字段名。

---

## 2. 改动点（逐条，文件:行）

| # | 文件:行 | 改动 |
|---|---|---|
| M1 | apps/web-overlay/src/app/page.tsx:365-377 | navigationData 传入按 initialCategoryLimit 切分的混合树：前 N 类完整 + 后类 id/title 骨架锚点。initialCategoryLimit 仍由 :370 注入，不新造开关。 |
| M2 | components/navigation-content.tsx:246-282 | props navigationData 类型收窄为 HomeNavigationData（§3），新增可选 categoryApiBase?: string（默认 /api/navigation/category）。 |
| M3 | 同文件 :598-601 | filterNavigationByWorkspace 输入改为合并视图（骨架只有 id/title，工作区判定依赖分片到达）；依赖数组加入 hydratedCategories。 |
| M4 | 同文件 :796-812 | handleWorkspaceChange：对索引 `itemCount > 0` 的**全部**骨架分类并行 loadCategory（带 AbortSignal 取消上次），分片到达后精确判定 toCollapse；`itemCount === 0` 不发请求。**禁止按只有 id/title 的锚点预筛**（会漏 description/tags 命中的站点）。 |
| M5 | 同文件 :943-947 | buildSceneSiteIndex 输入改为合并视图（骨架锚点首帧即在内）；依赖数组加入 hydratedCategories（用 id/title 稳定 key 去重）。 |
| M6 | 同文件 :967-975 | renderedCategories 不因骨架 items 变少而丢分类：countCategorySites 对锚点数组同样计数，保留 >0 过滤语义。 |
| M7 | 同文件 :1615-1660 | 编辑态 disabled={!allCategoriesHydrated}；加载/失败态占位块渲染 `N 站点 · 状态`（N 来自索引 itemCount），禁止把骨架当可拖拽块；加载期禁一切写路径（含 beforeunload flush，scene-apply-live.ts:56-62），退出编辑态 Ctrl/Cmd+E 不禁用。 |
| M8 | 同文件（新增 hook 区，建议 :597 前） | useCategoryHydration(initialNavigationData, apiBase)：mergedItems / hydratedCategories / loadCategory / loadAll / states。单例 promise 缓存（Map<id,Promise> + ??=，照 video-player-lazy-guard.test.ts:56-62），并发去重。 |
| M9 | components/lazy-mount-section.tsx:36-56,58-70 | placeholder 已存在，组件本体不改；只在调用方传不同 placeholder 与 aria。**视口触发只渲染骨架、不拉数据**：onMount 回调不得调用 loadCategory，分片拉取只绑「用户点击展开/进入该分类」。若必须加 status?: 'idle'\|'loading'\|'error'，属组件本地 props 扩展，不改 types/**。 |
| M10 | test/navigation-content-category-hydration.test.ts（新建，前端负责） | 纯函数级断言：合并视图计数、锚点补全场景索引、首帧真实条数、失败态不空分区；**可变异守卫**：模拟 viewport 全 intersecting（`entries.some(isIntersecting)` 全 true / `setMounted(true)`），断言 `loadCategory` 调用次数 === 0；点一次「展开」后 === 1。变异＝把 loadCategory 挂到 onMount/useEffect → 滚动后计数非零，红。 |

不改：types/**（架构师所有）、data-loader.ts、scene-apply.ts、user-scenes.ts、workspace-matching.ts、category-counts.ts、navigation-catalog-read.ts、app/api/navigation/[id]/route.ts、任何生成物与门禁。C1 新接口由前端另一单交付。

---

## 3. 契约（全部 Pick/Omit 从既有类型派生，不造平行结构）

```ts
// 写在 navigation-content.tsx 或新的 lib/home-navigation-view.ts（组件/前端本地），
// 不进 types/**，不碰生成的 REST 契约。
type SsrSiteAnchor = Pick<NavigationSubItem, 'id' | 'title'>

type SsrSkeletonCategory = Pick<
  NavigationItem,
  'id' | 'title' | 'description' | 'icon' | 'enabled' | 'harvestPolicy'
> & {
  // 字段名保持 items，使 countCategorySites / buildSceneSiteIndex 既存纯函数
  // 零改动即可工作（结构兼容）；categoryId 由外层分类提供，锚点不带。
  items?: SsrSiteAnchor[]
  subCategories?: Array<
    Pick<NavigationCategory, 'id' | 'title' | 'description' | 'icon' | 'enabled'> & {
      items?: SsrSiteAnchor[]
    }
  >
}

type SsrFullCategory = NavigationItem  // 前 N 类，逐字等值于现状

type HomeNavigationData = {
  navigationItems: Array<SsrFullCategory | SsrSkeletonCategory>
  replacementHistory?: NavigationData['replacementHistory']
}

// 骨架条数：来自 navigation-index.json 的 itemCount，首帧可得，不等分片。
// 传输形态由 C1 单决定（响应带 counts 或首页直接读索引），字段名沿用 itemCount。
type SkeletonCount = { id: string; itemCount: number }

type CategoryLoadState =
  | { status: 'idle' }
  | { status: 'loading'; promise: Promise<NavigationItem | null> }
  | { status: 'loaded'; category: NavigationItem }
  | { status: 'error'; message: string; retry: () => void }
```

C1 端点响应契约（前端 C1 单实现，此处冻结基本形态）：GET /api/navigation/category/:id → `{ category: NavigationItem }`（与 SSR 树同 id 分类 toEqual），失败用非 2xx + JSON `{ error, code }`，不返回空分类。前端消费侧只认 category 字段；若 C1 改字段名或加入 counts，需回本契约确认（属于契约变更，不是实现细节）。

兼容策略：props additive（categoryApiBase 可选）；未传时所有分类按完整树工作，旧调用方零影响。骨架只在 page.tsx 显式切分时出现。

---

## 4. AC（逐条可执行 + 变异证明）

| # | AC | 验证方式 | 变异证明 |
|---|---|---|---|
| C2-1 | 首页 gzip wire ≤370KB（-40%），四件套齐全 + 真实数据；最终以 C1 出来后真实混合树实测为准 | 生产构建 + 3005 HTTP wire 命令（见 home-payload-reduction 文档 §复算） | 把 page.tsx:365 切分删掉恢复整树 → wire 红 |
| C2-2 | 后 9 类锚点仅 id+title：buildSceneSiteIndex(合并视图) 的 map.size === 完整树建出的 map.size（快照 392 条） | 单测两种输入建索引后 toEqual | 把骨架 items 改成 [] → map.size 红 |
| C2-3 | 骨架分类的置顶站点切场景后不被剪掉：选一个只在后 9 类的站点 id 置顶，切 dev 场景，pinnedSiteIds 仍含它 | 单测 derivePinnedSites + user-scenes 剪枝逻辑，用合并视图索引 | 从骨架删 items → 该 id 被剪，红 |
| C2-4 | 切工作区：对 `itemCount > 0` 的骨架分类**全部**发请求，分片到达后按 `matchesWorkspace` 精确过滤，结果与整树逐字等值（站点 id 集合相等）；`itemCount === 0` 不发请求；再切一次 AbortSignal 取消上次 | network 计数断言 + 单测集合相等（mock C1 返回完整分片）+ 取消断言 | 用 id/title 锚点预筛「不命中」就跳过 → fixture 里 title 无关键词但 description 有关键词的站点丢失，集合差异红；删 AbortSignal → 二次切换旧请求未取消红 |
| C2-5 | 分类计数不丢类：renderedCategories 中骨架分类仍出现且计数 > 0 | SSR HTML 含后 9 类 sectionId 与 N 站点 | 把骨架字段名从 items 改成 siteAnchors → 计数 0、分类消失，红 |
| C2-6 | 骨架屏首帧显示真实条数（独立 AC）：未加载分片时占位块已显示 N = 索引 itemCount，不是「加载中…」或 0 | 浏览器首帧 DOM 断言 + 单测：人工 fixture 令索引 itemCount=341、锚点数组仅 10 条，断言渲染 341 | 把条数来源改成数 items.length → fixture 下渲染 10，红；把条数渲染推迟到 loaded 态 → 首帧红 |
| C2-6b | **视口触发只渲染骨架、不拉数据**：滚遍后 9 类（不点击）network 分片请求数 === 0；点击某类才发 1 次请求 | Chrome network 计数 + 单测 onMount 回调断言 loadCategory 未被调用 | 把 onMount 接上 loadCategory → 滚动后请求 9 次，红 |
| C2-7 | 首帧骨架分区不是空分区：未加载时占位块含真实计数 N 与「载入中」文案，aria-busy=true | 浏览器实测滚到第 5 类截图 + DOM 断言 | 把占位块改成空 div → 红 |
| C2-8 | 展开分类加载成功后卡片与整树逐字段等值（复用 C1 等值性测试） | C1 接口测试 + 前端塞进 hydratedCategories 后 toEqual 前 4 类 | 让 C1 返回精简对象 → 红 |
| C3-1 | 进入编辑态触发全量加载，加载期间 commitDiy 不可调用、拖拽手柄 disabled | 单测 spy commitDiy + DOM disabled | 删 allCategoriesHydrated 门控 → spy 被调用，红 |
| C3-2 | 任一分类加载失败时不进入可编辑态，显示失败数 + 重试；无空分区 | 拦截 C1 返回 500 → 断言进度条文案与 disabled 仍 true | 把失败分支改成 loaded/null → 红 |
| C3-3 | 只有「用户点击展开」与「切工作区（itemCount>0 全部）」两条拉取路径；视口接近不拉；`itemCount===0` 分类切工作区不发请求 | network 计数（Chrome DevTools） | 把 loadCategory 挂到 onMount/视口回调 → 滚动后请求非零，红 |
| C3-4 | 本地 DIY 草稿不因加载等待而丢失：加载期间 getHomeDiySnapshot() 返回值逐字不变 | 单测读 snapshot 前后 toEqual | 在 effect 里写 snapshot → 红 |
| C3-5 | 加载期禁一切写路径：beforeunload flush 在 allCategoriesHydrated=false 时不落盘（模拟关页前后 localStorage 快照不变） | 单测派发 beforeunload 事件 + 读 localStorage 快照 | 删门控让 flush 无条件写 → 快照变化，红 |

通用：pnpm typecheck EXIT=0；pnpm mirror:web 后跑 apps/web/test/** 同名测试（直接跑 overlay 路径会 No test files found EXIT=1，是路径错不是测试失败）；不改 types/**、不新增依赖、不动门禁与阈值。C1 另需两套证据：中枢可达（200 + toEqual）与中枢不可达（可区分失败、不 200+空分类、不 500 崩溃）。

---

## 5. 交互降级 UI 状态表（冻结；每类骨架分区独立持有状态）

| 状态 | 触发 | 占位块可见内容 | aria | 数据 | 禁止 |
|---|---|---|---|---|---|
| idle（未接近视口） | 初始 | 分类标题 + N 站点（N = 索引 itemCount，首帧真实值） + 锚点 id（可跳转） | 普通 section | 索引 5.4KB + 锚点 | 不显示空分区、不显示「加载中…」代替条数 |
| loading | 视口触发 / 工作区命中 / 编辑态 | 标题 + N 站点匹配 · 正在载入卡片… + 细进度条 | aria-busy=true aria-live=polite | loadNavigationCategoryById in-flight，promise 缓存 | 不清零 N、不提前渲染卡片 |
| error | 接口非 2xx / 分片缺失 / 版本撕裂 / 中枢不可达 | 标题 + N 站点 · 载入失败 + 重试按钮 | role=alert | 保留索引计数，记录 code | 不许静默变空分区、不许自动无限重试（手动 + 最多 1 次自动） |
| success | 2xx 且 toEqual 通过 | 原分类完整渲染（与现状逐字一致） | 撤销 busy | hydratedCategories.set(id, category) | 不重复请求（promise 缓存命中） |
| 真·空（N=0） | 索引 itemCount 本身为 0 且已加载 | 此分类暂无站点（唯一允许的空文案） | 普通 | 加载完成的空分类 | 未加载/失败态绝不使用此文案 |

编辑态专属：所有骨架同时 loading 时顶部总进度 x/N；任一 error 则总进度变错误条，编辑入口保持 disabled；全部 success 才恢复现有编辑交互（eagerCount=3、rootMargin=600px、拖拽/回收站）。

---

## 6. 影响面与回滚

- 影响面：app/page.tsx、components/navigation-content.tsx（+ 新建 hydration hook）、components/lazy-mount-section.tsx 调用处（组件本体可不动）、首页相关 DOM 断言测试；11 个 vm 变体因 app/vm/[mode]/page.tsx:20 重导出共用同一实现，自动覆盖，无需单独改。
- 跨边界：依赖 C1 新接口 /api/navigation/category/:id（前端另一单交付）与 navigation-index.json 的 itemCount；不碰 BFF 策略、apps/api/**、types/**、生成器。C1 未就绪则 C2/C3 不得上线（§3 已冻结响应形态）。
- 回滚：page.tsx 去掉切分、navigation-content.tsx 撤回 hydration hook 与 props 收窄，两文件即可回到整树行为；C1 接口保留无害（additive）。
- 不变量：HOME_INITIAL_SSR_CATEGORIES_DEFAULT=4（page.tsx:147）、revalidate、爬虫首字节仍含前 4 类全部链接（lazy-mount-section.tsx:21-26）、getProcessedData 投影链、场景 pin 剪枝语义（user-scenes.ts:605）、`lazy-mount-section.tsx:64` 的 `rootMargin='360px'`（既有性能调优，与 C2 解耦，要调另开单）——一概不动。