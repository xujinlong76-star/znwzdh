/**
 * 首页「今日一件事」区（U-24）测试：
 *  - 今日区只拼四个已有零件（专注 / 考试倒计时 / 短剧榜 / 简报回访），
 *    不写死日期、考试 id、剧名、URL；唯一例外是「下一步」节点的外链
 *    （问题⑪，2026-11-17）：准考证节点挂了已核实官方 url 的，「下一步」
 *    行渲染为可点链接，走 safeHref + 新窗口，仍不写死 http 字面量；
 *  - 折叠区是客户端开关：默认收起、aria 完备、本机只记开关；
 *  - 行为：今天（2026-11-17）最近一场是国考、距首考日 11 天，
 *    featured 清单首部有剧可取（只断言“有”，不断言具体剧名——
 *    剧名是数据，数据变了测试不该红）。
 * 首页挂载顺序（今日区 → 折叠区 → 导航）见本文件末尾 describe，
 * 旧的 home-exam-entry 挂载守卫随 U-24 定义同步更新。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { nearestExamCountdown, nextExamNode } from '../src/lib/exam-calendar'
import { loadDramaFeatured } from '../src/lib/drama-featured'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

/** 2026-11-17 08:00 北京时间（UTC 午夜）：四六级口试准考证打印开放日 */
const NOV_17_0800_CST = Date.UTC(2026, 10, 17, 0, 0, 0)

describe('今日区源码守卫（home-today-zone.tsx）', () => {
  const zone = read('src/components/home-today-zone.tsx')

  it('已有零件都是复用已有实现，不自造数据', () => {
    expect(zone).toContain("from '@/components/daily-focus'")
    expect(zone).toContain("from '@/app/brief/brief-resurface'")
    expect(zone).toContain("from '@/lib/exam-calendar'")
    expect(zone).toContain('nearestExamCountdown(nowMs)')
    expect(zone).toContain('nextExamNode(')
    expect(zone).toContain('todayNodes(nowMs)')
    expect(zone).toContain('todayFollowUpNodes(nowMs)')
    expect(zone).toContain("from '@/lib/drama-featured'")
    expect(zone).toContain('loadDramaFeatured()')
  })

  it('不写死日期、考试 id、剧名与 URL', () => {
    expect(zone).not.toContain('2026-11-')
    expect(zone).not.toContain('2026-12-')
    expect(zone).not.toContain("'guokao'")
    expect(zone).not.toContain("'kaoyan'")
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

  it('今日区内链只指向站内 /exam 与 /drama，唯一外链是「下一步」准考证直达（问题⑪）', () => {
    expect(zone).toContain('href="/exam"')
    expect(zone).toContain('href="/drama"')
    expect(zone).not.toContain('target="_blank" href="/')
    expect(zone).not.toContain('href="http')
    // 问题⑪：下一步节点挂了已核实官方 url 才渲染外链，走 safeHref + 新窗口，
    // 不写死 http 字面量、不写死考试 id 与日期；无 url 的节点仍是纯文本
    expect(zone).toContain('safeHref(nextNode.url)')
    expect(zone).toContain('target="_blank"')
    expect(zone).toContain('nextNode.url')
  })

  it('可点目标 44px：考试日历与短剧专区入口 min-h-11', () => {
    expect(zone.match(/min-h-11/g)?.length).toBeGreaterThanOrEqual(2)
  })

  it('区内全部链接都达到 44px 点按高度（min-h-11，防再漏）', () => {
    // 逐个 <a>/<Link> 开标签取 className，逐个断言含 min-h-11；
    // 复审返工：短剧标题链接曾漏 min-h-11，点按高度仅约 20px。
    // U-155：节点 label 链接（TodayNodeLabel）是第 6 个，同样 min-h-11。
    const linkClasses = [...zone.matchAll(/<(?:a|Link)[\s\S]*?className="([^"]*)"/g)].map((m) => m[1])
    expect(linkClasses.length).toBe(6)
    for (const cls of linkClasses) {
      expect(cls).toContain('min-h-11')
    }
  })
})

// DS1204-C2b：home-today-more.tsx（U-24 折叠区）已删除——今日内容改由
// TodayCenterDialog 小窗承载（见下方挂载顺序守卫），折叠包装行为无继承者，
// 其源码守卫随文件一并移除。

describe('今日区行为：考试倒计时与短剧榜首（只读事实源）', () => {
  it('2026-11-17 最近一场是国考，距首考日 11 天，下一步是准考证打印', () => {
    const line = nearestExamCountdown(NOV_17_0800_CST)
    expect(line?.exam.id).toBe('guokao')
    expect(line?.days).toBe(11)
    expect(line?.label).toContain('国考')
    expect(nextExamNode(line!.exam, NOV_17_0800_CST)?.label).toBe('准考证打印')
  })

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

  // U-358：今日区与考试条不再由 page.tsx 静态挂载——改为导航中心 dynamic(ssr:false)
  // 按需加载；首页从 NavigationContent 直接起顶，四条内容仍收进今日中心小窗，
  // 首屏上方不直接堆叠渲染。
  it('今日区与四条带均收进今日中心小窗（dynamic 懒加载），首页从 NavigationContent 直接起顶', () => {
    expect(home).not.toContain('import { HomeTodayZone } from "@/components/home-today-zone"')
    expect(home).not.toContain('import { HomeTodayMore }')
    expect(home).not.toContain('todaySlots')
    const nav = read('src/components/navigation-content.tsx')
    // #487（a508c5dd）：dynamic() 定义抽到 navigation-content-lazy.tsx，
    // 懒加载行为本身未变；动态导入锚点改读 lazy 桶，挂载顺序仍在 nav 里钉。
    const lazy = read('src/components/navigation-content-lazy.tsx')
    expect(lazy).toContain("() => import('@/components/home-today-zone')")
    expect(lazy).toContain("() => import('@/components/home-brief-strip')")
    expect(lazy).toContain("() => import('@/components/home-exam-strip')")
    expect(lazy).toContain('{ ssr: false')
    const todayAt = nav.indexOf('todayContent={<TodayZoneContent />}')
    const briefAt = nav.indexOf('briefContent={<BriefStripContent />}')
    const examAt = nav.indexOf('examContent={<ExamStripContent />}')
    const handoffAt = nav.indexOf('<HandoffCardWithCloudContent />')
    const streakAt = nav.indexOf('<StreakBarContent />')
    expect(todayAt).toBeGreaterThan(-1)
    expect(briefAt).toBeGreaterThan(todayAt)
    expect(examAt).toBeGreaterThan(briefAt)
    expect(handoffAt).toBeGreaterThan(examAt)
    expect(streakAt).toBeGreaterThan(handoffAt)
  })
})
