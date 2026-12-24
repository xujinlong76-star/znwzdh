import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  SITE_DESCRIPTION_MAX,
  briefMetaDescription,
  clampMetaDescription,
  categoryMetaDescription,
  categoryMetaTitle,
  collectionMetaDescription,
  homeMetaDescription,
  homeMetaKeywords,
  hotMetaDescription,
  siteMetaDescription,
  tagMetaDescription,
} from '../src/lib/seo/site-description'

const site = (overrides: Partial<{ title: string; description: string | null; tags: string[] }> = {}) => ({
  title: 'Google Fonts',
  description: null,
  tags: ['字体', '设计', '开源'],
  ...overrides,
})

describe('siteMetaDescription', () => {
  it('够长的真实描述原样使用，超长截到 160', () => {
    const raw = 'Google Fonts 提供 1600 多种开源字体，可按语言、字重与风格筛选，支持在线预览并直接下载字体文件。'
    expect(siteMetaDescription(site({ description: raw }), '设计资源')).toBe(raw)
    expect(siteMetaDescription(site({ description: '长'.repeat(200) }), null)).toHaveLength(
      SITE_DESCRIPTION_MAX,
    )
  })

  it('少于 20 字时保留原句开头、只补真实字段扩展，不编造评分与排名', () => {
    const description = siteMetaDescription(site({ description: '免费字体' }), '设计资源')
    expect(description.startsWith('免费字体。')).toBe(true)
    expect(description).toContain('设计资源')
    expect(description).toContain('字体、设计、开源')
    expect(description.length).toBeGreaterThanOrEqual(20)
    expect(description.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX)
    expect(description).not.toMatch(/最好|最佳|最强|必备|第一|排名|评分|aggregateRating/)
  })

  it('真实短描述逐站各异：ChatGPT / Vite / Kimi 均以原文开头', () => {
    expect(
      siteMetaDescription(
        site({ title: 'ChatGPT', description: 'OpenAI 的对话式 AI 助手', tags: ['对话', '大模型'] }),
        '对话助手',
      ),
    ).toMatch(/^OpenAI 的对话式 AI 助手。收录于对话助手分类/)
    expect(
      siteMetaDescription(
        site({ title: 'Vite', description: '下一代前端开发构建工具', tags: ['构建工具', '脚手架'] }),
        '开发工具',
      ),
    ).toMatch(/^下一代前端开发构建工具。收录于开发工具分类/)
    // 原句已带句末标点时不重复加「。」（Kimi 实测 19 字，旧版被整句丢弃）
    const kimi = siteMetaDescription(
      site({
        title: 'Kimi',
        description: '长文本处理能力强，适合深度阅读与总结。',
        tags: ['长文本', '搜索'],
      }),
      '对话助手',
    )
    expect(kimi.startsWith('长文本处理能力强，适合深度阅读与总结。收录于')).toBe(true)
    expect(kimi).not.toContain('。。')
  })

  it('分类缺失时退回「导航」，无标签时不拼接空标签段', () => {
    const description = siteMetaDescription(
      site({ title: '示例站点', description: '   ', tags: [] }),
      null,
    )
    expect(description).toContain('收录于导航分类')
    expect(description).not.toContain('相关标签')
  })
})

describe('categoryMetaTitle', () => {
  it('分类名 + 网站大全，不再用与内容错位的「工具与服务」', () => {
    expect(categoryMetaTitle('AI 工具')).toBe('AI 工具网站大全')
    expect(categoryMetaTitle('影音娱乐')).toBe('影音娱乐网站大全')
    expect(categoryMetaTitle('网络小说网站大全')).toBe('网络小说网站大全')
    expect(categoryMetaTitle('')).toBe('分类网站大全')
  })
})

describe('categoryMetaDescription', () => {
  it('够长的编辑描述原样用', () => {
    const raw = '收录主流大模型、AI 绘画与 AI 视频工具，逐个核实官网链接，按使用场景与收费方式整理，方便快速对比挑选。'
    expect(
      categoryMetaDescription({ name: 'AI 工具', rawDescription: raw, total: 83 }),
    ).toBe(raw)
  })

  it('短描述保留原句并拼真实字段（收录数/子类/代表站点），不编造排名评分', () => {
    const description = categoryMetaDescription({
      name: 'AI 工具',
      rawDescription: '大模型与 AI 产品矩阵',
      total: 83,
      childNames: ['AI 对话', 'AI 绘画', 'AI 视频', 'AI 编程', 'AI 办公'],
      topSiteTitles: ['ChatGPT', 'DeepSeek', '即梦'],
    })
    expect(description).toContain('大模型与 AI 产品矩阵')
    expect(description).toContain('收录 83 个网站')
    expect(description).toContain('AI 对话、AI 绘画、AI 视频、AI 编程')
    expect(description).not.toContain('AI 办公')
    expect(description).toContain('ChatGPT、DeepSeek、即梦')
    expect(description.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX)
    expect(description).not.toMatch(/最好|最佳|最强|必备|第一|排名|评分/)
  })

  it('无自带描述时纯合成，无子类/代表站时不拼空段', () => {
    const description = categoryMetaDescription({ name: '考试备考', rawDescription: null, total: 18 })
    expect(description).toContain('收录 18 个网站')
    expect(description).not.toContain('等子类')
    expect(description).not.toContain('代表站点')
  })
})

