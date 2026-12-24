/**
 * 详情 meta 单源组装守卫（2026-12-25 线253 brief + 线302 增量，PR1 B期）。
 *
 * 先红分段（R7）：本文件第一段「先红四组」只 import 既有
 * siteMetaDescription + 源码扫描，在旧实现上断言失败（非 import 错误）：
 *  (1) seo<60 现行输出即原文；(2) 同 seo≥120 异 hostname 现行输出相同；
 *  (3) page.tsx 现行有本地 categoryNameOf；(4) 拼装≥80 现行默认拼导航句。
 * detailMeta/resolver/fixture 断言在实现落地后加入本文件后段。
 * SEO 不造假：不写 aggregateRating/ratingValue/reviewCount，不编造
 * 评分/排名/流量；fact 只走既有核验通道。
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { detailMeta } from '../src/lib/seo/detail-meta'
import { siteMetaDescription } from '../src/lib/seo/site-description'
import { resolveDetailCategoryName, type HubCategory } from '../src/lib/server/categories'

const NAV = '本页提供官网入口、简介与同类站点导航。'
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')

describe('先红四组（旧实现必红，实现后转绿）', () => {
  it('(1) seo<60 短文案进全槽扩写：含分类/hostname 槽且长于原文', () => {
    const seo = '短文案介绍工具。'
    const d = siteMetaDescription(
      { title: '示例工具', url: 'https://example-a.com/', description: '更短', seoDescription: seo, tags: ['协作'] },
      'AI 工具',
    )
    expect(d.length).toBeGreaterThan(seo.length)
    expect(d).toContain('example-a.com')
    expect(d).toContain('收录于AI 工具分类')
  })

  it('(2) 同 seo≥120 异 hostname：输出不相等且各含自身 hostname', () => {
    const seo =
      '这是一个面向团队协作的在线文档平台，提供多人实时编辑、评论批注、版本历史、权限管理与跨设备同步等功能，帮助分散在不同地点的成员共同完成文档创作、评审与归档工作，并支持导出多种常见格式方便分享。同时提供模板库与全文检索，让团队资料沉淀有序、查找方便。'
    expect(seo.length).toBeGreaterThanOrEqual(120)
    const a = siteMetaDescription(
      { title: '文档甲', url: 'https://alpha.example.com/', description: '', seoDescription: seo, tags: [] },
      '效率办公',
    )
    const b = siteMetaDescription(
      { title: '文档乙', url: 'https://beta.example.com/', description: '', seoDescription: seo, tags: [] },
      '效率办公',
    )
    expect(a).not.toBe(b)
    expect(a).toContain('alpha.example.com')
    expect(b).toContain('beta.example.com')
    expect(a.length).toBeLessThanOrEqual(160)
    expect(b.length).toBeLessThanOrEqual(160)
  })

  it('(3) 源码扫描：详情 page 无本地 categoryNameOf（单源 resolver）', () => {
    const page = read('../src/app/site/[id]/page.tsx')
    expect(page).not.toContain('categoryNameOf')
  })

  it('(4) 导航句覆盖率：非导航拼装≥80 不含导航句，<80 薄样本仍保留', () => {
    const rich = siteMetaDescription(
      {
        title: '百度',
        url: 'https://www.baidu.com/',
        description:
          '百度是面向中文用户的搜索引擎，提供网页、图片、视频、资讯与地图等检索服务，覆盖日常查询、知识问答、生活服务与学习资料查找等多种场景。',
        tags: ['搜索', '资讯', '知识问答', '生活服务'],
      },
      '搜索引擎',
    )
    expect(rich.replace(NAV, '').length).toBeGreaterThanOrEqual(80)
    expect(rich).not.toContain(NAV)
    const thin = siteMetaDescription(
      { title: 'GF', description: 'Google Fonts 提供开源字体，可按语言与字重筛选，支持在线预览并直接下载字体文件使用。', tags: [] },
      null,
    )
    expect(thin.replace(NAV, '').length).toBeLessThan(80)
    expect(thin).toContain(NAV)
  })
})


/**
 * fixture 40 条构成（线253 brief 写死）：seo<60 六、seo60–119 八
 * （含 hover 61 字样本）、seo≥120 八（含同文案异 hostname 对、超160
 * 截断、已含 hostname、broken）、description 种子≥120 四、
 * description<120 全槽八（含同名同分类 title 对一对、诚实降级一）、
 * 谓词三例（未分类/disabled/正常，双来源各断言）、broken 三。
 */
