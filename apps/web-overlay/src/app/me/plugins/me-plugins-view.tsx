'use client'

/**
 * 「插件中心」：用户中心内的插件枢纽页（非扩展管理页）。
 *
 * 落点（2026-11-30 /me/plugins 修复线定性，见审计表 P1–P6）：
 * 本页只做枢纽——4 张入口卡 + 工作台入口区，计数只读 GET /api/me；
 * 真正的开关/卸载实现在 /marketplace/installed（P2/P4 的落点，须主聊定夺
 * 是否扩范围，不擅自扩）；工作台布局的恢复默认入口与影响范围弹窗
 * （P3/P6）目前全站只有 /me/settings 的「恢复默认偏好」（且只恢复云端
 * 偏好，不重置卡片排布与功能开关），不在本页造一个假入口。本页只修
 * 枢纽层面可修项：页头横幅与返回链接移除（G1/G2）、状态概览条 +
 * 下划线二级切换（P1）、容器挂载方式（G6）、0 安装空态（G10）。
 *
 * 数据只读 `GET /api/me` 的 counts（已装 / 星标 / 我发布），不新增接口；
 * 取数失败必须落 error + 重试，**不得把失败渲染成 0**。
 * 匿名态计数按 0 展示（本页既有口径，见下方 AnonymousHint 文案），
 * 0 安装空态只在 ready 态出现——匿名态的 0 不是“确实没有安装”，
 * 不能按空态引导。
 */
import Link from 'next/link'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Footer } from '@/components/footer'
import { AnonymousHint } from '@/components/user-center/anonymous-hint'
import { SectionState } from '@/components/user-center/section-state'
import { useMeOverview } from '@/hooks/use-me-overview'
import { ArrowRight, LayoutGrid, PackageCheck, Send, Sparkles, Star } from 'lucide-react'

type PluginsTab = 'all' | 'extensions' | 'workbench'

const TABS: Array<{ key: PluginsTab; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'extensions', label: '扩展入口' },
  { key: 'workbench', label: '工作台模块' },
]

