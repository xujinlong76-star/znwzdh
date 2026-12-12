/**
 * 紧凑账号摘要条（/me 顶部 hero）。
 *
 * 单行横向排布：头像 48px + 上下内边距 28px（py-3.5）+ 边框 2px ≈ 78px，
 * 稳控在 110px 预算内。由 UserCenterShell 以 hero 形式挂载。
 */
import type { LevelConfigItem, OverviewPageData } from './overview.types'

export interface AccountSummaryHeroProps {
  user: OverviewPageData['user']
  currentLevel: LevelConfigItem
}

export function AccountSummaryHero({ user, currentLevel }: AccountSummaryHeroProps) {
  return (
    <section
      data-testid="overview-account-hero"
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border bg-card px-5 py-3.5"
    >
      <div className="flex min-w-0 items-center gap-3">
        {user.avatarUrl ? (
          // 首字母底 + onError 隐藏 img：头像慢/失效时不再是黑白空圆
          <span className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary text-lg font-bold text-primary-foreground ring-1 ring-primary/20">
            {user.nickname.slice(0, 1)}
            <img
              src={user.avatarUrl}
              alt={user.nickname}
              className="absolute inset-0 h-full w-full object-cover"
              onError={(e) => { e.currentTarget.style.display = 'none' }}
            />
          </span>
        ) : (
          <span
            aria-hidden
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary text-lg font-bold text-primary-foreground ring-1 ring-primary/20"
          >
            {user.nickname.slice(0, 1)}
          </span>
        )}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-base font-bold">{user.nickname}</span>
            <span
              className="shrink-0 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold text-white"
              style={{ backgroundColor: currentLevel.themeAccent }}
            >
              Lv.{currentLevel.level} {currentLevel.title}
            </span>
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {user.joinedDate ? `${user.emailMasked} · 加入于 ${user.joinedDate}` : user.emailMasked}
          </p>
        </div>
      </div>
      <a
        href={user.profileEditHref}
        className="shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        编辑资料
      </a>
    </section>
  )
}
