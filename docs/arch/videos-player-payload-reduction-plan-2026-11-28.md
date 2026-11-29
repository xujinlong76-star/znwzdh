# /videos/player 瘦身方案冻结（任务 B · 2026-11-28）

> 作者：架构师 ｜ 性质：只出方案，未改任何 src ｜ 交付：给前端直接开工的冻结 AC
> 上游基线：docs/arch/page-payload-baseline-2026-11-28.md（/videos/player 1152 KB wire）
> 本文所有 文件:行号 为 2026-11-28 15:0x–15:2x 取证锚点。

---

## 0. 决策（送总管终裁）

**方案＝服务端只下发「当前视频完整条目 + 站点 favicon 字符串」，播放列表树改客户端按需取。** 首屏 HTML 目标 ≤ 200 KB wire（基线 1152 KB，-83%）。

**一个必须纠正的派单前提**：总管方案里写「复用 `/api/videos?compact=1`」。我实测 **compact=1 只省 6 KB gzip**（基线 videos.json 2265 条：`chapters` 只有 23 条有、`transcript` 只有 11 条有；full 427,633 B → compact 421,592 B）。compact 不是解药，它剥的两个字段本来就几乎不存在。**真正的大头是「整棵树 × 每条视频的完整 videoConfig」（骨架 115,966 B vs 全量 427,633 B gzip，线上 6046 条约放大 3 倍）。** 因此方案必须是「下发范围收窄」，不是「字段裁剪」。

---

## 1. 根因与消费链（逐行）

| 位置 | 事实 |
|---|---|
| `apps/web-overlay/src/app/videos/player/page.tsx:10` | `dynamic='force-dynamic'` —— **可以读 searchParams**，不存在 /sites 那种 `DYNAMIC_SERVER_USAGE` 限制 |
| 同上 `:12-21` | `getData()` 取整份 videos.json + site.json → `getProcessedData` 全量展开 |
| 同上 `:23-36` | `generateMetadata` 只用 `siteData.appearance.favicon` 一个字符串 |
| 同上 `:38-45` | 整份 `navigationData` + `siteData` 传给 `VideoPlayerPageLazy` |
| `app/videos/player/video-player-lazy.tsx:29-37` | 纯中转；**`siteData` 在下游 `video-player-page.tsx` 全文件 0 处实际引用**（唯一命中是 :126 的类型声明，:149 解构只取 navigationData）→ 这是纯浪费，直接删 |
| `components/video-player-page.tsx:287-302` | `allVideos` flatten 全量 2265/6046 条，供上下集/连播 |
| 同上 `:304,395-408` | `currentIndex` + `handleNextVideo`：切集把 `allVideos[i+1]` 整个对象交给 `handleSelectVideo` → 下游 `:762-793` 从 `selectedVideo.videoConfig` 读 mirrors/chapters/danmaku |
| 同上 `:707-758` | `?id=` 直达：依赖 `allVideos.find(id)` 与 `navigationData.navigationItems` 找分类并展开 —— **这是当前不能只传一条的主要障碍** |
| 同上 `:1499,1542` | 桌面/移动两处 `VideoPlaylistTree navigationItems={navigationData.navigationItems}` |
| `components/video-playlist-tree.tsx:32-127` | 真实只用 `id/title/enabled/videoConfig` 存在性；**不渲染封面**，所以索引不需要 icon/签名 |
| 同上 `:774-793` | 真实章节从 `selectedVideo.videoConfig.chapters` 读，没有才走 AI 摘要；切换视频必须拿到完整 videoConfig，不能只给摘要 |

实测（基线 videos.json 2265 条）：raw 1,744,111 B / gzip 427,633 B；compact gzip 421,592 B；分类骨架（id/title/enabled/有 vc 标记）gzip 115,966 B；summary 树 gzip 138,261 B。线上 6046 条按比例放大约 2.7 倍。

---

## 2. 冻结改动点（文件:行）

### 2.1 Server → Client props（本方案核心）

1. `apps/web-overlay/src/app/videos/player/page.tsx:15-21`：`getData()` 仍取全量（服务端需要它按 id 定位），但**不再把整份对象下发**。
   - 新增入参 `searchParams: Promise<{ id?: string }>`（force-dynamic 下合法）；用 `id` 在展开后的全量树里定位目标条目。
   - 下发 `initialVideo: NavigationSubItem | null`（目标条目**含完整 videoConfig**，找不到则第一条）与 `faviconUrl: string`（`siteData.appearance.favicon`，可用可选链兜底）。
   - `generateMetadata`（:23-36）保留原取数，只把 favicon 用字符串化后的结果复用，避免二次读文件（可选优化，不改变输出）。
2. `app/videos/player/video-player-lazy.tsx:29-37`：props 从 `{navigationData, siteData}` 改 `{initialVideo, faviconUrl}`；**`siteData` 整条删除**（已证 0 消费）。
3. `components/video-player-page.tsx:124-127`：props 接口改 `VideoPlayerPageProps = { initialVideo: NavigationSubItem | null; faviconUrl?: string }`；`:149` `selectedVideo` 初值改为 `initialVideo`（消除首帧空播放器，**也让 `?id=` 直达不依赖列表就绪**）。