describe('短描述治理入口', () => {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')

  it('站点详情 metadata 走兜底 helper', () => {
    const page = read('../src/app/site/[id]/page.tsx')
    expect(page).toContain('siteMetaDescription(site, categoryName, decision?.toolFacts?.fields)')
    // 2026-10-22：短描述判定已下沉到 siteMetaDescription 内部（SITE_DESCRIPTION_MIN
    // 不再出现在页面文件里）；页面侧现在**无条件**解析分类名——它同时用于标题后缀，
    // 是 71 组同标题站点的消歧依据，不能只在描述过短时才取。
    expect(page).toContain('categoryNameOf(categories, site.categoryId)')
    // 2026-10-24：分类表与站点详情并发取（分类表只用于后缀，串行等于在缓存刚过期
    // 的那一刻给每个详情页快照多压一个往返）。
    // 2026-12-06 #466：元数据取数包进 'use cache' 的 loadSiteMetadataData，
    // 站点详情改走 hubGet Data Cache 读（300s），不再用 loadSite 探针；并发口径不变。
    expect(page).toContain("await loadSiteMetadataData(safeId)")
    expect(page).toMatch(/Promise\.all\(\[\s*hubGet<HubSite>\('\/api\/sites\/'\s*\+\s*encodeURIComponent\(safeId\), 300\),\s*loadCategories\(3600\),[\s\S]*?loadSiteDecision\(safeId\)\.catch\(\(\) => \{[^}]*return null \}\),?\s*\]\)/)
    expect(page).not.toMatch(/loadSiteCategoryName/)
    expect(page).toContain('const title = clampMetaTitle(')
    expect(page).toContain("`${site.title} · ${categoryName ?? '站点详情'}`")
  })

  it('后台新增/编辑站点提供 160 字上限与「待补全」提示', () => {
    const admin = read('../src/app/admin/sitelist/page.tsx')
    const dialogs = read('../src/app/admin/sitelist/sitelist-dialogs.tsx')
    const all = admin + '\n' + dialogs
    expect(all.match(/maxLength=\{160\}/g)).toHaveLength(2)
    expect(all.match(/待补全/g)).toHaveLength(4)
    expect(all).toContain('description: newSite.description.trim().slice(0, 160)')
    expect(all).toContain('description: editSite.description.trim().slice(0, 160)')
  })
})


describe('categoryMetaTitle 双口径（2026-12-02 W287）', () => {
  it('带实算总数与运行时年份时拼「N 个X网站大全（Y年最新）」', () => {
    expect(categoryMetaTitle('AI 工具', 77, 2026)).toBe('77 个AI 工具网站大全（2026年最新）')
    expect(categoryMetaTitle('影音娱乐', 3, 2026)).toBe('3 个影音娱乐网站大全（2026年最新）')
  })
  it('总数或年份缺失时退回无数字模板，不虚标', () => {
    expect(categoryMetaTitle('AI 工具')).toBe('AI 工具网站大全')
    expect(categoryMetaTitle('AI 工具', 0, 2026)).toBe('AI 工具网站大全')
    expect(categoryMetaTitle('AI 工具', 77, 0)).toBe('AI 工具网站大全')
  })
})

