import Link from 'next/link'
import type { HubPluginItem } from '@/lib/navhub-api/plugins';
import {
  MARKETPLACE_CATEGORIES_PATH,
  MARKETPLACE_KIND_LABELS,
} from '@/lib/plugins/marketplace-categories'

/**
 * 首页插件精选区（P2-12，2026-11-17；M-01 恢复挂载，2026-11-25）。
 *
 * 此前首页 page.tsx 零 marketplace/plugin 命中，插件市场只藏在全局工具栏
 * 下拉与页脚里。本区放在导航内容之前：标题 + 两条
 * 常驻入口（进入市场 / 按分类浏览）+ 至多 6 个精选插件直链。
 * 标题用验收口径「插件精选」（M-01 按此文案普查）。
 *
 * 仅 DIY 编辑态懒加载：精选取不到（中枢抖动）时不编假插件名，只留入口与
 * 一句如实说明——空精选不是空市场。
 */
export function HomePluginSpotlight({ items }: { items: Pick<HubPluginItem, "id" | "slug" | "name" | "kind">[] | null }) {
  const featured = (items ?? []).slice(0, 6)
  return (
    <section
      data-testid="home-plugin-spotlight"
      aria-label="插件精选"
      className="mx-auto w-full max-w-[1600px] px-4 sm:px-6 md:px-8 pt-4 pb-2"
    >
      <div className="rounded-xl border border-primary/20 bg-primary/5 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-foreground">插件精选</h2>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <Link href="/marketplace" prefetch={false} className="text-primary hover:underline">
              进入插件市场 →
            </Link>
            <Link href={MARKETPLACE_CATEGORIES_PATH} prefetch={false} className="text-primary hover:underline">
              按分类浏览 →
            </Link>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          声明式网址包、工作台预设与主题扩展，一键装进你的导航——无可执行代码，只改配置。
        </p>
        {featured.length > 0 ? (
          <ul className="flex flex-wrap gap-2">
            {featured.map((plugin) => (
              <li key={plugin.id}>
                <Link
                  href={`/marketplace/${encodeURIComponent(plugin.slug)}`}
                  prefetch={false}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-border/70 bg-background text-xs text-foreground hover:text-primary hover:border-primary/40 transition-colors"
                >
                  <span className="max-w-[180px] truncate">{plugin.name}</span>
                  <span className="shrink-0 whitespace-nowrap text-muted-foreground">· {(Object.hasOwn(MARKETPLACE_KIND_LABELS, plugin.kind) ? MARKETPLACE_KIND_LABELS[plugin.kind] : undefined) ?? plugin.kind}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground" role="status">
            精选暂时不可用，先去分类页逛逛。
          </p>
        )}
      </div>
    </section>
  )
}
