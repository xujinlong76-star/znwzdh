'use client'

/**
 * 概览页（/me）主视图：等高卡片矩阵。
 *
 * 外层为 UserCenterShell（壳层线落地，本线按规格 Props 接口消费）；
 * hero 为 AccountSummaryHero。5 张卡严格遵守“最多 2 项关键数值 +
 * 1 个动词对象跳转 + 零态行动兜底”规范；热力图与任务明细一律不在此页。
 *
 * 卡片标题取用户中心 5 大一级模块名（与 user-center-nav 的 DOMAINS 同文）：
 * 成长与任务 / 内容与收藏 / 扩展与工作台 / 偏好与 AI / 安全与数据。
 */
import type { ReactNode } from 'react'
import { UserCenterShell } from '@/components/user-center/user-center-shell'
import { cn } from '@/lib/utils'
import { safeHref } from '@/lib/safe-url'
import { AccountSummaryHero } from './AccountSummaryHero'
import { resolveLevelFromXp, type OverviewPageData } from './overview.types'

/** 可选的链接渲染器：调用方传入时用它渲染站内跳转，否则退回原生 <a>。 */
export type OverviewRenderLink = (props: {
  href: string
  children: ReactNode
  className?: string
}) => ReactNode

function OverviewLink({
  renderLink,
  href,
  className,
  children,
}: {
  renderLink?: OverviewRenderLink
  href: string
  className?: string
  children: ReactNode
}) {
  if (renderLink) {
    return <>{renderLink({ href, children, className })}</>
  }
  return (
    <a href={safeHref(href)} className={className}>
      {children}
    </a>
  )
}

export interface SummaryCardShellProps {
  testId: string
  title: string
  subtitle: string
  ctaLabel: string
  ctaHref: string
  colSpanClass?: string
  renderLink?: OverviewRenderLink
  children: ReactNode
}

/** 统一卡片外壳：5 张卡等高、底边 CTA 对齐。 */
export function SummaryCardShell({
  testId,
  title,
  subtitle,
  ctaLabel,
  ctaHref,
  colSpanClass,
  renderLink,
  children,
}: SummaryCardShellProps) {
  return (
    <article
      data-testid={testId}
      className={cn('flex flex-col justify-between rounded-2xl border bg-white p-4', colSpanClass)}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">{title}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>
        </div>
        <OverviewLink
          renderLink={renderLink}
          href={ctaHref}
          className="shrink-0 whitespace-nowrap text-sm font-medium text-primary"
        >
          {ctaLabel}
        </OverviewLink>
      </div>
      <div className="mt-3">{children}</div>
    </article>
  )
}

const CHIP_DONE = 'shrink-0 whitespace-nowrap rounded-full bg-success/10 px-2 py-0.5 text-xs font-medium text-success-foreground'
const CHIP_TODO = 'shrink-0 whitespace-nowrap rounded-full bg-pinned/10 px-2 py-0.5 text-xs font-medium text-pinned-foreground'

export interface OverviewPageProps {
  data: OverviewPageData
  pathname?: string
  renderLink?: OverviewRenderLink
}

