'use client'

// 自 plugin-detail-view.tsx 抽出（file-line-ratchet 止增殖）：tab 面板与弹窗的按需加载定义，行为不变。
import dynamic from 'next/dynamic'

// P2-5：tab 面板与弹窗只在客户端按需加载，不进首屏 chunk（占位定高防 CLS）
export const DetailTabPanels = dynamic(() => import('./detail-tab-panels').then((m) => m.DetailTabPanels), {
  ssr: false, loading: () => <div aria-busy="true" className="h-64 rounded-2xl border border-border/40 bg-muted/20"><span className="sr-only">正在加载详情内容</span></div>,
})
// 弹窗初始关闭，fallback 必须为 null：可见占位盒会在 chunk 慢/失败时
// 残留在页底成「正在加载」空盒（2026-12-12 手机端实测），与 board 三弹窗同口径。
export const DetailModals = dynamic(() => import('./detail-modals').then((m) => m.DetailModals), {
  ssr: false, loading: () => null,
})
