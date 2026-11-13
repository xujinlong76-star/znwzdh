'use client'

/**
 * 用户中心首屏 5 入口（C 档激进简化）：收藏、追剧清单、成长、设置、数据与安全。
 * 首屏只留这 5 张卡；其余入口全在 /me/all。纯展示，数字由概览传入，不自己取数。
 */
import Link from 'next/link'
import { Clapperboard, FolderHeart, Settings2, ShieldCheck, Sparkles } from 'lucide-react'

export interface FiveEntryStripProps {
  favoritesCount: number
  watchlistCount: number
  growthLevel: number | null
  growthTitle: string | null
  densityLabel: string
  vaultLabel: string
}

export function FiveEntryStrip({
  favoritesCount,
  watchlistCount,
  growthLevel,
  growthTitle,
  densityLabel,
  vaultLabel,
}: FiveEntryStripProps) {
  const items = [
    {
      href: '/favorites',
      label: '收藏',
      hint: '收藏与文件夹',
      icon: FolderHeart,
      badge: favoritesCount > 0 ? `${favoritesCount} 个站点` : '分组、备注、同步',
    },
    {
      href: '/me/watchlist',
      label: '追剧清单',
      hint: '在追的剧与进度',
      icon: Clapperboard,
      badge: watchlistCount > 0 ? `${watchlistCount} 部在追` : '还没在追的剧',
    },
    {
      href: '/me/growth',
      label: '成长',
      hint: '等级、经验与徽章',
      icon: Sparkles,
      badge: growthLevel !== null ? `Lv.${growthLevel}${growthTitle ? ` · ${growthTitle}` : ''}` : '看看我的成长',
    },
    {
      href: '/me/settings',
      label: '设置',
      hint: '全局设置与偏好',
      icon: Settings2,
      badge: `${densityLabel}密度`,
    },
    {
      href: '/me/data',
      label: '数据与安全',
      hint: '导出、隐私与删除',
      icon: ShieldCheck,
      badge: vaultLabel,
    },
  ]

  return (
    <section aria-label="常用入口" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {items.map(({ href, label, hint, icon: Icon, badge }) => (
        <Link
          key={href}
          href={href}
          className="group flex flex-col gap-1.5 rounded-2xl border border-border/70 bg-card/60 p-4 transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/40 hover:bg-primary/5 hover:shadow-md dark:hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary transition-colors group-hover:bg-primary/20">
            <Icon className="h-5 w-5" aria-hidden />
          </span>
          <span className="text-sm font-semibold">{label}</span>
          <span className="text-xs text-muted-foreground">{hint}</span>
          <span className="text-xs font-medium text-primary">{badge}</span>
        </Link>
      ))}
    </section>
  )
}