export function OverviewPage({ data, pathname = '/me', renderLink }: OverviewPageProps) {
  const { currentLevel, nextLevel, remainingXp, progressPct } = resolveLevelFromXp(data.growth.currentXp)
  const isDailyAllDone =
    data.growth.dailyTasksTotal > 0 && data.growth.dailyTasksDone >= data.growth.dailyTasksTotal

  return (
    <UserCenterShell
      pathname={pathname}
      renderLink={renderLink}
      hero={<AccountSummaryHero user={data.user} currentLevel={currentLevel} />}
    >
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
        {/* ① 成长与任务摘要：首卡位，桌面端横跨两列 */}
        <SummaryCardShell
          testId="overview-card-growth"
          title="成长与任务"
          subtitle={
            nextLevel
              ? `还差 ${remainingXp} XP 升至 Lv.${nextLevel.level}「${nextLevel.title}」`
              : `已达成满级「${currentLevel.title}」`
          }
          ctaLabel="查看成长详情 →"
          ctaHref="/me/growth"
          colSpanClass="md:col-span-2"
          renderLink={renderLink}
        >
          <div className="space-y-3">
            <div>
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span className="min-w-0 truncate font-medium">
                  Lv.{currentLevel.level} {currentLevel.title} · {currentLevel.rewards.badge}
                </span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {nextLevel ? `${data.growth.currentXp} / ${nextLevel.requiredXp} XP` : `MAX · ${data.growth.currentXp} XP`}
                </span>
              </div>
              <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary" style={{ width: `${progressPct}%` }} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl bg-muted/50 px-3 py-2">
                <div className="text-xs text-muted-foreground">今日任务</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-2">
                  <span className="text-base font-bold tabular-nums">
                    {data.growth.dailyTasksDone}/{data.growth.dailyTasksTotal}
                  </span>
                  {isDailyAllDone ? <span className={CHIP_DONE}>已完成 ✓</span> : <span className={CHIP_TODO}>待完成</span>}
                </div>
              </div>
              <div className="rounded-xl bg-muted/50 px-3 py-2">
                <div className="text-xs text-muted-foreground">连续访问</div>
                <div className="mt-0.5 text-base font-bold tabular-nums">{data.growth.streakDays} 天</div>
              </div>
            </div>
          </div>
        </SummaryCardShell>

        {/* ② 内容与收藏摘要 */}
        <SummaryCardShell
          testId="overview-card-favorites"
          title="内容与收藏"
          subtitle="常用站点与自建分组"
          ctaLabel="管理收藏 →"
          ctaHref="/favorites"
          renderLink={renderLink}
        >
          {data.favorites.totalSites === 0 ? (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">还没有收藏站点，去首页把常用工具加入工作台吧。</p>
              <OverviewLink
                renderLink={renderLink}
                href="/"
                className="inline-flex rounded-full bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:bg-primary/90"
              >
                去首页发现 →
              </OverviewLink>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="text-2xl font-bold tabular-nums">{data.favorites.totalSites}</div>
                <div className="text-xs text-muted-foreground">收藏站点</div>
              </div>
              <div>
                <div className="text-2xl font-bold tabular-nums">{data.favorites.groupCount}</div>
                <div className="text-xs text-muted-foreground">自建分组</div>
              </div>
            </div>
          )}
        </SummaryCardShell>

        {/* ③ 扩展与工作台摘要 */}
        <SummaryCardShell
          testId="overview-card-plugins"
          title="扩展与工作台"
          subtitle="已安装插件与首页网格模块"
          ctaLabel="管理扩展 →"
          ctaHref="/me/plugins"
          renderLink={renderLink}
        >
          {data.plugins.enabledCount === 0 ? (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">当前未启用任何扩展，可前往插件市场挑选提效组件。</p>
              <OverviewLink
                renderLink={renderLink}
                href="/me/plugins"
                className="inline-flex rounded-full bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:bg-primary/90"
              >
                逛插件市场 →
              </OverviewLink>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="text-2xl font-bold tabular-nums">{data.plugins.enabledCount}</div>
                <div className="text-xs text-muted-foreground">已启用扩展</div>
              </div>
              <div>
                <div className="text-2xl font-bold tabular-nums">{data.plugins.workspaceWidgetsCount}</div>
                <div className="text-xs text-muted-foreground">首页卡片</div>
              </div>
            </div>
          )}
        </SummaryCardShell>

        {/* ④ 偏好与 AI 摘要 */}
        <SummaryCardShell
          testId="overview-card-preferences"
          title="偏好与 AI"
          subtitle="界面外观与智能找站行为"
          ctaLabel="配置偏好 →"
          ctaHref="/me/settings"
          renderLink={renderLink}
        >
          <dl className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <dt className="text-sm text-muted-foreground">当前外观</dt>
              <dd className="min-w-0 truncate text-sm font-medium">{data.preferences.themeLabel}</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-sm text-muted-foreground">AI 优先找站</dt>
              <dd>
                {data.preferences.aiSearchEnabled ? (
                  <span className={CHIP_DONE}>已启用</span>
                ) : (
                  <span className="text-sm text-muted-foreground">未启用</span>
                )}
              </dd>
            </div>
          </dl>
        </SummaryCardShell>

        {/* ⑤ 安全与数据摘要 */}
        <SummaryCardShell
          testId="overview-card-security"
          title="安全与数据"
          subtitle="登录设备与个人数据备份"
          ctaLabel="管理安全 →"
          ctaHref="/me/account"
          renderLink={renderLink}
        >
          <dl className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <dt className="text-sm text-muted-foreground">已登录设备</dt>
              <dd className="text-sm font-medium tabular-nums">{data.security.activeDevices} 台</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-sm text-muted-foreground">上次导出备份</dt>
              <dd className="min-w-0 truncate text-sm font-medium tabular-nums">
                {data.security.lastBackupAt ?? '尚未备份'}
              </dd>
            </div>
          </dl>
        </SummaryCardShell>
      </div>
    </UserCenterShell>
  )
}
