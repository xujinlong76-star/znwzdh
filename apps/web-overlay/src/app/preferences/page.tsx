'use client'

/**
 * 「我的偏好」——个性化画像的终端用户视图。
 *
 * 系统据行为（点击/收藏/搜索）聚合出偏好并用于搜索重排；
 * 这里把它**显式呈现**给用户：看得见才谈得上信任与可控。
 *
 * 关键交互：
 *  - 展示 topCategories / topTags / visitedSiteIds（画像里被用于排序的部分）
 *  - 重置画像 = 清 user_profiles + 该身份的行为事件（收藏与搜索历史**不动**——
 *    它们是用户自己的数据，不是被推断的偏好）
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/use-toast'
import { hubGet, hubSend, anonHeaders } from '@/lib/navhub-api/core';
import { type HubSite } from '@/lib/navhub-api/types';
import { getIdentity } from '@/lib/identity'
import {
  PROFILE_EMPTY_MESSAGE,
  profileDegradeNotice,
  profileViewState,
} from '@/lib/profile-view'
import { Sparkles, RotateCcw, Tag, FolderOpen, History, Search, Heart, Clock, ShieldAlert, Bot, Settings2 } from 'lucide-react'
import { UserLlmConfigCard } from '@/components/ai/user-llm-config-card'
import { LlmUsageCard } from '@/components/ai/llm-usage-card'
import { CenterPageHeader } from '@/components/user-center/center-page-header'
import { EmptyState } from '@/components/ui/empty-state'

interface Profile {
  userId: string
  topCategories: string[]
  topTags: string[]
  visitedSiteIds: string[]
  favoriteSiteIds: string[]
  searchCount: number
  updatedAt: number
}

/** 类目 id → 标题（画像里存的是 id，直接展示对用户没有意义） */
async function loadCategoryTitles(ids: string[]): Promise<Record<string, string>> {
  if (ids.length === 0) return {}
  try {
    const cats = await hubGet<Array<{ id: string; title: string }>>('/api/categories')
    const map: Record<string, string> = {}
    for (const c of cats) setOwnRecordValue(map, c.id, c.title)
    return map
  } catch {
    return Object.fromEntries(ids.map((id) => [id, id]))
  }
}

const RAW_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * 批量取站点标题（最多前 20 个）：预取命中直接用，缺失的调接口补齐。
 *
 * @param ids 站点 id 列表
 * @param prefetched 已预取的标题映射
 * @returns id 到标题的映射；取不到的项留空由展示层过滤
 */
async function loadSiteTitles(
  ids: string[],
  prefetched?: Record<string, string>,
): Promise<Record<string, string>> {
  const selected = ids.slice(0, 20)
  const out: Record<string, string> = { ...(prefetched ?? {}) }
  const missing = selected.filter((id) => !out[id])
  if (missing.length === 0) return out
  try {
    const query = new URLSearchParams()
    for (const id of missing) query.append('ids', id)
    const sites = await hubGet<HubSite[]>('/api/sites?' + query.toString())
    for (const site of sites) setOwnRecordValue(out, site.id, site.title)
  } catch {
    // 非管理员调 /api/sites 可能 403 或包含已删站点；缺失项由展示层过滤掉原始 UUID
  }
  return out
}

