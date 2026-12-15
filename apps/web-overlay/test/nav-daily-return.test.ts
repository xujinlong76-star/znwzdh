import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 每日回访双链（/drama /brief）的入口守卫。
 *
 * ## 2026-11-21 架构变更
 *
 * 原设计把回访链放在顶栏罗盘下拉的「每日回访」分组里。顶栏收口时，
 * 今日中心整体移入聚合菜单，该分组随之删除——但回访链本身并未消失，
 * 而是改由**首页今日区（home-today-zone.tsx）**统一提供，
 * 移动端「短剧」另有底栏常驻入口（mobile-nav.tsx）。
 *
 * 因此本测试从「锁下拉分组结构」改为「锁回访链可达性与真实路由」，
 * 避免锁死已被移除的 UI 形态。
 *
 * ## 2026-12-11
 *
 * 考试专区删除，/exam 链随之移除；今日区只剩短剧直达与今日重温岛
 * （BriefResurface，行内链向站点与 /favorites/stale），首页 /brief 入口
 * 由 home-brief-strip 的「查看完整简报」链接提供。断言按新行为改写。
 */
const HERE = dirname(fileURLToPath(import.meta.url))

function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, '/')
    return s.includes('/web-overlay/') || s.endsWith('/web-overlay')
  }
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p))
  if (!hit) throw new Error('无法定位 web-overlay 根目录（候选：' + candidates.join(' | ') + '）')
  return hit
}

const ROOT = overlayRoot()
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')
const TODAY_ZONE = 'src/components/home-today-zone.tsx'
const MOBILE_NAV = 'src/components/mobile-nav.tsx'

describe('每日回访双链可达性', () => {
  it('首页今日区提供 /drama 直达与简报回访，且指向真实路由', () => {
    const src = read(TODAY_ZONE)
    expect(src, '今日区缺少入口 /drama').toContain('href="/drama"')
    expect(existsSync(join(ROOT, 'src/app/drama/page.tsx')), 'src/app/drama/page.tsx 应存在').toBe(true)
    // 简报链：首页简报条链向 /brief（真实代码链接，非注释）；今日区挂载
    // 今日重温岛 BriefResurface（行内链向 /favorites/stale 分拣页）
    const briefStrip = read('src/components/home-brief-strip.tsx')
    expect(briefStrip, '简报条缺少入口 /brief').toContain('href="/brief"')
    expect(src).toContain("from '@/app/brief/brief-resurface'")
    const resurface = read('src/app/brief/brief-resurface.tsx')
    expect(resurface).toContain('href="/favorites/stale"')
    expect(existsSync(join(ROOT, 'src/app/brief/page.tsx')), 'src/app/brief/page.tsx 应存在').toBe(true)
    // 考试专区已删：今日区不得再有 /exam 入口，路由也不得存在
    expect(src).not.toContain('href="/exam"')
    expect(existsSync(join(ROOT, 'src/app/exam/page.tsx'))).toBe(false)
  })

  it('移动端底栏常驻「短剧」/drama 入口', () => {
    const src = read(MOBILE_NAV)
    expect(src).toContain("href: '/drama'")
  })
});