### 2.2 列表树改为客户端按需取

4. `video-player-page.tsx:287-302`：`allVideos` 从「props 全量 flatten」改为「客户端拉取的索引 state」。索引结构复用 `NavigationItem/NavigationSubItem` 的 Pick，不造后端 DTO：
   ```ts
   type PlaylistIndexItem = Pick<NavigationSubItem, 'id' | 'title' | 'enabled'> & { hasVideoConfig: boolean }
   type PlaylistIndexCategory = Pick<NavigationItem, 'id' | 'title' | 'enabled'> & {
     items?: PlaylistIndexItem[]
     subCategories?: Array<Pick<NavigationCategory,'id'|'title'|'enabled'> & { items?: PlaylistIndexItem[] }>
   }
   ```
5. `video-player-page.tsx:1499,1542`：`VideoPlaylistTree` 的 `navigationItems` 改喂索引 state（结构兼容：组件只读 id/title/enabled/videoConfig 存在性——把 `hasVideoConfig` 映射成 `videoConfig: {}` 或直接放宽组件 props 为 `hasVideoConfig`）。推荐**后者**：在 `video-playlist-tree.tsx:13-21,32-55` 把 `videoConfig` 存在性判断换成 `hasVideoConfig`，一行改动，避免伪造对象。
6. `video-player-page.tsx:395-408,707-758`：
   - `?id=` 直达 effect 简化：`initialVideo` 已由服务端选中，**删掉 `:713` 的 `allVideos.find` 与 `:718-730` 的树搜索**；分类展开只按服务端返回的 `initialCategoryId/initialSubCategoryId`（新增两个可选 props，服务端定位时一并返回）设置。
   - 切集/上下集：点击索引条目 → 先置 `isSwitchingVideo=true`（UI 显示「加载中」），`fetch('/api/videos?id=' + encodeURIComponent(id))` 拿**完整条目**（含 chapters/transcript/danmaku/mirrors 所需全部字段）→ `handleSelectVideo(fullItem)`。并发用 AbortController 取消上一次。
7. `apps/web-overlay/src/app/api/videos/route.ts`（**web 本地路由，非 BFF；前端可写**）：新增两个查询参数，不改响应默认形状：
   - `id=<精确id>` → 返回 `{ item: NavigationSubItem | null }`（**不 strip 重字段**）；
   - `view=index` → 返回 `{ navigationItems: PlaylistIndexCategory[] }`（骨架，无 videoConfig 详值、无 icon）。
   两者都走同一份 `getFileContent(VIDEOS_FILE_PATH)`（:18,106）。`:91-102` 的既有注释「不默认精简」保持不变；新参数是显式 opt-in。
   - **不碰** `apps/api/src/routes/videos.ts:238` 的 `GET /api/videos/:id`（BFF scope=read，匿名不可用）与 `hub-route-policy.generated.ts:392`。本项目播放器走本地路由，与 `video-content.tsx:100,122` 的 `fetch('/api/videos?compact=1')` 同一通道。
8. `apps/web-overlay/test/video-player-lazy-guard.test.ts` / `video-player-page-bundle-guard.test.ts`：两个守卫锁的是「重库 dynamic / 面板策略」，**不锁 navigationData props**，可原样通过；新增一条「page.tsx 不出现 `navigationData={navigationData}`」的守卫（照 `submit-category-projection.test.ts:101-105` 的写法）。

**不改**：`types/**`（架构师所有）、`lib/data-loader.ts`、`apps/api/**`、`hub-route-policy.generated.ts`、`rest-contracts.generated.ts`、已冻结 SPEC、`replacementHistory`（播放页本就 0 消费）。

---

## 3. 新 props 契约（Pick，不另造后端结构）

```ts
// 全部是组件本地类型，写在各自文件，不碰 types/**
type PlayerProps = {
  initialVideo: NavigationSubItem | null   // 服务端按 ?id= 选中的完整条目（首次即播，无空帧）
  faviconUrl?: string                       // siteData.appearance.favicon 単一字符串
  initialCategoryId?: string                // 直达时自动展开
  initialSubCategoryId?: string
}
// 索引条目是 Pick<NavigationSubItem,'id'|'title'|'enabled'> + hasVideoConfig；
// 详情端点返回 NavigationSubItem 原类型（不造新 DTO）。
```

---

## 4. AC（逐条可执行）

