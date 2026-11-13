'use client'

/**
 * 分组入口：替代原「更多管理入口」。
 * 与顶部子导航互补——这里按「内容 / 偏好 / 扩展 / 数据」说明每组能做什么
 * （偏好排在扩展之前：设置与画像的打开频率远高于插件与工作空间）。
 *
 * 栅格重构（V5）：
 * 1. 严格 4 组 × 3 项 = 12 张卡片对称 Bento 矩阵，消除原先「左二右三」造成的底部留白凹陷；
 * 2. 补齐「智能书签导入 (/import)」与「快捷键与命令面板 (/me/settings#shortcuts)」；
 * 3. 注入实时遥测胶囊徽章（Live Telemetry Badges），直观展示当前状态与容量。
 *
 * A 档（用户中心简化）：
 * 4. 扩展组补第 4 项「DIY 排版工坊」，深链 /?diy=edit 直达首页编排模式；
 *    组数仍为 4，卡片总数 12 → 13，顶部计数改为动态计算。
 *
 * B 档（用户中心简化）：
 * 5. 各组可折叠，默认只展开「内容」组；偏好 / 扩展 / 数据默认收起，点标题展开。
 *    遥测徽章照常计算（不依赖 DOM 是否渲染），折叠不丢状态。
 */
import Link from 'next/link'
import { useEffect, useState } from 'react'
import {
  ArrowRight,
  Bot,
  ChevronDown,
  Command,
  Download,
  FileUp,
  FolderHeart,
  KeyRound,
  Package,
  Search,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Users,
} from 'lucide-react'
import { CARD_DENSITY_OPTIONS, readLocalUserSettings, type UserSettingsModel } from '@/lib/user-settings'
import { FAVORITES_STORAGE_KEY, parseFavorites } from '@/lib/favorites-storage'

interface EntryItem {
  href: string
  label: string
  hint: string
  icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>
  badgeKey: string
  defaultBadge: string
}

interface GroupDefinition {
  title: string
  items: readonly EntryItem[]
}

const GROUPS: readonly GroupDefinition[] = [
  {
    title: '内容',
    items: [
      {
        href: '/favorites',
        label: '收藏与文件夹',
        hint: '分组、备注、同步、金库',
        icon: FolderHeart,
        badgeKey: 'favorites',
        defaultBadge: 'E2EE 加密',
      },
      {
        href: '/me/history',
        label: '搜索历史',
        hint: '逐条删除或清空',
        icon: Search,
        badgeKey: 'history',
        defaultBadge: '本地保留',
      },
      {
        href: '/import',
        label: '智能书签导入',
        hint: 'HTML / 浏览器书签',
        icon: FileUp,
        badgeKey: 'import',
        defaultBadge: '0-RTT 解析',
      },
    ],
  },
  {
    title: '偏好',
    items: [
      {
        href: '/preferences',
        label: '个性化画像',
        hint: '画像、行为信号、个人模型',
        icon: Bot,
        badgeKey: 'preferences',
        defaultBadge: '画像就绪',
      },
      {
        href: '/me/settings',
        label: '全局设置',
        hint: '搜索、密度、0-RTT、隐私',
        icon: Settings2,
        badgeKey: 'settings',
        defaultBadge: '舒适密度',
      },
      {
        href: '/me/settings#shortcuts',
        label: '快捷键与命令面板',
        hint: 'Ctrl+K / 键盘微动作',
        icon: Command,
        badgeKey: 'shortcuts',
        defaultBadge: '⌘K /',
      },
    ],
  },
  {
    title: '扩展',
    items: [
      {
        href: '/me/plugins',
        label: '插件中心',
        hint: '已安装 / 我发布 / 投稿',
        icon: Package,
        badgeKey: 'plugins',
        defaultBadge: '77 款生态',
      },
      {
        href: '/me/workspaces',
        label: '工作空间',
        hint: '团队协作与成员角色',
        icon: Users,
        badgeKey: 'workspaces',
        defaultBadge: '个人空间',
      },
      {
        href: '/custom',
        label: '模块化工作台',
        hint: '拖拽与缩放首页模块',
        icon: Sparkles,
        badgeKey: 'custom',
        defaultBadge: '自由排版',
      },
      {
        href: '/?diy=edit',
        label: 'DIY 排版工坊',
        hint: '进首页编排模式，拖拽调整模块',
        icon: SlidersHorizontal,
        badgeKey: 'diy',
        defaultBadge: 'Ctrl+E',
      },
    ],
  },
  {
    title: '数据',
    items: [
      {
        href: '/me/account',
        label: '账号与身份',
        hint: '资料、匿名合并、自检',
        icon: ShieldCheck,
        badgeKey: 'account',
        defaultBadge: 'Local-First',
      },
      {
        href: '/me/vault',
        label: '云端金库',
        hint: 'E2EE 密文状态与删除',
        icon: KeyRound,
        badgeKey: 'vault',
        defaultBadge: 'AES-GCM',
      },
      {
        href: '/me/data',
        label: '导出与删除',
        hint: 'JSON / 书签 / 云端删除',
        icon: Download,
        badgeKey: 'data',
        defaultBadge: '自主可控',
      },
    ],
  },
] as const

export interface EntryGroupsProps {
  favoritesCount?: number
  installedPluginsCount?: number
  searchesCount?: number
  vaultExists?: boolean
  profileReady?: boolean
  anonymous?: boolean
  settings?: UserSettingsModel
  /** C 档：/me/all 默认全开；概览不再渲染分组入口，默认仍只开「内容」组 */
  defaultOpenAll?: boolean
}

