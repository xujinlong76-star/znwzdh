/**
 * 首页「今日一件事」区（U-24）测试：
 *  - 今日区只拼已有零件（专注 / 短剧榜 / 简报回访），不写死日期、剧名、URL；
 *  - 行为：featured 清单首部有剧可取（只断言“有”，不断言具体剧名——
 *    剧名是数据，数据变了测试不该红）。
 * 考试专区已于 2026-12-11 删除：本区不再含考试倒计时/今日节点，
 * 相关断言按新行为改写为负空间守卫（不得再引用 exam-calendar / /exam）。
 * 首页挂载顺序（今日区 → 简报 → 接力）见本文件末尾 describe。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { loadDramaFeatured } from '../src/lib/drama-featured'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

describe('今日区源码守卫（home-today-zone.tsx）', () => {
  const zone = read('src/components/home-today-zone.tsx')

  it('已有零件都是复用已有实现，不自造数据', () => {
    expect(zone).toContain("from '@/components/daily-focus'")
    expect(zone).toContain("from '@/app/brief/brief-resurface'")
    expect(zone).toContain("from '@/lib/drama-featured'")
    expect(zone).toContain('loadDramaFeatured()')
  })

  it('考试专区已删：不再引用 exam-calendar 与 /exam', () => {
    expect(zone).not.toContain('exam-calendar')
    expect(zone).not.toContain('nearestExamCountdown')
    expect(zone).not.toContain('href="/exam"')
    expect(zone).not.toContain('HomeTodayCountdown')
  })

  it('不写死日期、剧名与 URL', () => {
    expect(zone).not.toContain('2026-11-')
    expect(zone).not.toContain('2026-12-')
    expect(zone).not.toContain('http')
    expect(zone).not.toContain('十八岁太奶奶')
  })

  it('今日区是带无障碍名称的 section，日期行按时区算', () => {
    expect(zone).toContain('aria-label="今日一件事"')
    expect(zone).toContain('Asia/Shanghai')
    expect(zone).toContain('今日一件事')
  })

  it('短剧标题旁如实标链接性质，不写成“点开即看”', () => {
    expect(zone).toContain('{drama.linkNote}')
    expect(zone).not.toContain('点开即看')
  })

  it('今日区内链只指向站内 /drama，外链走 safeHref + 新窗口', () => {
    expect(zone).toContain('href="/drama"')
    expect(zone).not.toContain('target="_blank" href="/')
    expect(zone).not.toContain('href="http')
    expect(zone).toContain('safeHref(drama.url)')
    expect(zone).toContain('target="_blank"')
  })

  it('区内全部链接都达到 44px 点按高度（min-h-11，防再漏）', () => {
    // 逐个 <a>/<Link> 开标签取 className，逐个断言含 min-h-11；
    // 复审返工：短剧标题链接曾漏 min-h-11，点按高度仅约 20px。
    const linkClasses = [...zone.matchAll(/<(?:a|Link)[\s\S]*?className="([^"]*)"/g)].map((m) => m[1])
    expect(linkClasses.length).toBe(2)
    for (const cls of linkClasses) {
      expect(cls).toContain('min-h-11')
    }
  })
})

describe('今日区行为：短剧榜首（只读事实源）', () => {
  it('featured 清单首部有剧可取（只断言有，不断言具体剧名）', () => {
    const { dramas } = loadDramaFeatured()
    expect(dramas.length).toBeGreaterThan(0)
    const first = dramas[0]!
    expect(first.title.length).toBeGreaterThan(0)
    expect(first.url).toMatch(/^https?:\/\//)
    expect(first.platformTitle.length).toBeGreaterThan(0)
  })
})

describe('首页挂载顺序守卫（U-24）', () => {
  const home = read('src/app/page.tsx')

  // U-358：今日区不再由 page.tsx 静态挂载——改为导航中心 dynamic(ssr:false)
  // 按需加载；首页从 NavigationContent 直接起顶，内容收进今日中心小窗，
  // 首屏上方不直接堆叠渲染。2026-12-11 考试条与连胜条随功能删除，
  // 顺序只剩今日 → 简报 → 接力，考试/连胜改为负空间断言。
  it('今日区收进今日中心小窗（dynamic 懒加载），首页从 NavigationContent 直接起顶', () => {
    expect(home).not.toContain('import { HomeTodayZone } from "@/components/home-today-zone"')
    expect(home).not.toContain('import { HomeTodayMore }')
    expect(home).not.toContain('todaySlots')
    const nav = read('src/components/navigation-content.tsx')
    // #487（a508c5dd）：dynamic() 定义抽到 navigation-content-lazy.tsx，
    // 懒加载行为本身未变；动态导入锚点改读 lazy 桶，挂载顺序仍在 nav 里钉。
    const lazy = read('src/components/navigation-content-lazy.tsx')
    expect(lazy).toContain("() => import('@/components/home-today-zone')")
    expect(lazy).toContain("() => import('@/components/home-brief-strip')")
    expect(lazy).not.toContain("() => import('@/components/home-exam-strip')")
    expect(lazy).toContain('{ ssr: false')
    const todayAt = nav.indexOf('todayContent={<TodayZoneContent />}')
    const briefAt = nav.indexOf('briefContent={<BriefStripContent />}')
    const handoffAt = nav.indexOf('<HandoffCardWithCloudContent />')
    expect(todayAt).toBeGreaterThan(-1)
    expect(briefAt).toBeGreaterThan(todayAt)
    expect(handoffAt).toBeGreaterThan(briefAt)
    expect(nav).not.toContain('examContent')
    expect(nav).not.toContain('StreakBarContent')
  })
})
