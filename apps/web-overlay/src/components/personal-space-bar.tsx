'use client'

/**
 * A2 个人起始页·多空间条（Arc/Dia Spaces 风格，傻瓜式一键切换）。
 *
 * - 懒加载（ssr: false），不进首页匿名 SSR HTML / 公共缓存；
 * - 访客免登录本地优先可用（`navhub.personalSpaces.v1`），登录后自动与账号键
 *   （`navhub.personalSpaces.u.<userId>.v1`）无损合并并复用 `syncFavoritesBatch` 同步；
 * - 四空间：工作 / 学习 / 生活 / 长辈（长辈默认 20px 特大字 + 高对比适老 + 44px 触控）；
 * - 书签导入纯本地解析（`importBookmarksIntoSpace`），隐私链接绝不出端，写前必生成可回滚快照；
 * - 严格使用语义 Token（0 裸色板），图标统一直角 `rounded-none` + 白底，品牌统一 `58q8`。
 */
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import Link from 'next/link'
import {
  Bookmark,
  Briefcase,
  Check,
  ChevronDown,
  Clock,
  CloudUpload,
  Globe,
  GraduationCap,
  HeartHandshake,
  Home,
  Layers,
  Lock,
  RotateCcw,
  ShieldCheck,
  Star,
  Trash2,
  Upload,
  type LucideIcon,
} from 'lucide-react'
import { SiteFavicon } from '@/components/site-favicon'
import {
  PERSONAL_SPACE_IDS,
  PERSONAL_SPACE_PRESETS,
  PERSONAL_SPACES_GUEST_KEY,
  PERSONAL_SPACE_SYNC_VERSION_KEY,
  buildSpaceSyncOps,
  clearSpaceData,
  createDefaultPersonalSpacesState,
  importBookmarksIntoSpace,
  mergeGuestSpacesIntoAccount,
  orderSpacePins,
  parsePersonalSpacesState,
  personalSpacesCorruptBackupKey,
  recordSpaceVisit,
  resolvePersonalSpaceStorageKey,
  rollbackLastSpaceImport,
  setActiveSpace,
  toggleSpaceFavorite,
  updateSpacePreferences,
  type PersonalSpaceId,
  type PersonalSpacesState,
  type SpaceImportSnapshot,
} from '@/lib/personal-spaces'
import {
  FONT_SIZE_LABEL,
  FONT_SIZE_STORAGE_KEY,
  applyFontSizeLevel,
  type FontSizeLevel,
} from '@/lib/font-size'
import { setElderMode } from '@/lib/elder-mode'
import type { AccentColor } from '@/lib/modular/home-diy-storage'
import { readRaw, removeRaw, writeRaw } from '@/lib/browser-storage'
import { getIdentity, isLoggedIn } from '@/lib/identity'
import { recordOfflineVisit } from '@/lib/offline-recent'
import { syncFavoritesBatch } from '@/lib/navhub-api/favorites'
import { safeHref } from '@/lib/safe-url'
import { cn } from '@/lib/utils'

const SPACE_ICONS: Record<PersonalSpaceId, LucideIcon> = {
  work: Briefcase,
  study: GraduationCap,
  life: Home,
  elder: HeartHandshake,
}

const ACCENT_SWATCHES: readonly { id: AccentColor; label: string; color: string }[] = [
  { id: 'default', label: '经典', color: 'hsl(var(--foreground))' },
  { id: 'violet', label: '靛紫', color: 'hsl(262 83% 58%)' },
  { id: 'emerald', label: '翠绿', color: 'hsl(152 69% 38%)' },
  { id: 'amber', label: '琥珀', color: 'hsl(38 92% 46%)' },
  { id: 'rose', label: '绛红', color: 'hsl(346 77% 50%)' },
]

function applySpaceAppearance(space: { fontSize: FontSizeLevel; accent: AccentColor; elderMode: boolean }): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  if (space.elderMode) {
    setElderMode(true)
  } else {
    setElderMode(false)
    applyFontSizeLevel(space.fontSize, root)
    try {
      writeRaw(FONT_SIZE_STORAGE_KEY, space.fontSize)
    } catch {
      // 存储受限时仍保持本次会话生效
    }
  }
  if (space.accent === 'default') root.removeAttribute('data-accent')
  else root.setAttribute('data-accent', space.accent)
}