describe('homeMetaDescription 双口径显式化', () => {
  it('两口径数字均 >0：收录报在架口径，精选以「其中」拼（A-10）', () => {
    const d = homeMetaDescription({
      brand: '58q8',
      rawDescription: '短',
      totalCollected: 6312,
      curatedNavigable: 4824,
      rootCount: 18,
    })
    expect(d).toContain('6312')
    expect(d).toContain('4824')
    // A-10：口径标注改为子集措辞「其中精选」——精选<收录时才拼，
    // 精选>收录时不拼（防「精选 6676 > 收录 6640」字面矛盾，见 a10 守卫）。
    expect(d).toContain('其中精选 4824')
    // W295 边界修正：钉语义要素不钉整句——「在架活跃」是口径核心（状态限定），
    // 换措辞不假红、丢「活跃」限定必红（参照 src 模板定版「sites 表在架活跃口径」）
    // 对外文案人话化：不露表名/内部口径词，语义要素保留
    expect(d).toContain('当前在架')
    expect(d).toContain('首页目录')
    expect(d).not.toContain('sites 表')
    expect(d).not.toContain('口径')
    expect(d).toContain('18 个大类')
  })
  it('任一口径 <=0 时退回原文案，绝不编数字', () => {
    expect(
      homeMetaDescription({ brand: '58q8', rawDescription: '原文案', totalCollected: 0, curatedNavigable: 100, rootCount: 1 }),
    ).toBe('原文案')
    expect(
      homeMetaDescription({ brand: '58q8', rawDescription: '原文案', totalCollected: 100, curatedNavigable: 0, rootCount: 1 }),
    ).toBe('原文案')
  })
  it('退回原文案同样守 160 上限，合成文案也不超上限', () => {
    expect(
      homeMetaDescription({ brand: '58q8', rawDescription: '长'.repeat(300), totalCollected: 0, curatedNavigable: 0, rootCount: 0 }),
    ).toHaveLength(SITE_DESCRIPTION_MAX)
    const composed = homeMetaDescription({
      brand: '山'.repeat(80),
      rawDescription: '短',
      totalCollected: 123456,
      curatedNavigable: 12345,
      rootCount: 99,
    })
    expect(composed.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX)
  })
  it('原文案为空且计数取不到：品牌通用兜底不留空、不编数字', () => {
    const d = homeMetaDescription({
      brand: '58q8',
      rawDescription: '   ',
      totalCollected: 0,
      curatedNavigable: 0,
      rootCount: 0,
    })
    expect(d.startsWith('58q8网址导航')).toBe(true)
    expect(d.replace('58q8','')).not.toMatch(/\d/) // 品牌名本身含数字，只查计数数字
    expect(d.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX)
  })
})

describe('hotMetaDescription / briefMetaDescription 实算条目数', () => {
  it('hot：站点条目数入描述，插件数可选', () => {
    expect(hotMetaDescription({ siteEntries: 30, pluginEntries: 5 })).toContain('30 个热门站点')
    expect(hotMetaDescription({ siteEntries: 30, pluginEntries: 5 })).toContain('5 个插件')
    expect(hotMetaDescription({ siteEntries: 0, pluginEntries: 5 })).toBe('按热度排序的热门站点与插件排行')
  })
  it('brief：热榜条数与新收录数入描述', () => {
    expect(briefMetaDescription({ hotPicks: 12, newSites: 8 })).toContain('12 条')
    expect(briefMetaDescription({ hotPicks: 12, newSites: 8 })).toContain('8 个站点')
    expect(briefMetaDescription({ hotPicks: 0, newSites: 8 })).toBe('每天一份的站内简报：全网热榜、站内新收录与在追短剧提醒汇总成一页。')
  })
})

describe('siteMetaDescription 核验事实后缀（轮次27）', () => {
  const fact = (field: string, value: unknown, over: Record<string, unknown> = {}) => ({
    field, status: 'verified', value, verifiedAt: '2026-12-16', stale: false, ...over,
  })
  const longRaw = '一款面向中文创作者的 AI 配音工具，支持多音色合成与批量导出，适合短视频口播制作场景使用。'

  it('verified 字段进摘要并带核验日期，总长不超上限', () => {
    const d = siteMetaDescription(site({ description: longRaw }), 'AI配音', [
      fact('cnAvailability', 'direct'),
      fact('commercialUse', 'paid_only'),
      fact('freeQuota', '每月 1 万字'),
    ])
    expect(d).toContain('核验事实（2026-12-16 核验）：国内可直连；付费后可商用；免费额度：每月 1 万字。')
    expect(d.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX)
  })

  it('pending 与 stale 字段不进摘要，无合格字段回退原文', () => {
    const d = siteMetaDescription(site({ description: longRaw }), 'AI配音', [
      fact('cnAvailability', 'direct', { status: 'pending' }),
      fact('commercialUse', 'allowed', { stale: true }),
    ])
    expect(d).toBe(longRaw)
  })

  it('正文超长时截正文保后缀完整', () => {
    const d = siteMetaDescription(site({ description: '长'.repeat(200) }), null, [
      fact('cnAvailability', 'needs_proxy'),
    ])
    expect(d.endsWith('核验事实（2026-12-16 核验）：需特殊网络环境。')).toBe(true)
    expect(d.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX)
  })
})