| # | AC | 验证方式 |
|---|---|---|
| B1 | `/videos/player?id=<任一条>` gzip wire **≤ 200 KB**（基线 1152 KB） | 生产构建四件套齐全 + 脏文件计数后跑 §6 命令；HTML 内 `videoConfig` 出现次数 ≤ 1 条视频的量级（不是 6046 条） |
| B2 | `?id=` 直达**首帧即选中目标视频**：不先播第一条再跳、不等列表 fetch | 浏览器实测：带 id 打开，DOM 首帧标题 == 目标；network 面板确认列表请求与播放器初始化并行而非前置 |
| B3 | 上一集 / 下一集 / 连播不回退，切集后 chapters/mirrors/danmaku 完整 | 选一条有真实 chapters 的视频（基线上 23 条有），切到相邻条，断言章节列表出现；全集录像不复现「切集后无章节」 |
| B4 | 分类展开 / 子分类展开、展开计数与当前高亮不回退 | DOM 断言 `VideoPlaylistTree` 展开态与 `selectedVideo` 同步；`video-playlist-tree.tsx` 的 `hasVideoConfig` 改造后禁用态仍正确 |
| B5 | 索引/详情请求失败时**不清空播放器**：仅在列表区显示错误态与重试 | 拦截 `/api/videos` 返回 500，播放器保持当前视频；重试恢复列表 |
| B6 | 若列表未来展示封面，必须走签名代理（现在 `VideoPlaylistTree` 不渲染封面，索引不含 icon，故本轮天然满足） | 源码守卫：`view=index` 响应体不含 `icon` 字段；若加入icon必须 `signIcon`（route.ts:33,157 范式） |
| B7 | 不新增依赖、不改 `types/**`、不改生成物；`pnpm typecheck` exit 0；`check:generated` 绿；现有两个播放器守卫测试全绿 | 命令原文 + exit code 入群 |

**变异证明（新增测试非伪）**：把 `navigationData={navigationData}` 加回 lazy 调用 → B1 的 wire 守卫必须红；把 `initialVideo` 初值改回 `null` → B2 的首帧断言必须红。

---

## 5. 交互降级与 UI 状态（冻结）

| 状态 | UI | 数据 |
|---|---|---|
| 首屏 | 播放器按 `initialVideo` 立即初始化；侧栏「正在加载播放列表…」骨架 | SSR 单条完整视频 + favicon 字符串 |
| 列表加载中 | FilterBar 区域骨架，播放器不受影响 | `fetch('/api/videos?view=index')` |
| 列表就绪 | 原树形结构，展开态/计数/高亮与原版一致 | 索引 state |
| 点条目 / 上一集 / 下一集 | 列表项显示 loading 态，播放器保持上一帧（不清屏），详情到达后切换 | `fetch('/api/videos?id=')` + AbortController |
| 详情请求失败 | toast「视频信息加载失败，请重试」，播放器保持当前视频 | 不切集 |
| 索引请求失败 | 列表区错误态 + 重试按钮；播放器可用 | 不 fallback 到全量（全量已不下发） |
| `?id=` 无匹配 | 服务端回退第一条，行为与当前 `:735-757` 一致 | 与现状零差异 |

**已知语义变化（需总管知情）**：切集从「同步瞬时」变「一次本地往返」（本机 fetch 通常 <50ms），首帧播放器反而更快（不必等全量 RSC 水合）。这是可感知但正向的变化，B3/B5 已把它钉住。

---

## 6. 复算命令（报数字必须一起贴）

```bash
# 生产构建四件套（ADR-0007）
Get-Item apps/web/.next/BUILD_ID, apps/web/.next/server/preview-props.json, \
  apps/web/.next/server/export-marker.json, apps/web/.next/server/required-server-files.json | Select Name,Length,LastWriteTime

# 脏文件数（全局要求）
git status --porcelain --untracked-files=all -- apps/web-overlay/src | Measure-Object -Line

# gzip wire（需本地 3005 在跑；/videos/player 无静态 HTML，只走 HTTP 口径）
node -e "const h=require('http'),z=require('zlib');for(const p of ['/videos/player','/videos/player?id=bilibili%3ABV1xx411c7mD']){h.get({host:'127.0.0.1',port:3005,path:p,headers:{'accept-encoding':'gzip'}},r=>{const c=[];r.on('data',d=>c.push(d));r.on('end',()=>{const b=Buffer.concat(c);console.log(p,b.length+'B',r.headers['content-encoding'])})})}"

# 播放器守卫 + 新增 props 守卫
npx vitest run apps/web/test/video-player-lazy-guard.test.ts apps/web/test/video-player-page-bundle-guard.test.ts --reporter=dot
```

---

## 7. 影响面与回滚

- **影响面**：`/videos/player` 一个路由（3 个前端文件 + 1 个本地 API route + 播放器测试）；服务端 `getData()` 仍取全量，中枢压力不变。
- **跨边界**：新增的 `id=` / `view=index` 参数在 **web 本地 `/api/videos`**，不碰 BFF 策略、不碰 `apps/api/**`、不碰 `types/**`，无需后端/存储配合。
- **回滚**：前端 4 文件回滚即可；本地 API 新增参数是 additive，保留不影响他处（`video-content.tsx:100,122` 的 `compact=1` 行为逐字不变）。
- **不变量**：`/videos/player` 的 `dynamic='force-dynamic'`、seo robots、播放器「切集同步 URL `?id=`" 的语义（`video-player-page.tsx:306-337`）、两个既有守卫测试锁定的动态加载策略 —— 一概不动。
