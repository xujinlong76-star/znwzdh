# 详情页冷生成 TTFB 治理（2026-12-24，#844）

## 实测（2026-12-24 00:08 CST，Baiduspider UA，sitemap 随机抽 8 个 /site/<UUID>）

- 首访 TTFB 1.37–2.61s，**二次命中仍 1.02–1.45s**，X-Cache: MISS，
  Cache-Control: private, no-store（CSP nonce 口径，HTML 不进共享缓存）。
- 中枢 API 单次往返约 1–1.3s（/api/hub/sites/:id 1.23s、decision 1.22s、
  relations 0.95s、categories 1.31s），小载荷同样慢，属链路/排队基线。
- 此前抽样冷生成 TTFB 10.78s：与次要数据默认 10s 有界等待同量级。

## 慢因（代码证据）

1. **proxy 存在性闸每请求 no-store 探针**（lib/detail-gate.ts probe 分支）：
   渲染前先付一次中枢往返，热页面也躲不掉；传输失败重试一次，
   最坏 4s×2=8s 才 fail-open。similar 闸与 video 闸早有 60s 判定
   缓存先例，唯独 probe 没有。
2. **详情页数据缓存寿命过短**：loadSite/loadSiteContext
   cacheLife revalidate=60/expire=600，6,763 个长尾页绝大多数访问
   都落在 expire 之后，等于每次都冷生成；探针读 revalidate=60 与
   元数据读 300 同 URL 不同窗口，冷生成为同一站点打两遍中枢。
3. **次要区块超时不封顶**：decision/relations/similar 走 hubGet
   默认 10s 有界等待，中枢抖动时首字节被次要数据拖到 10s 量级，
   降级路径（null→客户端回退/格子明说）明明现成。

## 修复（本 PR）

- detail-gate：probe 判定缓存 60s（只缓存 hub 确认的 200/404，
  fail-open 不缓存）+ inflight 去重 + 4096 上限，与 similar 闸同口径。
  站点删除后最迟一个窗口内页面 probe 兜底 notFound。
- site/[id]/page：loadSite/loadSiteContext cacheLife 对齐元数据档
  stale=30/revalidate=300/expire=3600；探针读 revalidate 60→300
  与元数据读共享 Data Cache 条目。写侧 revalidateTag 即时失效不变，
  健康状态类变更最迟 5 分钟可见（此前 1 分钟）。
- decision/relations/similar：revalidate 60→300、超时封顶 3s，
  超时走既有降级，不拖首字节。

## 预期与验证

- 热路径（60s 内重复抓取/用户回访）：省一次探针往返，TTFB 预计
  从约 1.2–1.4s 降到渲染本身量级。
- 冷生成频率：expire 600→3600、revalidate 60→300，长尾页冷生成
  次数约降至 1/5–1/6；冷生成尾部由 10s 量级封顶到约 3s+探针。
- 部署后验证：同 8 个样本 URL 连测两次 TTFB 对比本报告基线；
  不存在 id 仍真 404；中枢抖动时详情页降级 200 不误杀。
- 未做：中枢 API 本身约 1s 基线（服务器/单线程排队，用户项）；
  HTML no-store 为 CSP nonce 有意口径，不动。
