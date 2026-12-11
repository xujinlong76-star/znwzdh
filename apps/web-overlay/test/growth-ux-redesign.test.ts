import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { LEVEL_UNLOCK_HINTS, LEVELS, levelUnlockHint } from '../src/lib/growth'
import { TASK_ACTIONS } from '../src/components/growth/task-actions'

const HERE = dirname(fileURLToPath(import.meta.url))
function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay') && existsSync(p))
  if (!hit) throw new Error('无法定位 web-overlay 根目录')
  return hit
}
const read = (rel: string) => readFileSync(join(overlayRoot(), rel), 'utf8')

describe('/me/growth UX 全面重构守卫（任务一～任务五）', () => {
  it('任务一：顶栏在 /me/growth 隐藏激活态红点，且 768–1280px 紧凑排版防截断', () => {
    const nav = read('src/components/user-center/user-center-nav.tsx')
    expect(nav).toContain("const isGrowthPage = pathname === '/me/growth' || pathname.startsWith('/me/growth/')")
    expect(nav).toContain("const showGrowthDot = item.href === '/me/growth' && growthAlert && !isGrowthPage")
    expect(nav).toContain('activeEl.scrollIntoView')

    // 首页入口的紧凑排版：钉语义而不是钉整串 class 字面量。
    // 实测 768–1280px 需要更紧的基准内边距才不裁切「安全与数据」，
    // 所以断言的是「窄屏基准 px-1.5 + sm 起 px-2 的响应式递进」这一意图，
    // 而不是某个具体的 md:/lg: 台阶值。
    const homeLink = nav.match(/href="\/"[\s\S]{0,400}?className="([^"]*)"/)
    expect(homeLink, '未找到返回首页入口的 className').not.toBeNull()
    const homeClass = homeLink![1]
    expect(homeClass, `首页入口窄屏基准应使用更紧的 px-1.5：${homeClass}`).toMatch(/(?:^|\s)px-1\.5(?:\s|$)/)
    expect(homeClass, `首页入口应在 sm 断点递进到 px-2：${homeClass}`).toMatch(/(?:^|\s)sm:px-2(?:\s|$)/)
    for (const cls of ['py-1.5', 'text-xs', 'font-medium', 'transition-all', 'duration-200']) {
      expect(homeClass, `首页入口缺少 ${cls}：${homeClass}`).toContain(cls)
    }
    // 768–1280px 截断的根因之一是固定宽度，这里锁住「不许出现 w-[NNpx]」
    expect(homeClass, `首页入口不得使用固定宽度（会在 768–1280px 截断）：${homeClass}`).not.toMatch(/(?:^|\s)w-\[[^\]]*px\]/)

    const cat = read('public/xiaomaomao/xiaomaomao.js')
    expect(cat).toContain('#xiaomaomao.xm-me-safe')
    expect(cat).toContain('syncMeRouteSafeAnchor')
  })

  it('任务二：LEVEL_UNLOCK_HINTS 覆盖 Lv.2–Lv.16，Hero 权益预览承接升级回报钩子，任务区 12 栏 60/40', () => {
    for (const def of LEVELS) {
      if (def.level >= 2) {
        const hint = levelUnlockHint(def.level)
        expect(hint, `Lv.${def.level} 缺少升级权益配置`).not.toBeNull()
        expect(hint!.summary.length).toBeGreaterThan(4)
        expect(hint!.perks.length).toBeGreaterThanOrEqual(1)
      }
    }
    expect(LEVEL_UNLOCK_HINTS[2]?.summary).toContain('小猫配饰槽位')

    // 2026-11-30 组装线：旧档案大卡与里程碑预告卡已删，升级回报钩子改由 Hero 内
    // 「权益预览」Popover 承接（levelConfigs.json + formatLevelPerks 同源）；
    // 12 栏 60/40 布局改由 TodayAndTasksView 承接。断言按新行为改写。
    const panel = read('src/components/user-center/growth-panel.tsx')
    expect(panel).toContain('<GrowthHeroBar')
    expect(panel).toContain("import levelConfigs from '@/config/levelConfigs.json'")
    expect(panel).not.toContain('data-next-milestone-card')
    expect(panel).not.toContain('levelUnlockHint(lp.nextLevel)')
    const hero = read('src/components/growth/GrowthHeroBar.tsx')
    expect(hero).toContain('formatLevelPerks(nextLevel)')
    const tasksView = read('src/components/growth/TodayAndTasksView.tsx')
    expect(tasksView).toContain('lg:grid-cols-12')
    expect(tasksView).toContain('lg:col-span-7')
    expect(tasksView).toContain('lg:col-span-5')

    // 确认二级 Tab 位于 Hero 挂载之后
    const heroIdx = panel.indexOf('<GrowthHeroBar')
    const tablistIdx = panel.indexOf('role="tablist"')
    expect(tablistIdx).toBeGreaterThan(heroIdx)

    // 深扫轮二（2026-12-10）：growth-heatmap.tsx 自 11-30 组装线起已被
    // TodayAndTasksView 的热力区取代且零引用，旧断言只在钉死代码；断言改指
    // 现行实现（4/16 周切换钮 + 7 列格子 + 移动端折叠），死组件已删除。
    const heatmap = read('src/components/growth/TodayAndTasksView.tsx')
    expect(heatmap).toContain('近 4 周活跃日历')
    expect(heatmap).toContain('近 16 周活跃日历')
    expect(heatmap).toContain('data-testid="heatmap-weeks-toggle"')
    expect(heatmap).toContain('grid grid-cols-7 gap-1.5')
    expect(heatmap).toContain('heatmapOpenMobile')
  })

  // 2026-11-30 组装线：旧档案大卡的 4 胶囊 MetricHelpTip 已随重组移除；倍率 /
  // 冻结卡 / 专注三项信息改由 Hero 指标卡承接，面板按真实状态组装传入
  // （nextMultiplierHint / freezeCardHint / focusRewardXp），完整规则文字仍在
  // 图鉴 Tab「成长规则」折叠区。断言按新行为改写。
  it('任务三 & 任务四：Primary CTA 层级、动态置顶新手一周与 Hero 三项指标按真实状态接线', () => {
    const panel = read('src/components/user-center/growth-panel.tsx')
    expect(panel).toContain('nextMultiplierHint')
    expect(panel).toContain('freezeCardHint')
    expect(panel).toContain('focusRewardXp')
    expect(panel).toContain('倍率只放大使用类经验与专注浏览')

    // 深扫轮二（2026-12-10）：growth-tasks.tsx 已被 TodayAndTasksView +
    // growth-panel 宝箱区取代且零引用，旧断言（凑单路径说明/CTA variant/
    // pinRookieTop）只在钉死代码；断言改指现行实现，死组件已删除。
    const tasks = read('src/components/growth/TodayAndTasksView.tsx')
    expect(tasks).toContain('今天的三件事')
    expect(tasks).toContain('sortedDailyTasks')
    expect(tasks).toContain('safeHref(task.href)')
    expect(panel).toContain("data-chest-ready={daily.chestAvailable ? 'true' : 'false'}")
    expect(panel).toContain('打开宝箱')
  })

  it('任务五：带语义上下文跨页跳转 + 首页微引导清理 URL + 跨页全清宝箱 Toast 原地开箱', () => {
    expect(TASK_ACTIONS['st-cat']?.href).toContain('from=growth_task&highlight=unvisited_category')
    expect(TASK_ACTIONS['core-search']?.href).toContain('from=growth_task&focus=search&hint=ai')
    expect(TASK_ACTIONS['sh-brief']?.href).toContain('/brief?from=growth_task')

    const home = read('src/components/navigation-content.tsx')
    expect(home).toContain("sp.get('from') === 'growth_task'")
    expect(home).toContain('window.history.replaceState')

    const tracker = read('src/components/growth/growth-tracker.tsx')
    expect(tracker).toContain('今日三件事已全清')
    expect(tracker).toContain('一键开宝箱')
    expect(tracker).toContain('openDailyChestLazy')
    expect(tracker).toContain('/me/growth?openChest=1')
  })
})
