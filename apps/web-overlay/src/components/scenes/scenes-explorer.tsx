'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, Globe, ListOrdered, Search, X } from 'lucide-react'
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
type GroupKey = (typeof SCENE_GROUP_TABS)[number]['id']

export function ScenesExplorer({ scenes }: { scenes: HubSceneSummary[] }) {
  const [group, setGroup] = useState<GroupKey>('all')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<SortKey>('hot')

  const counts = useMemo(() => {
    const map = new Map<GroupKey, number>()
    map.set('all', scenes.length)
    for (const s of scenes) {
      const g = groupOfScene(s)
      map.set(g, (map.get(g) ?? 0) + 1)
    }
    return map
  }, [scenes])

  const visible = useMemo(() => {
    const filtered = scenes.filter((s) => (group === 'all' || groupOfScene(s) === group) && matchesSceneQuery(s, query))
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
  }, [scenes, group, query, sort])

  return (
    <div className="space-y-4">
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
                  'inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-sm transition-colors',
                  active
                    ? 'border-primary/50 bg-primary/10 font-semibold text-foreground'
                    : 'border-border bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
                  !active && style ? style.ring : '',
                ].join(' ')}
              >
                {tab.title}
                <span className={active ? 'text-xs text-foreground/70' : 'text-xs text-muted-foreground'}>{count}</span>
              </button>
            )
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="relative flex min-h-9 items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-muted-foreground" aria-hidden />
            <span className="sr-only">搜索场景</span>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜场景关键词…"
              className="h-9 w-full rounded-full border border-border bg-card pl-8 pr-8 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary/50 focus:outline-none sm:w-64"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="清空搜索"
                className="absolute right-2 inline-flex h-5 w-5 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </label>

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
                    ? 'min-h-9 bg-primary/10 px-3 text-sm font-medium text-foreground'
                    : 'min-h-9 px-3 text-sm text-muted-foreground hover:text-foreground'
                }
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <p className="text-xs text-muted-foreground" aria-live="polite">
        {visible.length === scenes.length
          ? `共 ${scenes.length} 个场景包`
          : `筛选出 ${visible.length} 个场景包（共 ${scenes.length} 个）`}
      </p>

      {visible.length > 0 ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {visible.map((scene) => (
            <SceneCard key={scene.id} scene={scene} />
          ))}
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-border bg-card p-6 text-center">
          <p className="text-base font-medium text-foreground">没有匹配的场景包</p>
          <p className="mt-1 text-sm text-muted-foreground">
            换个关键词（比如「PPT」「短剧」「简历」），或者切回「全部」看看。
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

function SceneCard({ scene }: { scene: HubSceneSummary }) {
  const gid = groupOfScene(scene)
  const style = sceneGroupStyle(gid)
  const heads = scene.stepLabels.map(stepShortLabel).filter(Boolean)
  const cost = costLabel(scene.cost)
  const level = levelLabel(scene.level)

  return (
    <Link
      href={`/scenes/${scene.id}`}
      className="group flex h-full flex-col rounded-2xl border border-border bg-card p-4 transition-colors hover:border-primary/50 hover:bg-accent/40"
    >
      <span className="flex items-start gap-2.5">
        <span className={`mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${style.tile}`}>
          <style.Icon className="h-4 w-4" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-lg font-semibold leading-tight text-foreground">{scene.title}</span>
          <span className={`mt-0.5 block text-[11px] font-medium ${style.text}`}>{groupTitle(gid)}</span>
        </span>
        <ArrowRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
      </span>

      <span className="mt-2 line-clamp-2 text-sm leading-relaxed text-muted-foreground">{scene.description}</span>

      {heads.length > 0 ? (
        <span className="mt-3 flex items-start gap-1.5">
          <ListOrdered className="mt-1 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
          {/* 步骤条：每个步骤独立胶囊、可换行。原先是一段被 line-clamp-2 截断的
              连续文本，CJK 任意处断行会把「AI 辅助写作」的最后单字折到第二行。 */}
          <span className="flex min-w-0 flex-wrap gap-1">
            {heads.map((head, i) => (
              <span
                key={`${head}-${i}`}
                className="inline-flex max-w-[11rem] items-center truncate rounded-full border border-border/70 bg-muted/40 px-2 py-0.5 text-[11px] leading-5 text-muted-foreground"
              >
                <span className="truncate">{head}</span>
              </span>
            ))}
          </span>
        </span>
      ) : null}

      <span className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border/60 pt-3 text-xs text-muted-foreground">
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
  )
}
