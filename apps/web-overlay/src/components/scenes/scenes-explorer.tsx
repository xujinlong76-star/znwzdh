'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, Globe, Heart, ListOrdered, Search, X } from 'lucide-react'
import type { HubSceneSummary } from '@/lib/server/scenes'
import {
  SCENE_GROUP_TABS,
  costLabel,
  groupOfScene,
  groupTitle,
  levelLabel,
  matchesSceneQuery,
  stepShortLabel,
} from './scene-groups'
import { sceneGroupStyle } from './scene-visual'
import {
  isSceneFavoritesStorageEventKey,
  readFavoriteIds,
  toggleFavoriteId,
  writeFavoriteIds,
} from './scene-favorites'
import { SceneStudio } from './scene-actions'
import { onStorageChange } from '@/lib/browser-storage'

/**
 * 场景包索引页的浏览层（24 → 50+ 之后仍然好找）。
 *
 * 三件事：分类 Tab 一键过滤、标题下的迷你搜索、热门/最新排序。
 * 数据全部是服务端下发的那份 scenes（页面仍是 SSR，首屏 HTML 里每张卡都在，
 * 搜索引擎照常抓得到），这里只做客户端筛选，不请求接口、不维护第二份清单。
 *
 * 「热门」用的是中枢给的编辑权重 weight，不是真实点击数据——所以按钮文案叫
 * 「推荐排序」而不是「热门榜」，避免把编辑口径冒充成统计口径。
 */

type SortKey = 'hot' | 'new'
type GroupKey = (typeof SCENE_GROUP_TABS)[number]['id'] | 'fav'

