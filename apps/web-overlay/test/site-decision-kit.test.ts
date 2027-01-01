/**
 * 详情页决策五件套的纯逻辑守卫（U-4/U-8，2026-12-04）。
 *
 * 红线：五件套每一件都必须来自真实数据，无数据明说、绝不编造——
 *  - 价格：facets.pricing 受控词有值才显示档位，未标注/缺失一律「暂无价格信息」；
 *  - 适合谁：只拼真实标签/分类/平台，拼不出来就明说信息不足，不写营销话术；
 *  - FAQ：每个答案必须能指回真实字段（价格/健康/名次/替代关系），
 *    字段缺失时答案是「暂无…信息」，而不是猜测；
 *  - 名次分位：分类站数 <10 时不报分位（小样本分位是假精确）。
 */
import { describe, expect, it } from 'vitest'
import {
  buildAlternativeDirectAnswer,
  parseAltAttribution,
  resolveAltAttribution,
  buildDecisionFaq,
  faqPageJsonLd,
  buildSuitabilityLine,
  computeCategoryRanks,
  popularityDisplay,
  pricingDisplay,
  pricingDisplayOfFacets,
  rankDisplay,
  sceneFactBadges,
  type SiteToolFacts,
  trendDisplay,
  type SiteDecision,
} from '../src/lib/site-decision'

const fullDecision: SiteDecision = {
  pricing: { value: 'freemium', label: '免费增值' },
  categoryRank: { rank: 3, total: 120, percentile: 97.5 },
  favoritesCount: 58,
  health: {
    ok: true,
    httpStatus: 200,
    latencyMs: 180,
    lastCheckedAt: 1_700_000_000_000,
    checks: 30,
    okRate: 0.97,
    trend: 'stable',
  },
  screenshotKey: null,
  visitCount: 1204,
}

const emptyDecision: SiteDecision = {
  pricing: null,
  categoryRank: { rank: 1, total: 1, percentile: null },
  favoritesCount: 0,
  health: {
    ok: null,
    httpStatus: null,
    latencyMs: null,
    lastCheckedAt: null,
    checks: 0,
    okRate: null,
    trend: null,
  },
  screenshotKey: null,
  visitCount: 0,
}

describe('pricingDisplay：有档位显示档位，无数据明说', () => {
  it('已知档位显示受控词标签', () => {
    expect(pricingDisplay(fullDecision.pricing)).toEqual({ label: '免费增值', known: true })
    expect(pricingDisplay({ value: 'free', label: '完全免费' }).known).toBe(true)
  })

  it('null（未标注）显示「暂无价格信息」且 known=false', () => {
    expect(pricingDisplay(null)).toEqual({ label: '暂无价格信息', known: false })
  })
})

describe('rankDisplay：名次真实，分位只在样本够大时报', () => {
  it('大分类：名次 + 总数 + 分位', () => {
    const d = rankDisplay(fullDecision.categoryRank)
    expect(d?.text).toContain('排序第 3 位') // A-11：编辑排序口径
    expect(d?.text).toContain('120')
    expect(d?.text).toContain('97.5%')
  })

  it('小分类（total<10）：只报名次与总数，不报分位', () => {
    const d = rankDisplay({ rank: 2, total: 3, percentile: null })
    expect(d?.text).toContain('排序第 2 位')
    expect(d?.text).not.toContain('%')
  })

  it('无名次数据返回 null（整格明说态由组件渲染）', () => {
    expect(rankDisplay(null)).toBeNull()
  })
})

describe('computeCategoryRanks：与公开列表同序', () => {
  it('sort 优先、trend 次之、id 决胜；分类互不串扰', () => {
    const ranks = computeCategoryRanks([
      { id: 'b', categoryId: 'c1', sort: 2, trendScore: 9 },
      { id: 'a', categoryId: 'c1', sort: 1, trendScore: 0 },
      { id: 'c', categoryId: 'c1', sort: 2, trendScore: 5 },
      { id: 'd', categoryId: 'c2', sort: 9, trendScore: 0 },
    ])
    expect(ranks.get('a')).toEqual({ rank: 1, total: 3 })
    expect(ranks.get('b')).toEqual({ rank: 2, total: 3 })
    expect(ranks.get('c')).toEqual({ rank: 3, total: 3 })
    expect(ranks.get('d')).toEqual({ rank: 1, total: 1 })
  })

  it('pricingDisplayOfFacets 与详情同口径：unknown/缺失明说', () => {
    expect(pricingDisplayOfFacets({ pricing: ['paid'] })).toEqual({ label: '商业付费', known: true })
    expect(pricingDisplayOfFacets({ pricing: ['unknown'] }).known).toBe(false)
    expect(pricingDisplayOfFacets(undefined).label).toBe('暂无价格信息')
  })
})