describe('homeMetaKeywords 首页关键词合成', () => {
  it('旧 5 词配置补齐长尾、剔技术自述词、上限 15', () => {
    const k = homeMetaKeywords('网址导航,导航站,AI 导航,语义检索,书签', '58q8导航').split(',')
    expect(k).toContain('58q8导航')
    expect(k).toContain('网址大全')
    expect(k).toContain('免费AI工具')
    expect(k).toContain('网站平替推荐')
    expect(k).not.toContain('语义检索')
    expect(k.length).toBeLessThanOrEqual(15)
    expect(new Set(k).size).toBe(k.length)
  })

  it('空配置仍有品牌+核心长尾；配置写满 ≥12 原样用', () => {
    expect(homeMetaKeywords('', '58q8导航').split(',').length).toBeGreaterThanOrEqual(12)
    const full = Array.from({ length: 13 }, (_, i) => `词${i}`).join(',')
    expect(homeMetaKeywords(full, '58q8导航')).toBe(full)
  })
})

describe('clampMetaDescription', () => {
  it('正常文案 trim 后原样使用', () => {
    expect(clampMetaDescription('  一段正常描述。  ', '兜底')).toBe('一段正常描述。')
  })

  it('超长截到 160，与详情/分类页同口径', () => {
    expect(clampMetaDescription('长'.repeat(300), '兜底')).toHaveLength(SITE_DESCRIPTION_MAX)
    expect(clampMetaDescription('短', '兜'.repeat(300))).toBe('短')
  })

  it('空/纯空白/null/undefined 退回真实字段兜底，绝不产出空 description', () => {
    for (const raw of ['', '   ', null, undefined]) {
      expect(clampMetaDescription(raw, '「示例」收录了 3 个站点。')).toBe('「示例」收录了 3 个站点。')
    }
    // 兜底本身超长同样截断
    expect(clampMetaDescription('  ', '兜'.repeat(300))).toHaveLength(SITE_DESCRIPTION_MAX)
  })
})

describe('tagMetaDescription / collectionMetaDescription（2026-12-22 维护审计）', () => {
  it('标签空字符串描述不再产出空 description，拼真实收录数与代表站点', () => {
    const d = tagMetaDescription({
      name: 'AI绘画',
      rawDescription: '',
      total: 42,
      topSiteTitles: ['Midjourney', '即梦', '可灵'],
    })
    expect(d).toContain('「AI绘画」标签收录 42 个站点')
    expect(d).toContain('Midjourney、即梦、可灵')
    expect(d.length).toBeGreaterThanOrEqual(30)
    expect(d.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX)
  })

  it('标签 hasMore 时计数写 N+ 不冒充总数；无计数退回列表模板', () => {
    expect(tagMetaDescription({ name: '工具', rawDescription: null, total: 100, hasMore: true })).toContain(
      '收录 100+ 个站点',
    )
    expect(tagMetaDescription({ name: '工具', rawDescription: undefined })).toContain('「工具」标签下的站点列表')
  })

  it('短描述保留原句开头扩展，够长原样用，超长截 160', () => {
    const short = tagMetaDescription({ name: '配音', rawDescription: 'AI 配音工具合集', total: 5 })
    expect(short.startsWith('AI 配音工具合集。「配音」标签收录 5 个站点')).toBe(true)
    const long = '这是一个足够长的标签描述，介绍了该标签下站点的用途、适用人群与挑选方法，长度超过三十字。'
    expect(tagMetaDescription({ name: '配音', rawDescription: long, total: 5 })).toBe(long)
    expect(
      collectionMetaDescription({ title: '专题', rawDescription: '长'.repeat(200), total: 3 }),
    ).toHaveLength(SITE_DESCRIPTION_MAX)
  })

  it('合集短描述补收录数与代表站点，空描述不留白', () => {
    const d = collectionMetaDescription({
      title: '短视频创作',
      rawDescription: '短视频创作工具精选',
      total: 12,
      topSiteTitles: ['剪映', '必剪'],
    })
    expect(d.startsWith('短视频创作工具精选。「短视频创作」合集收录 12 个站点')).toBe(true)
    expect(d).toContain('剪映、必剪')
    expect(collectionMetaDescription({ title: '短视频创作', rawDescription: '  ' })).toContain(
      '「短视频创作」合集收录的站点',
    )
  })
})