export function ScenesExplorer({ scenes }: { scenes: HubSceneSummary[] }) {
  const [group, setGroup] = useState<GroupKey>('all')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<SortKey>('hot')
  /** 收藏在本机：进页面读一次，跨标签页靠 storage 事件同步；数量只算清单里真实存在的 id */
  const [favoriteIds, setFavoriteIds] = useState<string[]>([])

  useEffect(() => {
    setFavoriteIds(readFavoriteIds())
    const onStorage = (e: StorageEvent) => {
      if (!isSceneFavoritesStorageEventKey(e.key)) return
      setFavoriteIds(readFavoriteIds())
    }
    const offStorageChange = onStorageChange(onStorage)
    return offStorageChange
  }, [])

  const favoritedCount = useMemo(
    () => scenes.filter((s) => favoriteIds.includes(s.id)).length,
    [scenes, favoriteIds],
  )

  function toggleFavorite(sceneId: string) {
    const next = toggleFavoriteId(readFavoriteIds(), sceneId)
    writeFavoriteIds(next)
    setFavoriteIds(next)
  }

  /** 先按搜索词收一遍，再把这份结果分到各 Tab —— Tab 上的数字必须与点进去看到的条数一致 */
  const queryMatched = useMemo(() => scenes.filter((s) => matchesSceneQuery(s, query)), [scenes, query])

  const counts = useMemo(() => {
    const map = new Map<GroupKey, number>()
    map.set('all', queryMatched.length)
    map.set('fav', queryMatched.filter((s) => favoriteIds.includes(s.id)).length)
    for (const s of queryMatched) {
      const g = groupOfScene(s)
      map.set(g, (map.get(g) ?? 0) + 1)
    }
    return map
  }, [queryMatched, favoriteIds])

  // favoriteIds 必须进依赖：收藏页取消收藏（或跨标签页同步）时列表要即时收起，
  // 否则计数已归零、卡片还挂在「我的收藏」里（#844 每小时维护 2026-12-23）。
  const visible = useMemo(() => {
    const filtered = queryMatched.filter((s) =>
      group === 'all' ? true : group === 'fav' ? favoriteIds.includes(s.id) : groupOfScene(s) === group,
    )
    const indexed = filtered.map((s, i) => ({ s, i }))
    indexed.sort((a, b) => {
      if (sort === 'new') {
        const at = a.s.updatedAt ?? -1
        const bt = b.s.updatedAt ?? -1
        if (bt !== at) return bt - at
        return a.i - b.i
      }
      const aw = a.s.weight ?? 0
      const bw = b.s.weight ?? 0
      if (bw !== aw) return bw - aw
      return a.i - b.i
    })
    return indexed.map((x) => x.s)
  }, [queryMatched, group, sort, favoriteIds])

  return (
    <div className="space-y-4">
      <SceneStudio />

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div role="group" aria-label="按分类筛选场景" className="flex flex-wrap gap-1.5">
          {SCENE_GROUP_TABS.map((tab) => {
            const active = group === tab.id
            const count = counts.get(tab.id) ?? 0
            const style = tab.id === 'all' ? null : sceneGroupStyle(tab.id)
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={active}
                onClick={() => setGroup(tab.id)}
                className={[
                  'inline-flex min-h-10 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors sm:min-h-9',
                  active
                    ? `font-semibold ${style ? style.active : 'border-primary/50 bg-primary/10 text-foreground'}`
                    : 'border-border bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
                ].join(' ')}
              >
                {tab.title}
                <span className={active ? 'text-xs text-foreground/70' : 'text-xs text-muted-foreground'}>{count}</span>
              </button>
            )
          })}
          {favoritedCount > 0 ? (
            <button
              type="button"
              aria-pressed={group === 'fav'}
              onClick={() => setGroup('fav')}
              className={[
                'inline-flex min-h-10 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors sm:min-h-9',
                group === 'fav'
                  ? 'border-destructive/50 bg-destructive/15 font-semibold text-foreground'
                  : 'border-border bg-card text-muted-foreground hover:border-destructive/40 hover:text-foreground',
              ].join(' ')}
            >
              <Heart className="h-3.5 w-3.5" aria-hidden />
              我的收藏
              <span className={group === 'fav' ? 'text-xs text-foreground/70' : 'text-xs text-muted-foreground'}>
                {counts.get('fav') ?? 0}
              </span>
            </button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex w-full items-center sm:w-auto">
            <label htmlFor="scene-search" className="sr-only">
              搜索场景
            </label>
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-muted-foreground" aria-hidden />
            {/* 用 text 而不是 search：WebKit/Edge 的 search 自带一个原生清除按钮，
                会和下面的自定义清除按钮叠成两个 ✕ */}
            <input
              id="scene-search"
              type="text"
              enterKeyHint="search"
              autoComplete="off"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                // Esc 清空搜索：桌面端随时能把列表拉回全量，不用去瞄准那个小 ✕
                if (e.key === 'Escape' && query) {
                  e.preventDefault()
                  setQuery('')
                }
              }}
              placeholder="搜场景关键词…"
              className="h-10 w-full rounded-full border border-border bg-card pl-8 pr-8 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:outline-none sm:h-9 sm:w-64"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="清空搜索"
                className="absolute right-1 inline-flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>

          <div role="group" aria-label="排序" className="flex overflow-hidden rounded-full border border-border">
            {(
              [
                { key: 'hot' as const, label: '推荐排序' },
                { key: 'new' as const, label: '最近更新' },
              ]
            ).map((item) => (
              <button
                key={item.key}
                type="button"
                aria-pressed={sort === item.key}
                onClick={() => setSort(item.key)}
                className={
                  sort === item.key
                    ? 'min-h-10 bg-primary/10 px-3 text-sm font-medium text-foreground sm:min-h-9'
                    : 'min-h-10 px-3 text-sm text-muted-foreground hover:text-foreground sm:min-h-9'
                }
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <p className="text-xs text-muted-foreground" aria-live="polite">
        {scenes.length === 0
          ? '暂时没有场景包'
          : visible.length === scenes.length
            ? `共 ${scenes.length} 个场景包`
            : `筛选出 ${visible.length} 个场景包（共 ${scenes.length} 个）`}
      </p>

      {scenes.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-card p-6 text-center">
          <p className="text-base font-medium text-foreground">场景包还没准备好</p>
          <p className="mt-1 text-sm text-muted-foreground">站内清单是空的，晚点刷新再看看，或者先从下面几个入口找网站。</p>
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            <Link
              href="/"
              className="inline-flex min-h-10 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground"
            >
              回首页找站
            </Link>
            <Link
              href="/category"
              className="inline-flex min-h-10 items-center rounded-xl border border-border px-4 text-sm font-medium text-foreground hover:border-primary/40"
            >
              按分类逛
            </Link>
            <Link
              href="/similar"
              className="inline-flex min-h-10 items-center rounded-xl border border-border px-4 text-sm font-medium text-foreground hover:border-primary/40"
            >
              找平替
            </Link>
            <Link
              href="/sites"
              className="inline-flex min-h-10 items-center rounded-xl border border-border px-4 text-sm font-medium text-foreground hover:border-primary/40"
            >
              全部网站
            </Link>
          </div>
        </div>
      ) : visible.length > 0 ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {visible.map((scene) => (
            <SceneCard
              key={scene.id}
              scene={scene}
              favorite={favoriteIds.includes(scene.id)}
              onToggleFavorite={() => toggleFavorite(scene.id)}
            />
          ))}
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-border bg-card p-6 text-center">
          <p className="text-base font-medium text-foreground">
            {group === 'fav' ? '还没有收藏的场景包' : '没有匹配的场景包'}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {group === 'fav'
              ? '在卡片右下角点 ♡ 就能把场景存到本机，下次打开直接从这里找。'
              : '换个关键词（比如「PPT」「短剧」「简历」），或者切回「全部」看看。'}
          </p>
          <button
            type="button"
            onClick={() => {
              setQuery('')
              setGroup('all')
            }}
            className="mt-3 inline-flex min-h-10 items-center rounded-xl border border-border px-4 text-sm font-medium text-foreground hover:border-primary/40"
          >
            清空筛选
          </button>
        </div>
      )}
    </div>
  )
}