describe('buildSuitabilityLine：只拼真实标签/分类/平台', () => {
  it('有标签：点名真实标签与分类', () => {
    const line = buildSuitabilityLine({
      tags: ['AI 写作', '长文', '多余标签三', '多余标签四'],
      categoryTitle: 'AI 写作助手',
      platformLabels: ['Web 网页端'],
    })
    expect(line).toContain('AI 写作')
    expect(line).toContain('长文')
    expect(line).toContain('AI 写作助手')
    expect(line).not.toContain('多余标签三')
  })

  it('无标签：退到分类 + 平台，不编造人群', () => {
    const line = buildSuitabilityLine({
      tags: [],
      categoryTitle: '在线图片编辑',
      platformLabels: ['Web 网页端', 'iOS / iPadOS'],
    })
    expect(line).toContain('在线图片编辑')
    expect(line).toContain('Web 网页端')
  })

  it('标签分类平台全缺：明说信息不足', () => {
    expect(buildSuitabilityLine({ tags: [], categoryTitle: null, platformLabels: [] })).toBe(
      '暂无足够信息判断适合人群',
    )
  })
})

describe('buildDecisionFaq：答案指回真实字段，缺失就明说', () => {
  it('有数据：收费/可用性/热度三问都有真实答案', () => {
    const faq = buildDecisionFaq(fullDecision, { title: '示例站' })
    const byQ = new Map(faq.map((f) => [f.q, f.a]))
    expect(byQ.get('示例站收费吗？')).toContain('免费增值')
    expect(byQ.get('示例站现在能打开吗？')).toContain('200')
    expect(byQ.get('示例站有多少人用？')).toContain('58')
  })

  it('最新成功 + 历史可达率低：不报「持续不可达」，与当前状态不矛盾', () => {
    const d: SiteDecision = {
      ...fullDecision,
      health: { ok: true, httpStatus: 200, latencyMs: 2400, lastCheckedAt: 1, checks: 13, okRate: 0.15, trend: 'down' },
    }
    expect(trendDisplay(d.health)).toContain('历史可达率低')
    expect(trendDisplay(d.health)).not.toContain('持续不可达')
    const answer = buildDecisionFaq(d, { title: '示例站' })[1]!.a
    expect(answer).toContain('可正常打开')
    expect(answer).not.toContain('持续不可达')
  })

  it('最新失败 + 历史稳定：不报「稳定可达」', () => {
    const health = { ok: false, httpStatus: 503, latencyMs: null, lastCheckedAt: 1, checks: 20, okRate: 0.95, trend: 'stable' as const }
    // merge 并集措辞「此前稳定，最近一次异常」：保留历史稳定语义，
    // 且不含裸「稳定可达」子串（A-11 守卫防误读为当前稳定）
    expect(trendDisplay(health)).toContain('此前稳定')
    expect(trendDisplay(health)).toContain('最近一次异常')
    expect(trendDisplay(health)).not.toContain('稳定可达')
    expect(trendDisplay({ ...health, trend: 'down' as const, okRate: 0.1 })).toContain('持续不可达')
  })

  it('无数据：答案明说暂无信息，不出现编造数字', () => {
    const faq = buildDecisionFaq(emptyDecision, { title: '示例站' })
    const byQ = new Map(faq.map((f) => [f.q, f.a]))
    expect(byQ.get('示例站收费吗？')).toContain('暂无价格信息')
    expect(byQ.get('示例站现在能打开吗？')).toContain('尚未巡检')
    // 收藏文案区分全站与本人状态（桌面深测 G 线）：明说还没有用户收藏，不再用含糊的「暂无收藏记录」
    expect(byQ.get('示例站有多少人用？')).toContain('还没有用户收藏这个站')
    expect(byQ.get('示例站有多少人用？')).not.toContain('暂无收藏记录')
  })

  it('有真实平替：加第四问给名单，未核验维度不下结论；无平替不硬凑', () => {
    const faq = buildDecisionFaq(fullDecision, {
      title: '示例站',
      alternativeTitles: ['平替甲', '平替乙', ' ', '平替丙', '平替丁', '平替戊', '平替己'],
    })
    const alt = faq.find((f) => f.q === '示例站有哪些平替？')
    expect(alt?.a).toContain('平替甲、平替乙、平替丙、平替丁、平替戊')
    expect(alt?.a).not.toContain('平替己')
    expect(alt?.a).toContain('未核验前不下结论')
    const none = buildDecisionFaq(fullDecision, { title: '示例站', alternativeTitles: [] })
    expect(none.some((f) => f.q.includes('平替'))).toBe(false)
    expect(none).toHaveLength(3)
  })
})

