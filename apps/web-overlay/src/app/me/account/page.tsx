import type { Metadata } from 'next'
import { AppUserCenterShell } from '@/components/user-center/user-center-shell'
import { AccountView } from './account-view'

/**
 * 用户中心「账号与身份」。
 * `/me/layout.tsx` 已为整棵 `/me/*` 声明 noindex，这里只补标题。
 *
 * 页头口径（me-consistency-1130，清单 G1/G2）：独立大横幅
 * CenterPageHeader 与「← 用户中心」返回链接已移除——壳层顶栏已接管
 * 一级导航，页标题只以紧凑单行形式进壳层的 hero 插槽，不再另起横幅。
 */
export const metadata: Metadata = {
  title: '账号与身份 · 用户中心',
  description: '展示资料、身份来源、匿名数据合并结果与账户数据自检。',
}

export default function MeAccountPage() {
  return (
    <AppUserCenterShell
      hero={
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h1 className="text-lg font-semibold tracking-tight">账号与身份</h1>
          <p className="text-xs text-muted-foreground">
            修改展示资料、查看身份与匿名数据合并结果，并对账户数据做一次联合自检。
          </p>
        </div>
      }
    >
      <AccountView />
    </AppUserCenterShell>
  )
}
