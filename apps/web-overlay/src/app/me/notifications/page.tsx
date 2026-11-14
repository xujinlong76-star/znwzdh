'use client'

/**
 * 站内通知面板（T13）：面向用户的轻量消息（同步失败、备份超期提醒）。
 * 走 BFF /api/me/notifications（会话派生身份，匿名无通知——通知都挂在登录身份上）。
 */
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Container } from '@/components/ui/container'
import { Button } from '@/components/ui/button'
import { Footer } from '@/components/footer'
import { useToast } from '@/components/ui/use-toast'
import { CenterPageHeader } from '@/components/user-center/center-page-header'
import { SectionState } from '@/components/user-center/section-state'
import { useIdentityReady } from '@/hooks/useIdentityReady'
import { DEFAULT_USER_SETTINGS, readLocalUserSettings, type UserSettingsModel, type UserSettingsPatch } from '@/lib/user-settings'
import { saveSettingsPatchLocal, saveSettingsPatchToCloud } from '@/lib/me-settings-save'
import { cn } from '@/lib/utils'
import { Bell, CheckCheck } from 'lucide-react'

interface NotificationItem {
  id: string
  kind: string
  title: string
  body: string | null
  readAt: number | null
  createdAt: number
}

type ViewState = 'loading' | 'ready' | 'error'

const PAGE_SIZE = 20

/** 邮件通知通道尚未接通：SMTP 目前只用于验证与密码重置邮件，通知邮件无发送路径；接通后再开放开关。 */
const EMAIL_CHANNEL_CONNECTED = false

function formatTime(ts: number): string {
  if (!ts) return ''
  try {
    return new Date(ts).toLocaleString('zh-CN', { hour12: false })
  } catch {
    return ''
  }
}