describe('toolFactRows 核验事实展示（战略轮次8）', () => {
  it('verified 给值+日期+来源，pending 明示待核验不填值，枚举翻中文', async () => {
    const { toolFactRows } = await import('../src/lib/site-decision')
    const rows = toolFactRows({
      level: 'basic',
      fields: [
        { field: 'startingPrice', status: 'verified', value: { amountMinor: 1500, currency: 'USD', period: 'month', basis: 'Starter 官网展示价' }, verifiedAt: '2026-12-16', sourceUrl: 'https://www.opus.pro/pricing', note: null, stale: false },
        { field: 'cnAvailability', status: 'pending', value: null, verifiedAt: null, sourceUrl: null, note: '官网未声明可用地区', stale: false },
        { field: 'commercialUse', status: 'verified', value: 'paid_only', verifiedAt: '2026-12-16', sourceUrl: 'https://www.opus.pro/terms-of-service', note: null, stale: true },
      ],
    })
    expect(rows[0]!.valueText).toContain('USD 15/月 起')
    expect(rows[0]!.verifiedAt).toBe('2026-12-16')
    expect(rows[1]!.valueText).toBe('待核验')
    expect(rows[1]!.verified).toBe(false)
    expect(rows[2]!.valueText).toBe('付费后可商用')
    expect(rows[2]!.stale).toBe(true)
  })

  it('无核验记录回空数组；FAQ 价格答案带已核验起步价与日期', async () => {
    const { toolFactRows } = await import('../src/lib/site-decision')
    expect(toolFactRows(null)).toEqual([])
    expect(toolFactRows(undefined)).toEqual([])
    const d: SiteDecision = {
      ...fullDecision,
      toolFacts: {
        level: 'basic',
        fields: [
          { field: 'startingPrice', status: 'verified', value: { amountMinor: 1900, currency: 'USD', period: 'month', basis: 'Starter 常规价' }, verifiedAt: '2026-12-16', sourceUrl: 'https://www.synthesia.io/pricing', note: null, stale: false },
        ],
      },
    }
    const faq = buildDecisionFaq(d, { title: '示例站' })
    expect(faq[0]!.a).toContain('本站已核验（2026-12-16，据官网）')
    expect(faq[0]!.a).toContain('USD 19/月 起')
  })
})

describe('sceneFactBadges：步骤卡徽章只用已核验未过期字段（战略轮次12）', () => {
  const facts = (over: Partial<SiteToolFacts['fields'][number]>[]): SiteToolFacts => ({
    level: 'basic',
    fields: over.map((f) => ({
      field: 'freeQuota', status: 'verified', value: '每日免费积分',
      verifiedAt: '2026-12-16', sourceUrl: 'https://example.com', note: null, stale: false, ...f,
    })),
  })
  it('无记录回空数组，页面不渲染徽章', () => {
    expect(sceneFactBadges(null)).toEqual([])
    expect(sceneFactBadges(undefined)).toEqual([])
  })
  it('免费额度+商用+核验日期最多 3 枚', () => {
    const badges = sceneFactBadges(facts([
      {},
      { field: 'commercialUse', value: 'allowed' },
      { field: 'startingPrice', value: { amountMinor: 3300, currency: 'CNY', period: 'month' } },
    ]))
    expect(badges).toHaveLength(3)
    expect(badges[0]).toContain('免费额度')
    expect(badges[2]).toBe('核验于 2026-12-16')
  })
  it('过期/待核验字段不上卡，全不可用只给核验待复核', () => {
    expect(sceneFactBadges(facts([{ stale: true }]))).toEqual(['核验待复核'])
    expect(sceneFactBadges(facts([{ status: 'pending', value: null }]))).toEqual(['核验待复核'])
  })
})