export function PersonalSpaceBar() {
  const [state, setState] = useState<PersonalSpacesState>(() => createDefaultPersonalSpacesState())
  const [storageKey, setStorageKey] = useState<string>(PERSONAL_SPACES_GUEST_KEY)
  const [loggedIn, setLoggedIn] = useState(false)
  const [corruptLocked, setCorruptLocked] = useState(false)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [lastSnapshot, setLastSnapshot] = useState<SpaceImportSnapshot | null>(null)
  const [hydrated, setHydrated] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    try {
      const signedIn = isLoggedIn()
      const uid = signedIn ? getIdentity() : null
      const resolvedKey = resolvePersonalSpaceStorageKey(uid)
      setLoggedIn(signedIn)
      setStorageKey(resolvedKey)

      const guestParsed = parsePersonalSpacesState(readRaw(PERSONAL_SPACES_GUEST_KEY))
      if (resolvedKey !== PERSONAL_SPACES_GUEST_KEY) {
        const accountParsed = parsePersonalSpacesState(readRaw(resolvedKey))
        if (accountParsed.corrupt) {
          setCorruptLocked(true)
          setStatusMessage('账号本地空间数据读不出来，已暂停覆盖写入，原数据仍在浏览器内。')
          setHydrated(true)
          return
        }
        const merged = guestParsed.corrupt
          ? accountParsed.state
          : mergeGuestSpacesIntoAccount(guestParsed.state, accountParsed.state)
        setState(merged)
        applySpaceAppearance(merged.spaces[merged.activeSpace])
        writeRaw(resolvedKey, JSON.stringify(merged))
      } else {
        if (guestParsed.corrupt) {
          setCorruptLocked(true)
          setStatusMessage('本地空间数据读不出来，已暂停覆盖写入；可点「管理」备份后重置。')
          setHydrated(true)
          return
        }
        setState(guestParsed.state)
        applySpaceAppearance(guestParsed.state.spaces[guestParsed.state.activeSpace])
      }
    } catch {
      // 隐私模式 / 存储不可用时退回内存态，访客仍可正常使用
    }
    setHydrated(true)
  }, [])

  const persistState = (next: PersonalSpacesState) => {
    setState(next)
    if (corruptLocked) return
    try {
      writeRaw(storageKey, JSON.stringify(next))
    } catch {
      setStatusMessage('浏览器存储已满或受限，当前改动仅在本页内存中生效。')
    }
  }

  const activeId = state.activeSpace
  const activePreset = PERSONAL_SPACE_PRESETS[activeId]
  const activeData = state.spaces[activeId]
  const isElder = activeData.elderMode

  const displayPins = useMemo(() => {
    const presetCards = activePreset.defaultPins.map((p) => ({
      id: p.id,
      title: p.title,
      href: p.href,
      host: p.host,
      icon: p.icon as string | undefined,
      localOnly: false,
      isCustom: false,
    }))
    const customCards = activeData.customPins.map((c) => ({
      id: c.id,
      title: c.title,
      href: c.href,
      host: (() => { try { return new URL(c.href).hostname } catch { return '' } })(),
      icon: undefined as string | undefined,
      localOnly: c.localOnly,
      isCustom: true,
    }))
    const pinned = [...presetCards, ...customCards].filter((pin) => activeData.pinnedIds.includes(pin.id))
    return orderSpacePins(pinned, activeData.domesticFirst)
  }, [activePreset.defaultPins, activeData.customPins, activeData.pinnedIds, activeData.domesticFirst])

  const handleSelectSpace = (id: PersonalSpaceId) => {
    const next = setActiveSpace(state, id)
    persistState(next)
    setConfirmClear(false)
    setStatusMessage(null)
    if (hydrated) applySpaceAppearance(next.spaces[id])
  }

  const handleTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
    const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    const idx = tabs.findIndex((t) => t === document.activeElement)
    if (idx === -1 || tabs.length === 0) return
    e.preventDefault()
    const nextIdx =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? tabs.length - 1
          : e.key === 'ArrowRight'
            ? (idx + 1) % tabs.length
            : (idx - 1 + tabs.length) % tabs.length
    tabs[nextIdx]?.focus()
    tabs[nextIdx]?.click()
  }

  const handleToggleFav = (siteId: string) => {
    const next = toggleSpaceFavorite(state, activeId, siteId)
    persistState(next)
  }

  const handlePinVisit = (pin: { id: string; title: string; href: string; icon?: string; localOnly: boolean }) => {
    const next = recordSpaceVisit(state, activeId, {
      id: pin.id,
      title: pin.title,
      href: pin.href,
      icon: pin.icon ?? null,
    })
    persistState(next)
    // 复用既有 visitStats 统计通道；隐私拦截链接绝不写入共享历史或上报
    if (!pin.localOnly) {
      recordOfflineVisit({ id: pin.id, title: pin.title, href: pin.href, icon: pin.icon ?? null })
    }
  }

  const handleFontSize = (fontSize: FontSizeLevel) => {
    const elderMode = fontSize === 'xlarge' && activeId === 'elder' ? true : false
    const next = updateSpacePreferences(state, activeId, { fontSize, elderMode })
    persistState(next)
    applySpaceAppearance(next.spaces[activeId])
  }

  const handleAccent = (accent: AccentColor) => {
    const next = updateSpacePreferences(state, activeId, { accent })
    persistState(next)
    applySpaceAppearance(next.spaces[activeId])
  }

  const handleToggleDomesticFirst = () => {
    const next = updateSpacePreferences(state, activeId, { domesticFirst: !activeData.domesticFirst })
    persistState(next)
  }

  const handleBookmarkFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (file.size > 10 * 1024 * 1024) {
      setStatusMessage('书签文件超过 10MB 上限，请拆分后导入（全程纯本地解析，不会上传）。')
      return
    }
    try {
      const html = await file.text()
      const res = importBookmarksIntoSpace(state, activeId, html)
      if (res.addedCount === 0) {
        setStatusMessage(
          res.skippedDuplicateCount > 0
            ? `已全部存在（跳过 ${res.skippedDuplicateCount} 条重复书签）。`
            : '未在文件中解析到有效 http/https 书签链接。',
        )
        return
      }
      setLastSnapshot(res.snapshot)
      persistState(res.state)
      setStatusMessage(
        `纯本地解析完成：新增 ${res.addedCount} 条（公开可同步 ${res.publicCount}，隐私锁定仅本机 ${res.privacyLockedCount}，跳过重复 ${res.skippedDuplicateCount}），已打导入前回滚快照。`,
      )
    } catch {
      setStatusMessage('读取书签文件失败，原空间数据未做任何改动。')
    }
  }

  const handleRollbackImport = () => {
    if (!lastSnapshot) return
    const restored = rollbackLastSpaceImport(state, lastSnapshot)
    persistState(restored)
    setLastSnapshot(null)
    setStatusMessage('已回滚至本次书签导入前的空间快照。')
  }

  const handleSyncCloud = async () => {
    if (!loggedIn || syncing) return
    const ops = buildSpaceSyncOps(state, activeId)
    if (ops.length === 0) {
      setStatusMessage('本空间暂无可同步的非私密收藏（隐私锁定链接不会出端）。')
      return
    }
    setSyncing(true)
    try {
      const prevVer = Number(readRaw(PERSONAL_SPACE_SYNC_VERSION_KEY) ?? '0') || 0
      const payload = await syncFavoritesBatch(ops, prevVer)
      if (!payload) {
        setStatusMessage('同步请求暂不可用，数据已安全保留在本机。')
      } else {
        writeRaw(PERSONAL_SPACE_SYNC_VERSION_KEY, String(payload.version ?? prevVer))
        setStatusMessage(`已同步 ${payload.applied} 条非私密收藏到账号云端（隐私链接未出端）。`)
      }
    } catch {
      setStatusMessage('同步失败，数据仍保留在本地，可稍后重试。')
    } finally {
      setSyncing(false)
    }
  }

  const handleClearCurrentSpace = () => {
    if (corruptLocked) {
      try {
        const raw = readRaw(storageKey)
        if (raw) writeRaw(personalSpacesCorruptBackupKey(storageKey, Date.now()), raw)
        removeRaw(storageKey)
        setCorruptLocked(false)
      } catch {
        // ignore
      }
    }
    const next = clearSpaceData(state, activeId)
    persistState(next)
    setConfirmClear(false)
    setLastSnapshot(null)
    if (hydrated) applySpaceAppearance(next.spaces[activeId])
    setStatusMessage(`已清除「${activePreset.label}」空间的本机收藏、记录与偏好（其他空间不受影响）。`)
  }

  return (
    <section
      aria-label="58q8 个人起始页多空间"
      data-testid="personal-space-bar"
      data-active-space={activeId}
      data-elder-surface={isElder ? 'on' : 'off'}
      className={cn(
        'mb-2.5 rounded-xl border bg-card p-3 sm:p-4 space-y-3 transition-colors',
        isElder ? 'border-2 border-foreground text-base' : 'border-border',
      )}
    >
      {/* 顶栏：4 空间一键切换 + 极简管理开关 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="切换个人空间"
          onKeyDown={handleTabKeyDown}
          className="flex flex-wrap items-center gap-1.5"
        >
          {PERSONAL_SPACE_IDS.map((id) => {
            const preset = PERSONAL_SPACE_PRESETS[id]
            const Icon = SPACE_ICONS[id]
            const active = id === activeId
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                data-testid={`space-tab-${id}`}
                onClick={() => handleSelectSpace(id)}
                className={cn(
                  'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  isElder ? 'min-h-12 text-base px-4' : 'min-h-11 sm:min-h-9 text-xs sm:text-sm',
                  active
                    ? 'border-primary bg-primary text-primary-foreground'
                    : isElder
                      ? 'border-border-strong bg-background text-foreground hover:border-primary'
                      : 'border-border bg-background text-foreground hover:border-primary/50 hover:bg-muted/60',
                )}
              >
                <Icon className={cn(isElder ? 'h-5 w-5' : 'h-4 w-4', 'shrink-0')} aria-hidden="true" />
                <span>{preset.label}</span>
              </button>
            )
          })}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="space-domestic-toggle"
            aria-pressed={activeData.domesticFirst}
            onClick={handleToggleDomesticFirst}
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors cursor-pointer',
              isElder ? 'min-h-11 text-sm' : 'min-h-11 sm:min-h-8',
              activeData.domesticFirst
                ? 'border-success/30 bg-success/10 text-success-foreground'
                : 'border-border bg-background text-muted-foreground hover:text-foreground',
            )}
          >
            <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{activeData.domesticFirst ? '本国优先' : '全球均衡'}</span>
          </button>

          <button
            type="button"
            data-testid="space-manage-toggle"
            aria-expanded={toolsOpen}
            onClick={() => setToolsOpen((prev) => !prev)}
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-lg border border-border-strong bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary/50 cursor-pointer',
              isElder ? 'min-h-11 text-sm' : 'min-h-11 sm:min-h-8',
            )}
          >
            <span>管理</span>
            <ChevronDown
              className={cn('h-3.5 w-3.5 transition-transform', toolsOpen && 'rotate-180')}
              aria-hidden="true"
            />
          </button>
        </div>
      </div>

      {/* 空间说明 + 身份同步提示 */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <p className={cn('min-w-0', isElder && 'text-sm font-medium text-foreground')}>
          {activePreset.description}
        </p>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-sm border border-border bg-secondary/70 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
          <ShieldCheck className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          <span>{loggedIn ? '已登录 · 可同步非私密收藏' : '访客本地保存 · 免登录可用'}</span>
        </span>
      </div>

      {statusMessage && (
        <p
          role="status"
          data-testid="space-status-note"
          className="rounded-lg border border-info/30 bg-info/10 px-3 py-1.5 text-xs text-info-foreground"
        >
          {statusMessage}
        </p>
      )}

      {/* 当前空间置顶快拨网格（图标直角 rounded-none + 白底兜底，支持本空间收藏切换） */}
      <div
        role="tabpanel"
        aria-label={`${activePreset.label}空间置顶快拨`}
        data-testid="space-pins-grid"
        className={cn(
          'grid gap-2',
          isElder ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3' : 'grid-cols-1 sm:grid-cols-3 lg:grid-cols-6',
        )}
      >
        {displayPins.map((pin) => {
          const isFav = activeData.favoriteIds.includes(pin.id)
          const isExternal = /^https?:\/\//i.test(pin.href)
          return (
            <div
              key={pin.id}
              data-testid={`space-pin-${pin.id}`}
              className={cn(
                'group flex min-w-0 items-center gap-2 rounded-lg border bg-background p-2 transition-colors hover:border-primary/60',
                isElder ? 'min-h-[60px] border-border-strong p-3' : 'min-h-[52px] border-border',
              )}
            >
              <a
                href={safeHref(pin.href)}
                target={isExternal ? '_blank' : undefined}
                rel={isExternal ? 'noopener noreferrer nofollow' : undefined}
                onClick={() => handlePinVisit(pin)}
                className="flex min-w-0 flex-1 items-center gap-2"
              >
                <span
                  className={cn(
                    'flex shrink-0 items-center justify-center overflow-hidden rounded-none border border-border/70 bg-white',
                    isElder ? 'h-9 w-9' : 'h-7 w-7',
                  )}
                >
                  {pin.icon ? (
                    <SiteFavicon
                      title={pin.title}
                      url={pin.host ? `https://${pin.host}` : undefined}
                      icon={pin.icon}
                      className={cn('rounded-none object-contain', isElder ? 'h-7 w-7' : 'h-5 w-5')}
                    />
                  ) : (
                    <Bookmark className="h-4 w-4 text-primary" aria-hidden="true" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      'block truncate font-semibold text-foreground group-hover:text-link',
                      isElder ? 'text-base' : 'text-xs sm:text-sm',
                    )}
                  >
                    {pin.title}
                  </span>
                  {pin.localOnly && (
                    <span className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground">
                      <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                      仅本机
                    </span>
                  )}
                </span>
              </a>
              <button
                type="button"
                data-testid={`space-fav-${pin.id}`}
                aria-label={isFav ? `取消本空间收藏 ${pin.title}` : `收藏到${activePreset.label}空间 ${pin.title}`}
                aria-pressed={isFav}
                onClick={() => handleToggleFav(pin.id)}
                className={cn(
                  'inline-flex shrink-0 items-center justify-center rounded-md transition-colors cursor-pointer hover:bg-muted',
                  isElder ? 'h-11 w-11' : 'h-11 w-11 sm:h-7 sm:w-7',
                  isFav ? 'text-pinned-foreground' : 'text-muted-foreground',
                )}
              >
                <Star className={cn('h-4 w-4', isFav && 'fill-current')} aria-hidden="true" />
              </button>
            </div>
          )
        })}
      </div>

      {/* 本空间场景包入口 + 独立最近访问/收藏计数 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
            <Layers className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
            场景包：
          </span>
          {activePreset.sceneLinks.map((sc) => (
            <Link
              key={sc.href}
              href={safeHref(sc.href)}
              prefetch={false}
              className={cn(
                'inline-flex shrink-0 items-center rounded-full border border-border bg-background px-2.5 font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary',
                isElder ? 'min-h-11 text-sm' : 'min-h-11 sm:min-h-7 text-xs',
              )}
            >
              {sc.label}
            </Link>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground" data-testid="space-stats">
          <span className="inline-flex items-center gap-1">
            <Star className="h-3 w-3" aria-hidden="true" />
            本空间收藏 {activeData.favoriteIds.length}
          </span>
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3 w-3" aria-hidden="true" />
            最近访问 {activeData.recentVisits.length}
          </span>
        </div>
      </div>

      {/* 独立最近访问芯片（仅在当前空间有真实点击记录时展示） */}
      {activeData.recentVisits.length > 0 && (
        <div
          data-testid="space-recent-strip"
          className="flex flex-wrap items-center gap-1.5 text-xs"
        >
          <span className="text-[11px] text-muted-foreground">最近：</span>
          {activeData.recentVisits.slice(0, 5).map((v) => (
            <a
              key={v.id}
              href={safeHref(v.href)}
              className="inline-flex min-h-11 sm:min-h-7 max-w-[160px] items-center truncate rounded-md border border-border bg-secondary/50 px-2 text-xs text-foreground hover:border-primary/50 hover:text-primary"
            >
              {v.title}
            </a>
          ))}
        </div>
      )}

      {/* 折叠管理面板：字号 / 皮肤 / 书签纯本地导入 / 云同步 / 一键清除 / 隐私说明 */}
      {toolsOpen && (
        <div
          data-testid="space-manage-panel"
          className="space-y-3 rounded-lg border border-border bg-background p-3 text-xs"
        >
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            {/* 字号记忆 */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-muted-foreground">本空间字号：</span>
              {(['standard', 'large', 'xlarge'] as FontSizeLevel[]).map((level) => (
                <button
                  key={level}
                  type="button"
                  data-testid={`space-font-${level}`}
                  aria-pressed={activeData.fontSize === level}
                  onClick={() => handleFontSize(level)}
                  className={cn(
                    'inline-flex min-h-11 sm:min-h-7 items-center rounded-md border px-2.5 font-medium transition-colors cursor-pointer',
                    activeData.fontSize === level
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-card text-foreground hover:border-primary/50',
                  )}
                >
                  {FONT_SIZE_LABEL[level]}
                </button>
              ))}
            </div>

            {/* 皮肤强调色记忆 */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-muted-foreground">本空间皮肤：</span>
              {ACCENT_SWATCHES.map((sw) => (
                <button
                  key={sw.id}
                  type="button"
                  aria-label={`${sw.label}强调色`}
                  aria-pressed={activeData.accent === sw.id}
                  onClick={() => handleAccent(sw.id)}
                  className={cn(
                    'inline-flex min-h-11 sm:min-h-7 items-center gap-1.5 rounded-md border px-2 font-medium cursor-pointer',
                    activeData.accent === sw.id
                      ? 'border-primary bg-secondary text-foreground'
                      : 'border-border bg-card text-muted-foreground hover:text-foreground',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="h-3 w-3 rounded-sm border border-border/60"
                    style={{ backgroundColor: sw.color }}
                  />
                  <span>{sw.label}</span>
                  {activeData.accent === sw.id && <Check className="h-3 w-3 text-primary" aria-hidden="true" />}
                </button>
              ))}
            </div>
          </div>

          {/* 书签本地导入 / 登录同步 / 清除本空间 */}
          <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-2.5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".html,.htm,text/html"
              onChange={handleBookmarkFile}
              className="hidden"
              data-testid="space-bookmark-file-input"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              data-testid="space-bookmark-import-btn"
              className="inline-flex min-h-11 sm:min-h-8 items-center gap-1.5 rounded-lg border border-border-strong bg-card px-3 font-medium text-foreground hover:border-primary/50 cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              <span>导入浏览器书签（纯本地）</span>
            </button>

            {lastSnapshot && (
              <button
                type="button"
                onClick={handleRollbackImport}
                data-testid="space-bookmark-rollback-btn"
                className="inline-flex min-h-11 sm:min-h-8 items-center gap-1.5 rounded-lg border border-pinned/30 bg-pinned/10 px-3 font-medium text-pinned-foreground cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>回滚本次导入</span>
              </button>
            )}

            {loggedIn ? (
              <button
                type="button"
                onClick={handleSyncCloud}
                disabled={syncing}
                data-testid="space-sync-btn"
                className="inline-flex min-h-11 sm:min-h-8 items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/10 px-3 font-medium text-primary hover:bg-primary/15 cursor-pointer disabled:opacity-60"
              >
                <CloudUpload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{syncing ? '同步中…' : '同步本空间收藏到账号'}</span>
              </button>
            ) : (
              <Link
                href="/auth/signin"
                prefetch={false}
                className="inline-flex min-h-11 sm:min-h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-3 font-medium text-foreground hover:border-primary/50 hover:text-primary"
              >
                <CloudUpload className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                <span>登录后跨设备同步</span>
              </Link>
            )}

            {!confirmClear ? (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                data-testid="space-clear-trigger"
                className="ml-auto inline-flex min-h-11 sm:min-h-8 items-center gap-1 rounded-lg border border-destructive/30 bg-destructive/15 px-3 font-medium text-destructive-text hover:bg-destructive/20 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>清除「{activePreset.label}」数据</span>
              </button>
            ) : (
              <div className="ml-auto flex items-center gap-1.5">
                <span className="text-destructive-text font-medium">确认只清除「{activePreset.label}」？</span>
                <button
                  type="button"
                  data-testid="space-clear-confirm"
                  onClick={handleClearCurrentSpace}
                  className="inline-flex min-h-11 sm:min-h-8 items-center rounded-lg bg-destructive px-3 font-semibold text-destructive-foreground cursor-pointer"
                >
                  确认清除
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="inline-flex min-h-11 sm:min-h-8 items-center rounded-lg border border-border bg-card px-2.5 text-foreground cursor-pointer"
                >
                  取消
                </button>
              </div>
            )}
          </div>

          <p className="text-[11px] leading-relaxed text-muted-foreground">
            隐私说明：空间配置与最近访问默认仅存浏览器本地，不会进入 58q8 匿名页面缓存或串给其他访客；
            导入书签文件全程纯本地解析、绝不上传原文件，内网与含凭证链接自动标记「仅本机」且永不参与云同步。
          </p>
        </div>
      )}
    </section>
  )
}
