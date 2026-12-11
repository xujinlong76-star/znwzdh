import { Container } from '@/components/ui/container'

/**
 * 插件市场加载骨架（fullscan-1211）：此前首屏 Suspense fallback=null，
 * 中枢取数慢时整页白屏 30s+，用户以为页面坏了。骨架与真实布局同形
 * （标题条 + 筛选条 + 卡片网格），取数完成直接替换，不跳版。
 *
 * 文件名不用 loading.tsx：段级 loading 边界会罩住 [slug] 详情子路由，
 * 先刷 200 壳致详情软 404（P2-7 回归锁 + A-03）。骨架只作列表页
 * Suspense fallback，详情段不进任何流式边界。
 */
export default function MarketplaceLoading() {
  return (
    <Container className="py-8 space-y-6" aria-busy="true" aria-label="插件市场加载中">
      <div className="space-y-2 animate-pulse">
        <div className="h-7 w-40 rounded bg-muted" />
        <div className="h-4 w-72 max-w-full rounded bg-muted/70" />
      </div>
      <div className="flex flex-wrap gap-2 animate-pulse">
        <div className="h-8 w-28 rounded-md bg-muted" />
        <div className="h-8 w-28 rounded-md bg-muted" />
        <div className="h-8 flex-1 min-w-[200px] rounded-md bg-muted/70" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {Array.from({ length: 9 }).map((_, i) => (
          <div key={i} className="rounded-2xl border border-border/70 bg-card/50 p-5 animate-pulse space-y-3">
            <div className="h-4 w-2/3 rounded bg-muted" />
            <div className="h-3 w-full rounded bg-muted/70" />
            <div className="h-3 w-1/2 rounded bg-muted/70" />
            <div className="h-8 w-24 rounded-md bg-muted" />
          </div>
        ))}
      </div>
    </Container>
  )
}
