'use client'

/**
 * 全中心搜索（C 档）：搜遍用户中心全部页面与入口，支持深链直达。
 * 复用 B 档设置搜索的 22 条同义词索引（设置与画像两 Tab 的字段锚点），
 * 再加 18 个用户中心页面入口。结果是按钮 + 路由跳转（不是 <a href>，
 * 不走 url-hygiene 的裸 href 扫描）；设置锚点走 /me/settings?tab= 与
 * /preferences# 深链，合并页挂载时会按 ?tab= 切 Tab 并滚动到锚点。
 */
import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Search, X } from 'lucide-react'
import { SETTINGS_SEARCH_ENTRIES } from './settings-search'

export interface CenterSearchEntry {
  id: string
  label: string
  hint: string
  keywords: string[]
  href: string
  section: string
}

const PAGE_ENTRIES: readonly CenterSearchEntry[] = [
  { id: 'page-overview', label: '用户中心概览', hint: '常用入口与成长速览', keywords: ['概览', '用户中心', '首页', 'me'], href: '/me', section: '用户中心' },
  { id: 'page-all', label: '全部功能', hint: '统计、个性化、同步健康与全部入口', keywords: ['全部', '全部功能', '所有入口', 'all'], href: '/me/all', section: '用户中心' },
  { id: 'page-growth', label: '我的成长', hint: '等级、经验、连胜与徽章', keywords: ['成长', '等级', '经验', '徽章', '连胜', '挂机', '赛季', '任务', 'growth'], href: '/me/growth', section: '用户中心' },
  { id: 'page-favorites', label: '收藏与文件夹', hint: '分组、备注、同步、金库', keywords: ['收藏', '文件夹', '收藏夹', 'favorites'], href: '/favorites', section: '用户中心' },
  { id: 'page-watchlist', label: '追剧清单', hint: '在追的剧与观看进度', keywords: ['追剧', '剧', '电视剧', '短剧', 'watchlist'], href: '/me/watchlist', section: '用户中心' },
  { id: 'page-sites', label: '我的站点', hint: '自定义站点', keywords: ['我的站点', '站点', '自定义站点', 'sites'], href: '/me/sites', section: '用户中心' },
  { id: 'page-history', label: '搜索历史', hint: '逐条删除或清空', keywords: ['搜索历史', '历史', 'history'], href: '/me/history', section: '用户中心' },
  { id: 'page-import', label: '智能书签导入', hint: 'HTML / 浏览器书签', keywords: ['导入', '书签', '导入书签', 'import'], href: '/import', section: '用户中心' },
  { id: 'page-account', label: '账号与身份', hint: '资料、匿名合并、自检、登出', keywords: ['账号', '身份', '资料', '登录', '登出', '注销', '合并', 'account'], href: '/me/account', section: '用户中心' },
  { id: 'page-vault', label: '云端金库', hint: 'E2EE 密文状态与删除', keywords: ['金库', '云端金库', '加密', 'vault'], href: '/me/vault', section: '用户中心' },
  { id: 'page-data', label: '导出与删除', hint: 'JSON / 书签 / 云端删除', keywords: ['导出', '删除', '数据', '备份', 'data'], href: '/me/data', section: '用户中心' },
  { id: 'page-plugins', label: '插件中心', hint: '已安装 / 我发布 / 投稿', keywords: ['插件', '扩展', 'plugins'], href: '/me/plugins', section: '用户中心' },
  { id: 'page-workspaces', label: '工作空间', hint: '团队协作与成员角色', keywords: ['工作空间', '团队', '协作', 'workspaces'], href: '/me/workspaces', section: '用户中心' },
  { id: 'page-custom', label: '模块化工作台', hint: '拖拽与缩放首页模块', keywords: ['工作台', '模块', '拖拽', '排版', 'custom'], href: '/custom', section: '用户中心' },
  { id: 'page-diy', label: 'DIY 排版工坊', hint: '进首页编排模式，拖拽调整模块', keywords: ['diy', '排版', '编辑首页', '编排'], href: '/?diy=edit', section: '用户中心' },
  { id: 'page-notifications', label: '通知中心', hint: '站内通知与通知设置', keywords: ['通知', '消息', 'notifications'], href: '/me/notifications', section: '用户中心' },
  { id: 'page-settings', label: '全局设置', hint: '搜索、密度、0-RTT、隐私', keywords: ['设置', '全局设置', 'settings'], href: '/me/settings', section: '用户中心' },
  { id: 'page-profile', label: '个性化画像', hint: '画像、行为信号、个人模型', keywords: ['画像', '个性化', '偏好', 'profile'], href: '/preferences', section: '用户中心' },
]

