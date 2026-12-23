/** 插件详情页壳与面板/弹窗组件的共享类型与纯派生逻辑。 */

/** 详情视图图标集（自 plugin-detail-view 拆出，巨型文件行数棘轮只降不升）。 */
export {
  ArrowLeft,
  GitFork,
  Heart,
  Palette,
  Star,
  Download,
  Check,
  FileJson,
  ExternalLink,
  ShieldCheck,
  Sparkles,
  Info,
  RotateCcw,
  Share2,
  Loader2,
  History,
  MessageSquare,
  Award,
  AlertTriangle,
  Upload,
} from 'lucide-react'
export type DetailTab = 'preview' | 'diff' | 'impact' | 'raw' | 'history' | 'reviews'
export const DETAIL_TABS: DetailTab[] = ['preview', 'diff', 'impact', 'raw', 'history', 'reviews']

export interface BundleDetailTotals {
  sites: number
  categories: number
  engines: number
  tokens: number
}

/** 汇总组合包当前可用成员的影响范围；不修改输入，缺省计数按 0 处理。 */
export function sumBundleDetailItems<
  T extends {
    summary?: {
      siteCount?: number
      categoryCount?: number
      engineCount?: number
      themeTokenCount?: number
    } | null
  },
>(items: readonly T[] | null | undefined): BundleDetailTotals {
  return (items ?? []).reduce(
    (acc, item) => {
      acc.sites += item.summary?.siteCount ?? 0
      acc.categories += item.summary?.categoryCount ?? 0
      acc.engines += item.summary?.engineCount ?? 0
      acc.tokens += item.summary?.themeTokenCount ?? 0
      return acc
    },
    { sites: 0, categories: 0, engines: 0, tokens: 0 },
  )
}
