'use client'

import { safeHref } from '@/lib/safe-url'
import { useEffect, useState } from 'react'
import { Heart, Link2, Loader2, Sparkles, Send, X } from 'lucide-react'
import {
  mergeLocalFavoritesIntoServer,
  queueServerFavorite,
  readFavoriteIds,
  toggleFavoriteId,
  writeFavoriteIds,
} from './scene-favorites'

/**
 * 场景页的交互件（P2）：
 * - 收藏按钮：本机 localStorage（see scene-favorites.ts 的取舍说明）；
 * - 「一句话生成场景包」：调中枢 /api/scenes/generate，结果就地展开，不跳页；
 * - 「投稿你的场景包」：调中枢 /api/scenes/submissions，提交即计 +200 经验。
 *
 * 生成/投稿都经同源 /api/hub/* 代理：浏览器不直连中枢，身份（含匿名 cookie）
 * 由代理注入，前端不拼 x-navhub-user-id。
 */

interface GeneratedSite {
  siteId: string
  title: string
  url: string
  reason: string
}

interface GeneratedStep {
  label: string
  fallback: boolean
  sites: GeneratedSite[]
}

interface GeneratedScene {
  id: string
  title: string
  description: string
  steps: GeneratedStep[]
  siteCount: number
}

/**
 * 场景收藏按钮：收藏 / 取消收藏指定场景。
 * @param sceneId 场景 id
 * @param className 追加类名
 * @param showLabel 是否显示文字标签
 * @returns 场景收藏按钮
 */
export function SceneFavoriteButton({
  sceneId,
  className = '',
  showLabel = false,
}: {
  sceneId: string
  className?: string
  showLabel?: boolean
}) {
  const [favorite, setFavorite] = useState(false)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    let cancelled = false
    const local = readFavoriteIds()
    setFavorite(local.includes(sceneId))
    setReady(true)
    // 登录态才合并到账号：无会话时 BFF 回 401，fetchServerFavoriteIds 返回 null，
    // 保持本机模式即可，不弹错误。
    void (async () => {
      const merged = await mergeLocalFavoritesIntoServer()
      if (cancelled || !merged) return
      setFavorite(merged.includes(sceneId))
    })()
    return () => {
      cancelled = true
    }
  }, [sceneId])

  return (
    <button
      type="button"
      aria-pressed={favorite}
      aria-label={favorite ? '取消收藏这个场景' : '收藏这个场景'}
      title={favorite ? '取消收藏' : '收藏场景（登录后跨设备同步）'}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        const next = toggleFavoriteId(readFavoriteIds(), sceneId)
        writeFavoriteIds(next)
        setFavorite(next.includes(sceneId))
        // 服务端写串行排队；不拿返回的整份列表回写本地——连点两次时旧响应
        // 可能把刚取消的状态又覆盖回来，本机状态始终以用户最后一次点击为准。
        void queueServerFavorite(sceneId, next.includes(sceneId))
      }}
      className={[
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors',
        ready && favorite
          ? 'border-rose-400/60 bg-rose-500/10 text-rose-700 dark:text-rose-400'
          : 'border-border bg-card text-muted-foreground hover:border-rose-300 hover:text-rose-500',
        className,
      ].join(' ')}
    >
      <Heart className={`h-3.5 w-3.5 ${favorite ? 'fill-current' : ''}`} aria-hidden />
      {showLabel ? <span>{favorite ? '已收藏' : '收藏'}</span> : null}
    </button>
  )
}

