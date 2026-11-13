'use client'

import { useMemo, useState } from 'react'
import {
  Palette,
  Search,
  Globe,
  Plus,
  Trash2,
  Wand2,
  AlertTriangle,
  Library,
  Check,
  Loader2,
  ChevronDown,
  ChevronUp,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import {
  THEME_ACCENTS,
  type ThemeAccent,
  type SitePackCategory,
  type SitePackSite,
  type SearchEngineItem,
  normalizePluginUrlKey,
} from '@/lib/plugins/plugin-manifest'
import { getAllSearchEngines } from '@/lib/plugins/search-pack-runtime'
import {
  fetchCategories,
  searchSites,
  listFavorites,
  type HubCategoryLite,
  type HubSite,
} from '@/lib/navhub-api'
import { getIdentity } from '@/lib/identity'
import { toast } from 'sonner'

export interface VisualPayloadBuilderProps {
  kind: string
  payloadJson: string
  onChangePayloadJson: (nextJson: string) => void
}

const CORE_THEME_TOKENS: Array<{ key: string; label: string; defaultLight: string; defaultDark: string }> = [
  { key: '--background', label: '页面背景', defaultLight: '0 0% 100%', defaultDark: '240 10% 4%' },
  { key: '--foreground', label: '主文字色', defaultLight: '240 10% 4%', defaultDark: '0 0% 98%' },
  { key: '--card', label: '卡片表面', defaultLight: '0 0% 99%', defaultDark: '240 10% 7%' },
  { key: '--card-foreground', label: '卡片文字', defaultLight: '240 10% 6%', defaultDark: '0 0% 96%' },
  { key: '--primary', label: '主题主色', defaultLight: '263.4 70% 50.4%', defaultDark: '263.4 70% 58%' },
  { key: '--primary-foreground', label: '主按钮文字', defaultLight: '0 0% 100%', defaultDark: '0 0% 100%' },
  { key: '--secondary', label: '次级表面', defaultLight: '240 5% 96%', defaultDark: '240 5% 15%' },
  { key: '--muted', label: '弱化底色', defaultLight: '240 5% 94%', defaultDark: '240 5% 13%' },
  { key: '--accent', label: '强调底色', defaultLight: '260 60% 95%', defaultDark: '263 40% 20%' },
  { key: '--border', label: '边框线条', defaultLight: '240 6% 90%', defaultDark: '240 5% 18%' },
  { key: '--ring', label: '聚焦描边', defaultLight: '263.4 70% 50.4%', defaultDark: '263.4 70% 58%' },
]

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

function hslTripleToHex(hsl: string | undefined, fallback = '#6d28d9'): string {
  if (!hsl) return fallback
  const m = /^(\d{1,3}(?:\.\d+)?)\s+(\d{1,3}(?:\.\d+)?)%\s+(\d{1,3}(?:\.\d+)?)%$/.exec(hsl.trim())
  if (!m) return fallback
  const h = ((Number(m[1]) % 360) + 360) % 360
  const s = clamp(Number(m[2]), 0, 100) / 100
  const l = clamp(Number(m[3]), 0, 100) / 100
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) => {
    const k = (n + h / 30) % 12
    const color = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1)
    return Math.round(255 * color)
      .toString(16)
      .padStart(2, '0')
  }
  return `#${f(0)}${f(8)}${f(4)}`
}

function hexToHslTriple(hex: string): string {
  const clean = hex.replace('#', '')
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '263 70% 50%'
  const r = parseInt(clean.slice(0, 2), 16) / 255
  const g = parseInt(clean.slice(2, 4), 16) / 255
  const b = parseInt(clean.slice(4, 6), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d !== 0) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60
    else if (max === g) h = ((b - r) / d + 2) * 60
    else h = ((r - g) / d + 4) * 60
  }
  const l = (max + min) / 2
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1))
  return `${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`
}