export default function NotificationsPage() {
  const { toast } = useToast()
  const identityReady = useIdentityReady()
  const [state, setState] = useState<ViewState>('loading')
  const [items, setItems] = useState<NotificationItem[]>([])
  const [unread, setUnread] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [nextOffset, setNextOffset] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [settings, setSettings] = useState<UserSettingsModel>({ ...DEFAULT_USER_SETTINGS })
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  const [settingsBusy, setSettingsBusy] = useState(false)

  useEffect(() => {
    // 本机设置只在客户端读得到：先默认值渲染，挂载后再读本机值，避免 SSR 水合不一致。
    setSettings(readLocalUserSettings())
    setSettingsLoaded(true)
  }, [])

  const load = useCallback(async (offset: number) => {
    if (offset === 0) setState('loading')
    try {
      const res = await fetch('/api/me/notifications?limit=' + PAGE_SIZE + '&offset=' + offset, { cache: 'no-store' })
      if (res.status === 401) {
        // 匿名无通知（见顶部注释）：通知挂在登录身份上，未登录就是空列表，不是云端故障。
        // 此前 401 落进 !res.ok 的 error 分支，匿名用户每次进页都看到「通知暂时取不到」。
        setItems(offset === 0 ? [] : [])
        setUnread(0)
        setHasMore(false)
        setNextOffset(offset)
        setState('ready')
        return
      }
      if (!res.ok) {
        if (offset === 0) setState('error')
        return
      }
      const data = (await res.json()) as {
        items?: NotificationItem[]
        unread?: number
        hasMore?: boolean
        nextOffset?: number
      }
      setItems((prev) => (offset === 0 ? (data.items ?? []) : [...prev, ...(data.items ?? [])]))
      setUnread(Number(data.unread ?? 0))
      setHasMore(Boolean(data.hasMore))
      setNextOffset(Number(data.nextOffset ?? offset))
      setState('ready')
    } catch {
      if (offset === 0) setState('error')
    }
  }, [])

  useEffect(() => {
    // 身份未就绪先不动：此刻既不知道是否登录，也不该冒然打受保护接口。
    // 本机通知设置也得先读到，否则关掉通知的用户会先闪一次列表请求。
    if (!identityReady.ready || !settingsLoaded) return
    if (!settings.notificationsEnabled) {
      // 站内通知已关：不发请求，直接呈现已暂停状态（安全类通知不受影响）。
      void Promise.resolve().then(() => {
        setItems([])
        setUnread(0)
        setHasMore(false)
        setNextOffset(0)
        setState('ready')
      })
      return
    }
    if (identityReady.isAnonymous) {
      // 匿名无通知（通知挂在登录身份上）：直接呈现空态，**不发请求**，
      // 从源头消除 /api/me/notifications 的 401 控制台噪声。
      void Promise.resolve().then(() => {
        setItems([])
        setUnread(0)
        setHasMore(false)
        setNextOffset(0)
        setState('ready')
      })
      return
    }
    // 取数放微任务：effect 同步段不触碰 setState（set-state-in-effect）
    void Promise.resolve().then(() => load(0))
  }, [load, identityReady.ready, identityReady.isAnonymous, settings.notificationsEnabled, settingsLoaded])

  const markRead = useCallback(
    async (id: string) => {
      // 只有服务端确认「本次确实标了」（marked === true）才更新本地：
      // 此前不看响应就把条目染灰并减未读，503/401 时会显示成已读，刷新又变回未读。
      const fail = () =>
        toast({ title: '标记已读失败', description: '云端暂未确认，未读状态保持不变，请稍后重试', variant: 'destructive' })
      try {
        const res = await fetch('/api/me/notifications/' + id + '/read', { method: 'POST', cache: 'no-store' })
        const data = (await res.json().catch(() => ({}))) as { marked?: boolean }
        if (!res.ok || data.marked !== true) {
          fail()
          return
        }
        setItems((prev) => prev.map((n) => (n.id === id && n.readAt === null ? { ...n, readAt: Date.now() } : n)))
        setUnread((u) => Math.max(0, u - 1))
        if (typeof window !== 'undefined') window.dispatchEvent(new Event('navhub_notifications_changed'))
      } catch {
        fail()
      }
    },
    [toast],
  )

  const markAll = useCallback(async () => {
    setBusy(true)
    try {
      const res = await fetch('/api/me/notifications/read-all', { method: 'POST', cache: 'no-store' })
      const data = (await res.json().catch(() => ({}))) as { marked?: number }
      if (!res.ok) {
        toast({ title: '操作失败', description: '云端暂不可用，请稍后重试', variant: 'destructive' })
        return
      }
      setItems((prev) => prev.map((n) => (n.readAt === null ? { ...n, readAt: Date.now() } : n)))
      setUnread(0)
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('navhub_notifications_changed'))
      toast({ title: `已把 ${data.marked ?? 0} 条通知标为已读` })
    } catch {
      toast({ title: '操作失败', description: '网络异常，未读状态保持不变，请稍后重试', variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }, [toast])

  const toggleSetting = useCallback(
    async (field: 'notificationsEnabled' | 'emailNotificationsEnabled', value: boolean) => {
      if (settingsBusy) return
      const prev = settings[field]
      setSettings((s) => ({ ...s, [field]: value }))
      setSettingsBusy(true)
      try {
        const patch: UserSettingsPatch = { [field]: value }
        if (identityReady.isAnonymous) {
          saveSettingsPatchLocal(patch)
        } else {
          await saveSettingsPatchToCloud(patch)
        }
        toast({ title: '通知设置已保存' })
      } catch {
        setSettings((s) => ({ ...s, [field]: prev }))
        toast({ title: '保存失败', description: '通知设置没能保存，请稍后重试', variant: 'destructive' })
      } finally {
        setSettingsBusy(false)
      }
    },
    [settings, settingsBusy, identityReady.isAnonymous, toast],
  )

  // A7：邮件通道未接通时开关禁用，视觉上也不得呈开启态。默认
  // emailNotificationsEnabled=true，此前按储存值渲染 bg-primary + 钮右移，
  // 禁用的开关看着像已开启。视觉开启只在通道接通且设置开启时成立。
  const emailSwitchOn = EMAIL_CHANNEL_CONNECTED && settings.emailNotificationsEnabled

  return (
    <Container as="main" id="main-content" className="space-y-5 pb-8 pt-3 sm:space-y-6 sm:pb-10 sm:pt-4">
      <CenterPageHeader
        title="通知"
        icon={Bell}
        back={{ href: '/me', label: '用户中心' }}
        description="同步失败、备份提醒等站内消息。通知只发给你自己的身份，不含营销内容。"
        actions={
          unread > 0 ? (
            <Button variant="outline" size="sm" className="w-full text-xs sm:w-auto" disabled={busy} onClick={() => void markAll()}>
              <CheckCheck className="mr-1.5 h-3.5 w-3.5" />
              全部已读 ({unread})
            </Button>
          ) : null
        }
      />

      <section className="rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5" aria-label="通知设置">
        <h2 className="text-sm font-semibold">通知设置</h2>
        <div className="mt-3 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">站内通知</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                开启后，在本站内显示同步失败、备份提醒等站内消息。关闭后不再显示新通知，已有通知仍保留；安全类通知不受影响。
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.notificationsEnabled}
              aria-label="站内通知"
              disabled={settingsBusy || !settingsLoaded}
              onClick={() => void toggleSetting('notificationsEnabled', !settings.notificationsEnabled)}
              className={cn(
                'relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-border-strong transition-colors duration-200 ease-in-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50',
                settings.notificationsEnabled ? 'bg-primary' : 'bg-muted',
              )}
            >
              <span
                className={cn(
                  'pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-lg ring-1 ring-border transition duration-200 ease-in-out',
                  settings.notificationsEnabled ? 'translate-x-5' : 'translate-x-0',
                )}
              />
            </button>
          </div>
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">
                邮件通知
                <span className="ml-1.5 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">即将上线</span>
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                有新通知时同时发邮件到你的邮箱。邮件通知即将上线：当前仅站内送达，通道接通后按此设置发送；安全类邮件（验证、密码重置）不受此开关影响。
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={emailSwitchOn}
              aria-label="邮件通知"
              disabled={settingsBusy || !settingsLoaded || !EMAIL_CHANNEL_CONNECTED}
              onClick={() => void toggleSetting('emailNotificationsEnabled', !settings.emailNotificationsEnabled)}
              className={cn(
                'relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-border-strong transition-colors duration-200 ease-in-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50',
                emailSwitchOn ? 'bg-primary' : 'bg-muted',
              )}
            >
              <span
                className={cn(
                  'pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-lg ring-1 ring-border transition duration-200 ease-in-out',
                  emailSwitchOn ? 'translate-x-5' : 'translate-x-0',
                )}
              />
            </button>
          </div>
        </div>
      </section>

      {state === 'loading' && <SectionState variant="loading" rows={4} loadingLabel="正在加载通知" />}

      {state === 'error' && (
        <SectionState
          variant="error"
          title="通知暂时取不到"
          description="云端暂时不可用，稍后重试即可——这不代表有未读的重要消息被漏掉。"
          onRetry={() => void load(0)}
        />
      )}

      {state === 'ready' && !settings.notificationsEnabled && (
        <SectionState
          variant="empty"
          icon={Bell}
          title="站内通知已暂停"
          description="你已关闭站内通知显示；安全类通知不受影响。重新开启后，未读通知会再次出现。"
        />
      )}

      {state === 'ready' && settings.notificationsEnabled && items.length === 0 && (
        <SectionState
          variant="empty"
          icon={Bell}
          title="还没有通知"
          description="出现同步失败、备份超期等情况时，这里会收到提醒。"
        />
      )}

      {state === 'ready' && settings.notificationsEnabled && items.length > 0 && (
        <>
          <ul className="divide-y divide-border/60 overflow-hidden rounded-2xl border border-border/70 bg-card/60">
            {items.map((n) => (
              <li key={n.id} className={n.readAt === null ? 'bg-primary/5' : ''}>
                <button
                  type="button"
                  onClick={() => void markRead(n.id)}
                  className="flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors hover:bg-muted/30 disabled:cursor-default"
                  disabled={n.readAt !== null}
                  aria-label={n.readAt === null ? `标记已读：${n.title}` : n.title}
                >
                  <span className="flex items-center gap-2">
                    {n.readAt === null && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-hidden />}
                    <span className={`text-xs ${n.readAt === null ? 'font-semibold' : 'font-medium text-muted-foreground'}`}>
                      {n.title}
                    </span>
                  </span>
                  {n.body && <span className="block text-xs leading-relaxed text-muted-foreground">{n.body}</span>}
                  <span className="block text-xs tabular-nums text-muted-foreground">{formatTime(n.createdAt)}</span>
                </button>
              </li>
            ))}
          </ul>
          {hasMore && (
            <div className="flex justify-center">
              <Button
                variant="outline"
                size="sm"
                className="text-xs"
                disabled={loadingMore}
                onClick={() => {
                  setLoadingMore(true)
                  void load(nextOffset).finally(() => setLoadingMore(false))
                }}
              >
                加载更多
              </Button>
            </div>
          )}
          <p className="text-center text-xs text-muted-foreground">
            通知保留在服务端，随注销一并删除；<Link href="/me/data" className="underline underline-offset-2">数据与隐私</Link> 页可管理你的全部数据。
          </p>
        </>
      )}

      <Footer />
    </Container>
  )
}