describe('popularityDisplay 全网知名度文案（战略轮次14）', () => {
  it('只报档位+五源口径+数据日期，明示非访问量估算', () => {
    const d = popularityDisplay({
      tier: 'T3_top10k',
      bandLabel: '全球网站排名 Top 1万 档',
      dataDate: '2026-12-03',
      stale: false,
      basis: 'public_rank_composite',
    })
    expect(d!.value).toBe('全球网站排名 Top 1万 档')
    expect(d!.sub).toContain('五源合成')
    expect(d!.sub).toContain('2026-12-03')
    expect(d!.sub).toContain('非访问量估算')
  })
  it('无公开证据不贬低工具；过期降级；无数据回 null 不渲染', () => {
    const none = popularityDisplay({
      tier: 'T0_no_evidence',
      bandLabel: '暂无公开排名证据',
      dataDate: '2026-12-03',
      stale: true,
      basis: 'public_rank_composite',
    })
    expect(none!.sub).toContain('无证据不代表不好用')
    expect(none!.sub).toContain('数据已过期')
    expect(popularityDisplay(null)).toBeNull()
    expect(popularityDisplay(undefined)).toBeNull()
  })
})

describe('buildAlternativeDirectAnswer 平替直答双核验硬门（战略轮次19）', () => {
  const mk = (fields: Array<Record<string, unknown>>): SiteToolFacts => ({
    level: 'basic',
    fields: fields.map((f) => ({
      field: 'freeQuota', status: 'verified', value: '每日免费积分',
      verifiedAt: '2026-12-17', sourceUrl: 'https://example.com', note: null, stale: false, ...f,
    })) as SiteToolFacts['fields'],
  })
  const own = mk([{ field: 'cnAvailability', value: 'direct' }])
  const altFacts = mk([
    {},
    { field: 'cnAvailability', value: 'direct' },
    { field: 'commercialUse', value: 'paid_only' },
  ])
  it('双边核验合格才给首选+次选，理由只拼已核验字段', () => {
    const ans = buildAlternativeDirectAnswer({
      title: '原工具', ownFacts: own,
      alternatives: [
        { title: '平替甲', href: '/site/a', toolFacts: altFacts },
        { title: '平替乙', href: '/site/b', toolFacts: altFacts },
      ],
    })
    expect(ans!.topTitle).toBe('平替甲')
    expect(ans!.reasons.join()).toContain('国内可直连')
    expect(ans!.notFor).toContain('只用免费档且需要商用')
    expect(ans!.runnersUp).toEqual([{ title: '平替乙', href: '/site/b', siteId: null }])
    expect(ans!.basis).toContain('与付费/联盟无关')
  })
  it('本站未核验或平替字段不齐/过期一律回 null，不下首选结论', () => {
    expect(buildAlternativeDirectAnswer({ title: '原工具', ownFacts: null,
      alternatives: [{ title: '平替甲', href: null, toolFacts: altFacts }] })).toBeNull()
    expect(buildAlternativeDirectAnswer({ title: '原工具', ownFacts: own,
      alternatives: [{ title: '平替甲', href: null, toolFacts: mk([{ field: 'cnAvailability', value: 'direct' }]) }] })).toBeNull()
    const stale = mk([{}, { field: 'cnAvailability', value: 'direct', stale: true },
      { field: 'commercialUse', value: 'allowed' }])
    expect(buildAlternativeDirectAnswer({ title: '原工具', ownFacts: own,
      alternatives: [{ title: '平替甲', href: null, toolFacts: stale }] })).toBeNull()
  })
})

describe('平替跨页归因（战略轮次20）', () => {
  const attr = { targetSiteId: 'alt-1', source: 'detail_alt_answer' as const, at: 1_000_000 }
  it('目标匹配且未过期才归因', () => {
    expect(resolveAltAttribution(attr, 'alt-1', 1_000_000 + 60_000)).toBe('detail_alt_answer')
    expect(resolveAltAttribution(attr, 'other', 1_000_000 + 60_000)).toBeNull()
    expect(resolveAltAttribution(attr, 'alt-1', 1_000_000 + 31 * 60_000)).toBeNull()
    expect(resolveAltAttribution(null, 'alt-1', 1_000_000)).toBeNull()
  })
  it('脏数据 parse 回 null', () => {
    expect(parseAltAttribution(null)).toBeNull()
    expect(parseAltAttribution('not-json')).toBeNull()
    expect(parseAltAttribution(JSON.stringify({ targetSiteId: 'x', source: 'evil', at: 1 }))).toBeNull()
    expect(parseAltAttribution(JSON.stringify(attr))).toEqual(attr)
  })
})

