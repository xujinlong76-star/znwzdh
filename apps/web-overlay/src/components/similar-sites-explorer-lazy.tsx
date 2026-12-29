'use client'

// 详情页页尾相似推荐懒加载包装：SimilarSitesExplorer 源码约 91KB 且数据纯客户端
// fetch（embedded 模式首渲染即加载骨架、useEffect 拉数），静态导入会整块进
// /site/[id] 首屏初始 chunk 撑爆 bundle 预算（2026-12-29 超限 17KB）。
// next/dynamic 切异步 chunk（预算口径扣除 react-loadable-manifest 异步 chunk）。
// 不设 ssr:false：保持默认 SSR，服务端仍直出与组件自身加载态同构的骨架占位
// （aria-label/aria-busy/高度一致），无 JS 时呈现与改前相同，不丢 SEO 内链——
// 该区块 SSR 本就只有骨架、零链接，站内内链由详情页「相关站点」区承担。
// 先例：app/drama/drama-content-lazy.tsx、marketplace/[slug]/detail-lazy-panels.tsx
//（后者 ssr:false 是 tab/弹窗语义，此处不用）。
import dynamic from 'next/dynamic'

export const SimilarSitesExplorer = dynamic(
  () => import('@/components/similar-sites-explorer').then((m) => m.SimilarSitesExplorer),
  {
    loading: () => (
      <section
        aria-label="相似站点智能雷达加载中"
        aria-busy="true"
        className="rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5 space-y-4 animate-pulse"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="h-5 w-48 rounded bg-muted" />
          <div className="h-7 w-32 rounded-lg bg-muted" />
        </div>
        <div className="flex flex-wrap gap-2">
          <div className="h-7 w-24 rounded-full bg-muted" />
          <div className="h-7 w-24 rounded-full bg-muted" />
          <div className="h-7 w-28 rounded-full bg-muted" />
        </div>
        <div className="space-y-3">
          {[1, 2, 3].map((k) => (
            <div key={k} className="h-24 rounded-xl bg-muted/70" />
          ))}
        </div>
      </section>
    ),
  },
)
