'use client'

import type { ReactNode } from 'react'
import { trackSceneEvent, type SceneTelemetryKind } from '@/lib/scene-telemetry'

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

/**
 * 场景完成漏斗中间步追踪包装（2026-12-21）：与出站追踪同口径——捕获阶段
 * 监听点击/中键，不拦截导航。kind 只收选工具与看对比/平替两步；
 * code 区分平替入口（similar）与平替图谱（graph）。
 */
export function SceneFunnelTracker({
  kind,
  sceneId,
  stepIndex,
  siteId,
  code,
  children,
}: {
  kind: Extract<SceneTelemetryKind, 'scene_tool_select' | 'scene_compare_view'>
  sceneId: string
  stepIndex?: number
  siteId?: string
  code?: 'similar' | 'graph'
  children: ReactNode
}) {
  const track = () => trackSceneEvent(kind, sceneId, { stepIndex, siteId, code })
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