export const CENTER_SEARCH_ENTRIES: readonly CenterSearchEntry[] = [
  ...PAGE_ENTRIES,
  ...SETTINGS_SEARCH_ENTRIES.map((entry) => ({
    id: `settings-${entry.id}`,
    label: entry.label,
    hint: entry.hint,
    keywords: entry.keywords,
    href:
      entry.tab === 'settings'
        ? `/me/settings?tab=settings#${entry.anchor}`
        : `/preferences#${entry.anchor}`,
    section: entry.tab === 'settings' ? '全局设置' : '个性化画像',
  })),
]

export function CenterSearch() {
  const router = useRouter()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listId = 'center-search-results'

  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return CENTER_SEARCH_ENTRIES.filter((entry) => {
      const haystack = `${entry.label} ${entry.hint} ${entry.keywords.join(' ')}`.toLowerCase()
      return haystack.includes(q)
    }).slice(0, 8)
  }, [query])

  const pick = (entry: CenterSearchEntry) => {
    router.push(entry.href)
    setQuery('')
    setOpen(false)
    setActive(0)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      setOpen(false)
      return
    }
    if (!open || results.length === 0) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive((prev) => (prev + 1) % results.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((prev) => (prev - 1 + results.length) % results.length)
    } else if (event.key === 'Enter' && results[active]) {
      event.preventDefault()
      pick(results[active])
    }
  }

  const showList = open && results.length > 0
  const showEmpty = open && query.trim().length > 0 && results.length === 0

  return (
    <div className="relative">
      <label className="sr-only" htmlFor="center-search">
        搜索用户中心
      </label>
      <div className="flex items-center gap-2 rounded-xl border border-border/70 bg-card/60 px-3 py-2 focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-ring/40">
        <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <input
          ref={inputRef}
          id="center-search"
          type="search"
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-activedescendant={showList && results[active] ? `center-search-option-${results[active].id}` : undefined}
          autoComplete="off"
          value={query}
          placeholder="搜索用户中心：试试「成长」「遥测」「追剧」…"
          onChange={(event) => {
            setQuery(event.target.value)
            setOpen(true)
            setActive(0)
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => window.setTimeout(() => setOpen(false), 120)}
          onKeyDown={onKeyDown}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
        {query && (
          <button
            type="button"
            aria-label="清空搜索"
            onClick={() => {
              setQuery('')
              setOpen(false)
              inputRef.current?.focus()
            }}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        )}
      </div>
      {showList && (
        <ul
          id={listId}
          role="listbox"
          aria-label="用户中心搜索结果"
          className="absolute inset-x-0 top-full z-30 mt-1.5 overflow-hidden rounded-xl border border-border/70 bg-card shadow-lg"
        >
          {results.map((entry, index) => (
            <li
              key={entry.id}
              role="option"
              id={`center-search-option-${entry.id}`}
              aria-selected={index === active}
            >
              <button
                type="button"
                onMouseDown={(event) => {
                  event.preventDefault()
                  pick(entry)
                }}
                onMouseEnter={() => setActive(index)}
                className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm ${index === active ? 'bg-primary/10' : ''}`}
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">{entry.label}</span>
                  <span className="block truncate text-xs text-muted-foreground">{entry.hint}</span>
                </span>
                <span className="shrink-0 rounded-md border border-border/50 bg-muted/40 px-1.5 py-0.5 text-[11px] text-muted-foreground">
                  {entry.section}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {showEmpty && (
        <p className="absolute inset-x-0 top-full z-30 mt-1.5 rounded-xl border border-border/70 bg-card px-3 py-2 text-xs text-muted-foreground shadow-lg">
          没找到「{query.trim()}」相关的入口，换个词试试（比如「成长」「遥测」）。
        </p>
      )}
    </div>
  )
}
