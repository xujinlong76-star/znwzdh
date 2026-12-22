import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { brokenSiteNotice } from '../src/lib/dead-link'

/**
 * broken 失效站详情保留收录（2026-12-23 拍板）：不加 noindex（与 #1270
 * pending/archived noindex 分工，broken 不进不可索引谓词），但必须明示
 * 已失效——此前横幅只说「巡检或本机测速不可达」，标题/摘要也不标失效，
 * 搜索进来的用户会把死站当活站。明示须进 SSR（initialSite 直出，不等
 * 客户端测速/拉取），巡检证据只用真实字段（lastCheckedAt/httpStatus），
 * 缺失就不编日期；平替区要有可达锚点突出承接。
 */
describe('brokenSiteNotice 纯判定', () => {
  it('只有 status=broken 才明示已失效，其余状态返回 null', () => {
    expect(brokenSiteNotice({ status: 'broken' })?.headline).toBe('该站点已失效')
    for (const status of ['active', 'pending', 'archived', undefined, null]) {
      expect(brokenSiteNotice({ status })).toBeNull()
    }
  })

  it('有真实巡检字段时证据带日期与 HTTP 码', () => {
    const notice = brokenSiteNotice({
      status: 'broken',
      health: { lastCheckedAt: Date.UTC(2026, 11, 20, 2, 0, 0), httpStatus: 410 },
    })
    expect(notice?.evidence).toContain('2026/12/20')
    expect(notice?.evidence).toContain('HTTP 410')
  })

  it('无巡检字段时证据为 null，不编日期/状态码', () => {
    expect(brokenSiteNotice({ status: 'broken' })?.evidence).toBeNull()
    expect(
      brokenSiteNotice({ status: 'broken', health: { lastCheckedAt: null, httpStatus: null } })
        ?.evidence,
    ).toBeNull()
    expect(
      brokenSiteNotice({ status: 'broken', health: { lastCheckedAt: 0, httpStatus: 404 } })
        ?.evidence,
    ).toBe('返回 HTTP 404')
  })
})

describe('broken 详情 SSR 明示与保留收录（源码锁）', () => {
  const page = readFileSync(
    fileURLToPath(new URL('../src/app/site/[id]/page.tsx', import.meta.url)),
    'utf8',
  )
  const view = readFileSync(
    fileURLToPath(new URL('../src/components/site-detail-view.tsx', import.meta.url)),
    'utf8',
  )
  const metadata = page.slice(
    page.indexOf('export async function generateMetadata'),
    page.indexOf('export default async function SiteDetailPage'),
  )

  it('metadata 标题/摘要明示已失效', () => {
    expect(metadata).toContain('brokenSiteNotice')
    expect(metadata).toContain('【已失效】')
    expect(metadata).toContain('该站点已失效，本页保留存档信息与可用平替')
  })

  it('broken 保留 index：不可索引谓词仍只有 pending/archived（#1270 不重复）', () => {
    // 整行精确匹配：往谓词里追加 broken 分支必须红（子串匹配抓不到）
    expect(metadata).toContain(
      "const isNonIndexableStatus = site.status === 'pending' || site.status === 'archived'\n",
    )
    expect(metadata).not.toMatch(/broken[^\n]*robots|robots[^\n]*broken/)
  })

  it('横幅由 initialSite 状态直出（SSR），不依赖本机测速', () => {
    expect(view).toContain('brokenSiteNotice({ status: site.status, health: site.health })')
    expect(view).toContain('brokenNotice.headline')
    expect(view).toContain('brokenNotice.evidence')
    // 明示横幅不得被 livePing 门控：SSR 时 livePing 恒为 null
    expect(view).not.toMatch(/brokenNotice && livePing|livePing && brokenNotice/)
  })

  it('平替突出：无关系平替时兜底平替区也有 alternatives-section 锚点', () => {
    const anchors = view.match(/id="alternatives-section"/g) ?? []
    expect(anchors.length).toBeGreaterThanOrEqual(2)
    expect(view).toContain('查看平替方案')
    expect(view).toContain('查看同类可用站点')
  })
})