/** 索引页的「生成 / 投稿」入口 + 就地展开的面板 */
export function SceneStudio() {
  const [panel, setPanel] = useState<'none' | 'generate' | 'submit'>('none')

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setPanel(panel === 'generate' ? 'none' : 'generate')}
          aria-expanded={panel === 'generate'}
          className="inline-flex min-h-10 items-center gap-2 rounded-full border border-primary/40 bg-primary/5 px-4 text-sm font-medium text-foreground hover:bg-primary/10"
        >
          <Sparkles className="h-4 w-4 text-primary" aria-hidden />
          一句话生成场景包
        </button>
        <button
          type="button"
          onClick={() => setPanel(panel === 'submit' ? 'none' : 'submit')}
          aria-expanded={panel === 'submit'}
          className="inline-flex min-h-10 items-center gap-2 rounded-full border border-border bg-card px-4 text-sm text-foreground hover:border-primary/40"
        >
          <Send className="h-4 w-4 text-muted-foreground" aria-hidden />
          投稿场景包 · +200 经验
        </button>
        {panel !== 'none' ? (
          <button
            type="button"
            onClick={() => setPanel('none')}
            className="inline-flex min-h-10 items-center gap-1 rounded-full px-3 text-sm text-muted-foreground hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" aria-hidden />
            收起
          </button>
        ) : null}
      </div>

      {panel === 'generate' ? <GeneratePanel /> : null}
      {panel === 'submit' ? <SubmitPanel /> : null}
    </div>
  )
}

