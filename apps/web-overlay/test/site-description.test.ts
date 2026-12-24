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
    // 2026-12-24 description 扩写规格（㉓）：扩写门槛 20→120，种子句 ≥120
    // 才原样用；20–119 字进入真实字段槽位拼装（见下方扩写守卫），不再原样输出。
    const raw =
      'Google Fonts 提供 1600 多种开源字体，可按语言、字重与风格筛选，支持在线预览并直接下载字体文件，' +
      '也提供 CSS 引入代码与可变字体轴设置，方便设计师与开发者在网页和应用界面中统一字体风格并减少本地字体包体积与加载等待时间。'
    expect(raw.length).toBeGreaterThanOrEqual(120)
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

  it('分类缺失时整槽省略不再退「导航」凑字，空描述带 hostname 消歧', () => {
    // 2026-12-24 扩写规格 §3/§4：分类 null 整槽省略（旧「收录于导航分类」
    // 是凑字假信息）；D 档空种子用「{title}（{hostname}）」消歧同名站。
    const description = siteMetaDescription(
      { title: '示例站点', description: '   ', tags: [], url: 'https://example.com/' },
      null,
    )
    expect(description).not.toContain('分类')
    expect(description).not.toContain('标签')
    expect(description).toContain('示例站点（example.com）')
    expect(description.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX)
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

  it('站点详情 metadata 走单源 detailMeta', () => {
    const page = read('../src/app/site/[id]/page.tsx')
    // 2026-12-25 线253 B期单源化改写（线302 增量明示，不整删）：旧断言
    // 钉 siteMetaDescription 直调 + 本地 categoryNameOf + page 内
    // clampMetaTitle 模板；新形态两调用点只经 detailMeta，分类名走
    // resolveDetailCategoryName，标题模板移入 detail-meta.ts。
    expect(page).not.toContain('categoryNameOf')
    expect(page).not.toContain('siteMetaDescription(')
    expect(page.match(/detailMeta\(\{/g)).toHaveLength(2)
    expect(page).toContain('brokenSummary: brokenNotice ? brokenNotice.summary : null')
    expect(page).toContain('brokenSummary: ldBrokenNotice ? ldBrokenNotice.summary : null')
    // brokenSummary 计数改钉 detailMeta 两调用点均传 brokenSummary
    // （meta + JSON-LD），防 JSON-LD 侧失效明示回潮（2026-12-24 复核
    // 修复意图不变：结构化数据不能把死站装成活站）。
    expect(page.match(/brokenSummary:/g)).toHaveLength(2)
    // 页面侧无条件解析分类名——它同时用于标题后缀，是同标题站点消歧
    // 依据；resolver 谓词含隐藏类目，未分类站不再带「· 未分类」。
    expect(page).toContain('resolveDetailCategoryName(categories, site.categoryId)')
    // JSON-LD 侧 categoryName 来源为 context 已谓词过滤的分类名。
    expect(page).toContain('categoryName: context.category?.title ?? null')
    // 2026-10-24：分类表与站点详情并发取（分类表只用于后缀，串行等于在缓存刚过期
    // 的那一刻给每个详情页快照多压一个往返）。
    // 2026-12-06 #466：元数据取数包进 'use cache' 的 loadSiteMetadataData，
    // 站点详情改走 hubGet Data Cache 读（300s），不再用 loadSite 探针；并发口径不变。
    expect(page).toContain("await loadSiteMetadataData(safeId)")
    // 2026-12-24 存量漂移修正：元数据取数已改 hubGetWithRetry（重试一次再
    // 降级），守卫正则同步放宽函数名，并发口径不变。
    expect(page).toMatch(/Promise\.all\(\[(?:\s|\/\/[^\n]*\n)*hubGet(?:WithRetry)?<HubSite>\('\/api\/sites\/'\s*\+\s*encodeURIComponent\(safeId\), 300\),\s*loadCategories\(3600\),[\s\S]*?loadSiteDecision\(safeId\)\.catch\(\(\) => \{[^}]*return null \}\),?\s*\]\)/)
    expect(page).not.toMatch(/loadSiteCategoryName/)
    // 标题模板字面量随单源化移入 detail-meta.ts（旧断言在 page 内找，
    // 改钉新落点，意图不变：分类缺失退「站点详情」、broken 加【已失效】）。
    const detailMetaSrc = read('../src/lib/seo/detail-meta.ts')
    expect(detailMetaSrc).toContain('const title = clampMetaTitle(')
    expect(detailMetaSrc).toContain("`${site.title} · ${categoryName ?? '站点详情'}`")
    expect(detailMetaSrc).toContain('【已失效】')
    // SEO 不造假：单源组装与详情 JSON-LD 区不写评分字段。
    expect(detailMetaSrc).not.toMatch(/aggregateRating|ratingValue|reviewCount/)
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

  it('pending 与 stale 字段不进摘要，无合格字段不拼事实段', () => {
    // 2026-12-24 扩写规格：longRaw <120 字进入槽位拼装，不再原样回退；
    // 本断言只锁「未核验事实不进摘要」，扩写形态由扩写守卫覆盖。
    const d = siteMetaDescription(site({ description: longRaw }), 'AI配音', [
      fact('cnAvailability', 'direct', { status: 'pending' }),
      fact('commercialUse', 'allowed', { stale: true }),
    ])
    expect(d.startsWith(longRaw)).toBe(true)
    expect(d).not.toContain('核验事实')
    expect(d.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX)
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

describe('siteMetaDescription 扩写（2026-12-24 ㉓规格：门槛120/真实槽位/降级五档）', () => {
  const action = (label: string, popularity?: number) => ({
    id: label,
    label,
    urlTemplate: `https://example.com/${encodeURIComponent(label)}`,
    popularity,
  })
  const fullSite = {
    title: '百度',
    url: 'https://www.baidu.com/',
    description:
      '百度是面向中文用户的搜索引擎，提供网页、图片、视频、资讯与地图等检索服务，覆盖日常查询、知识问答、生活服务与学习资料查找等多种场景。',
    tags: ['搜索', '资讯', '知识问答', '生活服务'],
    actions: [action('百度地图', 90), action('百度网盘', 80), action('百度贴吧', 70), action('百度翻译', 60), action('百度文库', 50)],
  }

  it('A 档满配：种子句+子站+分类标签拼到 120–160，槽位全是真实字段', () => {
    const d = siteMetaDescription(fullSite, '搜索引擎')
    expect(d.length).toBeGreaterThanOrEqual(120)
    expect(d.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX)
    expect(d.startsWith(fullSite.description)).toBe(true)
    expect(d).toContain('官网域名：www.baidu.com。')
    expect(d).toContain('常用入口：百度地图、百度网盘、百度贴吧、百度翻译等。')
    expect(d).toContain('收录于搜索引擎分类，标签：搜索、资讯、知识问答、生活服务。')
    expect(d).not.toContain('百度文库') // 子站槽只取知名度前 4
  })

  it('真实性：无子站不写「常用入口」，分类 null 不出现「分类」，标签去重去站名/分类名', () => {
    const noActions = siteMetaDescription(
      { ...fullSite, actions: [] },
      '搜索引擎',
    )
    expect(noActions).not.toContain('常用入口')
    const noCategory = siteMetaDescription(fullSite, null)
    expect(noCategory).not.toContain('分类')
    expect(noCategory).toContain('标签：搜索、资讯、知识问答、生活服务。')
    const dedup = siteMetaDescription(
      { title: '百度', url: 'https://www.baidu.com/', description: '中文搜索引擎。', tags: ['百度', '搜索引擎', '搜索', '搜索', '资讯'], actions: [] },
      '搜索引擎',
    )
    expect(dedup).toContain('标签：搜索、资讯。')
  })

  it('子站 label 与站名相同或互为子串时剔除，剔空整槽省略；搜索型 {q} 动作不进槽', () => {
    const d = siteMetaDescription(
      {
        title: '百度',
        url: 'https://www.baidu.com/',
        description: '中文搜索引擎。',
        tags: [],
        actions: [
          action('百度', 99),
          { id: 'q', label: '站内搜索', urlTemplate: 'https://www.baidu.com/s?wd={q}', popularity: 98 },
          action('百度地图', 90),
        ],
      },
      null,
    )
    expect(d).toContain('常用入口：百度地图。')
    expect(d).not.toContain('站内搜索')
    const empty = siteMetaDescription(
      { title: '百度', url: 'https://www.baidu.com/', description: '中文搜索引擎。', tags: [], actions: [action('百度', 1)] },
      null,
    )
    expect(empty).not.toContain('常用入口')
  })

  it('子站槽「等」只在有未展示 label 时出现，label 去重（2026-12-24 复核必修）', () => {
    const base = { title: '示例站', url: 'https://example.com/', description: '一个示例站点。', tags: [] }
    // 2 label 全展示：不加「等」（旧判据 allLabels.length>1 误加，暗示还有未列入口）
    const allShown = siteMetaDescription(
      { ...base, actions: [action('查文档', 90), action('社区', 80)] },
      null,
    )
    expect(allShown).toContain('常用入口：查文档、社区。')
    expect(allShown).not.toContain('社区等')
    // 5 label 截断取 4：有未展示者，加「等」
    const truncated = siteMetaDescription(
      {
        ...base,
        actions: [action('文档', 90), action('社区', 80), action('下载', 70), action('定价', 60), action('支持', 50)],
      },
      null,
    )
    expect(truncated).toContain('常用入口：文档、社区、下载、定价等。')
    expect(truncated).not.toContain('支持')
    // 同 label 不同 URL 去重后全展示：只出现一次且不加「等」
    const dedup = siteMetaDescription(
      {
        ...base,
        actions: [
          { id: 'docs-a', label: '文档', urlTemplate: 'https://example.com/docs', popularity: 90 },
          { id: 'docs-b', label: '文档', urlTemplate: 'https://example.com/help', popularity: 80 },
          action('社区', 70),
        ],
      },
      null,
    )
    expect(dedup).toContain('常用入口：文档、社区。')
    expect(dedup.match(/文档/g)).toHaveLength(1)
  })

  it('红线词与价格：无核验事实时不出现流量/排名宣称与价格数字', () => {
    for (const d of [
      siteMetaDescription(fullSite, '搜索引擎'),
      siteMetaDescription({ title: '示例', url: 'https://example.com/', description: '', tags: [], actions: [] }, null),
      siteMetaDescription({ title: '示例', url: 'https://example.com/', description: '短句', tags: ['工具'], actions: [] }, '效率工具'),
    ]) {
      expect(d).not.toMatch(/最好|第一|必备|热门|受欢迎|评分|排名第|流量/)
      expect(d).not.toMatch(/¥|\$|元\/月/)
      expect(d.length).toBeGreaterThan(0)
      expect(d.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX)
    }
  })

  it('降级档：空/纯空白/超短种子如实输出不凑字，C 档带 hostname 消歧', () => {
    const empty = siteMetaDescription(
      { title: '示例站点', url: 'https://example.com/path?x=1', description: '', tags: [], actions: [] },
      null,
    )
    expect(empty.startsWith('示例站点（example.com）')).toBe(true)
    expect(empty).not.toContain('path')
    const blank = siteMetaDescription(
      { title: '示例站点', url: 'https://example.com/', description: '   ', tags: ['工具'], actions: [] },
      '效率工具',
    )
    expect(blank).toContain('示例站点（example.com）')
    expect(blank).toContain('收录于效率工具分类，标签：工具。')
    const slim = siteMetaDescription(
      { title: '示例站点', url: 'https://example.com/', description: '一个在线工具。', tags: [], actions: [] },
      null,
    )
    expect(slim.startsWith('一个在线工具。')).toBe(true)
    expect(slim).toContain('example.com')
    expect(slim.length).toBeLessThan(120) // 宁短勿假，不填充凑 120
  })

  it('broken 前缀居首且完整，扩写不挤掉它，总长仍 ≤160', () => {
    const summary = '该站点已失效，保留存档信息。'
    const d = siteMetaDescription(fullSite, '搜索引擎', null, { brokenSummary: summary })
    expect(d.startsWith(summary)).toBe(true)
    expect(d).toContain('百度是面向中文用户的搜索引擎')
    expect(d.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX)
  })

  it('截断整槽丢弃：超 160 时 label/标签整项去留，不切半句', () => {
    const d = siteMetaDescription(
      {
        title: '长站名示例',
        url: 'https://example.com/',
        description: '这是一个功能覆盖面很广的在线服务平台，提供文档协作、项目管理、知识库、即时沟通与数据报表等多种能力，适合中小团队日常办公与跨部门协作使用场景。',
        tags: ['文档协作工具', '项目管理平台', '知识库系统', '即时沟通'],
        actions: [action('文档协作中心', 90), action('项目管理看板', 80), action('知识库空间', 70), action('数据报表中心', 60)],
      },
      '效率办公',
    )
    expect(d.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX)
    expect(d.endsWith('。')).toBe(true)
    for (const label of ['文档协作中心', '项目管理看板', '知识库空间', '数据报表中心']) {
      // 整项出现或整项不出现，禁止半截 label
      const partial = label.slice(0, 3)
      if (!d.includes(label)) expect(d).not.toContain(partial)
    }
  })
})

describe('seoDescription 三档（2026-12-25 线253 B期）', () => {
  const seo120 =
    '这是一个面向团队协作的在线文档平台，提供多人实时编辑、评论批注、版本历史、权限管理与跨设备同步等功能，帮助分散在不同地点的成员共同完成文档创作、评审与归档工作，并支持导出多种常见格式方便分享。同时提供模板库与全文检索，让团队资料沉淀有序、查找方便。'
  const seo61 =
    '百度官网导航页介绍，提供百度搜索的入口与核心功能说明：中文网页搜索、资讯聚合、百科问答、学术检索与网盘存储等常用服务一览。'

  it('≥120 档：装得下追加 hostname 槽，超限不追加不截正文，已含域名不重复', () => {
    expect(seo120.length).toBeGreaterThanOrEqual(120)
    const withSlot = siteMetaDescription(
      { title: '文档甲', url: 'https://alpha.example.com/', description: '', seoDescription: seo120, tags: [] },
      '效率办公',
    )
    expect(withSlot).toBe(`${seo120}官网域名：alpha.example.com。`)
    // 超限不追加：长 hostname 使总量超160，正文原样保留不截换槽。
    const longHost = 'https://a-very-long-subdomain-name.example-company.com/'
    const noSlot = siteMetaDescription(
      { title: '文档甲', url: longHost, description: '', seoDescription: seo120, tags: [] },
      '效率办公',
    )
    expect(noSlot).toBe(seo120)
    // 已含 hostname 不重复追加。
    const contained = siteMetaDescription(
      { title: '文档甲', url: 'https://alpha.example.com/', description: '', seoDescription: `${seo120}官网 alpha.example.com。`, tags: [] },
      '效率办公',
    )
    expect(contained.match(/alpha\.example\.com/g)).toHaveLength(1)
  })

  it('60–119 档：seo 种子+hostname+分类标签槽，不拼子站/导航句', () => {
    const d = siteMetaDescription(
      {
        title: '百度',
        url: 'https://www.baidu.com/',
        description: '搜索引擎',
        seoDescription: seo61,
        tags: ['搜索'],
        actions: [{ id: 'map', label: '百度地图', urlTemplate: 'https://map.baidu.com/', popularity: 90 }],
      },
      '搜索',
    )
    expect(d).toBe(`${seo61}官网域名：www.baidu.com。收录于搜索分类。`)
    expect(d).not.toContain('常用入口')
    expect(d).not.toContain('本页提供官网入口')
  })

  it('60–119 档超160丢弃序：减标签→丢标签→丢fact→丢分类→丢hostname，禁切槽位半句', () => {
    const seo110 = seo61 + '同时汇总新闻资讯、图片视频、地图出行与翻译词典等高频入口，方便用户一站直达常用服务页面快速办理。'
    expect(seo110.length).toBeGreaterThanOrEqual(60)
    expect(seo110.length).toBeLessThan(120)
    const d = siteMetaDescription(
      {
        title: '百度',
        url: 'https://www.baidu.com/',
        description: '',
        seoDescription: seo110,
        tags: ['中文网页搜索服务', '资讯聚合平台', '百科知识问答', '学术文献检索'],
      },
      '搜索引擎服务',
    )
    expect(d.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX)
    expect(d.startsWith(seo110)).toBe(true)
    expect(d.endsWith('。')).toBe(true)
  })

  it('<60 档种子取长两分支：seo 长于 description 取 seo，description 长取 description，等长取 seo', () => {
    const seoLonger = siteMetaDescription(
      { title: '甲站', url: 'https://a.example.com/', description: '短', seoDescription: '这是较长的编辑文案介绍甲站功能。', tags: [] },
      'AI 工具',
    )
    expect(seoLonger.startsWith('这是较长的编辑文案介绍甲站功能。')).toBe(true)
    const descLonger = siteMetaDescription(
      { title: '乙站', url: 'https://b.example.com/', description: '这是较长的站点简介介绍乙站功能与适用人群。', seoDescription: '短文案。', tags: [] },
      'AI 工具',
    )
    expect(descLonger.startsWith('这是较长的站点简介介绍乙站功能与适用人群。')).toBe(true)
    const tie = siteMetaDescription(
      { title: '丙站', url: 'https://c.example.com/', description: '简介文案甲乙丙丁。', seoDescription: '编辑文案甲乙丙丁。', tags: [] },
      'AI 工具',
    )
    expect(tie.startsWith('编辑文案甲乙丙丁。')).toBe(true)
    // description 种子≥120（seo<60）走≥120档：装得下追加 hostname。
    const descFull = siteMetaDescription(
      { title: '丁站', url: 'https://d.example.com/', description: seo120, seoDescription: '短。', tags: [] },
      '效率办公',
    )
    expect(descFull).toBe(`${seo120}官网域名：d.example.com。`)
  })

  it('broken 三档完整：前缀居首不被截断挤掉', () => {
    const broken = '该站点当前无法访问，以下为收录时的简介。'
    for (const input of [
      { title: '甲', url: 'https://a.example.com/', description: '', seoDescription: seo120, tags: [] },
      { title: '乙', url: 'https://b.example.com/', description: '', seoDescription: seo61, tags: ['搜索'] },
      { title: '丙', url: 'https://c.example.com/', description: '短简介。', seoDescription: '短。', tags: [] },
    ]) {
      const d = siteMetaDescription(input, '搜索', null, { brokenSummary: broken })
      expect(d.startsWith(broken)).toBe(true)
      expect(d.length).toBeLessThanOrEqual(SITE_DESCRIPTION_MAX)
    }
  })

  it('导航句降级：非导航≥80 省略、<80 保留（防整删）', () => {
    const rich = siteMetaDescription(
      {
        title: '百度',
        url: 'https://www.baidu.com/',
        description:
          '百度是面向中文用户的搜索引擎，提供网页、图片、视频、资讯与地图等检索服务，覆盖日常查询、知识问答、生活服务与学习资料查找等多种场景。',
        tags: ['搜索', '资讯'],
      },
      '搜索引擎',
    )
    expect(rich).not.toContain('本页提供官网入口、简介与同类站点导航。')
    const thin = siteMetaDescription(
      { title: 'GF', description: '开源字体库。', tags: [] },
      null,
    )
    expect(thin).toContain('本页提供官网入口、简介与同类站点导航。')
  })
})