export function EntryGroups({
  favoritesCount,
  installedPluginsCount,
  searchesCount,
  vaultExists,
  profileReady,
  anonymous,
  settings,
  defaultOpenAll = false,
}: EntryGroupsProps) {
  const [telemetry, setTelemetry] = useState<Record<string, string>>({})
  // B 档：次要组默认折叠，只开「内容」——首屏少 10 张卡片，找入口再展开。
  // C 档：/me/all 默认全开四组。
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(
    defaultOpenAll ? { 内容: true, 偏好: true, 扩展: true, 数据: true } : { 内容: true },
  )

  useEffect(() => {
    if (typeof window === 'undefined') return
    const s = settings ?? readLocalUserSettings()
    const densityOpt = CARD_DENSITY_OPTIONS.find((o) => o.value === s.cardDensity)
    const densityLabel = densityOpt ? densityOpt.label.split(' (')[0] : '舒适'

    // 读取本地收藏数量（若未传入）
    let favCount = favoritesCount
    if (typeof favCount !== 'number') {
      try {
        const raw = window.localStorage.getItem(FAVORITES_STORAGE_KEY)
        if (raw) {
          const parsed = parseFavorites(raw)
          favCount = parsed.items.length
        }
      } catch {
        // LocalStorage unavailable in SSR or strict privacy mode
        favCount = 0
      }
    }

    setTelemetry({
      favorites: typeof favCount === 'number' && favCount > 0 ? `${favCount} 个站点` : 'E2EE 加密',
      plugins: typeof installedPluginsCount === 'number' && installedPluginsCount > 0 ? `${installedPluginsCount} 已安装` : '77 款生态',
      settings: `${densityLabel}密度`,
      history: typeof searchesCount === 'number' && searchesCount > 0
        ? `${searchesCount} 条记录`
        : (s.searchHistoryEnabled ? '已开启记录' : (anonymous ? '匿名仍会记录' : '已暂停记录')),
      shortcuts: s.spotlightShortcut === 'slash' ? '仅 / 键' : s.spotlightShortcut === 'mod+k' ? '⌘K' : '⌘K 或 /',
      account: anonymous ? '未登录(临时)' : (profileReady ? '已同步' : 'Local-First'),
      vault: vaultExists ? '已初始化' : 'AES-GCM',
      preferences: profileReady ? '画像已就绪' : '本地偏好',
      data: '自主可控',
      import: '0-RTT 解析',
      workspaces: '个人空间',
      custom: '自由排版',
      diy: 'Ctrl+E',
    })
  }, [favoritesCount, installedPluginsCount, searchesCount, vaultExists, profileReady, anonymous, settings])

  return (
    <section aria-label="分组入口" className="rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold tracking-tight">全部入口</h2>
        <span className="text-xs text-muted-foreground">{GROUPS.length} 组 {GROUPS.reduce((n, g) => n + g.items.length, 0)} 个功能域</span>
      </div>

      <div className="mt-3.5 grid gap-x-5 gap-y-4 sm:grid-cols-2 xl:grid-cols-4">
        {GROUPS.map((group) => {
          const open = openGroups[group.title] ?? false
          return (
          <div key={group.title} className="min-w-0">
            <button
              type="button"
              aria-expanded={open}
              aria-controls={`entry-group-${group.title}`}
              onClick={() => setOpenGroups((prev) => ({ ...prev, [group.title]: !open }))}
              className="flex w-full items-center gap-2 rounded-md text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span aria-hidden className="h-px w-3 bg-primary/50" />
              {group.title}
              <span className="font-normal normal-case tracking-normal">{group.items.length} 项</span>
              <ChevronDown
                className={`ml-auto h-3.5 w-3.5 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
                aria-hidden
              />
            </button>
            {open && (
            <ul id={`entry-group-${group.title}`} className="mt-2 space-y-1.5">
              {group.items.map(({ href, label, hint, icon: Icon, badgeKey, defaultBadge }) => {
                const liveBadge = telemetry[badgeKey] || defaultBadge
                return (
                  <li key={href}>
                    <Link
                      href={href}
                      className="group flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-background/50 px-2.5 py-2 text-xs transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/40 hover:bg-primary/5 hover:shadow-sm dark:hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-muted/70 text-muted-foreground transition-colors group-hover:bg-primary/10 group-hover:text-primary">
                          <Icon className="h-3.5 w-3.5" aria-hidden />
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{label}</span>
                          <span aria-hidden className="block truncate text-xs text-muted-foreground">
                            {hint}
                          </span>
                        </span>
                      </span>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <span
                          data-telemetry={badgeKey}
                          className="rounded-md border border-border/50 bg-muted/40 px-1.5 py-0.5 text-xs font-mono text-muted-foreground transition-colors group-hover:border-primary/30 group-hover:bg-primary/10 group-hover:text-primary"
                        >
                          {liveBadge}
                        </span>
                        <ArrowRight
                          className="h-3.5 w-3.5 shrink-0 text-muted-foreground opacity-0 transition-all group-hover:translate-x-0.5 group-hover:opacity-100"
                          aria-hidden
                        />
                      </div>
                    </Link>
                  </li>
                )
              })}
            </ul>
            )}
          </div>
          )
        })}
      </div>
    </section>
  )
}
