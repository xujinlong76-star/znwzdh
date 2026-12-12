'use client'

/**
 * /me 概览页接线（ISSUE-1）：OverviewPage 真正挂进 /me 路由。
 *
 * 四态语义不变（useMeOverview 的 loading / anonymous / ready / error）：
 * - ready（有 overview 且 user 非空）→ 渲染 OverviewPage（它自带 UserCenterShell）；
 * - 其余三态 → 渲染 AppUserCenterShell + MeView（原有四态 UI 原样保留，
 *   含匿名态资产卡、加载骨架与错误重试）。
 * 两条分支各带恰好一个壳层，绝不嵌套双顶栏。
 *
 * 安全附加数据（ready 后才取，与 session-devices-panel / data-safety-card
 * 同端点）：GET /api/me/sessions 取 devices 长度，GET /api/me/safety 取
 * lastExport.at；任一失败按 0 台 / 未备份回落（列表为空不是故障，见
 * session-devices-panel 的口径），不阻塞概览渲染。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { AppUserCenterShell } from '@/components/user-center/user-center-shell'
import { SectionState } from '@/components/user-center/section-state'
import { MeView } from './me-view'
import { OverviewPage } from '@/components/overview/OverviewPage'
import type { OverviewPageData } from '@/components/overview/overview.types'
import {
  buildOverviewPageData,
  formatShanghaiMinute,
  readGrowthProfileSafe,
  readWorkspaceWidgetCount,
} from '@/components/overview/overview-adapter'
import { useMeOverview } from '@/hooks/use-me-overview'
import type { MeOverview } from '@/lib/me-types'
import { shouldUploadLocalSettingsFirst } from '@/lib/me-settings-save'
import { normalizeUserSettings, readLocalUserSettings } from '@/lib/user-settings'
import { GROWTH_UPDATED_EVENT, type GrowthProfile } from '@/lib/growth'
import { readSearchAiMode } from '@/lib/search-ai-mode'
import { onStorageChange } from '@/lib/browser-storage'

interface SecurityExtras {
  activeDevices: number
  lastBackupAt: string | null
}

async function fetchSecurityExtras(): Promise<SecurityExtras> {
  const fallback: SecurityExtras = { activeDevices: 0, lastBackupAt: null }
  try {
    const [sessionsRes, safetyRes] = await Promise.all([
      fetch('/api/me/sessions', { cache: 'no-store', signal: AbortSignal.timeout(8000) }),
      fetch('/api/me/safety', { cache: 'no-store', signal: AbortSignal.timeout(8000) }),
    ])
    if (sessionsRes.ok) {
      const data = (await sessionsRes.json().catch(() => {
        // 响应体不是合法 JSON 时按无数据回落：上方已按 null 分支处理，不因此中断概览加载
        return null
      })) as { devices?: unknown } | null
      if (data && Array.isArray(data.devices)) fallback.activeDevices = data.devices.length
    }
    if (safetyRes.ok) {
      const data = (await safetyRes.json().catch(() => {
        // 响应体不是合法 JSON 时按无数据回落：上方已按 null 分支处理，不因此中断概览加载
        return null
      })) as {
        lastExport?: { at?: unknown } | null
      } | null
      fallback.lastBackupAt = formatShanghaiMinute(
        typeof data?.lastExport?.at === 'number' ? data.lastExport.at : null,
      )
    }
    return fallback
  } catch {
    return fallback
  }
}

export function MeOverviewView({
  initialOverview,
  initialAnonymous = false,
}: {
  initialOverview: MeOverview | null
  /** 服务端已确认无会话：首帧直接 anonymous，不打会话端点（透传 useMeOverview/MeView） */
  initialAnonymous?: boolean
}) {
  const { state, overview, reload } = useMeOverview({ initialOverview, initialAnonymous })
  const [userNullReloads, setUserNullReloads] = useState(0)
  const [growth, setGrowth] = useState<GrowthProfile | null>(null)
  const [widgetsCount, setWidgetsCount] = useState(0)
  const [aiSearch, setAiSearch] = useState(false)
  const [security, setSecurity] = useState<SecurityExtras | null>(null)

  // 服务端注入的概览可能 user 为 null（中枢按服务端身份解析不到用户行，
  // 如 E2E 管理员旁路身份；fetchMeOverview 的 isOverview 只校验
  // identity/counts/settings，不校验 user）。更关键的是时序：用户行由根布局
  // SessionSync 的 POST /api/me/sync + /api/me/merge 在水合后才建出来，
  // 早到的自取会扑空（实测：首取 user 为 null，合并后才有真用户）。
  // ready 但无 user 时有界补取（最多 3 次），三个触发源：
  //  (1) 立即补取一次（注入已过期、行其实在的情况）；
  //  (2) SessionSync 的 navhub_identity_merged / navhub_identity_changed
  //      事件——合并完成即用户行出现，是精确信号；
  //  (3) 2.5s 兜底定时补取（事件在监听挂载前已发出的情况）。
  // 次数耗尽仍无 user 才回落旧 UI；匿名态（initialOverview 为 null）
  // 不满足 ready 条件，不会误触发；常规已登录用户注入即带 user，全程不触发。
  const MAX_USER_NULL_RELOADS = 3
  const userNullReloadsRef = useRef(0)
  const triggerUserReload = useCallback(() => {
    if (userNullReloadsRef.current >= MAX_USER_NULL_RELOADS) return
    userNullReloadsRef.current += 1
    setUserNullReloads(userNullReloadsRef.current)
    void reload()
  }, [reload])
  const awaitingUser =
    state === 'ready' && overview !== null && !overview.user && userNullReloads < MAX_USER_NULL_RELOADS

  useEffect(() => {
    if (!awaitingUser || userNullReloads !== 0) return
    triggerUserReload()
  }, [awaitingUser, userNullReloads, triggerUserReload])

  useEffect(() => {
    if (!awaitingUser) return
    const onIdentity = () => triggerUserReload()
    window.addEventListener('navhub_identity_merged', onIdentity)
    window.addEventListener('navhub_identity_changed', onIdentity)
    return () => {
      window.removeEventListener('navhub_identity_merged', onIdentity)
      window.removeEventListener('navhub_identity_changed', onIdentity)
    }
  }, [awaitingUser, triggerUserReload])

  useEffect(() => {
    if (!awaitingUser || userNullReloads === 0) return
    const timer = window.setTimeout(triggerUserReload, 2500)
    return () => window.clearTimeout(timer)
  }, [awaitingUser, userNullReloads, triggerUserReload])

  // 本机成长档案 + 工作台模块数 + AI 模式记忆：与 GrowthBanner 同一刷新范式
  // （GROWTH_UPDATED_EVENT / storage / 工作台更新事件即时刷新）。
  useEffect(() => {
    const refresh = () => {
      setGrowth(readGrowthProfileSafe())
      setWidgetsCount(readWorkspaceWidgetCount())
      setAiSearch(readSearchAiMode())
    }
    refresh()
    window.addEventListener(GROWTH_UPDATED_EVENT, refresh)
    const offStorageChange = onStorageChange(refresh)
    window.addEventListener('navhub_workbench_updated', refresh)
    return () => {
      window.removeEventListener(GROWTH_UPDATED_EVENT, refresh)
      offStorageChange()
      window.removeEventListener('navhub_workbench_updated', refresh)
    }
  }, [])

  // 安全附加数据只在 ready 后取；身份变化（overview.identity 变）重取。
  const overviewIdentity = overview?.identity
  useEffect(() => {
    if (state !== 'ready' || !overview) return
    let cancelled = false
    setSecurity(null)
    void fetchSecurityExtras().then((extras) => {
      if (!cancelled) setSecurity(extras)
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, overviewIdentity])

  // 正在等用户行出现（补取飞行中或等合并事件）：给壳内骨架，不挂旧 MeView，
  // 避免旧 UI 闪现一次再切概览页。
  if (awaitingUser || (userNullReloads > 0 && state === 'loading')) {
    return (
      <AppUserCenterShell>
        <SectionState variant="loading" rows={6} rowClassName="h-24" loadingLabel="正在加载用户中心" />
      </AppUserCenterShell>
    )
  }

  if (state === 'ready' && overview) {
    // 安全附加数据未回落前先给壳内骨架，避免卡片数字闪 0。
    if (security === null) {
      return (
        <AppUserCenterShell>
          <SectionState variant="loading" rows={6} rowClassName="h-24" loadingLabel="正在加载用户中心" />
        </AppUserCenterShell>
      )
    }
    // 有效偏好口径与 MeView 一致：云端 settings 与本机 settings 按
    // shouldUploadLocalSettingsFirst 取胜者。
    const effectiveSettings = (() => {
      const local = readLocalUserSettings()
      const cloud = normalizeUserSettings(overview.settings)
      return shouldUploadLocalSettingsFirst(cloud, local) ? local : cloud
    })()
    const data: OverviewPageData | null = buildOverviewPageData({
      overview,
      growth,
      workspaceWidgetsCount: widgetsCount,
      aiSearchEnabled: aiSearch,
      themePreference: effectiveSettings.themePreference,
      activeDevices: security.activeDevices,
      lastBackupAt: security.lastBackupAt,
    })
    if (data) return <OverviewPage data={data} />
    // user 为空的 ready 态（理论上不应出现）：回落到原有四态 UI，不谎称匿名。
  }

  return (
    <AppUserCenterShell>
      <MeView initialOverview={initialOverview} initialAnonymous={initialAnonymous} />
    </AppUserCenterShell>
  )
}
