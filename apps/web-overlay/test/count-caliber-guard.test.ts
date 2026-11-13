/**
 * 计数口径接线守卫（全站逐页审计 P0-③）：
 * 三个展示页必须共用 /api/stats 这一事实源，收藏类进度必须以当前收藏列表为下限，
 * 窗口/口径必须在文案里写明。只锁接线，数字本身由各纯函数单测覆盖。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 与 sites-catalog.test.ts 同一套定位方式：测试同时存在于 overlay/test 与 apps/web/test 两侧 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel + '（候选：' + candidates.join(' | ') + '）')
  return readFileSync(hit, 'utf8')
}

describe('计数口径接线（P0-③）', () => {
  it('/sites：总数取自 /api/stats，不再用 all.length 冒充全库', () => {
    const src = overlayFile('src/app/sites/sites-directory.tsx')
    expect(src).toContain("hubGet<{ sites?: number; broken?: number; pending?: number }>('/api/stats', 60)")
    expect(src).toContain('siteTotalsFromStats(stats)')
    expect(src).toContain('totals: SiteTotals | null')
    // 余数必须写明：81 页 × 60 的末页条数不能再含糊
    expect(src).toContain('lastPageCount(totals.active, SITES_PAGE_SIZE)')
    expect(src).toContain('最后一页')
  })

  it('/import：把 /api/stats 的口径传给导入器，索引未就绪时不写数', () => {
    const page = overlayFile('src/app/import/page.tsx')
    expect(page).toContain('siteTotals={siteTotals}')
    expect(page).toContain('siteTotalsFromStats(statsResult)')
    const importer = overlayFile('src/components/bookmark-importer.tsx')
    expect(importer).toContain('siteTotals?: SiteTotals | null')
    expect(importer).toContain('siteTotals.total')
    expect(importer).toContain('siteTotals.active')
  })

  it('/custom：健康小卡有 broken/pending 时拆出口径，脏值退回只写全库数', () => {
    const src = overlayFile('src/lib/hub-health.ts')
    expect(src).toContain('broken?: number')
    expect(src).toContain('pending?: number')
    expect(src).toContain('在架 ${active}')
  })

  it('收藏家徽章与新手链：以当前收藏列表长度为下限', () => {
    const growth = overlayFile('src/lib/growth.ts')
    expect(growth).toContain('effectiveFavoritesCount(profile, favoritesCount)')
    const panel = overlayFile('src/components/user-center/growth-panel.tsx')
    expect(panel).toContain('parseFavorites(localStorage.getItem(FAVORITES_STORAGE_KEY))')
    expect(panel).toContain('deriveBadges(profile, new Date(), favoritesCount ?? undefined)')
  })

  it('窗口与口径写进文案：累计、热力图 112 天、画像收藏信号', () => {
    const panel = overlayFile('src/components/user-center/growth-panel.tsx')
    expect(panel).toContain('累计已用')
    const heatmap = overlayFile('src/components/growth/growth-heatmap.tsx')
    expect(heatmap).toContain('近 16 周（112 天）')
    const prefs = overlayFile('src/app/preferences/page.tsx')
    expect(prefs).toContain("label: '收藏信号'")
    expect(prefs).toContain("'/api/profile?explain=1'")
    expect(prefs).toContain('windowDays')
  })
})
