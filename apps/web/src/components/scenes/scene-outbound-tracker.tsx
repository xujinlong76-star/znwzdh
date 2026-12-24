'use client'

import type { ReactNode } from 'react'
import { trackSceneEvent } from '@/lib/scene-telemetry'

/**
 * 场景步出站追踪包装：捕获阶段监听点击（中键 auxclick 同口径），
 * 记 scene_outbound（计入有效工具发现 ETD）。不拦截导航本身，
 * 内层 SiteOutboundLink 的 click 上报照常走，两条事件各记各的漏斗。
 */
export function SceneOutboundTracker({
  sceneId,
  stepIndex,
  siteId,
  children,
}: {
  sceneId: string
  stepIndex: number
  siteId: string
  children: ReactNode
}) {
  const track = () => trackSceneEvent('scene_outbound', sceneId, { stepIndex, siteId })
  return (
    <span
      className="contents"
      onClickCapture={track}
      onAuxClickCapture={(e) => {
        if (e.button === 1) track()
      }}
    >
      {children}
    </span>
  )
}
