'use client'

import dynamic from 'next/dynamic'

/**
 * /me/settings 首屏预算超 5 KB：MeSettingsView 连同 SettingsPanel（641 行）
 * 与 use-me-settings 是本页唯一的重型客户端岛。
 *
 * 动态边界必须落在这个 'use client' 包装里（`next/dynamic` 写在 Server
 * Component 里不会切 chunk，且 `ssr: false` 在 Server Component 里是构建
 * 错误）；/me/settings 为私密设置页（noindex，且依赖本地偏好状态），开启
 * `ssr: false` 可避免 Next 16 PreloadChunks 注入多余 `<link rel="preload">`
 * 触发浏览器未用资源告警。
 */
const MeSettingsView = dynamic(
  () => import('@/components/user-center/me-settings-view').then((m) => m.MeSettingsView),
  {
    ssr: false,
    loading: () => (
      <div className="mx-auto w-full max-w-3xl space-y-4 px-4 py-8" aria-busy="true">
        <h1 className="text-xl font-extrabold tracking-tight">设置</h1>
        <p className="text-sm text-muted-foreground">默认搜索引擎、卡片密度、主题外观与个性化偏好。正在加载设置…</p>
        <div className="h-48 animate-pulse rounded-2xl bg-muted/60" />
        <div className="h-48 animate-pulse rounded-2xl bg-muted/60" />
      </div>
    ),
  },
)

// 设置视图懒加载包装：首屏只渲染骨架，设置视图按需加载。
export function MeSettingsViewLazy() {
  return <MeSettingsView />
}
