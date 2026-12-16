'use client'

import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, Circle } from 'lucide-react'
import { loadSceneProgress, toggleSceneStep, trackSceneEvent } from '@/lib/scene-telemetry'

/**
 * 场景工作流进度件（2026-12-16 战略落地线4）：
 * - SceneStartBeacon：进入场景页记一次 scene_start（漏斗分母），同页只记一次；
 * - SceneProgressBar：已完成步数 / 总步数，进度存本机；
 * - SceneStepToggle：每步「标记完成」勾选，勾上时记 scene_step_done。
 * 三者共享 localStorage 进度，靠自定义事件在同页同步（服务端页无法传状态）。
 */

const PROGRESS_EVENT = 'navhub:scene-progress'

function emitProgressChange(): void {
  try {
    window.dispatchEvent(new Event(PROGRESS_EVENT))
  } catch {
    // 极端环境无 Event 构造：进度仍落盘，刷新后可见
  }
}

function useDoneSteps(sceneId: string): number[] {
  const [done, setDone] = useState<number[]>([])
  useEffect(() => {
    const sync = () => {
      const progress = loadSceneProgress()
      setDone((Object.hasOwn(progress, sceneId) ? progress[sceneId] : undefined) ?? [])
    }
    sync()
    window.addEventListener(PROGRESS_EVENT, sync)
    return () => window.removeEventListener(PROGRESS_EVENT, sync)
  }, [sceneId])
  return done
}

/** 进入场景页记一次启动；React 严格模式双挂载靠 ref 去重 */
export function SceneStartBeacon({ sceneId }: { sceneId: string }) {
  const sent = useRef(false)
  useEffect(() => {
    if (sent.current) return
    sent.current = true
    trackSceneEvent('scene_start', sceneId)
  }, [sceneId])
  return null
}

/** 工作流进度条：x / n 步已完成；全部完成时给出明确收尾文案 */
export function SceneProgressBar({ sceneId, totalSteps }: { sceneId: string; totalSteps: number }) {
  const done = useDoneSteps(sceneId)
  if (totalSteps <= 0) return null
  const count = done.filter((i) => i < totalSteps).length
  const pct = Math.round((count / totalSteps) * 100)
  return (
    <div className="space-y-1.5" aria-label={`工作流进度：${count} / ${totalSteps} 步已完成`}>
      <p className="text-sm text-muted-foreground">
        {count === totalSteps
          ? `全部 ${totalSteps} 步已完成，这条工作流走通了。`
          : `已完成 ${count} / ${totalSteps} 步，做完一步勾一步，进度保存在当前浏览器。`}
      </p>
      <div className="h-2 w-full max-w-md overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

/** 单步完成勾选：勾上记 scene_step_done，取消不记（漏斗只计达成） */
export function SceneStepToggle({ sceneId, stepIndex }: { sceneId: string; stepIndex: number }) {
  const done = useDoneSteps(sceneId).includes(stepIndex)
  return (
    <button
      type="button"
      aria-pressed={done}
      onClick={() => {
        const nowDone = toggleSceneStep(sceneId, stepIndex)
        emitProgressChange()
        if (nowDone) trackSceneEvent('scene_step_done', sceneId, { stepIndex })
      }}
      className={
        done
          ? 'inline-flex min-h-9 items-center gap-1.5 rounded-full border border-primary/50 bg-primary/10 px-3 text-xs font-medium text-foreground'
          : 'inline-flex min-h-9 items-center gap-1.5 rounded-full border border-border bg-card px-3 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground'
      }
    >
      {done ? <CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> : <Circle className="h-3.5 w-3.5" aria-hidden />}
      {done ? '已完成' : '标记完成'}
    </button>
  )
}
