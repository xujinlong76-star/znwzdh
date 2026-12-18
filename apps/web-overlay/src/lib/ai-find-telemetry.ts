'use client'

import type { TelemetryEventKind } from './telemetry-contract'
import { getIdentity } from './identity'
import { readLocalUserSettings } from './user-settings'
import { readSessionRaw, writeSessionRaw } from './browser-storage'

/**
 * AI 找站漏斗分母埋点（2026-12-16 战略轮次9）。
 *
 * 此前 ai-find 零埋点：请求量、mode 分布（ai/local/none）、推荐点击
 * 全部无分母，核心指标「有效工具发现次数」在找站入口不可计算，
 * 任务意图搜索（P0）的好坏只能靠感觉。这里补分母事件 ai_find_query：
 * outcome 记成败（success=有推荐 / empty=mode none 无推荐 / failed=请求失败），
 * code 记 mode（ai/local/none），sceneId 记场景包来源（有才带）。
 * 分子复用 click 事件 + source=ai_find 归因（SiteCard 出站时带），
 * 不另设出站 kind，避免与 visit_count 联动重复计数。
 *
 * 隐私口径：不带查询原文（任务描述可能含个人信息），只带结果形态；
 * 身份剥离与 scene-telemetry 同口径：遥测开关关时不带身份只计匿名数，
 * 无身份时用会话级 sessionId 供去重，关标签即失效。
 */

export const AI_FIND_QUERY_KIND = 'ai_find_query' satisfies TelemetryEventKind

export type AiFindMode = 'ai' | 'local' | 'none'
export type AiFindOutcome = 'success' | 'empty' | 'failed'

const AI_FIND_SESSION_KEY = 'navhub.aiFindSession.v1'

/** 纯函数：由找站响应形态推出漏斗 outcome（有推荐/步骤才算 success） */
export function aiFindOutcomeOf(body: {
  mode?: string
  recommendations?: unknown[]
  steps?: Array<{ sites?: unknown[] }>
}): AiFindOutcome {
  const recs = Array.isArray(body.recommendations) ? body.recommendations.length : 0
  const stepSites = Array.isArray(body.steps)
    ? body.steps.reduce((n, s) => n + (Array.isArray(s?.sites) ? s.sites.length : 0), 0)
    : 0
  return recs + stepSites > 0 ? 'success' : 'empty'
}

/** 纯函数：mode 收敛到有界枚举，脏值不进事件字典 */
export function aiFindModeOf(mode: unknown): AiFindMode | undefined {
  return mode === 'ai' || mode === 'local' || mode === 'none' ? mode : undefined
}

function aiFindSessionId(): string | undefined {
  const existing = readSessionRaw(AI_FIND_SESSION_KEY)
  if (existing) return existing
  const uuid = globalThis.crypto?.randomUUID?.()
  const id = uuid ? 's-' + uuid : 's-' + Date.now().toString(36)
  writeSessionRaw(AI_FIND_SESSION_KEY, id)
  return id
}

/**
 * 上报一次 AI 找站查询（分母）。失败静默，绝不阻断找站本身。
 * @param outcome 成败形态
 * @param extra mode 与场景来源（有才带）
 */
export function trackAiFindQuery(
  outcome: AiFindOutcome,
  extra?: { mode?: AiFindMode; sceneId?: string },
): void {
  if (typeof window === 'undefined') return
  let identity: string | undefined
  try {
    identity = readLocalUserSettings().telemetryEnabled ? getIdentity() : undefined
  } catch {
    identity = undefined
  }
  const sessionId = identity ? undefined : aiFindSessionId()
  const body = JSON.stringify({
    kind: AI_FIND_QUERY_KIND,
    outcome,
    ...(extra?.mode ? { code: extra.mode } : {}),
    ...(extra?.sceneId ? { sceneId: extra.sceneId.slice(0, 64) } : {}),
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
      // 埋点失败不冒泡：找站结果已经展示，这一层不改变任何事实
    })
  } catch {
    // 构造请求即失败（极端环境）：静默，与 scene-telemetry 同口径
  }
}