/**
 * 偏好画像页：展示用户画像（常访分类/站点），可重置画像。
 *
 * 数据来源：/api/profile（画像）+ loadCategoryTitles/loadSiteTitles（标题补全）。
 */

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export default function PreferencesPage() {
  const { toast } = useToast()
  const [identity, setIdentity] = useState('')
  const [profile, setProfile] = useState<Profile | null>(null)
  const [catTitles, setCatTitles] = useState<Record<string, string>>({})
  const [siteTitles, setSiteTitles] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<unknown>(null)
  const [resetting, setResetting] = useState(false)
  /** 同一身份的在飞请求（事件风暴去重）与最后一次请求的身份（迟到响应丢弃） */
  const inflightRef = useRef<string | null>(null)
  const latestIdRef = useRef<string | null>(null)

  const load = useCallback(async (id: string) => {
    if (!id) return
    // 事件风暴去重：SessionSync 一趟最多派发 3 个身份事件（ready/changed/merged），
    // 三个都绑到同一个 load，等于同一份画像被请求 2-3 次，每次还串带两跳标题补全。
    if (inflightRef.current === id) return
    inflightRef.current = id
    latestIdRef.current = id
    try {
      const data = await hubGet<{ profile: Profile | null; visitedSiteTitles?: Record<string, string> }>(
        '/api/profile',
        undefined,
        anonHeaders(id),
      )
      if (latestIdRef.current !== id) return
      setLoadError(null)
      setProfile(data.profile)
      if (data.profile) {
        // 类目名与站点名互不依赖：串行 await 让画像页多等一个完整往返
        const [cats, sites] = await Promise.all([
          loadCategoryTitles(data.profile.topCategories),
          loadSiteTitles(data.profile.visitedSiteIds, data.visitedSiteTitles),
        ])
        if (latestIdRef.current !== id) return
        setCatTitles(cats)
        setSiteTitles(sites)
      }
    } catch (error) {
      // 中枢不可用时降级为「无画像」，但**必须记下错误**：
      // 否则界面会把「没取到」说成「你没有画像」（见 lib/profile-view.ts）
      if (latestIdRef.current !== id) return
      setProfile(null)
      setLoadError(error)
    } finally {
      if (inflightRef.current === id) inflightRef.current = null
      // 迟到的旧身份响应不该关掉新身份请求的 loading
      if (latestIdRef.current === id) setLoading(false)
    }
  }, [])

  useEffect(() => {
    // 同步当前身份并加载画像。
    const syncAndLoad = () => {
      const id = getIdentity()
      setIdentity(id)
      void load(id)
    }
    syncAndLoad()
    window.addEventListener('navhub_identity_ready', syncAndLoad)
    window.addEventListener('navhub_identity_changed', syncAndLoad)
    window.addEventListener('navhub_identity_merged', syncAndLoad)
    return () => {
      window.removeEventListener('navhub_identity_ready', syncAndLoad)
      window.removeEventListener('navhub_identity_changed', syncAndLoad)
      window.removeEventListener('navhub_identity_merged', syncAndLoad)
    }
  }, [load])

  // 画像加载失败后重试。
  const handleRetry = () => {
    if (!identity) return
    setLoading(true)
    setLoadError(null)
    void load(identity)
  }

  // 重置画像：DELETE /api/profile 清除偏好与行为记录，收藏与历史不动。
  const handleReset = async () => {
    if (!identity) return
    setResetting(true)
    try {
      const res = await hubSend<{ ok: boolean; eventsRemoved: number; profileCleared: boolean }>(
        '/api/profile',
        'DELETE',
        undefined,
        undefined,
        anonHeaders(identity),
      )
      if (res.ok) {
        setProfile(null)
        setCatTitles({})
        setSiteTitles({})
        toast({
          title: '画像已重置',
          description: '已清除偏好与行为记录' + (res.eventsRemoved ? `（${res.eventsRemoved} 条行为事件）` : '') + '。收藏夹与搜索历史保持不变。',
        })
      }
    } catch {
      toast({ title: '重置失败', description: '中枢暂不可用，请稍后再试。', variant: 'destructive' })
    } finally {
      setResetting(false)
    }
  }

  const hasProfile = Boolean(
    profile &&
      (profile.topCategories.length > 0 ||
        profile.topTags.length > 0 ||
        profile.visitedSiteIds.length > 0),
  )

  const view = profileViewState({ loading, failed: loadError !== null, hasProfile })
  const degrade = loadError === null ? null : profileDegradeNotice(loadError)

  return (
    <Container as="main" id="main-content" className="space-y-5 pb-8 pt-3 sm:space-y-6 sm:pb-10 sm:pt-4">
      <CenterPageHeader
        title="我的偏好"
        icon={Sparkles}
        eyebrow="个性化偏好"
        description="搜索会根据你的浏览与收藏做轻量个性化重排。这里是系统据你的行为推断出的内容——看得见，才可以控制。"
        actions={
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
            <Button variant="outline" size="sm" asChild className="w-full text-xs sm:w-auto">
              <Link href="/me">
                <Settings2 className="mr-2 h-4 w-4" />
                全局导航与隐私设置
              </Link>
            </Button>
            <Button variant="outline" size="sm" asChild className="w-full text-xs sm:w-auto">
              <Link href="/me/history">
                <History className="mr-2 h-4 w-4" />
                管理搜索历史
              </Link>
            </Button>
          </div>
        }
      />

      {view === 'loading' ? (
        <div aria-busy="true" aria-live="polite" aria-label="正在加载偏好" className="space-y-4">
          <span className="sr-only">加载中…</span>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="space-y-3 rounded-xl border border-border/70 bg-card/50 p-4 last:col-span-2 sm:last:col-span-1">
                <div className="h-3 w-16 animate-pulse rounded bg-muted" />
                <div className="h-6 w-24 animate-pulse rounded bg-muted" />
                <div className="h-2.5 w-20 animate-pulse rounded bg-muted" />
              </div>
            ))}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {Array.from({ length: 2 }).map((_, i) => (
              <div key={i} className="space-y-3 rounded-xl border border-border/70 bg-card/50 p-4 sm:p-5">
                <div className="h-4 w-24 animate-pulse rounded bg-muted" />
                <div className="h-7 w-3/5 animate-pulse rounded-full bg-muted" />
                <div className="h-7 w-2/5 animate-pulse rounded-full bg-muted" />
              </div>
            ))}
          </div>
          <div className="space-y-3 rounded-xl border border-border/70 bg-card/50 p-4 sm:p-5">
            <div className="h-4 w-32 animate-pulse rounded bg-muted" />
            <div className="h-3 w-full animate-pulse rounded bg-muted" />
            <div className="h-3 w-3/4 animate-pulse rounded bg-muted" />
          </div>
        </div>
      ) : view === 'degraded' && degrade ? (
        <div className="rounded-xl border border-dashed border-border/70 bg-card/40 p-6 text-center">
          <p className="text-sm font-medium text-foreground">{degrade.message}</p>
          <p className="mt-2 text-xs text-muted-foreground">{degrade.hint}</p>
          {degrade.retryable && (
            <Button size="sm" variant="outline" className="mt-4" onClick={handleRetry}>
              <RotateCcw className="mr-2 h-4 w-4" />
              重试
            </Button>
          )}
        </div>
      ) : view === 'empty' ? (
        <EmptyState
          icon={Sparkles}
          iconTone="muted"
          title="还没有可展示的偏好"
          description={PROFILE_EMPTY_MESSAGE}
          action={
            <Button asChild size="sm" variant="outline" className="text-xs">
              <Link href="/">去主页搜索并收藏站点</Link>
            </Button>
          }
        />
      ) : (
        <div className="space-y-4 sm:space-y-5">
          {/* 摘要：把原先挤在头图里的计数拆成可扫读的三块，窄屏 2 列、第三块整行 */}
          <section aria-label="画像摘要" className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {[
              { icon: Search, label: '搜索次数', value: profile!.searchCount, hint: '累计参与统计' },
              { icon: Heart, label: '收藏站点', value: profile!.favoriteSiteIds.length, hint: '参与重排' },
              { icon: Clock, label: '画像更新', value: new Date(profile!.updatedAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' }), hint: '本地时区' },
            ].map((stat) => (
              <div
                key={stat.label}
                className="min-w-0 rounded-xl border border-border/70 bg-card/60 p-4 last:col-span-2 sm:last:col-span-1"
              >
                <p className="flex items-center gap-2 text-xs text-muted-foreground">
                  <stat.icon className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
                  {stat.label}
                </p>
                <p className="mt-2 break-words text-lg font-semibold tabular-nums">{stat.value}</p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">{stat.hint}</p>
              </div>
            ))}
          </section>

          <div className="grid gap-4 sm:grid-cols-2">
            <section className="flex h-full min-w-0 flex-col rounded-xl border border-border/70 bg-card/60 p-4 transition-colors hover:border-primary/40 sm:p-5">
              <h2 className="mb-3 flex items-center justify-between gap-2 text-sm font-semibold">
                <span className="flex min-w-0 items-center gap-2">
                  <FolderOpen className="h-4 w-4 shrink-0 text-primary" />
                  常浏览的类目
                </span>
                <span className="shrink-0 text-[11px] font-normal text-muted-foreground">
                  {profile!.topCategories.length} 个
                </span>
              </h2>
              <div className="flex flex-wrap gap-2">
                {profile!.topCategories.map((c) => (
                  <span
                    key={c}
                    title={(Object.hasOwn(catTitles, c) ? catTitles[c] : undefined) ?? c}
                    className="max-w-full truncate rounded-full border border-primary/20 bg-primary/10 px-3 py-1 text-xs"
                  >
                    {(Object.hasOwn(catTitles, c) ? catTitles[c] : undefined) ?? c}
                  </span>
                ))}
                {profile!.topCategories.length === 0 && (
                  <span className="text-xs text-muted-foreground">暂无</span>
                )}
              </div>
            </section>

            <section className="flex h-full min-w-0 flex-col rounded-xl border border-border/70 bg-card/60 p-4 transition-colors hover:border-primary/40 sm:p-5">
              <h2 className="mb-3 flex items-center justify-between gap-2 text-sm font-semibold">
                <span className="flex min-w-0 items-center gap-2">
                  <Tag className="h-4 w-4 shrink-0 text-primary" />
                  关注的标签
                </span>
                <span className="shrink-0 text-[11px] font-normal text-muted-foreground">
                  {profile!.topTags.length} 个
                </span>
              </h2>
              <div className="flex flex-wrap gap-2">
                {profile!.topTags.map((t) => (
                  <span
                    key={t}
                    title={t}
                    className="max-w-full truncate rounded-full border border-border/60 bg-accent px-3 py-1 text-xs"
                  >
                    {t}
                  </span>
                ))}
                {profile!.topTags.length === 0 && (
                  <span className="text-xs text-muted-foreground">暂无</span>
                )}
              </div>
            </section>

            <section className="flex h-full min-w-0 flex-col rounded-xl border border-border/70 bg-card/60 p-4 sm:col-span-2 sm:p-5">
              {(() => {
                const resolvedVisited = profile!.visitedSiteIds
                  .slice(0, 20)
                  .map((id) => ({ id, title: Object.hasOwn(siteTitles, id) ? siteTitles[id] : undefined }))
                  .filter((item): item is { id: string; title: string } => {
                    if (!item.title) return false
                    return !RAW_UUID_RE.test(item.title)
                  })
                return (
                  <>
                    <h2 className="mb-3 flex items-center justify-between gap-2 text-sm font-semibold">
                      <span className="flex min-w-0 items-center gap-2">
                        <History className="h-4 w-4 shrink-0 text-primary" />
                        最近访问过的站点
                      </span>
                      <span className="shrink-0 text-[11px] font-normal text-muted-foreground">
                        {resolvedVisited.length} 个
                      </span>
                    </h2>
                    <div className="flex flex-wrap gap-2">
                      {resolvedVisited.length > 0 ? (
                        resolvedVisited.map((item) => (
                          <span
                            key={item.id}
                            title={item.title}
                            className="max-w-full truncate rounded-full border border-border/60 bg-muted px-3 py-1 text-xs"
                          >
                            {item.title}
                          </span>
                        ))
                      ) : (
                        <span className="text-xs text-muted-foreground">暂无可展示的公开站点访问记录</span>
                      )}
                    </div>
                    <p className="mt-auto flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border/50 pt-3 text-[11px] text-muted-foreground">
                      <span>展示最近 {resolvedVisited.length} 个</span>
                      <span aria-hidden>·</span>
                      <span>更新于 {new Date(profile!.updatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}</span>
                    </p>
                  </>
                )
              })()}
            </section>

            <section className="min-w-0 rounded-xl border border-destructive/25 bg-destructive/[0.03] p-4 sm:col-span-2 sm:p-5">
              <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-destructive-text">
                <ShieldAlert className="h-4 w-4" />
                重置画像
              </h2>
              <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
                清除以上偏好与相关行为记录。搜索结果将恢复为纯相关性排序。
                <strong className="text-foreground"> 收藏夹与搜索历史不会被删除</strong>——那是你主动保存的数据。
              </p>
              <Button
                size="sm"
                variant="destructive"
                onClick={handleReset}
                disabled={resetting}
                className="w-full sm:w-auto"
              >
                <RotateCcw className="mr-2 h-4 w-4" />
                {resetting ? '重置中…' : '重置个性化画像'}
              </Button>
            </section>
          </div>
        </div>
      )}

      <section className="space-y-3">
        <div className="flex flex-col gap-1">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Bot className="h-4 w-4 text-primary" />
            AI 与扩展
          </h2>
          <p className="text-xs text-muted-foreground">模型与密钥配置，只影响本机的增强能力。</p>
        </div>
        <UserLlmConfigCard />
        {/* T21：额度常态可见——此前只有撞上 429 才知道还剩多少 */}
        <LlmUsageCard />
      </section>

      <Footer />
    </Container>
  )
}