describe('buildDecisionFaq 扩问 PR-A：模板问句保留、答案只拼真实字段（2026-12-24）', () => {
  const richInput = {
    title: '谷歌',
    alternativeTitles: ['必应'],
    url: 'https://www.google.com/',
    subLinkTitles: ['Gmail', 'YouTube', 'Google Maps', 'Google Drive', 'Google Docs', 'Google 日历', 'Google 翻译', 'Google 新闻', 'Google 相册'],
    categoryTitle: '搜索引擎',
    categorySlug: 'search-engines',
    facets: {
      feature: ['no_login'],
      platform: ['web', 'android', 'ios'],
      language: ['multilingual'],
      access: ['proxy_required'],
    },
  }

  it('有数据源扩到 5-7 问：入口域名/子站/分类等真实字段拼答，总数封顶 7', () => {
    const faq = buildDecisionFaq(fullDecision, richInput)
    expect(faq.length).toBeGreaterThanOrEqual(5)
    expect(faq.length).toBeLessThanOrEqual(7)
    const text = faq.map((f) => `${f.q} ${f.a}`).join('\n')
    expect(text).toContain('www.google.com')
    expect(text).toContain('Gmail')
    expect(faq.some((f) => f.q.includes('子站') || f.q.includes('常用入口'))).toBe(true)
    // 子站名单封顶展示并报真实总数，不把 9 个全塞进答案冒充完整清单
    const sub = faq.find((f) => f.q.includes('子站') || f.q.includes('常用入口'))!
    expect(sub.a).toContain('9')
  })

  it('无数据源问不生成：无 url/子站/分类/facets 时仍只有原三问（+平替）', () => {
    expect(buildDecisionFaq(fullDecision, { title: '示例站' })).toHaveLength(3)
    const faq = buildDecisionFaq(fullDecision, {
      title: '示例站',
      url: 'not-a-url',
      subLinkTitles: [],
      categoryTitle: null,
      facets: {},
    })
    expect(faq).toHaveLength(3)
    expect(faq.some((f) => f.q.includes('官网') || f.q.includes('子站') || f.q.includes('分类'))).toBe(false)
  })

  it('守卫一+二：占位符/待核字样绝不进 FAQ（脏输入过滤，整问省略）', () => {
    const faq = buildDecisionFaq(fullDecision, {
      title: '示例站',
      url: 'https://example.com/{path}',
      subLinkTitles: ['{子站A}', '待核入口', 'TODO', '真实入口'],
      categoryTitle: '{分类}',
      alternativeTitles: ['{平替}', '真实平替'],
      facets: { feature: ['no_login'] },
    })
    const text = faq.map((f) => `${f.q} ${f.a}`).join('\n')
    expect(text).not.toMatch(/[{}]/)
    expect(text).not.toContain('待核')
    expect(text).not.toMatch(/TODO|placeholder/i)
    expect(text).toContain('真实入口')
    expect(text).toContain('真实平替')
  })

  it('守卫三：无已核验价格时不编造金额/排名词', () => {
    const faq = buildDecisionFaq(fullDecision, richInput)
    const text = faq.map((f) => `${f.q} ${f.a}`).join('\n')
    expect(text).not.toMatch(/[¥￥$]|人民币|美元|\d+\s*元/)
    expect(text).not.toMatch(/排名第|全球第|行业第一|最受欢迎|流量第一/)
  })

  it('守卫四：FAQPage JSON-LD 与可见问答逐字一致（同一 faq 数组派生）', () => {
    const faq = buildDecisionFaq(fullDecision, richInput)
    const ld = faqPageJsonLd(faq) as {
      '@type': string
      mainEntity: Array<{ name: string; acceptedAnswer: { text: string } }>
    }
    expect(ld['@type']).toBe('FAQPage')
    expect(ld.mainEntity.map((e) => e.name)).toEqual(faq.map((f) => f.q))
    expect(ld.mainEntity.map((e) => e.acceptedAnswer.text)).toEqual(faq.map((f) => f.a))
  })

  it('免注册/平台/语言/国内可达/商用：有标注或已核验字段才生成对应问', () => {
    const faq = buildDecisionFaq(fullDecision, {
      title: '示例站',
      facets: { feature: ['no_login'], platform: ['web'], language: ['zh'], access: ['cn_direct'] },
    })
    const text = faq.map((f) => `${f.q} ${f.a}`).join('\n')
    expect(text).toContain('免注册')
    expect(text).toContain('Web 网页端')
    expect(text).toContain('中文')
    expect(text).toContain('国内')
    // 未标注免注册时不反推「需要注册」
    const bare = buildDecisionFaq(fullDecision, { title: '示例站', facets: { platform: ['web'] } })
    expect(bare.some((f) => f.q.includes('注册'))).toBe(false)
    // 商用只认已核验未过期 toolFacts
    const withFacts: SiteDecision = {
      ...fullDecision,
      toolFacts: {
        level: 'basic',
        fields: [
          { field: 'commercialUse', status: 'verified', value: 'allowed', verifiedAt: '2026-12-16', sourceUrl: 'https://example.com/terms', note: null, stale: false },
        ],
      },
    }
    const com = buildDecisionFaq(withFacts, { title: '示例站' })
    expect(com.some((f) => f.q.includes('商用') && f.a.includes('可商用'))).toBe(true)
  })
})

