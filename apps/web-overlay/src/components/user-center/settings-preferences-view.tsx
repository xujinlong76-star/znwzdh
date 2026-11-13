'use client'

/**
 * 「设置与偏好」合并页（B 档）：/me/settings 与 /preferences 同一页双 Tab。
 * 旧 URL 永不 404：/me/settings 默认「全局设置」Tab，/preferences 默认「个性化画像」Tab；
 * ?tab= 参数与 #shortcuts 锚点可指定 Tab（入口组里的「快捷键与命令面板」深链
 * /me/settings#shortcuts 走的就是这条路）。画像内容由 preferences/page.tsx 的
 * ProfileBody 以属性传入，设置内容是 MeSettingsBody——两边只在这一页相遇，
 * 不互相 import 对方的路由文件。
 */
import { useCallback, useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { Settings2, SlidersHorizontal, Sparkles } from 'lucide-react'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { CenterPageHeader } from '@/components/user-center/center-page-header'
import { cn } from '@/lib/utils'
import { MeSettingsBody } from './me-settings-view'
import { SettingsSearch, type SettingsTabId } from './settings-search'

export type SettingsPreferencesTab = SettingsTabId
export type { SettingsTabId }

const TABS: Array<{ id: SettingsTabId; label: string; icon: typeof Settings2 }> = [
  { id: 'settings', label: '全局设置', icon: SlidersHorizontal },
  { id: 'profile', label: '个性化画像', icon: Sparkles },
]

export function SettingsPreferencesView({
  defaultTab,
  profileContent,
  nav,
}: {
  defaultTab: SettingsTabId
  profileContent: ReactNode
  nav?: ReactNode
}) {
  const router = useRouter()
  const [tab, setTab] = useState<SettingsTabId>(defaultTab)

  // 初次挂载：URL 的 ?tab= 优先于路由默认值；#shortcuts 锚点强制切到设置 Tab。
  // 设置面板是异步取数后才挂载，锚点滚动分两档尝试（300ms / 1200ms）。
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search)
      const requested = params.get('tab')
      if (requested === 'settings' || requested === 'profile') {
        setTab(requested)
      } else if (window.location.hash === '#shortcuts') {
        setTab('settings')
      }
      const hash = window.location.hash.replace(/^#/, '')
      if (hash) {
        for (const delay of [300, 1200]) {
          window.setTimeout(() => {
            document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
          }, delay)
        }
      }
    } catch {
      // URL 解析失败时保持路由默认值
    }
    // 只读一次初始 URL
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const goTo = useCallback(
    (next: SettingsTabId, anchor?: string) => {
      setTab(next)
      try {
        const url = new URL(window.location.href)
        url.searchParams.set('tab', next)
        if (anchor) url.hash = anchor
        router.replace(`${url.pathname}${url.search}${url.hash}`, { scroll: false })
      } catch {
        // URL 写失败时只切 Tab，不滚动
      }
      if (anchor) {
        window.setTimeout(() => {
          document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }, 80)
      }
    },
    [router],
  )

  const switchTab = useCallback(
    (next: SettingsTabId) => {
      setTab(next)
      try {
        const url = new URL(window.location.href)
        url.searchParams.set('tab', next)
        router.replace(`${url.pathname}${url.search}`, { scroll: false })
      } catch {
        // URL 写失败时只切 Tab
      }
    },
    [router],
  )

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    event.preventDefault()
    const next = event.key === 'ArrowRight' ? (index + 1) % TABS.length : (index - 1 + TABS.length) % TABS.length
    switchTab(TABS[next].id)
    document.getElementById(`settings-tab-${TABS[next].id}`)?.focus()
  }

  return (
    <Container as="main" id="main-content" className="space-y-5 pb-8 pt-3 sm:space-y-6 sm:pb-10 sm:pt-4">
      {nav}
      <CenterPageHeader
        title="设置与偏好"
        icon={Settings2}
        eyebrow="设置与偏好"
        back={{ href: '/me', label: '用户中心' }}
        description="全局导航、0-RTT、快捷键、历史保留与遥测开关，以及据你的行为推断出的个性化画像——都在这里统一管理。"
      />
      <SettingsSearch onNavigate={goTo} />
      <div role="tablist" aria-label="设置与偏好" className="flex gap-1 rounded-xl border border-border/70 bg-muted/40 p-1">
        {TABS.map((item, index) => {
          const Icon = item.icon
          const selected = tab === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`settings-tab-${item.id}`}
              aria-selected={selected}
              aria-controls={`settings-tabpanel-${item.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => switchTab(item.id)}
              onKeyDown={(event) => onTabKeyDown(event, index)}
              className={cn(
                'flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                selected ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon className="h-4 w-4" aria-hidden />
              {item.label}
            </button>
          )
        })}
      </div>
      <div role="tabpanel" id={`settings-tabpanel-${tab}`} aria-labelledby={`settings-tab-${tab}`}>
        {tab === 'settings' ? <MeSettingsBody /> : profileContent}
      </div>
      <Footer />
    </Container>
  )
}
