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
import { fetchInstalledPlugins } from '@/lib/navhub-api/plugins';
import { buildPluginUpdateReminder, type PluginUpdateReminder } from '@/lib/plugins/plugin-updates'
import { safeHref } from '@/lib/safe-url'
import { Bell, CheckCheck, ExternalLink } from 'lucide-react'

interface NotificationItem {
  id: string
  kind: string
  title: string
  body: string | null
  // C-4：服务端下发的插件链接（审核通知链详情/预览页），有则渲染「查看插件」
  link?: string | null
  readAt: number | null
  createdAt: number
}

type ViewState = 'loading' | 'ready' | 'error'

const PAGE_SIZE = 20

// 通知时间格式化为中文日期时间（Asia/Shanghai）。
function formatTime(ts: number): string {
  if (!ts) return ''
  try {
    return new Date(ts).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' })
  } catch {
    return ''
  }
}

/**
 * 通知中心页：分页加载通知、未读数与插件更新提醒。
 *
 * 数据来源：/api/me/notifications；匿名用户无通知，直接给空列表。
 */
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
  // P2-4：插件更新提醒（客户端派生，非服务端通知）——打开通知中心时按
  // 当前身份的已安装清单现算；无可更新项为 null，不渲染。只在当次打开内
  // 可点「知道了」关掉，不写服务端、不进未读数、不动角标。
  const [updateReminder, setUpdateReminder] = useState<PluginUpdateReminder | null>(null)
  const [reminderDismissed, setReminderDismissed] = useState(false)

  const load = useCallback(async (offset: number) => {
    if (offset === 0) setState('loading')
    try {
      const res = await fetch('/api/me/notifications?limit=' + PAGE_SIZE + '&offset=' + offset, { cache: 'no-store' })
      if (res.status === 401) {
        // 匿名无通知（见顶部注释）：通知挂在登录身份上，未登录就是空列表，不是云端故障。
        // 此前 401 落进 !res.ok 的 error 分支，匿名用户每次进页都看到「通知暂时取不到」。
        if (offset > 0) {
          // 续拉途中会话过期：保留已加载列表并如实提示，不整表清空冒充空态。
          toast({ title: '登录状态已变化', description: '已加载的通知仍可查看，重新登录后可继续加载', variant: 'destructive' })
          setHasMore(false)
          setState('ready')
          return
        }
        setItems([])
        setUnread(0)
        setHasMore(false)
        setNextOffset(offset)
        setState('ready')
        return
      }
      if (!res.ok) {
        // 续拉失败不静默（与历史页 A6 同口径）：toast 反馈、保留列表与
        // hasMore/nextOffset，按钮仍在可重试，不把故障冒充「没有更多」。
        if (offset === 0) setState('error')
        else toast({ title: '加载失败', description: '云端暂不可用，请稍后重试', variant: 'destructive' })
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
      else toast({ title: '加载失败', description: '云端暂不可用，请稍后重试', variant: 'destructive' })
    }
  }, [toast])

  useEffect(() => {
    // 身份未就绪先不动：此刻既不知道是否登录，也不该冒然打受保护接口。
    if (!identityReady.ready) return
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
  }, [load, identityReady.ready, identityReady.isAnonymous])

  /**
   * P2-4：插件更新提醒（与服务端通知列表并行、互不干扰）。
   * 提醒按当前身份的已安装清单现算：fetchInstalledPlugins 失败时内部
   * 已回落空列表（不触发通知页失败态），这里再兜一层 catch——提醒是
   * best-effort，取不到只当没有更新，绝不把通知页打成失败态。
   * 匿名也算：已安装清单本就按身份（含 anon-*）算，提醒与「匿名不调
   * /api/me/notifications」不冲突，那条请求本 effect 完全没碰。
   */
  const loadUpdateReminder = useCallback(async (identity: string | null) => {
    try {
      const res = await fetchInstalledPlugins(identity ?? undefined)
      setUpdateReminder(buildPluginUpdateReminder(res.items ?? []))
    } catch {
      setUpdateReminder(null)
    }
  }, [])

  useEffect(() => {
    if (!identityReady.ready) return
    setReminderDismissed(false)
    void loadUpdateReminder(identityReady.identity)
  }, [identityReady.ready, identityReady.identity, loadUpdateReminder])

  const markRead = useCallback(
    async (id: string) => {
      // 服务端确认 ok 才更新本地：marked === false 是幂等已读（双击/多标签/
      // markAll 竞态），不是失败——只染灰不重复扣未读；503/401 仍保持未读。
      const fail = () =>
        toast({ title: '标记已读失败', description: '云端暂未确认，未读状态保持不变，请稍后重试', variant: 'destructive' })
      try {
        const res = await fetch('/api/me/notifications/' + id + '/read', { method: 'POST', cache: 'no-store' })
        const data = (await res.json().catch(() => ({}))) as { ok?: boolean; marked?: boolean }
        if (!res.ok || data.ok !== true) {
          fail()
          return
        }
        setItems((prev) => prev.map((n) => (n.id === id && n.readAt === null ? { ...n, readAt: Date.now() } : n)))
        setUnread((u) => (data.marked === true ? Math.max(0, u - 1) : u))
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

  // P2-4 更新提醒入口先过安全闸：link 在类型上就是字面量 '/marketplace/installed'
  //（lib/plugins/plugin-updates.ts 的 buildPluginUpdateReminder 写死），这里再过
  // 一道 safeHref；不安全值落到 '' 时提醒横幅不渲染（下面的 updateReminder && link 条件）。
  const link = safeHref(updateReminder?.link ?? '', '')

  return (
    <Container as="main" id="main-content" className="space-y-5 pb-8 pt-3 sm:space-y-6 sm:pb-10 sm:pt-4">
      <CenterPageHeader
        title="通知"
        icon={Bell}
        back={{ href: '/me', label: '用户中心' }}
        description="同步失败、备份提醒、插件更新等站内消息。通知只发给你自己的身份，不含营销内容。"
        actions={
          unread > 0 ? (
            <Button variant="outline" size="sm" className="w-full text-xs sm:w-auto" disabled={busy} onClick={() => void markAll()}>
              <CheckCheck className="mr-1.5 h-3.5 w-3.5" />
              全部已读 ({unread})
            </Button>
          ) : null
        }
      />

      {/* P2-4：插件更新提醒——客户端派生横幅，置于服务端通知列表之上；
          服务端通知为空时也照常出现（提醒不依赖有没有服务端通知）。
          不是服务端通知条目：不进未读数、不走标已读，「知道了」只关当次打开。 */}
      {state === 'ready' && updateReminder && link && !reminderDismissed && (
        <div
          role="status"
          className="flex flex-col gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0">
            <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">
              {updateReminder.title}
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
              {updateReminder.body}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button asChild size="sm" className="h-8 text-xs">
              <Link href={link}>去全部更新</Link>
            </Button>
            <button
              type="button"
              onClick={() => setReminderDismissed(true)}
              className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
            >
              知道了
            </button>
          </div>
        </div>
      )}

      {state === 'loading' && <SectionState variant="loading" rows={4} loadingLabel="正在加载通知" />}

      {state === 'error' && (
        <SectionState
          variant="error"
          title="通知暂时取不到"
          description="云端暂时不可用，稍后重试即可——这不代表有未读的重要消息被漏掉。"
          onRetry={() => void load(0)}
        />
      )}

      {state === 'ready' && items.length === 0 && (
        <SectionState
          variant="empty"
          icon={Bell}
          title="还没有通知"
          description="出现同步失败、备份超期、插件可更新等情况时，这里会收到提醒。"
        />
      )}

      {state === 'ready' && items.length > 0 && (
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
                  {n.body && <span className="block text-[11px] leading-relaxed text-muted-foreground">{n.body}</span>}
                  <span className="block text-[11px] tabular-nums text-muted-foreground">{formatTime(n.createdAt)}</span>
                </button>
                {/* C-4：审核通知带插件链接，点开直达详情/预览页，不再只剩一行人话 */}
                {n.link && (
                  <Link
                    href={safeHref(n.link)}
                    onClick={(e) => e.stopPropagation()}
                    className="ml-4 -mt-1 mb-3 inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                  >
                    查看插件
                    <ExternalLink className="h-3 w-3" aria-hidden />
                  </Link>
                )}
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
          <p className="text-center text-[11px] text-muted-foreground">
            通知保留在服务端，随注销一并删除；<Link href="/me/data" className="underline underline-offset-2">数据与隐私</Link> 页可管理你的全部数据。
          </p>
        </>
      )}

      <Footer />
    </Container>
  )
}