describe('toolFactRows 脏价格守卫', () => {
  it('负数/小数分/Infinity/超长币种回待核验，正常价格原样', async () => {
    const { toolFactRows } = await import('../src/lib/site-decision')
    const row = (value: unknown) => toolFactRows({
      level: 'basic',
      fields: [{ field: 'startingPrice', status: 'verified', value, verifiedAt: '2026-12-16', sourceUrl: null, note: null, stale: false }],
    })[0].valueText
    expect(row({ amountMinor: -500, currency: 'USD', period: 'month' })).toBe('待核验')
    expect(row({ amountMinor: 100.5, currency: 'USD', period: 'month' })).toBe('待核验')
    expect(row({ amountMinor: Infinity, currency: 'USD', period: 'month' })).toBe('待核验')
    expect(row({ amountMinor: 1500, currency: 'USD 超长币种串', period: 'month' })).toBe('待核验')
    expect(row({ amountMinor: 1500, currency: 'USD', period: 'month' })).toBe('USD 15/月 起')
    expect(row({ amountMinor: 0, currency: 'CNY' })).toBe('CNY 0 起')
  })
})

describe('决策 FAQ 脏数字守卫', () => {
  it('okRate/checks 脏值趋势整段省略，合法值不变', () => {
    const base = fullDecision.health
    expect(trendDisplay(base)).toContain('近 30 次巡检 97% 可达')
    for (const okRate of [NaN, Infinity, 1.5, -0.5]) {
      expect(trendDisplay({ ...base, okRate })).toBeNull()
    }
    for (const checks of [NaN, 2.5, -3, 0]) {
      expect(trendDisplay({ ...base, checks })).toBeNull()
    }
  })

  it('httpStatus/latencyMs 脏值省略片段，不进 FAQ 答案', () => {
    const d: SiteDecision = {
      ...fullDecision,
      health: { ...fullDecision.health, httpStatus: 99999, latencyMs: NaN },
    }
    const answer = buildDecisionFaq(d, { title: '示例站' })[1]!.a
    expect(answer).toContain('可正常打开')
    expect(answer).not.toContain('HTTP')
    expect(answer).not.toContain('NaN')
    const neg: SiteDecision = {
      ...fullDecision,
      health: { ...fullDecision.health, httpStatus: 200.5, latencyMs: -5 },
    }
    const negAnswer = buildDecisionFaq(neg, { title: '示例站' })[1]!.a
    expect(negAnswer).not.toContain('HTTP')
    expect(negAnswer).not.toContain('-5ms')
  })

  it('favoritesCount/visitCount 脏值省略，NaN 不误报无人收藏', () => {
    const d: SiteDecision = { ...fullDecision, favoritesCount: NaN, visitCount: Infinity }
    const answer = buildDecisionFaq(d, { title: '示例站' })[2]!.a
    expect(answer).not.toContain('还没有用户收藏')
    expect(answer).not.toContain('NaN')
    expect(answer).not.toContain('Infinity')
    const frac: SiteDecision = {
      ...fullDecision,
      categoryRank: null,
      favoritesCount: 2.5,
      visitCount: 3.5,
    }
    expect(buildDecisionFaq(frac, { title: '示例站' })[2]!.a).toBe('暂无收藏与访问数据。')
    // 合法零值仍明说无人收藏
    const zero: SiteDecision = { ...fullDecision, favoritesCount: 0, visitCount: 0 }
    expect(buildDecisionFaq(zero, { title: '示例站' })[2]!.a).toContain('还没有用户收藏这个站')
  })
})
