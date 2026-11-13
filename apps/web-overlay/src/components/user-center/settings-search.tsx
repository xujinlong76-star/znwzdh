'use client'

/**
 * 「设置与偏好」页顶的设置搜索（B 档新增，C 档全中心搜索的前置）。
 * 同义词索引 + 深链直达：输入「遥测」「快捷键」「画像」等词，点结果先切到对应 Tab
 * 再滚动到字段锚点。只搜本页的设置与画像两 Tab，不跨页（跨页搜索是 C 档的事）。
 */
import { useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Search, X } from 'lucide-react'

export type SettingsTabId = 'settings' | 'profile'

export interface SettingsSearchEntry {
  id: string
  tab: SettingsTabId
  label: string
  hint: string
  keywords: string[]
  anchor: string
}

export const SETTINGS_SEARCH_ENTRIES: readonly SettingsSearchEntry[] = [
  // —— 全局设置 Tab ——
  { id: 'default-search-engine', tab: 'settings', label: '默认搜索引擎', hint: '站内没命中时的站外直达', keywords: ['搜索', '百度', '谷歌', 'bing', 'search', 'engine', '默认搜索'], anchor: 'me-settings-default-search-engine' },
  { id: 'card-density', tab: 'settings', label: '卡片展示密度', hint: '导航卡片疏密', keywords: ['密度', '卡片', '疏密', '舒适', '紧凑', 'density'], anchor: 'me-settings-card-density' },
  { id: 'font-size', tab: 'settings', label: '字号大小', hint: '全站文字大小', keywords: ['字号', '字体', '大字', 'font', '文字大小'], anchor: 'me-settings-font-size' },
  { id: 'theme', tab: 'settings', label: '主题外观', hint: '切换已安装的主题皮肤', keywords: ['主题', '外观', '皮肤', 'theme', '浅色', '深色'], anchor: 'me-settings-theme' },
  { id: 'spotlight-shortcut', tab: 'settings', label: '全局搜索唤醒快捷键', hint: 'Ctrl+K 或 / 键呼出搜索', keywords: ['快捷键', '唤醒', 'ctrl+k', '搜索快捷键', 'spotlight', '键盘'], anchor: 'me-settings-spotlight-shortcut' },
  { id: 'history-retention', tab: 'settings', label: '搜索历史保留周期', hint: '历史记录存多久', keywords: ['历史', '保留', '周期', 'retention', '清理历史'], anchor: 'me-settings-history-retention' },
  { id: 'theme-preference', tab: 'settings', label: '主题深浅偏好', hint: '跟随系统或固定深色', keywords: ['主题', '深浅', '账号', '跟随系统', '深色模式'], anchor: 'me-settings-theme-preference' },
  { id: 'home-modules', tab: 'settings', label: '首页模块显示', hint: 'AI 找站、影院等模块开关', keywords: ['首页模块', '模块显示', 'ai找站', '影院', '展板', '引导卡'], anchor: 'me-settings-display' },
  { id: 'new-tab', tab: 'settings', label: '新标签页打开站点', hint: '链接打开方式', keywords: ['新标签页', '打开方式', '链接', 'tab'], anchor: 'me-settings-toggles' },
  { id: 'zero-rtt', tab: 'settings', label: '0-RTT 推测意图即时计算', hint: '输入即算，不用等回车', keywords: ['0-rtt', '即时计算', '推测', '预热', '算式', '0rtt'], anchor: 'me-settings-toggles' },
  { id: 'daypart', tab: 'settings', label: '全天候时段场景流推荐', hint: '按时段推不同内容', keywords: ['场景流', '时段', '推荐', 'daypart'], anchor: 'me-settings-toggles' },
  { id: 'record-history', tab: 'settings', label: '自动记录搜索历史', hint: '搜索历史开关', keywords: ['记录历史', '搜索历史', 'history'], anchor: 'me-settings-toggles' },
  { id: 'telemetry', tab: 'settings', label: '匿名行为遥测上报', hint: '关闭数据收集', keywords: ['遥测', '数据收集', '隐私', 'telemetry', '上报', '关闭上报'], anchor: 'me-settings-toggles' },
  { id: 'onboarding', tab: 'settings', label: '新手引导', hint: '重新查看首页三步引导', keywords: ['新手引导', '引导', 'onboarding', '教程'], anchor: 'me-settings-onboarding' },
  { id: 'shortcuts', tab: 'settings', label: '快捷键速查矩阵', hint: '全部快捷键与键盘微动作', keywords: ['快捷键', '键盘', 'shortcuts', '矩阵', '命令'], anchor: 'shortcuts' },
  { id: 'restore-defaults', tab: 'settings', label: '恢复默认偏好', hint: '一键恢复默认设置', keywords: ['恢复默认', '重置设置', 'defaults', '默认值'], anchor: 'me-settings-panel' },
  // —— 个性化画像 Tab ——
  { id: 'profile-summary', tab: 'profile', label: '个性化画像', hint: '搜索重排与推荐的依据', keywords: ['画像', '偏好', '个性化', 'profile', '画像摘要'], anchor: 'profile-summary' },
  { id: 'profile-categories', tab: 'profile', label: '常浏览的类目', hint: '画像里的类目偏好', keywords: ['类目', '分类', '浏览', '常看'], anchor: 'profile-categories' },
  { id: 'profile-tags', tab: 'profile', label: '关注的标签', hint: '画像里的标签偏好', keywords: ['标签', 'tag', '关注'], anchor: 'profile-tags' },
  { id: 'profile-sites', tab: 'profile', label: '最近访问过的站点', hint: '画像里的站点记录', keywords: ['站点', '访问', '最近访问', '历史站点'], anchor: 'profile-sites' },
  { id: 'profile-reset', tab: 'profile', label: '重置画像', hint: '清除偏好与行为记录', keywords: ['重置画像', '清除画像', '重置', '清理画像'], anchor: 'profile-reset' },
  { id: 'profile-ai', tab: 'profile', label: 'AI 与扩展', hint: '模型与密钥配置', keywords: ['ai', '模型', '密钥', 'llm', '额度', '扩展'], anchor: 'profile-ai' },
]

