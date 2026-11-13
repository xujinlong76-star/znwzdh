'use client'

/**
 * 用户中心概览（启动台，C 档激进简化）。
 *
 * 首屏只留：账号卡、5 个常用入口、成长迷你条、全中心搜索、全部功能入口。
 * 统计、个性化、同步健康、最近操作与分组入口已移到 /me/all；
 * 成长面板独立成 /me/growth，概览只留迷你条。
 * 偏好只在「设置与偏好」页（/me/settings，双 Tab）改，概览不写偏好。
 *
 * me-overview-settings-parity-guard.test.ts 锁死：localPrefs 初始化块与
 * settingsNotice/settingsError 两块横幅一字不许动。
 *
 * 固定文案（匿名 / 加载失败 / 登录状态无法确认）与 E2E 断言保持一致。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { Button } from '@/components/ui/button'
import { useFavorites } from '@/hooks/useFavorites'
import { useWatchlist } from '@/hooks/useWatchlist'
import { useMeOverview } from '@/hooks/use-me-overview'
import { getAnonId } from '@/lib/identity'
import { shouldUploadLocalSettingsFirst } from '@/lib/me-settings-save'
import type { MeOverview } from '@/lib/me-types'
import {
  CARD_DENSITY_OPTIONS,
  normalizeUserSettings,
  readLocalUserSettings,
  type UserSettingsModel,
} from '@/lib/user-settings'
import {
  GROWTH_UPDATED_EVENT,
  levelProgress,
  loadGrowthProfile,
  type GrowthProfile,
} from '@/lib/growth'
import { CenterPageHeader } from '@/components/user-center/center-page-header'
import { SectionState } from '@/components/user-center/section-state'
import { AccountCard } from '@/components/user-center/dashboard/account-card'
import { FiveEntryStrip } from '@/components/user-center/dashboard/five-entry-strip'
import { GrowthMiniStrip } from '@/components/user-center/dashboard/growth-mini-strip'
import { CenterSearch } from '@/components/user-center/center-search'
import { ArrowRight, CheckCircle2, RefreshCw, User } from 'lucide-react'

export function MeView({ initialOverview }: { initialOverview: MeOverview | null }) {
  const favorites = useFavorites()
  const watchlist = useWatchlist()
  const {
    state,
    overview,
    error,
    anonId,
    settingsNotice,
    settingsError,
    dismissSettingsNotice,
    reload,
    updateSettings,
  } = useMeOverview({ initialOverview })
  const [localPrefs, setLocalPrefs] = useState<UserSettingsModel>(() => {
    const local = readLocalUserSettings()
    const cloud = initialOverview?.settings ? normalizeUserSettings(initialOverview.settings) : null
    // 与 lib/me-settings-save 同一条判定：云端还没有这一行时，本机这一份才是用户真实的偏好，
    // 不能拿服务端默认值当「你的设置」显示（也不能写回本机）。
    return cloud && !shouldUploadLocalSettingsFirst(cloud, local) ? cloud : local
  })
  const [growthProfile, setGrowthProfile] = useState<GrowthProfile | null>(null)

  // 跨路由与跨 Tab 偏好总线监听
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return
    let bc: BroadcastChannel | null = null
    try {
      bc = new BroadcastChannel('navhub_settings_channel')
      bc.onmessage = (event) => {
        if (event.data && typeof event.data === 'object') {
          const normalized = normalizeUserSettings(event.data)
          setLocalPrefs(normalized)
          updateSettings(normalized)
        }
      }
    } catch {
      // 降级兜底
    }
    return () => {
      bc?.close()
    }
  }, [updateSettings])

  // 身份事件（合并 / 切换）触发的重取做 inflight 去重：
  // 合并完成的瞬间 merged + changed 两个事件几乎同时到达，不去重会连发两次 /api/me。
  const reloadInflight = useRef(false)
  const reloadOnce = useCallback(async () => {
    if (reloadInflight.current) return
    reloadInflight.current = true
    try {
      await reload()
    } finally {
      reloadInflight.current = false
    }
  }, [reload])

  useEffect(() => {
    const onMerged = () => void reloadOnce()
    window.addEventListener('navhub_identity_merged', onMerged)
    window.addEventListener('navhub_identity_changed', onMerged)
    return () => {
      window.removeEventListener('navhub_identity_merged', onMerged)
      window.removeEventListener('navhub_identity_changed', onMerged)
    }
  }, [reloadOnce])

  // 成长迷你条只读本机档案：不触发任何成长动作（赛季到访、新手链等信号
  // 只在成长页挂载时记）。
  useEffect(() => {
    const refreshGrowth = () => setGrowthProfile(loadGrowthProfile())
    refreshGrowth()
    window.addEventListener(GROWTH_UPDATED_EVENT, refreshGrowth)
    return () => window.removeEventListener(GROWTH_UPDATED_EVENT, refreshGrowth)
  }, [])

  const effectiveSettings = state === 'ready' && overview ? normalizeUserSettings(overview.settings) : localPrefs
  const displayAnonId = anonId || (state === 'anonymous' ? getAnonId() : '')
  const densityOpt = CARD_DENSITY_OPTIONS.find((o) => o.value === effectiveSettings.cardDensity)
  const densityLabel = densityOpt ? densityOpt.label.split(' (')[0] : '舒适'
  const growthLevel = growthProfile ? levelProgress(growthProfile.totalXp) : null
  const vaultLabel =
    state === 'ready' && overview ? (overview.vault ? '已初始化' : '数据与导出') : '本地数据'

  return (
    <Container as="main" id="main-content" className="space-y-5 pb-8 pt-3 sm:space-y-6 sm:pb-10 sm:pt-4">
      <CenterPageHeader
        title="用户中心"
        eyebrow="账户与数据"
        icon={User}
        description="常用入口与成长速览都在这里；统计、个性化与全部入口在「全部功能」页。"
        actions={
          <Button variant="outline" size="sm" className="w-full text-xs sm:w-auto" onClick={() => void reloadOnce()}>
            <RefreshCw className="mr-2 h-3.5 w-3.5" />
            刷新
          </Button>
        }
      />

      {settingsNotice && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-700 dark:text-emerald-300"
        >
          <span className="flex items-center gap-1.5 font-medium">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {settingsNotice}
          </span>
          <button
            type="button"
            onClick={() => dismissSettingsNotice()}
            className="text-[11px] underline underline-offset-2 opacity-80 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            知道了
          </button>
        </div>
      )}

      {settingsError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-800 dark:text-amber-200"
        >
          <span className="min-w-0 font-medium">{settingsError}</span>
          <Button variant="outline" size="sm" className="text-xs" onClick={() => void reloadOnce()}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden />
            重试同步
          </Button>
        </div>
      )}

      {state === 'loading' && (
        <SectionState variant="loading" rows={6} rowClassName="h-24" loadingLabel="正在加载用户中心" />
      )}

      {state === 'anonymous' && (
        <div className="space-y-4 sm:space-y-5">
          <AccountCard
            anonymous
            user={null}
            anonId={displayAnonId}
            favoritesCount={favorites.items.length}
          />
          <CenterSearch />
          <FiveEntryStrip
            favoritesCount={favorites.items.length}
            watchlistCount={watchlist.entries.length}
            growthLevel={growthLevel?.level ?? null}
            growthTitle={growthLevel?.title ?? null}
            densityLabel={densityLabel}
            vaultLabel={vaultLabel}
          />
          <GrowthMiniStrip profile={growthProfile} />
          <Link
            href="/me/all"
            className="group flex items-center justify-between gap-2 rounded-2xl border border-border/70 bg-card/60 px-4 py-3.5 text-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/40 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            <span>
              <span className="block font-semibold">全部功能</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">统计、个性化、同步健康、最近操作与全部入口</span>
            </span>
            <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground transition-all group-hover:translate-x-0.5 group-hover:text-primary" aria-hidden />
          </Link>
        </div>
      )}

      {state === 'error' && (
        <SectionState
          variant="error"
          title="用户中心加载失败"
          description={error ?? '网络或中枢暂时不可用，请稍后重试。这不代表你的数据被清空。'}
          onRetry={() => void reloadOnce()}
        />
      )}

      {state === 'ready' && overview && (
        <div className="space-y-4 sm:space-y-5">
          <AccountCard
            anonymous={false}
            user={overview.user}
            anonId={displayAnonId}
            favoritesCount={overview.counts.favorites}
          />
          <CenterSearch />
          <FiveEntryStrip
            favoritesCount={overview.counts.favorites}
            watchlistCount={watchlist.entries.length}
            growthLevel={growthLevel?.level ?? null}
            growthTitle={growthLevel?.title ?? null}
            densityLabel={densityLabel}
            vaultLabel={vaultLabel}
          />
          <GrowthMiniStrip profile={growthProfile} />
          <Link
            href="/me/all"
            className="group flex items-center justify-between gap-2 rounded-2xl border border-border/70 bg-card/60 px-4 py-3.5 text-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/40 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            <span>
              <span className="block font-semibold">全部功能</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">统计、个性化、同步健康、最近操作与全部入口</span>
            </span>
            <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground transition-all group-hover:translate-x-0.5 group-hover:text-primary" aria-hidden />
          </Link>
        </div>
      )}

      <Footer />
    </Container>
  )
}
