/**
 * 每日简报页（/brief）与首页简报条的红线测试：
 *  - 热度格式化只做数量级换算，不改数值含义；无热度（null）不显示；
 *  - 页面外链一律过 safeHref（坏地址降级），未覆盖源必须带原因出场，
 *    中枢无数据时 metadata 走 noindex（不给搜索引擎空壳页）；
 *  - 首页简报条取不到简报时整条消失（返回 null），不许放占位假数据；
 *  - 在追提醒只走客户端岛带身份取数，SSR 壳里不出现任何用户数据。
 * 真 SSR 直出由端到端实测（临时实例 + 真实缓存）覆盖。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  distinctHotDisplays,
  foldHotPicks,
  formatBriefAge,
  formatClock,
  formatHotValue,
  formatHotValueExact,
  nextBriefUpdateLabel,
  type HubBriefHotPick,
} from '../src/lib/server/brief'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

describe('formatHotValue', () => {
  it('万级取整、亿级留一位小数', () => {
    expect(formatHotValue(11790321)).toContain('1179')
    expect(formatHotValue(11790321)).toContain('万')
    expect(formatHotValue(144732460)).toContain('亿')
  })
  it('小数值原样、无热度返回 null（调用方据此不渲染）', () => {
    expect(formatHotValue(999)).toBe('999')
    expect(formatHotValue(null)).toBeNull()
    expect(formatHotValue(undefined)).toBeNull()
    expect(formatHotValue(0)).toBeNull()
  })
})

describe('distinctHotDisplays（同榜热度撞车时用精确数区分）', () => {
  it('没撞车时与 formatHotValue 一致', () => {
    expect(distinctHotDisplays([2307544, 1582195])).toEqual(['230.8万', '158.2万'])
    expect(distinctHotDisplays([999, null, undefined, 0])).toEqual(['999', null, null, null])
  })

  it('1 位小数万级换算撞车时，撞车的几条显示精确数', () => {
    // 走查 A4 实测：B 站第 10–19 名 468792、468791、468789……全显示成 46.9万
    expect(distinctHotDisplays([468792, 468791, 468789])).toEqual(['468,792', '468,791', '468,789'])
    expect(distinctHotDisplays([1031000, 1031400])).toEqual(['1,031,000', '1,031,400'])
  })

  it('原始值字面相同时精确数也相同（源站真的返回了同一个数，如实展示）', () => {
    expect(distinctHotDisplays([468784, 468784])).toEqual(['468,784', '468,784'])
  })

  it('只换撞车的那几条，其余不动', () => {
    expect(distinctHotDisplays([2307544, 468792, 468791])).toEqual(['230.8万', '468,792', '468,791'])
  })
})

describe('formatHotValueExact', () => {
  it('千分位精确数，无热度返回 null', () => {
    expect(formatHotValueExact(468792)).toBe('468,792')
    expect(formatHotValueExact(1031234)).toBe('1,031,234')
    expect(formatHotValueExact(null)).toBeNull()
    expect(formatHotValueExact(0)).toBeNull()
  })
})

describe('formatBriefAge（走查 A4：简报 18:26 生成、23:27 打开仍当"今日简报"）', () => {
  const now = Date.UTC(2026, 10, 14, 15, 27) // 2026-11-14 23:27 CST

  it('刚刚 / 分钟 / 小时 / 天', () => {
    expect(formatBriefAge(now - 30_000, now)).toBe('刚刚')
    expect(formatBriefAge(now - 5 * 60_000, now)).toBe('5 分钟前')
    expect(formatBriefAge(now - 5 * 3_600_000, now)).toBe('5 小时前')
    expect(formatBriefAge(now - 26 * 3_600_000, now)).toBe('1 天前')
  })

  it('未来时间钳到刚刚', () => {
    expect(formatBriefAge(now + 60_000, now)).toBe('刚刚')
  })
})

describe('nextBriefUpdateLabel（每日 05:00 组版）', () => {
  it('05:00 前是今日 05:00，05:00 后是明日 05:00（按 Asia/Shanghai）', () => {
    // 2026-11-12 20:00 UTC = 11-13 04:00 CST
    expect(nextBriefUpdateLabel(Date.UTC(2026, 10, 12, 20, 0))).toBe('今日 05:00')
    // 2026-11-12 21:00 UTC = 11-13 05:00 CST
    expect(nextBriefUpdateLabel(Date.UTC(2026, 10, 12, 21, 0))).toBe('明日 05:00')
    // 2026-11-13 10:00 UTC = 11-13 18:00 CST
    expect(nextBriefUpdateLabel(Date.UTC(2026, 10, 13, 10, 0))).toBe('明日 05:00')
  })
})

describe('formatClock', () => {
  it('输出 HH:mm', () => {
    expect(formatClock(Date.UTC(2026, 10, 11, 1, 5))).toMatch(/^\d{2}:\d{2}$/)
  })

  it('一律按 Asia/Shanghai 渲染，不跟服务器本地时区走', () => {
    // 01:05 UTC = 09:05 CST；16:30 UTC = 次日 00:30 CST
    expect(formatClock(Date.UTC(2026, 10, 11, 1, 5))).toBe('09:05')
    expect(formatClock(Date.UTC(2026, 10, 11, 16, 30))).toBe('00:30')
    expect(formatClock(null)).toBeNull()
    expect(formatClock(NaN)).toBeNull()
  })
})

describe('foldHotPicks（精选跨源折叠）', () => {
  const pick = (over: Partial<HubBriefHotPick> & { title: string }): HubBriefHotPick => ({
    rank: 1,
    url: 'https://example.com/a',
    hotValue: 100,
    hotLabel: null,
    source: 'weibo',
    sourceName: '微博热搜',
    fetchedAt: 1000,
    ...over,
  })

  it('同一标题跨源折成一行，各源热度并列、顺序不变', () => {
    const groups = foldHotPicks([
      pick({ title: '王忠林被查', source: 'weibo', sourceName: '微博热搜', hotValue: 1171310 }),
      pick({ title: '另一话题', source: 'weibo', sourceName: '微博热搜', hotValue: 500 }),
      pick({ title: '王忠林被查', source: 'baidu', sourceName: '百度热搜', hotValue: null, url: 'https://example.com/b' }),
    ])
    expect(groups).toHaveLength(2)
    expect(groups[0]?.title).toBe('王忠林被查')
    expect(groups[0]?.entries).toHaveLength(2)
    expect(groups[0]?.entries.map((e) => e.sourceName)).toEqual(['微博热搜', '百度热搜'])
    // 链接目标取首个条目
    expect(groups[0]?.url).toBe('https://example.com/a')
    expect(groups[1]?.title).toBe('另一话题')
  })

  it('标题只差空白或标点也算同一题', () => {
    const groups = foldHotPicks([
      pick({ title: '飞秒手术要降价了' }),
      pick({ title: '飞秒手术要降价了！', source: 'toutiao', sourceName: '今日头条热榜' }),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0]?.entries).toHaveLength(2)
  })

  it('表述不同的不强行合并，空输入返回空', () => {
    const groups = foldHotPicks([
      pick({ title: '话题甲' }),
      pick({ title: '话题乙' }),
    ])
    expect(groups).toHaveLength(2)
    expect(foldHotPicks([])).toEqual([])
  })
})

describe('简报页源码守卫', () => {
  const page = read('src/app/brief/page.tsx')

  it('所有外链都过 safeHref，且带 noopener', () => {
    expect(page).toContain("import { safeHref } from '@/lib/safe-url'")
    expect(page).toContain('rel="noopener noreferrer"')
    // 不许出现未经 safeHref 的裸 href={...} 直绑外部地址变量
    expect(page).not.toMatch(/href=\{item\.url\}/)
    expect(page).not.toMatch(/href=\{pick\.url\}/)
  })

  it('未覆盖源带原因渲染，不静默缺席', () => {
    expect(page).toContain('uncovered')
    expect(page).toContain('u.reason')
  })

  it('无数据时 metadata noindex，页面给降级说明而不是报错', () => {
    expect(page).toContain('index: false')
    expect(page).toContain('简报暂时不可用')
  })

  it('在追提醒走客户端岛，SSR 不带用户数据', () => {
    expect(page).toContain('<BriefWatch />')
    const island = read('src/app/brief/brief-watch.tsx')
    expect(island).toContain("hubGet<HubBrief>('/api/brief/today')")
    expect(island).toContain('/me/watchlist')
  })

  it('新收录区分「今日新增」与「最近收录」，不许把旧站冒充今日', () => {
    expect(page).toContain("newSitesScope === 'today'")
    expect(page).toContain('最近收录')
  })

  it('精选跨源折叠且标注快照时间（同题两处数字不同须有时间解释）', () => {
    expect(page).toContain('foldHotPicks(brief.hotPicks)')
    expect(page).toContain('快照于')
    expect(page).toContain('picksSnapshotClock')
    // 折叠后不再按源分卡片
    expect(page).not.toContain('[...new Set(brief.hotPicks.map((p) => p.source))]')
  })

  it('同榜热度撞车时显示精确数（走查 A4：B 站栏 103.1万 ×21 是换算压出来的）', () => {
    expect(page).toContain('distinctHotDisplays')
    expect(page).toContain('hot={displays[i] ?? null}')
  })

  it('页头标生成时间相对时长与下次更新时间，非今日简报给过期提示', () => {
    expect(page).toContain('formatBriefAge(brief.generatedAt)')
    expect(page).toContain('下次更新')
    expect(page).toContain('nextBriefUpdateLabel()')
    expect(page).toContain('!brief.isToday')
    expect(page).toContain('今日简报尚未生成')
  })

  it('简报正文链接不用裸 text-primary（重音主题下对比度不达标）', () => {
    // 常驻态链接改前景色 + 下划线（hover 态 text-primary 不算常驻，不禁）
    expect(page).not.toContain('text-primary hover:underline')
    expect(page).toContain('decoration-primary/40')
    const watch = read('src/app/brief/brief-watch.tsx')
    expect(watch).not.toContain('text-primary hover:underline')
    expect(watch).toContain('decoration-primary/40')
  })
})

describe('简报时间口径守卫', () => {
  it('formatClock 一律按 Asia/Shanghai，不跟服务器本地时区走', () => {
    const lib = read('src/lib/server/brief.ts')
    expect(lib).toContain("timeZone: BRIEF_TIME_ZONE")
    expect(lib).toContain("'Asia/Shanghai'")
  })
})

describe('首页简报条守卫', () => {
  const strip = read('src/components/home-brief-strip.tsx')

  it('取不到或全空时返回 null 不渲染', () => {
    expect(strip).toContain('if (!brief) return null')
    expect(strip).toContain('return null')
  })

  it('只露出开场白与各源第一条并链到 /brief，外链过 safeHref', () => {
    expect(strip).toContain('href="/brief"')
    expect(strip).toContain('safeHref(pick.url)')
  })

  it('首页在导航内容之前挂简报条', () => {
    const home = read('src/app/page.tsx')
    expect(home.indexOf('<HomeBriefStrip />')).toBeGreaterThan(-1)
    expect(home.indexOf('<HomeBriefStrip />')).toBeLessThan(home.indexOf('<NavigationContent'))
  })
})