type FixtureSite = {
  title: string
  url?: string
  description: string
  seoDescription?: string | null
  tags: string[]
}
type FixtureEntry = {
  id: string
  hostname: string
  title: string
  metaDescription: string
  jsonLdDescription: string
  honestDowngrade?: boolean
  dupAllowlistReason?: string
}

const seoLong = (name: string) =>
  `${name}是面向团队协作的在线服务平台，提供多人实时编辑、评论批注、版本历史、权限管理与跨设备同步等功能，帮助分散在不同地点的成员共同完成创作、评审与归档工作，并支持导出多种常见格式方便分享。同时提供模板库与全文检索，让团队资料沉淀有序、查找方便。`
const seoMid = (name: string) =>
  `${name}官网介绍页，提供核心功能入口与使用说明：在线编辑、文件共享、团队协作、版本记录与权限管理等常用服务一览，方便新用户快速上手。`

function buildFixture(): { entries: FixtureEntry[]; buckets: Record<string, number> } {
  const entries: FixtureEntry[] = []
  const buckets: Record<string, number> = {}
  const push = (
    bucket: string,
    id: string,
    site: FixtureSite,
    categoryName: string | null,
    extra: { brokenSummary?: string; honestDowngrade?: boolean; jsonLdCategoryName?: string | null } = {},
  ) => {
    buckets[bucket] = (buckets[bucket] ?? 0) + 1
    const meta = detailMeta({ site, categoryName, brokenSummary: extra.brokenSummary ?? null })
    const ld = detailMeta({
      site,
      categoryName: extra.jsonLdCategoryName !== undefined ? extra.jsonLdCategoryName : categoryName,
      brokenSummary: extra.brokenSummary ?? null,
    })
    entries.push({
      id,
      hostname: site.url ? new URL(site.url).hostname : '',
      title: meta.title,
      metaDescription: meta.description,
      jsonLdDescription: ld.description,
      ...(extra.honestDowngrade ? { honestDowngrade: true } : {}),
    })
  }

  // seo<60 六条：短 seo 与更短 description 取 seo 进全槽扩写
  for (let i = 1; i <= 6; i += 1) {
    push('seo<60', `seo-short-${i}`, {
      title: `短文案站${i}`,
      url: `https://short${i}.example.com/`,
      description: '简介',
      seoDescription: `短文案站${i}提供在线工具服务。`,
      tags: ['工具', '在线'],
    }, 'AI 工具')
  }
  // seo60–119 八条：首条为 hover 61 字样本
  push('seo60-119', 'hover-61', {
    title: '百度',
    url: 'https://www.baidu.com/',
    description: '搜索引擎',
    seoDescription:
      '百度官网导航页介绍，提供百度搜索的入口与核心功能说明：中文网页搜索、资讯聚合、百科问答、学术检索与网盘存储等常用服务一览。',
    tags: ['搜索'],
  }, '搜索')
  for (let i = 2; i <= 8; i += 1) {
    push('seo60-119', `seo-mid-${i}`, {
      title: `中档站${i}`,
      url: `https://mid${i}.example.com/`,
      description: '',
      seoDescription: seoMid(`中档站${i}`),
      tags: ['协作', '文档'],
    }, '效率办公')
  }
  // seo≥120 八条：同文案异 hostname 对 + 超160截断 + 已含 hostname + broken + 常规三
  const sharedSeo = seoLong('共享文案站')
  push('seo>=120', 'seo-shared-a', { title: '共享甲', url: 'https://alpha.example.com/', description: '', seoDescription: sharedSeo, tags: [] }, '效率办公')
  push('seo>=120', 'seo-shared-b', { title: '共享乙', url: 'https://beta.example.com/', description: '', seoDescription: sharedSeo, tags: [] }, '效率办公')
  push('seo>=120', 'seo-over160', {
    title: '超长站',
    url: 'https://over.example.com/',
    description: '',
    seoDescription: seoLong('超长站') + '此外还提供审计日志、单点登录、数据导出与专属客服支持等企业级能力，满足不同规模团队的安全与合规要求。',
    tags: [],
  }, '效率办公')
  push('seo>=120', 'seo-has-host', {
    title: '含域名站',
    url: 'https://contained.example.com/',
    description: '',
    seoDescription: `${seoLong('含域名站')}官网 contained.example.com。`,
    tags: [],
  }, '效率办公')
  push('seo>=120', 'seo-broken', {
    title: '失效长站',
    url: 'https://dead-long.example.com/',
    description: '',
    seoDescription: seoLong('失效长站'),
    tags: [],
  }, '效率办公', { brokenSummary: '该站点当前无法访问，以下为收录时的简介。' })
  for (let i = 6; i <= 8; i += 1) {
    push('seo>=120', `seo-long-${i}`, {
      title: `长文案站${i}`,
      url: `https://long${i}.example.com/`,
      description: '',
      seoDescription: seoLong(`长文案站${i}`),
      tags: [],
    }, '效率办公')
  }
  // description 种子≥120 四条（seo 缺失或<60）
  for (let i = 1; i <= 4; i += 1) {
    push('desc>=120', `desc-long-${i}`, {
      title: `简介长站${i}`,
      url: `https://desclong${i}.example.com/`,
      description: seoLong(`简介长站${i}`),
      seoDescription: i % 2 ? '短。' : null,
      tags: [],
    }, '效率办公')
  }
  // description<120 全槽八条：同名同分类 title 对 + 诚实降级 + 常规五
  push('desc<120', 'title-dup-a', {
    title: '同名站',
    url: 'https://dup-a.example.com/',
    description: '同名站甲的在线工具简介，提供文档处理与格式转换服务。',
    tags: ['工具'],
  }, 'AI 工具')
  push('desc<120', 'title-dup-b', {
    title: '同名站',
    url: 'https://dup-b.example.com/',
    description: '同名站乙的在线工具简介，提供图片处理与批量导出服务。',
    tags: ['工具'],
  }, 'AI 工具')
  push('desc<120', 'honest-downgrade', {
    title: '无种子站',
    description: '',
    seoDescription: null,
    tags: [],
  }, null, { honestDowngrade: true })
  for (let i = 4; i <= 8; i += 1) {
    push('desc<120', `desc-short-${i}`, {
      title: `全槽站${i}`,
      url: `https://full${i}.example.com/`,
      description: `全槽站${i}提供在线协作与文件管理服务，支持多人编辑。`,
      tags: ['协作', '文件'],
    }, '效率办公')
  }
  // 谓词三例：resolver（meta 侧）与 context.category.title（JSON-LD 侧）双来源
  const categories: HubCategory[] = [
    { id: 'cat-uncategorized', slug: 'uncategorized', title: '未分类', enabled: true },
    { id: 'cat-disabled', slug: 'disabled-cat', title: '停用分类', enabled: false },
    { id: 'cat-ai', slug: 'ai-tools', title: 'AI 工具', enabled: true },
  ]
  const predicateCases = [
    { id: 'pred-uncategorized', categoryId: 'cat-uncategorized', contextTitle: null },
    { id: 'pred-disabled', categoryId: 'cat-disabled', contextTitle: null },
    { id: 'pred-normal', categoryId: 'cat-ai', contextTitle: 'AI 工具' },
  ]
  for (const c of predicateCases) {
    const resolved = resolveDetailCategoryName(categories, c.categoryId)
    // 双来源谓词等价：resolver 结果与 context 已过滤分类名一致
    expect(resolved).toBe(c.contextTitle)
    push('predicate', c.id, {
      title: `谓词站-${c.id}`,
      url: `https://${c.id}.example.com/`,
      description: `谓词站${c.id}提供在线工具与协作服务简介说明。`,
      tags: ['工具'],
    }, resolved, { jsonLdCategoryName: c.contextTitle })
  }
  // broken 三条：三档各一，失效明示居首
  const brokenSummary = '该站点当前无法访问，以下为收录时的简介。'
  push('broken', 'broken-mid', {
    title: '失效中档站',
    url: 'https://dead-mid.example.com/',
    description: '',
    seoDescription: seoMid('失效中档站'),
    tags: ['协作'],
  }, '效率办公', { brokenSummary })
  push('broken', 'broken-short', {
    title: '失效短站',
    url: 'https://dead-short.example.com/',
    description: '失效短站的工具简介。',
    seoDescription: '短。',
    tags: ['工具'],
  }, 'AI 工具', { brokenSummary })
  push('broken', 'broken-desc', {
    title: '失效简介站',
    url: 'https://dead-desc.example.com/',
    description: seoLong('失效简介站'),
    seoDescription: null,
    tags: [],
  }, '效率办公', { brokenSummary })

  return { entries, buckets }
}

