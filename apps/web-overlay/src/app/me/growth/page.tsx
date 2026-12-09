import type { Metadata } from 'next'
import { AppUserCenterShell } from '@/components/user-center/user-center-shell'
import { GrowthPanelLazy } from '@/components/user-center/growth-panel-lazy'

/**
 * 用户中心「成长与任务」。
 *
 * 2026-11-21 结构重构：成长系统从 /me 概览底部整体迁移至此独立 Tab，
 * 概览只留一张「今日成长速览」横幅卡。内容本身不改（内容重构是 (b) 线的事），
 * 只移挂载位置；仍走 GrowthPanelLazy 懒加载边界，不静态 import 成长面板。
 * `/me/layout.tsx` 已为整棵 `/me/*` 声明 noindex，因此这里只补标题。
 *
 * 2026-11-30（B 线，P0-3）：删掉大标题横幅（含重复的返回链接）；顶栏导航激活态
 * 已明确当前位置。路由文件只保留经 GrowthPanelLazy 的挂载逻辑。
 * （注释内亦不出现被删组件名与返回文案，以便 grep 守卫直接判定本页无残留。）
 *
 * 2026-11-30（接线线）：接入 UserCenterShell（与 /me 概览同一顶栏；旧版
 * UserCenterNav 由 MeLayoutChrome 的 SHELL_OWNED_KEYS 分流掉，不再双顶栏）。
 * 外层 Container 已去掉——壳层自带 uc-main-container；间距（底部浮坞留白、
 * 右侧浮坞留白、main-content 锚点）原样保留在内层 div 上。
 */
export const metadata: Metadata = {
  title: '成长与任务 · 用户中心',
  description: '等级、每日任务、宝箱、赛季、徽章与新手引导。',
}

// 成长与任务页：等级、每日任务、宝箱、赛季与成就徽章。
export default function MeGrowthPage() {
  return (
    <AppUserCenterShell>
      <div
        id="main-content"
        className="space-y-4 pb-28 pt-1 sm:space-y-5 sm:pb-24 sm:pt-2 md:pr-20 lg:pr-20 xl:pr-12"
      >
        <GrowthPanelLazy />
      </div>
    </AppUserCenterShell>
  )
}
