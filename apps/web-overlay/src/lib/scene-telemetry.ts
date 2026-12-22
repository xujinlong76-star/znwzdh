'use client'

import type { TelemetryEventKind } from './telemetry-contract'
import { getIdentity } from './identity'
import { readLocalUserSettings } from './user-settings'
import { getBrowserStorage, readRaw, readSessionRaw, writeRaw, writeSessionRaw } from './browser-storage'

/**
 * 场景工作流漏斗埋点 + 步骤完成进度（2026-12-16 战略落地线4）。
 *
 * 此前场景完成率埋点为零、进度无处存：用户照着 6 步做，做到哪一步、
 * 卡在哪一步、出站去用了哪个工具，产品侧一概不知，北极星「有效工具
 * 发现次数 ETD」无从计算。这里补四类事件（kind 词表单源在 core 契约）：
 * scene_start（分母）/ scene_step_done / scene_outbound / scene_favorite
 * （ETD = outbound + favorite，服务端按身份×场景×站点去重）。
 *
 * 进度只存本机 localStorage（与场景收藏同取舍）：不登录也能勾选，
 * 服务端只收匿名计数事件，不收「谁做到哪一步」的明细。
 * 身份剥离与 diy-telemetry 同口径：遥测开关关时不带身份只计匿名数。
 */

export const SCENE_TELEMETRY_KINDS = [
  'scene_start',
  'scene_tool_select',
  'scene_compare_view',
  'scene_step_done',
  'scene_outbound',
  'scene_favorite',
] as const satisfies readonly TelemetryEventKind[]

/**
 * 场景完成漏斗四步（2026-12-21，事件字典见
 * docs/strategy/scene-completion-funnel-20261221.md）：
 * 1 进入场景 scene_start（分母）；2 选工具 scene_tool_select（点步内工具标题）；
 * 3 看对比/平替 scene_compare_view（code=similar|graph）；4 完成发现
 * scene_outbound / scene_favorite（服务端 ETD 去重）。scene_step_done 是
 * 工作流进度信号，不进四步完成率分子。只带匿名场景/步骤/工具标识。 */

export type SceneTelemetryKind = (typeof SCENE_TELEMETRY_KINDS)[number]

export const SCENE_PROGRESS_STORAGE_KEY = 'navhub.sceneProgress.v1'
const SCENE_SESSION_KEY = 'navhub.sceneSession.v1'

/** sceneId -> 已完成步骤序号集合（升序去重） */
export type SceneProgress = Record<string, number[]>

function setOwn<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

/** 解析进度存储：坏数据当无进度，不让脏数据把场景页搞崩 */
export function parseSceneProgress(raw: string | null): SceneProgress {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: SceneProgress = {}
    for (const [id, steps] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(steps)) continue
      const clean = [...new Set(steps.filter((n): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 31))].sort((a, b) => a - b)
      if (clean.length > 0) setOwn(out, id, clean)
    }
    return out
  } catch {
    return {}
  }
}

function defaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? getBrowserStorage() : null
  } catch {
    return null
  }
}

export function loadSceneProgress(storage: Storage | null = defaultStorage()): SceneProgress {
  if (!storage) return {}
  try {
    return parseSceneProgress(readRaw(SCENE_PROGRESS_STORAGE_KEY, storage))
  } catch {
    return {}
  }
}

/** 切换某步完成态并落盘，返回切换后是否完成；落盘失败不影响本次返回 */
export function toggleSceneStep(
  sceneId: string,
  stepIndex: number,
  storage: Storage | null = defaultStorage(),
): boolean {
  const progress = loadSceneProgress(storage)
  const current = new Set((Object.hasOwn(progress, sceneId) ? progress[sceneId] : undefined) ?? [])
  const done = !current.has(stepIndex)
  if (done) current.add(stepIndex)
  else current.delete(stepIndex)
  setOwn(progress, sceneId, [...current].sort((a, b) => a - b))
  if (storage) {
    try {
      writeRaw(SCENE_PROGRESS_STORAGE_KEY, JSON.stringify(progress), storage)
    } catch {
      // 隐私模式/配额满：进度退化为本次会话内状态，不报错
    }
  }
  return done
}

/** 会话级标识（sessionStorage）：ETD 去重在无登录身份时靠它，关标签即失效 */
function sceneSessionId(): string | undefined {
  const existing = readSessionRaw(SCENE_SESSION_KEY)
  if (existing) return existing
  const uuid = globalThis.crypto?.randomUUID?.()
  const id = uuid ? 's-' + uuid : 's-' + Date.now().toString(36)
  writeSessionRaw(SCENE_SESSION_KEY, id)
  return id
}

/**
 * 上报一次场景漏斗事件。失败静默，绝不阻断点击/勾选本身。
 * @param kind 事件类型
 * @param sceneId 场景 id
 * @param extra 步骤序号 / 出站站点 id（有才带）
 */
export function trackSceneEvent(
  kind: SceneTelemetryKind,
  sceneId: string,
  extra?: { stepIndex?: number; siteId?: string; code?: 'similar' | 'graph' },
): void {
  if (typeof window === 'undefined') return
  let identity: string | undefined
  try {
    identity = readLocalUserSettings().telemetryEnabled ? getIdentity() : undefined
  } catch {
    identity = undefined
  }
  const sessionId = identity ? undefined : sceneSessionId()
  const body = JSON.stringify({
    kind,
    sceneId: sceneId.slice(0, 64),
    ...(extra?.stepIndex !== undefined ? { stepIndex: extra.stepIndex } : {}),
    ...(extra?.siteId ? { siteId: extra.siteId.slice(0, 128) } : {}),
    ...(extra?.code ? { code: extra.code } : {}),
    ...(identity ? { anonId: identity } : {}),
    ...(sessionId ? { sessionId } : {}),
  })
  try {
    void fetch('/api/hub/events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(identity ? { 'X-Navhub-Anon-Id': identity } : {}),
      },
      body,
      keepalive: true,
    }).catch(() => {
      // 埋点失败不冒泡：用户动作已经发生，这一层不改变任何事实
    })
  } catch {
    // 构造请求即失败（极端环境）：静默，与 diy-telemetry 同口径
  }
}
