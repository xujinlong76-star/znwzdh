# 响应速度深度优化报告（2026-11-27）

## 方法
- 真机测量：启动本机 API(8787) + Web(3000)，对 11 条核心路由 + 19 个公共 API 做热身后的中位数计时。
- 对慢路径做 TTFB/流式分块分析，区分服务端计算与传输开销。
- 全程只读测量（DB 测量用副本），修复在隔离 worktree 完成后推送。

## 基线（热身中位数）
- Web：/ 554ms/2.5MB、/sites 1064ms/4.2MB、/search?q=AI 966ms、/brief 779ms、/tags 699ms、/marketplace 302ms、/hot 279ms。
- API：绝大多数 <50ms（/api/categories 8ms、/rank/trending 30ms、/facets 44ms、/plugins/search 64ms），**唯一异常 /api/scenes 4748ms**。
- 全 API 扫描（19 个）确认只有 /api/scenes 超 150ms。

## 已修复（commit 92a5213f，已推 github/main）
### /api/scenes 6.5s → 5ms（约 1300×）
- 根因：resolveSceneSummaries 把 24 个场景逐个串行 await，每个场景约 6 次检索 × ~110ms = 2.6–6.5s；且每次请求都从头算，尽管 HTTP 层已声明 maxAge=60。
- 修复：
  1. WeakMap<AppContext> + 30s TTL 缓存（HTTP maxAge=60 的一半，保证失效先于下游缓存）；
  2. 冷算路径改 4 并发 worker 池，按 SCENE_PACKS 原下标写回，输出顺序与串行逐字一致；
  3. 缓存只覆盖列表摘要，详情 /api/scenes/:id 仍每次真实召回。
- 验证：同一进程冷算 vs 缓存输出**逐字节相同**；场景相关测试 84/84 通过；真机首访 6.5s → 后续 5ms。
- 排除的错误假设：曾试 `mode:keyword` 跳过语义通道，实测反而更慢（语义推理已在 exact 强命中时 early-exit 剪枝），已回退；真正的瓶颈是串行 + 无缓存。

## 已排除的假阳性 / 无需改
- /search 的 779–934ms 单块间隔：来自 RSC 流式 hydration 的天然分块，各底层 API（search/facets/trending/plugins）实测均 <75ms 且已 Promise.all 并行，无服务端慢查询。
- 公共 API s-maxage：机制完整存在（server.ts:427-485），但多个测试精确断言 `private, max-age=` 是有意保守口径，属产品决策，未改。
- 搜索高亮：三个入口已全部使用安全 highlightParts，无逐行 new RegExp。
- admin 表单懒加载：videos 页已无表单库，resources 页仍静态引入，但涉及大重构 + 测试契约，留专门排期。
- dashboard OR JOIN（132–207ms）：文件有并发写入者在途改动，未碰。

## 状态
- github/main = 92a5213f，本地 0/0；主工作区 320 脏文件为他人 WIP，未碰。
- 本次唯一确证的慢路径已修复并推送；其余路由/API 均在正常范围。