'use client'

import dynamic from 'next/dynamic'
import type { ReactNode } from 'react'
import type { SettingsTabId } from '@/components/user-center/settings-preferences-view'

/**
 * /me/settings 首屏预算：合并页的设置 Tab 连同 SettingsPanel 与 use-me-settings
 * 是本页唯一的重型客户端岛，沿用原 me-settings-view-lazy 的动态边界。
 * （动态边界必须落在这个 'use client' 包装里；不设 ssr: false，服务端仍渲染首帧。）
 */
const SettingsPreferencesView = dynamic(
  () => import('@/components/user-center/settings-preferences-view').then((m) => m.SettingsPreferencesView),
  {
    loading: () => (
      <div className="mx-auto w-full max-w-3xl space-y-4 px-4 py-8" aria-busy="true" aria-label="正在加载设置与偏好">
        <div className="h-8 w-40 animate-pulse rounded-lg bg-muted" />
        <div className="h-48 animate-pulse rounded-2xl bg-muted/60" />
        <div className="h-48 animate-pulse rounded-2xl bg-muted/60" />
      </div>
    ),
  },
)

export function SettingsPreferencesViewLazy({
  defaultTab,
  profileContent,
}: {
  defaultTab: SettingsTabId
  profileContent: ReactNode
}) {
  return <SettingsPreferencesView defaultTab={defaultTab} profileContent={profileContent} />
}