const TAB_LABEL: Record<SettingsTabId, string> = {
  settings: '全局设置',
  profile: '个性化画像',
}

export function SettingsSearch({ onNavigate }: { onNavigate: (tab: SettingsTabId, anchor: string) => void }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listId = 'settings-search-results'

  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return SETTINGS_SEARCH_ENTRIES.filter((entry) => {
      const haystack = `${entry.label} ${entry.hint} ${entry.keywords.join(' ')}`.toLowerCase()
      return haystack.includes(q)
    }).slice(0, 8)
  }, [query])

  const pick = (entry: SettingsSearchEntry) => {
    onNavigate(entry.tab, entry.anchor)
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
      <label className="sr-only" htmlFor="settings-search">
        搜索设置
      </label>
      <div className="flex items-center gap-2 rounded-xl border border-border/70 bg-card/60 px-3 py-2 focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-ring/40">
        <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <input
          ref={inputRef}
          id="settings-search"
          type="search"
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-activedescendant={showList && results[active] ? `settings-search-option-${results[active].id}` : undefined}
          autoComplete="off"
          value={query}
          placeholder="搜索设置：试试「遥测」「快捷键」「画像」…"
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
          aria-label="设置搜索结果"
          className="absolute inset-x-0 top-full z-30 mt-1.5 overflow-hidden rounded-xl border border-border/70 bg-card shadow-lg"
        >
          {results.map((entry, index) => (
            <li
              key={entry.id}
              role="option"
              id={`settings-search-option-${entry.id}`}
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
                  {TAB_LABEL[entry.tab]}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {showEmpty && (
        <p className="absolute inset-x-0 top-full z-30 mt-1.5 rounded-xl border border-border/70 bg-card px-3 py-2 text-xs text-muted-foreground shadow-lg">
          没找到「{query.trim()}」相关的设置，换个词试试（比如「遥测」「快捷键」）。
        </p>
      )}
    </div>
  )
}