function metricsInTest(entries: FixtureEntry[]) {
  const dup = (key: 'title' | 'metaDescription') => {
    const groups = new Map<string, FixtureEntry[]>()
    for (const e of entries) {
      const v = e[key]
      if (!v) continue
      groups.set(v, [...(groups.get(v) ?? []), e])
    }
    return [...groups.values()].filter(
      (m) => m.length > 1 && !(key === 'metaDescription' && m.every((x) => x.dupAllowlistReason)),
    ).length
  }
  const honest = entries.filter((e) => e.honestDowngrade).length
  const thin = entries.filter((e) => !e.honestDowngrade && e.metaDescription.length < 60).length
  return {
    descriptionDupGroups: dup('metaDescription'),
    titleDupGroups: dup('title'),
    thinRate: thin / (entries.length - honest),
    navViolations: entries.filter(
      (e) => e.metaDescription.includes(NAV) && e.metaDescription.replace(NAV, '').length >= 80,
    ).length,
    consistencyRate:
      entries.filter((e) => e.metaDescription === e.jsonLdDescription).length / entries.length,
  }
}

describe('fixture 40 条五指标 + 量化脚本同值', () => {
  const { entries, buckets } = buildFixture()

  it('构成写死：6+8+8+4+8+3+3=40', () => {
    expect(buckets).toEqual({
      'seo<60': 6,
      'seo60-119': 8,
      'seo>=120': 8,
      'desc>=120': 4,
      'desc<120': 8,
      predicate: 3,
      broken: 3,
    })
    expect(entries).toHaveLength(40)
  })

  it('阈值：description 重复0组、title 重复恰1组 allowlist、薄页率≤5%、诚实降级≤2、一致性100%', () => {
    const m = metricsInTest(entries)
    expect(m.descriptionDupGroups).toBe(0)
    // title 重复恰1组即同名同分类对，为 PR2 消歧对象（ratchet 不宣称清零）
    expect(m.titleDupGroups).toBe(1)
    expect(m.thinRate).toBeLessThanOrEqual(0.05)
    expect(entries.filter((e) => e.honestDowngrade).length).toBeLessThanOrEqual(2)
    expect(m.consistencyRate).toBe(1)
    for (const e of entries) expect(e.metaDescription.length).toBeLessThanOrEqual(160)
  })

  it('导航句覆盖率：非导航≥80 样本（≥10）含导航句占比=0，<80 样本≥3 仍含', () => {
    const rich = entries.filter((e) => e.metaDescription.replace(NAV, '').length >= 80)
    expect(rich.length).toBeGreaterThanOrEqual(10)
    expect(rich.filter((e) => e.metaDescription.includes(NAV))).toHaveLength(0)
    const thinWithNav = entries.filter(
      (e) => e.metaDescription.replace(NAV, '').length < 80 && e.metaDescription.includes(NAV),
    )
    expect(thinWithNav.length).toBeGreaterThanOrEqual(3)
  })

  it('未分类/disabled 标题无分类后缀退「站点详情」，正常带分类名', () => {
    const byId = new Map(entries.map((e) => [e.id, e]))
    expect(byId.get('pred-uncategorized')?.title).not.toContain('未分类')
    expect(byId.get('pred-uncategorized')?.title).toContain('站点详情')
    expect(byId.get('pred-disabled')?.title).not.toContain('停用分类')
    expect(byId.get('pred-normal')?.title).toContain('AI 工具')
    expect(byId.get('broken-mid')?.title).toContain('【已失效】')
    expect(byId.get('broken-mid')?.metaDescription.startsWith('该站点当前无法访问')).toBe(true)
  })

  it('量化脚本 spawnSync 喂同一 fixture 与在测计算同值', () => {
    const script = fileURLToPath(new URL('../../../scripts/audit-detail-meta.mjs', import.meta.url))
    const r = spawnSync(process.execPath, [script], {
      input: JSON.stringify({ entries }),
      encoding: 'utf8',
    })
    expect(r.status).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual(metricsInTest(entries))
  })

  it('源码扫描：两调用点只经 detailMeta、无评分字段（防回潮）', () => {
    const page = read('../src/app/site/[id]/page.tsx')
    expect(page.match(/detailMeta\(\{/g)).toHaveLength(2)
    expect(page).not.toContain('siteMetaDescription(')
    expect(page).not.toMatch(/aggregateRating|ratingValue|reviewCount/)
    const src = read('../src/lib/seo/detail-meta.ts')
    expect(src).not.toMatch(/aggregateRating|ratingValue|reviewCount/)
    // titleDupCount 只预留不消费（PR2 接线），本 PR 不做消歧
    expect(src).toContain('titleDupCount?: number')
  })
})