export function MePluginsView() {
  const { state, overview, error, reload } = useMeOverview()
  const [tab, setTab] = useState<PluginsTab>('all')

  const counts = overview?.counts
  // 卡片语言与概览统计卡一致：专属色相芯片 + 悬浮微抬升；投稿是行动入口而非计数，
  // 用 cta 文案占住数字位，避免四张卡出现“缺一角”的节奏断层
  const cards: Array<{
    href: string
    title: string
    hint: string
    icon: typeof PackageCheck
    count: number | undefined
    chip: string
    cta?: string
  }> = [
    {
      href: '/marketplace/installed',
      title: '已安装插件',
      hint: '主题、搜索包、网址包；升级与卸载',
      icon: PackageCheck,
      count: counts?.activePluginInstalls,
      chip: 'bg-violet-500/10 text-violet-700 dark:text-violet-300',
    },
    {
      href: '/marketplace/mine',
      title: '我发布的插件',
      hint: '版本、审核状态与更新',
      icon: Sparkles,
      count: counts?.authoredPlugins,
      chip: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    },
    {
      href: '/marketplace?starred=1',
      title: '星标插件',
      hint: '只看你已星标的插件',
      icon: Star,
      count: counts?.pluginStars,
      chip: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
    },
    {
      href: '/submit',
      title: '投稿新站点 / 插件',
      hint: '提交后进入审核队列',
      icon: Send,
      count: undefined,
      chip: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
      cta: '立即投稿',
    },
  ]

  const showExtensions = tab === 'all' || tab === 'extensions'
  const showWorkbench = tab === 'all' || tab === 'workbench'

  return (
    // G6：壳层 UserCenterShell 已提供 max-w-6xl / px-4 py-4 的主容器，
    // 本页不再套内层 Container（旧版 max-w-2xl + 嵌套 <main>），只留间距。
    // id="main-content" 保留：layout 里的「跳到主要内容」锚点仍命中此处。
    <div id="main-content" className="space-y-5">
      {/* G1/G2：横幅页头与「← 用户中心」返回链接已移除（壳层顶栏已接管导航）；
          仅保留一级标题行：无灰底横幅、无光晕，供读屏与 e2e 锚定（heading '插件中心'）。 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold tracking-tight">插件中心</h1>
        <Button asChild variant="outline" size="sm" className="text-xs">
          <Link href="/marketplace">前往插件市场</Link>
        </Button>
      </div>

      {state === 'loading' && (
        <SectionState variant="loading" rows={4} rowClassName="h-28" loadingLabel="正在加载插件数据" />
      )}

      {state === 'error' && (
        <SectionState
          variant="error"
          title="插件数据暂时取不到"
          description={error ?? '这不代表你没有安装插件——恢复后计数会回来。'}
          onRetry={() => void reload()}
        />
      )}

      {(state === 'ready' || state === 'anonymous') && (
        <>
          {state === 'anonymous' && (
            <AnonymousHint
              description="插件安装记录保存在本机，登录后自动同步到云端。下方计数按 0 展示。"
              callbackUrl="/me/plugins"
              secondaryHref="/marketplace"
              secondaryLabel="去插件市场逛逛"
            />
          )}

          {/* P1 状态概览：真实计数（已安装 / 我发布 / 星标），只读 /api/me；
              匿名态按既有口径展示 0，失败态不渲染本条（见上方 error 分支）。 */}
          <section
            aria-label="插件状态概览"
            className="rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5"
          >
            <dl className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <div className="flex items-baseline gap-1.5">
                <dt className="text-xs text-muted-foreground">已安装</dt>
                <dd className="text-xl font-semibold leading-none tabular-nums">
                  {counts?.activePluginInstalls ?? 0}
                </dd>
              </div>
              <div className="flex items-baseline gap-1.5">
                <dt className="text-xs text-muted-foreground">我发布</dt>
                <dd className="text-xl font-semibold leading-none tabular-nums">
                  {counts?.authoredPlugins ?? 0}
                </dd>
              </div>
              <div className="flex items-baseline gap-1.5">
                <dt className="text-xs text-muted-foreground">星标</dt>
                <dd className="text-xl font-semibold leading-none tabular-nums">
                  {counts?.pluginStars ?? 0}
                </dd>
              </div>
            </dl>
            <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
              已安装、我发布、星标与投稿都在这里；具体管理仍在插件市场的对应页面完成。
            </p>
          </section>

          {/* P1 二级切换：下划线式（与壳层 subTabs 同款，不复用一级黑底胶囊）；
              仅切换本页两个区域的显隐，不导航、不造假数据。 */}
          <div
            role="tablist"
            aria-label="插件内容切换"
            className="flex items-center gap-1 overflow-x-auto border-b no-scrollbar"
          >
            {TABS.map((t) => {
              const active = t.key === tab
              return (
                <button
                  key={t.key}
                  id={`plugins-tab-${t.key}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`plugins-sub-tab-${t.key}`}
                  className={
                    active
                      ? 'shrink-0 whitespace-nowrap border-b-2 border-slate-900 px-3 py-2 text-sm font-medium text-slate-900'
                      : 'shrink-0 whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-sm text-slate-500 hover:text-slate-900'
                  }
                  onClick={() => setTab(t.key)}
                >
                  {t.label}
                </button>
              )
            })}
          </div>

          <div role="tabpanel" aria-labelledby={`plugins-tab-${tab}`} className="space-y-5">
            {showExtensions && (
              <section aria-label="插件入口" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {cards.map(({ href, title, hint, icon: Icon, count, chip, ...rest }) => (
                  <Link
                    key={href}
                    href={href}
                    className="group flex h-full flex-col justify-between gap-3 rounded-2xl border border-border/70 bg-card/60 p-4 transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/40 hover:bg-primary/5 hover:shadow-md dark:hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${chip}`}>
                          <Icon className="h-4 w-4" aria-hidden />
                        </span>
                        <span className="truncate text-sm font-medium">{title}</span>
                      </span>
                      <ArrowRight
                        className="h-4 w-4 shrink-0 text-border transition-all group-hover:translate-x-0.5 group-hover:text-primary"
                        aria-hidden
                      />
                    </div>
                    <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">{hint}</p>
                    {typeof count === 'number' ? (
                      <p className="text-2xl font-semibold leading-none tracking-tight tabular-nums">{count}</p>
                    ) : state === 'anonymous' && !rest.cta ? (
                      // 匿名态计数按 0 展示（与上方提示文案一致）：此前此处渲染的是裸「→」，
                      // 与“按 0 展示”的口径不符；投稿卡（有 cta）不受影响。
                      <p className="text-2xl font-semibold leading-none tracking-tight tabular-nums">0</p>
                    ) : (
                      <p className="text-xs font-medium text-primary">
                        {rest.cta}
                        <span aria-hidden className="ml-1 inline-block transition-transform group-hover:translate-x-0.5">→</span>
                      </p>
                    )}
                  </Link>
                ))}
              </section>
            )}

            {/* G10：登录态确实 0 安装时给出行动出口（去市场发现 / 投稿）；
                匿名态不展示——那里的 0 只是“未登录故按 0 展示”，不是确实没有安装。 */}
            {showExtensions && state === 'ready' && counts?.activePluginInstalls === 0 && (
              <section
                aria-label="还没有安装扩展"
                className="rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5"
              >
                <h2 className="text-sm font-semibold">还没有安装扩展</h2>
                <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                  去插件市场发现好用的扩展，或投稿你自己的站点。
                </p>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                  <Button asChild size="sm" className="w-full text-xs sm:w-auto">
                    <Link href="/marketplace">去插件市场发现</Link>
                  </Button>
                  <Button asChild variant="outline" size="sm" className="w-full text-xs sm:w-auto">
                    <Link href="/submit">投稿新站点</Link>
                  </Button>
                </div>
              </section>
            )}

            {showWorkbench && (
              <section className="rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5">
                <h2 className="flex items-center gap-2 text-sm font-semibold">
                  <LayoutGrid className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                  工作台与扩展
                </h2>
                <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                  首页模块化布局保存在你的金库（E2EE），换设备后可在工作台恢复。
                </p>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                  <Button asChild variant="outline" size="sm" className="w-full text-xs sm:w-auto">
                    <Link href="/custom">模块化工作台</Link>
                  </Button>
                  <Button asChild variant="outline" size="sm" className="w-full text-xs sm:w-auto">
                    <Link href="/preferences">偏好与 AI 配置</Link>
                  </Button>
                </div>
              </section>
            )}
          </div>
        </>
      )}

      <Footer />
    </div>
  )
}