function SceneCard({
  scene,
  favorite,
  onToggleFavorite,
}: {
  scene: HubSceneSummary
  favorite: boolean
  onToggleFavorite: () => void
}) {
  const gid = groupOfScene(scene)
  const style = sceneGroupStyle(gid)
  const heads = scene.stepLabels.map(stepShortLabel).filter(Boolean)
  const cost = costLabel(scene.cost)
  const level = levelLabel(scene.level)

  return (
    <div className="group relative flex h-full flex-col rounded-2xl border border-border bg-card transition-colors hover:border-primary/50 hover:bg-accent/40">
      <Link href={`/scenes/${scene.id}`} className="flex h-full flex-col p-4">
        <span className="flex items-start gap-2.5">
          <span className={`mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${style.tile}`}>
            <style.Icon className="h-4 w-4" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-balance text-lg font-semibold leading-tight text-foreground">{scene.title}</span>
            <span className={`mt-0.5 block text-[11px] font-medium ${style.text}`}>{groupTitle(gid)}</span>
          </span>
          <ArrowRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
        </span>

        <span className="mt-2 line-clamp-2 min-h-[2lh] text-pretty text-sm leading-relaxed text-muted-foreground">{scene.description}</span>

        {heads.length > 0 ? (
          <span className="mt-3 flex items-start gap-1.5">
            <ListOrdered className="mt-1 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            {/* 步骤条：每个步骤独立胶囊、可换行。原先是一段被 line-clamp-2 截断的
                连续文本，CJK 任意处断行会把「AI 辅助写作」的最后单字折到第二行。 */}
            <span className="flex min-w-0 flex-wrap gap-1">
              {heads.map((head, i) => (
                <span
                  key={`${head}-${i}`}
                  title={head}
                  className="inline-flex max-w-[11rem] items-center truncate rounded-full border border-border/70 bg-muted/40 px-2 py-0.5 text-[11px] leading-5 text-muted-foreground"
                >
                  <span className="truncate">{head}</span>
                </span>
              ))}
            </span>
          </span>
        ) : null}

        <span className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/60 pt-3 pr-9 text-xs text-muted-foreground">
          <span>共 {scene.stepCount} 步</span>
          {scene.siteCount > 0 ? (
            <span className="inline-flex items-center gap-1">
              <Globe className="h-3.5 w-3.5" aria-hidden />
              {scene.siteCount} 个网站
            </span>
          ) : null}
          {cost ? (
            <span className="rounded-full border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground">{cost}</span>
          ) : null}
          {level ? (
            <span className="rounded-full border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground">{level}</span>
          ) : null}
        </span>
      </Link>

      {/* 收藏按钮在 Link 之外：按钮套在链接里既是非法交互嵌套，也会让「点收藏」顺带跳页 */}
      <button
        type="button"
        aria-pressed={favorite}
        aria-label={favorite ? `取消收藏${scene.title}` : `收藏${scene.title}`}
        title={favorite ? '取消收藏' : '收藏（保存在当前浏览器）'}
        onClick={onToggleFavorite}
        className={[
          'absolute bottom-3 right-3 inline-flex h-7 w-7 items-center justify-center rounded-full border transition-colors',
          favorite
            ? 'border-destructive/50 bg-destructive/15 text-destructive-text'
            : 'border-border bg-card text-muted-foreground hover:border-destructive/40 hover:text-destructive-text',
        ].join(' ')}
      >
        <Heart className={`h-3.5 w-3.5 ${favorite ? 'fill-current' : ''}`} aria-hidden />
      </button>
    </div>
  )
}