// 按描述生成场景的面板：输入想办的事，生成场景后可保存
function GeneratePanel() {
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [result, setResult] = useState<GeneratedScene | null>(null)
  const [resultQuery, setResultQuery] = useState('')
  const [shareId, setShareId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // 提交生成请求：描述少于 2 字先提示；save 时保存生成结果
  async function submit(options: { save?: boolean; q?: string } = {}) {
    const q = (options.q ?? query).trim()
    if (q.length < 2) {
      setError('至少说两个字想办的事，比如「给猫做生日海报」')
      return
    }
    if (options.save) setSaving(true)
    else setLoading(true)
    setError('')
    if (!options.save) {
      setResult(null)
      setResultQuery('')
      setShareId(null)
    }
    try {
      const res = await fetch('/api/hub/scenes/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: q, ...(options.save ? { save: true } : {}) }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        scene?: GeneratedScene
        notice?: string
        shareId?: string | null
        message?: string
      }
      if (!res.ok || !data.scene) {
        setError(data.message || '生成失败，稍后再试')
        return
      }
      // 保存时也把结果换成服务端刚生成的那份：分享页内容必须与页面展示一致，
      // 不能拿「旧结果 + 新查询」拼在一起。
      setResult(data.scene)
      setResultQuery(q)
      setNotice(data.notice || '')
      if (options.save) {
        if (data.shareId) setShareId(data.shareId)
        else setError('保存失败，稍后再试')
      }
    } catch {
      setError('网络开小差了，稍后再试')
    } finally {
      if (options.save) setSaving(false)
      else setLoading(false)
    }
  }

  const queryDirty = result !== null && query.trim() !== resultQuery

  return (
    <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4">
      <p className="text-sm font-medium text-foreground">说说你要办的事，AI 拆成几步、每步给能直接打开的网站</p>
      <div className="mt-2 flex flex-col gap-2 sm:flex-row">
        <label htmlFor="scene-generate-input" className="sr-only">
          想办的事
        </label>
        <input
          id="scene-generate-input"
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void submit()
            }
          }}
          placeholder="例：给猫做一张生日海报 / 把播客剪成短视频"
          className="h-10 w-full min-w-0 flex-1 rounded-full border border-border bg-card px-4 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:outline-none sm:h-9"
        />
        <button
          type="button"
          onClick={() => void submit()}
          disabled={loading}
          className="inline-flex min-h-10 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-60 sm:min-h-9"
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Sparkles className="h-4 w-4" aria-hidden />}
          {loading ? '生成中' : '生成'}
        </button>
      </div>
      {error ? <p className="mt-2 text-sm text-rose-700 dark:text-rose-400">{error}</p> : null}
      {notice ? <p className="mt-2 text-xs text-muted-foreground">{notice}</p> : null}

      {result ? (
        <div className="mt-4 space-y-3 border-t border-primary/20 pt-3">
          <div>
            <p className="text-base font-semibold text-foreground">{result.title}</p>
            <p className="text-sm text-muted-foreground">{result.description}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              共 {result.steps.length} 步 · {result.siteCount} 个网站 · AI 生成·未审核
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void submit({ save: true, q: resultQuery })}
                disabled={saving || queryDirty}
                title={queryDirty ? '输入已改动，先生成新结果再保存' : undefined}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-border bg-card px-3 text-xs text-foreground hover:border-primary/50 disabled:opacity-60"
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Link2 className="h-3.5 w-3.5" aria-hidden />}
                {saving ? '保存中' : '保存并分享'}
              </button>
              {queryDirty ? (
                <span className="text-xs text-pinned-foreground">输入已改动，先点「生成」再保存</span>
              ) : null}
              {shareId ? (
                <a
                  href={`/scenes/${shareId}`}
                  className="inline-flex min-h-9 items-center rounded-full bg-primary/10 px-3 text-xs font-medium text-foreground hover:bg-primary/15"
                >
                  打开分享页 /scenes/{shareId}
                </a>
              ) : null}
            </div>
          </div>
          {result.steps.map((step) => (
            <div key={step.label}>
              <p className="text-sm font-medium text-foreground">
                {step.label}
                {step.fallback ? <span className="ml-2 text-xs text-amber-700 dark:text-amber-400">相关推荐</span> : null}
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {step.sites.map((site) => (
                  <a
                    key={site.siteId}
                    // 生成结果的站点 URL 来自中枢 /api/scenes/generate（外部可控），
                    // 与仓内 173 处外链同口径过 safeHref 闸：伪协议/协议相对降级为 '#'
                    href={safeHref(site.url)}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={site.reason}
                    className="inline-flex min-h-8 items-center rounded-full border border-border bg-card px-3 text-xs text-foreground hover:border-primary/50"
                  >
                    {site.title}
                  </a>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

// 投稿场景的面板：填标题、描述与步骤，投稿后记奖励
function SubmitPanel() {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [stepsText, setStepsText] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState<{ awarded: number; total: number } | null>(null)

  // 提交投稿：标题少于 2 字先提示，否则提交
  async function submit() {
    if (title.trim().length < 2) {
      setError('先给场景起个名字（2–20 字）')
      return
    }
    setLoading(true)
    setError('')
    try {
      const steps = stepsText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 8)
      const res = await fetch('/api/hub/scenes/submissions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: title.trim(), description: description.trim() || undefined, steps }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        xp?: { awarded: number; total: number }
        message?: string
      }
      if (!res.ok || !data.xp) {
        setError(data.message || '提交失败，稍后再试')
        return
      }
      setDone(data.xp)
      setTitle('')
      setDescription('')
      setStepsText('')
    } catch {
      setError('网络开小差了，稍后再试')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <p className="text-sm font-medium text-foreground">没有你需要的场景？投稿一个，编辑复核后再上线</p>
      <p className="mt-1 text-xs text-muted-foreground">每条投稿 +200 经验（提交即计入），只收步骤名，不收站点链接。</p>
      {done ? (
        <p className="mt-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-foreground">
          已提交，+{done.awarded} 经验，累计 {done.total} 经验。编辑复核通过后会出现在场景包里。
        </p>
      ) : null}
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <label className="text-xs text-muted-foreground">
          场景名（必填）
          <input
            type="text"
            value={title}
            maxLength={20}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例：给宠物做生日海报"
            className="mt-1 h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:outline-none"
          />
        </label>
        <label className="text-xs text-muted-foreground">
          一句话说明（选填）
          <input
            type="text"
            value={description}
            maxLength={120}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="例：先找模板，再做图，最后打印"
            className="mt-1 h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:outline-none"
          />
        </label>
      </div>
      <label className="mt-2 block text-xs text-muted-foreground">
        步骤名（每行一步，最多 8 步）
        <textarea
          value={stepsText}
          onChange={(e) => setStepsText(e.target.value)}
          rows={4}
          placeholder={'第一步：找宠物照片模板\n第二步：在线做海报\n第三步：导出打印'}
          className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:outline-none"
        />
      </label>
      {error ? <p className="mt-2 text-sm text-rose-700 dark:text-rose-400">{error}</p> : null}
      <button
        type="button"
        onClick={() => void submit()}
        disabled={loading}
        className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-60"
      >
        {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />}
        {loading ? '提交中' : '投稿 +200 经验'}
      </button>
    </div>
  )
}