function normalizePrefix(prefix: string): string {
  const trimmed = prefix.trim()
  if (!trimmed) return ''
  return trimmed.startsWith('!') ? trimmed : `!${trimmed}`
}

function readTokenMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v
  }
  return out
}

function ThemeVisualBuilder({
  payload,
  onChange,
}: {
  payload: Record<string, unknown>
  onChange: (next: Record<string, unknown>) => void
}) {
  const [modeTab, setModeTab] = useState<'light' | 'dark'>('light')

  const accent = typeof payload.accent === 'string' ? payload.accent : undefined
  const tokens = readTokenMap(payload.tokens)
  const tokensDark = readTokenMap(payload.tokensDark)
  const activeTokens = modeTab === 'light' ? tokens : tokensDark

  const updateActiveToken = (key: string, value: string) => {
    const mapKey = modeTab === 'light' ? 'tokens' : 'tokensDark'
    const current = modeTab === 'light' ? { ...tokens } : { ...tokensDark }
    if (!value.trim()) {
      delete current[key]
    } else {
      current[key] = value.trim()
    }
    const nextPayload = { ...payload }
    if (Object.keys(current).length > 0) {
      nextPayload[mapKey] = current
    } else {
      delete nextPayload[mapKey]
    }
    onChange(nextPayload)
  }

  const generateBalancedDarkTokens = () => {
    const generated: Record<string, string> = {}
    for (const def of CORE_THEME_TOKENS) {
      if (def.key === '--primary' || def.key === '--ring') {
        generated[def.key] = tokens[def.key] || def.defaultDark
      } else {
        generated[def.key] = def.defaultDark
      }
    }
    if (tokens['--radius']) generated['--radius'] = tokens['--radius']
    onChange({ ...payload, tokensDark: generated })
    setModeTab('dark')
    toast.success('已生成暗黑模式推荐变量')
  }

  const radiusNum = (() => {
    const raw = activeTokens['--radius'] ?? tokens['--radius'] ?? '0.75rem'
    const parsed = parseFloat(raw)
    return Number.isFinite(parsed) ? clamp(parsed, 0, 2) : 0.75
  })()

  const previewBg = activeTokens['--background'] || (modeTab === 'dark' ? '240 10% 4%' : '0 0% 100%')
  const previewCard = activeTokens['--card'] || (modeTab === 'dark' ? '240 10% 7%' : '0 0% 99%')
  const previewFg = activeTokens['--foreground'] || (modeTab === 'dark' ? '0 0% 98%' : '240 10% 4%')
  const previewPrimary = activeTokens['--primary'] || '263.4 70% 50.4%'
  const previewPrimaryFg = activeTokens['--primary-foreground'] || '0 0% 100%'
  const previewBorder = activeTokens['--border'] || (modeTab === 'dark' ? '240 5% 18%' : '240 6% 90%')

  return (
    <div className="rounded-2xl border border-violet-500/25 bg-violet-500/5 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
          <Palette className="w-4 h-4 text-violet-500" />
          <span>可视化主题调色盘编辑器</span>
          {Object.keys(tokensDark).length > 0 && (
            <Badge variant="outline" className="text-[10px] border-violet-500/30 text-violet-600 dark:text-violet-300">
              双模已启用
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-1 rounded-lg bg-muted/60 p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => setModeTab('light')}
            className={cn(
              'px-2.5 py-1 rounded-md font-medium transition-colors',
              modeTab === 'light' ? 'bg-background text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            浅色 ({Object.keys(tokens).length})
          </button>
          <button
            type="button"
            onClick={() => setModeTab('dark')}
            className={cn(
              'px-2.5 py-1 rounded-md font-medium transition-colors',
              modeTab === 'dark' ? 'bg-background text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            深色 ({Object.keys(tokensDark).length})
          </button>
        </div>
      </div>

      {/* Accent 预设 + 迷你实时预览 */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-start">
        <div className="space-y-2">
          <div className="text-[11px] font-medium text-muted-foreground">强调色系 (accent)</div>
          <div className="flex flex-wrap gap-1.5">
            {THEME_ACCENTS.map((item: ThemeAccent) => (
              <button
                key={item}
                type="button"
                onClick={() => onChange({ ...payload, accent: item })}
                className={cn(
                  'px-2 py-1 rounded-lg border text-[11px] font-mono transition-colors',
                  accent === item
                    ? 'border-primary bg-primary/15 text-primary font-semibold'
                    : 'border-border/60 bg-background/70 text-muted-foreground hover:text-foreground',
                )}
              >
                {item}
              </button>
            ))}
          </div>

          <div className="pt-1 space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-muted-foreground">全局圆角 (--radius)</span>
              <span className="font-mono text-foreground">{radiusNum.toFixed(2)}rem</span>
            </div>
            <input
              type="range"
              min={0}
              max={1.5}
              step={0.05}
              value={radiusNum}
              onChange={(e) => updateActiveToken('--radius', `${Number(e.target.value).toFixed(2)}rem`)}
              className="w-full accent-primary cursor-pointer"
              aria-label="全局圆角半径"
            />
          </div>
        </div>

        {/* 实时风格预览窗 */}
        <div
          className="p-3 border shadow-2xs space-y-2 transition-colors"
          style={{
            backgroundColor: `hsl(${previewBg})`,
            color: `hsl(${previewFg})`,
            borderColor: `hsl(${previewBorder})`,
            borderRadius: `${radiusNum}rem`,
          }}
        >
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-semibold">
              {modeTab === 'dark' ? '暗黑模式实时预览' : '浅色模式实时预览'}
            </span>
            <span className="opacity-70 font-mono text-[10px]">{accent || 'default'}</span>
          </div>
          <div
            className="p-2.5 border flex items-center justify-between gap-2"
            style={{
              backgroundColor: `hsl(${previewCard})`,
              borderColor: `hsl(${previewBorder})`,
              borderRadius: `${Math.max(0.25, radiusNum * 0.8)}rem`,
            }}
          >
            <span className="text-[11px] opacity-90 truncate">卡片内容与边框对比效果</span>
            <span
              className="px-2 py-0.5 text-[10px] font-medium shrink-0"
              style={{
                backgroundColor: `hsl(${previewPrimary})`,
                color: `hsl(${previewPrimaryFg})`,
                borderRadius: `${Math.max(0.2, radiusNum * 0.6)}rem`,
              }}
            >
              主按钮
            </span>
          </div>
        </div>
      </div>

      {modeTab === 'dark' && Object.keys(tokensDark).length === 0 && (
        <div className="rounded-xl border border-violet-500/30 bg-background/70 p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-muted-foreground">
            尚未配置暗黑模式变量 (`tokensDark`)；可一键生成平衡暗黑配色后再微调。
          </span>
          <Button type="button" size="sm" variant="outline" onClick={generateBalancedDarkTokens} className="h-7 gap-1 text-xs">
            <Wand2 className="w-3.5 h-3.5 text-violet-500" />
            <span>生成暗黑推荐配色</span>
          </Button>
        </div>
      )}

      {/* 核心颜色变量网格 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
        {CORE_THEME_TOKENS.map((def) => {
          const val = activeTokens[def.key] || ''
          const fallbackHsl = modeTab === 'dark' ? def.defaultDark : def.defaultLight
          const hexVal = hslTripleToHex(val || fallbackHsl)
          return (
            <div
              key={`${modeTab}-${def.key}`}
              className="rounded-xl border border-border/60 bg-background/80 p-2 flex items-center gap-2"
            >
              <input
                type="color"
                aria-label={`${def.label} 颜色选择器`}
                value={hexVal}
                onChange={(e) => updateActiveToken(def.key, hexToHslTriple(e.target.value))}
                className="w-7 h-7 rounded-md border border-border/70 bg-transparent cursor-pointer shrink-0 p-0"
              />
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center justify-between gap-1 text-[10px]">
                  <span className="font-medium text-foreground truncate">{def.label}</span>
                  <span className="font-mono text-muted-foreground truncate">{def.key}</span>
                </div>
                <input
                  type="text"
                  value={val}
                  aria-label={`${def.label} HSL 值`}
                  placeholder={fallbackHsl}
                  onChange={(e) => updateActiveToken(def.key, e.target.value)}
                  className="w-full h-6 px-1.5 rounded border border-border/50 bg-background font-mono text-[10px] text-foreground focus:outline-hidden focus:ring-1 focus:ring-primary/40"
                />
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function SearchPackVisualBuilder({
  payload,
  onChange,
}: {
  payload: Record<string, unknown>
  onChange: (next: Record<string, unknown>) => void
}) {
  const engines = useMemo<SearchEngineItem[]>(() => {
    if (!Array.isArray(payload.engines)) return []
    return payload.engines.map((item) => {
      const r = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
      return {
        name: typeof r.name === 'string' ? r.name : '',
        prefix: typeof r.prefix === 'string' ? r.prefix : '',
        searchUrl: typeof r.searchUrl === 'string' ? r.searchUrl : '',
        description: typeof r.description === 'string' ? r.description : '',
        icon: typeof r.icon === 'string' ? r.icon : undefined,
      }
    })
  }, [payload.engines])

  const existingPrefixMap = useMemo(() => {
    if (typeof window === 'undefined') return new Map<string, string>()
    const map = new Map<string, string>()
    for (const ex of getAllSearchEngines()) {
      map.set(normalizePrefix(ex.prefix).toLowerCase(), ex.name)
    }
    return map
  }, [])

  const duplicateInPack = useMemo(() => {
    const counts = new Map<string, number>()
    for (const e of engines) {
      const key = normalizePrefix(e.prefix).toLowerCase()
      if (!key) continue
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return new Set(Array.from(counts.entries()).filter(([, c]) => c > 1).map(([k]) => k))
  }, [engines])

  const updateEngine = (index: number, patch: Partial<SearchEngineItem>) => {
    const next = engines.map((item, idx) => {
      if (idx !== index) return item
      const merged = { ...item, ...patch }
      const cleaned: SearchEngineItem = {
        name: merged.name,
        prefix: merged.prefix,
        searchUrl: merged.searchUrl,
      }
      if (merged.description?.trim()) cleaned.description = merged.description
      if (merged.icon?.trim()) cleaned.icon = merged.icon
      return cleaned
    })
    onChange({ ...payload, engines: next })
  }

  const addEngine = () => {
    onChange({
      ...payload,
      engines: [
        ...engines,
        {
          name: '新搜索引擎',
          prefix: `!s${engines.length + 1}`,
          searchUrl: 'https://example.com/search?q={q}',
          description: '',
        },
      ],
    })
  }

  const removeEngine = (index: number) => {
    const next = engines.filter((_, idx) => idx !== index)
    onChange({ ...payload, engines: next })
  }

  return (
    <div className="rounded-2xl border border-cyan-500/25 bg-cyan-500/5 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
          <Search className="w-4 h-4 text-cyan-500" />
          <span>可视化快捷搜索引擎编辑器 ({engines.length})</span>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={addEngine} className="h-7 gap-1 text-xs">
          <Plus className="w-3.5 h-3.5" />
          <span>添加引擎</span>
        </Button>
      </div>

      <div className="space-y-2 max-h-80 overflow-y-auto pr-0.5">
        {engines.map((eng, idx) => {
          const norm = normalizePrefix(eng.prefix).toLowerCase()
          const inPackDup = Boolean(norm && duplicateInPack.has(norm))
          const localConflict = norm ? existingPrefixMap.get(norm) : undefined
          const missingPlaceholder = Boolean(eng.searchUrl.trim() && !eng.searchUrl.includes('{q}'))
          const badPrefix = Boolean(eng.prefix.trim() && !/^![a-zA-Z0-9_-]{1,15}$/.test(eng.prefix.trim()))
          return (
            <div key={idx} className="rounded-xl border border-border/70 bg-background/85 p-3 space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                <div className="sm:col-span-3">
                  <label htmlFor={`engine-${idx}-name`} className="text-[10px] text-muted-foreground block mb-0.5">名称 *</label>
                  <input
                    id={`engine-${idx}-name`}
                    type="text"
                    value={eng.name}
                    onChange={(e) => updateEngine(idx, { name: e.target.value })}
                    placeholder="如 GitHub"
                    className="w-full h-7 px-2 rounded-lg border border-border bg-background text-xs"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor={`engine-${idx}-prefix`} className="text-[10px] text-muted-foreground block mb-0.5">!前缀 *</label>
                  <input
                    id={`engine-${idx}-prefix`}
                    type="text"
                    value={eng.prefix}
                    onChange={(e) => updateEngine(idx, { prefix: e.target.value })}
                    placeholder="!gh"
                    className={cn(
                      'w-full h-7 px-2 rounded-lg border bg-background font-mono text-xs',
                      badPrefix || inPackDup ? 'border-destructive' : 'border-border',
                    )}
                  />
                </div>
                <div className="sm:col-span-6">
                  <label htmlFor={`engine-${idx}-url`} className="text-[10px] text-muted-foreground block mb-0.5">搜索模板 (需含 {'{q}'}) *</label>
                  <input
                    id={`engine-${idx}-url`}
                    type="url"
                    value={eng.searchUrl}
                    onChange={(e) => updateEngine(idx, { searchUrl: e.target.value })}
                    placeholder="https://github.com/search?q={q}"
                    className={cn(
                      'w-full h-7 px-2 rounded-lg border bg-background font-mono text-xs',
                      missingPlaceholder ? 'border-amber-500' : 'border-border',
                    )}
                  />
                </div>
                <div className="sm:col-span-1 flex items-end justify-end">
                  <button
                    type="button"
                    onClick={() => removeEngine(idx)}
                    disabled={engines.length <= 1}
                    title="移除该搜索引擎"
                    className="h-7 px-2 rounded-lg text-muted-foreground hover:text-destructive-text hover:bg-destructive/15 disabled:opacity-30 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  aria-label={`搜索引擎 ${idx + 1} 简短说明`}
                  value={eng.description ?? ''}
                  onChange={(e) => updateEngine(idx, { description: e.target.value })}
                  placeholder="可选简短说明..."
                  className="flex-1 min-w-44 h-6 px-2 rounded-md border border-border/60 bg-background/60 text-[11px]"
                />
                {badPrefix && (
                  <span className="text-[10px] text-destructive-text flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3" /> 前缀需以 ! 开头（如 !gh）
                  </span>
                )}
                {missingPlaceholder && (
                  <span className="text-[10px] text-amber-600 dark:text-amber-400 flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3" /> 模板缺少 {'{q}'} 占位符
                  </span>
                )}
                {inPackDup && (
                  <span className="text-[10px] text-destructive-text flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3" /> 包内前缀重复
                  </span>
                )}
                {!inPackDup && localConflict && (
                  <span className="text-[10px] text-amber-600 dark:text-amber-400 flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3" /> 与本机「{localConflict}」同前缀
                  </span>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function SitePackVisualBuilder({
  payload,
  onChange,
}: {
  payload: Record<string, unknown>
  onChange: (next: Record<string, unknown>) => void
}) {
  const [importOpen, setImportOpen] = useState(false)
  const [importTab, setImportTab] = useState<'category' | 'favorites'>('category')
  const [categories, setCategories] = useState<HubCategoryLite[]>([])
  const [selectedCategoryId, setSelectedCategoryId] = useState('')
  const [candidateSites, setCandidateSites] = useState<
    Array<Pick<HubSite, 'id' | 'title' | 'url' | 'categoryId' | 'description' | 'tags'>>
  >([])
  const [selectedImportUrls, setSelectedImportUrls] = useState<Set<string>>(new Set())
  const [loadingImport, setLoadingImport] = useState(false)

  const sites = useMemo<SitePackSite[]>(() => {
    if (!Array.isArray(payload.sites)) return []
    return payload.sites.map((item) => {
      const r = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
      return {
        title: typeof r.title === 'string' ? r.title : '',
        url: typeof r.url === 'string' ? r.url : '',
        description: typeof r.description === 'string' ? r.description : undefined,
        category: typeof r.category === 'string' ? r.category : undefined,
        subCategory: typeof r.subCategory === 'string' ? r.subCategory : undefined,
        tags: Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === 'string') : undefined,
      }
    })
  }, [payload.sites])

  const packCategories = useMemo<SitePackCategory[]>(() => {
    if (!Array.isArray(payload.categories)) return []
    return payload.categories
      .map((item): SitePackCategory | null => {
        const r = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
        const title = typeof r.title === 'string' ? r.title : ''
        return title
          ? {
              title,
              description: typeof r.description === 'string' ? r.description : undefined,
              parentCategory: typeof r.parentCategory === 'string' ? r.parentCategory : undefined,
            }
          : null
      })
      .filter((c): c is SitePackCategory => c !== null)
  }, [payload.categories])

  const existingUrlSet = useMemo(
    () => new Set(sites.map((s) => normalizePluginUrlKey(s.url))),
    [sites],
  )

  const loadCategorySites = async (categoryId: string) => {
    setSelectedCategoryId(categoryId)
    if (!categoryId) {
      setCandidateSites([])
      return
    }
    setLoadingImport(true)
    const res = await searchSites({ q: '', categoryId, limit: 60, status: 'active' })
    const fetched = res.hits
      .map((h) => h.site)
      .filter((s): s is NonNullable<typeof s> => Boolean(s))
    setCandidateSites(fetched)
    setSelectedImportUrls(
      new Set(
        fetched
          .filter((s) => !existingUrlSet.has(normalizePluginUrlKey(s.url)))
          .map((s) => s.url),
      ),
    )
    setLoadingImport(false)
  }

  const openLibraryImporter = async () => {
    const nextOpen = !importOpen
    setImportOpen(nextOpen)
    if (!nextOpen) return
    if (categories.length === 0) {
      setLoadingImport(true)
      const cats = await fetchCategories()
      if (cats && cats.length > 0) {
        setCategories(cats)
        const leaf = cats.find((c) => Boolean(c.parentId)) ?? cats[0]
        await loadCategorySites(leaf.id)
      } else {
        setLoadingImport(false)
      }
    }
  }

  const switchImportTab = async (tab: 'category' | 'favorites') => {
    setImportTab(tab)
    if (tab === 'favorites') {
      setLoadingImport(true)
      const favs = await listFavorites(getIdentity())
      const favSites = favs.items
        .map((f) => f.site)
        .filter((s): s is NonNullable<typeof s> => Boolean(s))
      setCandidateSites(favSites)
      setSelectedImportUrls(
        new Set(
          favSites
            .filter((s) => !existingUrlSet.has(normalizePluginUrlKey(s.url)))
            .map((s) => s.url),
        ),
      )
      setLoadingImport(false)
    } else if (selectedCategoryId) {
      await loadCategorySites(selectedCategoryId)
    }
  }

  const handleConfirmImport = () => {
    const catById = new Map(categories.map((c) => [c.id, c.title]))
    const picked = candidateSites.filter(
      (s) => selectedImportUrls.has(s.url) && !existingUrlSet.has(normalizePluginUrlKey(s.url)),
    )
    if (picked.length === 0) {
      toast.info('所选站点均已在当前网址包内')
      return
    }
    const nextCategories = [...packCategories]
    const seenCat = new Set(nextCategories.map((c) => c.title))
    const appendedSites: SitePackSite[] = picked.map((s) => {
      const catTitle = (s.categoryId ? catById.get(s.categoryId) : undefined) || '常用推荐'
      if (!seenCat.has(catTitle)) {
        seenCat.add(catTitle)
        nextCategories.push({ title: catTitle })
      }
      return {
        title: s.title,
        url: s.url,
        ...(s.description ? { description: s.description.slice(0, 280) } : {}),
        category: catTitle,
        ...(Array.isArray(s.tags) && s.tags.length > 0 ? { tags: s.tags.slice(0, 5) } : {}),
      }
    })
    onChange({
      ...payload,
      categories: nextCategories,
      sites: [...sites, ...appendedSites],
    })
    toast.success(`已从导航库导入 ${appendedSites.length} 个站点`)
    setImportOpen(false)
  }

  const updateSite = (index: number, patch: Partial<SitePackSite>) => {
    const next = sites.map((s, i) => (i === index ? { ...s, ...patch } : s))
    onChange({ ...payload, sites: next })
  }

  const addEmptySite = () => {
    const defaultCategory = packCategories[0]?.title || '常用工具'
    onChange({
      ...payload,
      categories: packCategories.length > 0 ? packCategories : [{ title: defaultCategory }],
      sites: [...sites, { title: '', url: 'https://', category: defaultCategory }],
    })
  }

  const removeSite = (index: number) => {
    onChange({ ...payload, sites: sites.filter((_, i) => i !== index) })
  }

  return (
    <div className="rounded-2xl border border-sky-500/25 bg-sky-500/5 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
          <Globe className="w-4 h-4 text-sky-500" />
          <span>
            可视化网址清单编辑器 ({sites.length} 站点 · {packCategories.length} 分类)
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" variant="outline" onClick={() => void openLibraryImporter()} className="h-7 gap-1 text-xs">
            <Library className="w-3.5 h-3.5 text-sky-500" />
            <span>从我的导航库导入</span>
            {importOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={addEmptySite} className="h-7 gap-1 text-xs">
            <Plus className="w-3.5 h-3.5" />
            <span>添加站点</span>
          </Button>
        </div>
      </div>

      {importOpen && (
        <div className="rounded-xl border border-sky-500/30 bg-background/95 p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 rounded-lg bg-muted/60 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => void switchImportTab('category')}
                className={cn(
                  'px-2.5 py-1 rounded-md font-medium',
                  importTab === 'category' ? 'bg-background text-foreground shadow-2xs' : 'text-muted-foreground',
                )}
              >
                按导航分类
              </button>
              <button
                type="button"
                onClick={() => void switchImportTab('favorites')}
                className={cn(
                  'px-2.5 py-1 rounded-md font-medium',
                  importTab === 'favorites' ? 'bg-background text-foreground shadow-2xs' : 'text-muted-foreground',
                )}
              >
                我的收藏夹
              </button>
            </div>
            {importTab === 'category' && categories.length > 0 && (
              <select
                aria-label="选择导入分类"
                value={selectedCategoryId}
                onChange={(e) => void loadCategorySites(e.target.value)}
                className="h-7 rounded-lg border border-border bg-background px-2 text-xs max-w-52"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            )}
          </div>

          {loadingImport ? (
            <div className="py-4 flex items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>加载导航库站点中…</span>
            </div>
          ) : candidateSites.length === 0 ? (
            <p className="py-3 text-center text-xs text-muted-foreground">当前列表暂无可导入站点</p>
          ) : (
            <>
              <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                {candidateSites.map((s) => {
                  const alreadyInPack = existingUrlSet.has(normalizePluginUrlKey(s.url))
                  const checked = !alreadyInPack && selectedImportUrls.has(s.url)
                  return (
                    <label
                      key={s.id}
                      className={cn(
                        'flex items-center gap-2 px-2 py-1 rounded-lg text-xs cursor-pointer hover:bg-muted/50',
                        alreadyInPack && 'opacity-50 cursor-not-allowed',
                      )}
                    >
                      <input
                        type="checkbox"
                        disabled={alreadyInPack}
                        checked={checked}
                        onChange={(e) => {
                          const next = new Set(selectedImportUrls)
                          if (e.target.checked) next.add(s.url)
                          else next.delete(s.url)
                          setSelectedImportUrls(next)
                        }}
                        className="rounded border-border"
                      />
                      <span className="font-medium text-foreground truncate flex-1">{s.title}</span>
                      <span className="font-mono text-[10px] text-muted-foreground truncate max-w-44">{s.url}</span>
                      {alreadyInPack && <span className="text-[10px] text-emerald-600 shrink-0">已含</span>}
                    </label>
                  )
                })}
              </div>
              <div className="flex items-center justify-between pt-1 border-t border-border/50 text-xs">
                <span className="text-[11px] text-muted-foreground">已选 {selectedImportUrls.size} 个新站点</span>
                <Button type="button" size="sm" onClick={handleConfirmImport} className="h-7 gap-1 text-xs">
                  <Check className="w-3.5 h-3.5" />
                  <span>导入选中站点</span>
                </Button>
              </div>
            </>
          )}
        </div>
      )}

      <div className="space-y-1.5 max-h-72 overflow-y-auto pr-0.5">
        {sites.map((site, idx) => (
          <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 items-center rounded-xl border border-border/60 bg-background/80 p-2">
            <input
              type="text"
              value={site.title}
              onChange={(e) => updateSite(idx, { title: e.target.value })}
              placeholder="站点名称"
              aria-label={`站点 ${idx + 1} 名称`}
              className="sm:col-span-3 h-7 px-2 rounded-lg border border-border bg-background text-xs"
            />
            <input
              type="url"
              value={site.url}
              onChange={(e) => updateSite(idx, { url: e.target.value })}
              placeholder="https://..."
              aria-label={`站点 ${idx + 1} URL`}
              className="sm:col-span-5 h-7 px-2 rounded-lg border border-border bg-background font-mono text-xs"
            />
            <input
              type="text"
              value={site.category ?? ''}
              onChange={(e) => updateSite(idx, { category: e.target.value || undefined })}
              placeholder="分类名称"
              aria-label={`站点 ${idx + 1} 分类`}
              className="sm:col-span-3 h-7 px-2 rounded-lg border border-border bg-background text-xs"
            />
            <div className="sm:col-span-1 flex justify-end">
              <button
                type="button"
                onClick={() => removeSite(idx)}
                disabled={sites.length <= 1}
                title="删除此站点"
                className="h-7 px-2 rounded-lg text-muted-foreground hover:text-destructive-text hover:bg-destructive/15 disabled:opacity-30 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export function VisualPayloadBuilder({ kind, payloadJson, onChangePayloadJson }: VisualPayloadBuilderProps) {
  if (kind !== 'theme' && kind !== 'search-pack' && kind !== 'site-pack') {
    return null
  }

  const parsed = parseJsonSafe(payloadJson)
  if (!parsed) {
    return (
      <div className="rounded-xl border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-300 flex items-center gap-2">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span>当前 JSON 语法暂未闭合，请在下框修正括号/引号后自动恢复可视化编辑器。</span>
      </div>
    )
  }

  const handleUpdate = (next: Record<string, unknown>) => {
    onChangePayloadJson(JSON.stringify(next, null, 2))
  }

  if (kind === 'theme') {
    return <ThemeVisualBuilder payload={parsed} onChange={handleUpdate} />
  }
  if (kind === 'search-pack') {
    return <SearchPackVisualBuilder payload={parsed} onChange={handleUpdate} />
  }
  return <SitePackVisualBuilder payload={parsed} onChange={handleUpdate} />
}
