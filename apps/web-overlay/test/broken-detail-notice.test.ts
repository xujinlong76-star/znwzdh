import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { brokenSiteNotice, hasUsableCarryoverTarget } from '../src/lib/dead-link'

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

  it('证据分级：200/403/401/429 与仅有巡检日期都不作失效证据', () => {
    const at = Date.UTC(2026, 11, 20, 2, 0, 0)
    for (const httpStatus of [200, 301, 401, 403, 429]) {
      expect(
        brokenSiteNotice({ status: 'broken', health: { lastCheckedAt: at, httpStatus } })?.evidence,
        `HTTP ${httpStatus}`,
      ).toBeNull()
      expect(
        brokenSiteNotice({ status: 'broken', health: { lastCheckedAt: at, httpStatus, ok: true } })
          ?.evidence,
        `HTTP ${httpStatus} ok=true`,
      ).toBeNull()
    }
    // 只有日期、没有失效语义：日期本身不是失效证据
    expect(brokenSiteNotice({ status: 'broken', health: { lastCheckedAt: at } })?.evidence).toBeNull()
    // 未巡检时 ok=false 是列默认值（site-health 单一状态源），不得读成巡检失败
    expect(
      brokenSiteNotice({ status: 'broken', health: { lastCheckedAt: null, ok: false } })?.evidence,
    ).toBeNull()
  })

  it('证据分级：失效语义状态码或已巡检 ok=false 才呈现，403/200 码不进证据', () => {
    const at = Date.UTC(2026, 11, 20, 2, 0, 0)
    for (const httpStatus of [404, 410, 451, 500, 503]) {
      expect(
        brokenSiteNotice({ status: 'broken', health: { lastCheckedAt: at, httpStatus } })?.evidence,
      ).toContain(`HTTP ${httpStatus}`)
    }
    // ok=false 且已巡检、无状态码：呈现巡检未通过
    const noCode = brokenSiteNotice({
      status: 'broken',
      health: { lastCheckedAt: at, httpStatus: null, ok: false },
    })
    expect(noCode?.evidence).toContain('2026/12/20')
    expect(noCode?.evidence).toContain('巡检未通过')
    // ok=false 但状态码是反爬/正常码：可呈现巡检未通过，绝不把 403/200 写成失效证据
    for (const httpStatus of [403, 200]) {
      const notice = brokenSiteNotice({
        status: 'broken',
        health: { lastCheckedAt: at, httpStatus, ok: false },
      })
      expect(notice?.evidence).toContain('巡检未通过')
      expect(notice?.evidence).not.toContain(`HTTP ${httpStatus}`)
    }
  })

  it('文案分级：无平替不宣称可用平替，无同类不宣称同类承接', () => {
    // 149 §5 新口径（断言按新行为改写、未删除）：仅有平替存在性不够，
    // 「可用/仍可正常使用」须另有 alternativesUsable 实测（目标 accessible+fresh）
    const alt = brokenSiteNotice({
      status: 'broken',
      hasAlternatives: true,
      hasRelated: true,
      alternativesUsable: true,
    })
    expect(alt?.summary).toBe('该站点已失效，本页保留存档信息与可用平替。')
    expect(alt?.carryover).toContain('下方平替仍可正常使用')

    const relatedOnly = brokenSiteNotice({
      status: 'broken',
      hasAlternatives: false,
      hasRelated: true,
      relatedUsable: true,
    })
    expect(relatedOnly?.summary).toBe('该站点已失效，本页保留存档信息与同类站点。')
    expect(relatedOnly?.summary).not.toContain('平替')
    expect(relatedOnly?.carryover).toContain('下方同类站点仍可正常使用')
    expect(relatedOnly?.carryover).not.toContain('平替')

    const none = brokenSiteNotice({ status: 'broken' })
    expect(none?.summary).toBe('该站点已失效，本页保留存档信息。')
    expect(none?.summary).not.toContain('平替')
    expect(none?.summary).not.toContain('同类')
    expect(none?.carryover).not.toContain('平替')
    expect(none?.carryover).not.toContain('同类')
  })

  it('149守卫2：平替存在但未证实可用时不宣称「可用/仍可正常使用」', () => {
    const unverified = brokenSiteNotice({ status: 'broken', hasAlternatives: true })
    expect(unverified?.summary).not.toContain('可用平替')
    expect(unverified?.summary).toContain('平替入口')
    expect(unverified?.carryover).not.toContain('仍可正常使用')
    expect(unverified?.carryover).toContain('下方列有平替')

    const relatedUnverified = brokenSiteNotice({ status: 'broken', hasRelated: true })
    expect(relatedUnverified?.carryover).not.toContain('仍可正常使用')
    expect(relatedUnverified?.carryover).toContain('下方列有同类站点')
  })

  it('149守卫2：可用承接目标须 active+巡检 accessible+7天内新鲜，broken/dead/stale/未巡检/反爬不算', () => {
    const now = Date.UTC(2026, 11, 24, 12, 0, 0)
    const freshOk = { ok: true, httpStatus: 200, lastCheckedAt: now - 86_400_000 }
    expect(hasUsableCarryoverTarget([{ status: 'active', health: freshOk }], now)).toBe(true)
    // broken 平替目标被剔除（注入 broken 仍宣称可用须红）
    expect(hasUsableCarryoverTarget([{ status: 'broken', health: freshOk }], now)).toBe(false)
    expect(hasUsableCarryoverTarget([{ status: 'archived', health: freshOk }], now)).toBe(false)
    expect(hasUsableCarryoverTarget([{ health: freshOk }], now)).toBe(false)
    // dead 档（连续失败>=2+404）
    expect(
      hasUsableCarryoverTarget(
        [{ status: 'active', health: { ok: false, httpStatus: 404, consecutiveFailures: 2, lastCheckedAt: now - 1000 } }],
        now,
      ),
    ).toBe(false)
    // stale >7天 / 未巡检 / 反爬 403 / 未来时间戳：都不冒充可用
    expect(
      hasUsableCarryoverTarget(
        [{ status: 'active', health: { ...freshOk, lastCheckedAt: now - 8 * 86_400_000 } }],
        now,
      ),
    ).toBe(false)
    expect(hasUsableCarryoverTarget([{ status: 'active', health: { ok: true } }], now)).toBe(false)
    expect(
      hasUsableCarryoverTarget(
        [{ status: 'active', health: { ok: false, httpStatus: 403, lastCheckedAt: now - 1000 } }],
        now,
      ),
    ).toBe(false)
    expect(
      hasUsableCarryoverTarget(
        [{ status: 'active', health: { ...freshOk, lastCheckedAt: now + 86_400_000 } }],
        now,
      ),
    ).toBe(false)
    expect(hasUsableCarryoverTarget([], now)).toBe(false)
    expect(hasUsableCarryoverTarget(null, now)).toBe(false)
    // 一条可用即可宣称（其余 broken 不拖累）
    expect(
      hasUsableCarryoverTarget(
        [
          { status: 'broken', health: freshOk },
          { status: 'active', health: freshOk },
        ],
        now,
      ),
    ).toBe(true)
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
    // 2026-12-25 线310：【已失效】标题前缀随 meta 单源化移入
    // detailMeta，metadata 改钉 detailMeta 接线 + 单源内前缀模板。
    expect(metadata).toContain('detailMeta({')
    const detailMetaSrc = readFileSync(
      fileURLToPath(new URL('../src/lib/seo/detail-meta.ts', import.meta.url)),
      'utf8',
    )
    expect(detailMetaSrc).toContain('【已失效】${site.title}')
    // metadata 层拿不到平替/同类实际存在性，只能用分级文案的无承接档，
    // 不得在摘要里无条件宣称「可用平替」
    expect(metadata).toContain('brokenNotice.summary')
    expect(metadata).not.toContain('保留存档信息与可用平替')
  })

  it('broken 保留 index：不可索引谓词仍只有 pending/archived（#1270 不重复）', () => {
    // 整行精确匹配：往谓词里追加 broken 分支必须红（子串匹配抓不到）
    expect(metadata).toContain(
      "const isNonIndexableStatus = site.status === 'pending' || site.status === 'archived'\n",
    )
    expect(metadata).not.toMatch(/broken[^\n]*robots|robots[^\n]*broken/)
  })

  it('横幅由 initialSite 状态直出（SSR），不依赖本机测速', () => {
    expect(view).toContain('hasAlternatives: alternatives.length > 0 || alternativesFallback.length > 0')
    expect(view).toContain('hasRelated: relatedCandidates.length > 0')
    // 149 §5：可用宣称须经目标存活实测接线，不得只凭存在性
    expect(view).toContain('alternativesUsable: hasUsableCarryoverTarget(')
    expect(view).toContain('relatedUsable: hasUsableCarryoverTarget(relatedCandidates')
    expect(view).toContain('brokenNotice.carryover')
    // 横幅不得无条件宣称平替与同类都可用（无平替/无同类时是假承接）
    expect(view).not.toContain('下方平替与同类站点仍可正常使用')
    expect(view).toContain('brokenNotice.headline')
    expect(view).toContain('brokenNotice.evidence')
    // 明示横幅不得被 livePing 门控：SSR 时 livePing 恒为 null
    expect(view).not.toMatch(/brokenNotice && livePing|livePing && brokenNotice/)
  })

  it('平替突出：无关系平替时兜底平替区也有 alternatives-section 锚点', () => {
    const anchors = view.match(/id="alternatives-section"/g) ?? []
    expect(anchors.length).toBeGreaterThanOrEqual(2)
    expect(view).toContain('查看平替方案')
    // 149 §5 按新行为改写：同类未证实可用前按钮不宣称「可用」
    expect(view).toContain('查看同类站点')
    expect(view).not.toContain('查看同类可用站点')
    // 非 broken 死链横幅不得把兜底冒充「对标平替」（149 §5 B级不冒充）
    expect(view).not.toContain('对标平替与生态方案')
    // 169 fresh 复核阻断：兜底平替端点 /api/rank/alternatives 仅排除 broken，
    // 不保证 active/accessible/7天新鲜，区标题不得无条件宣称「可用」
    expect(view).toContain('<span>替代站点</span>')
    expect(view).not.toContain('可用的替代站点')
  })
})
