// 2026-12-07 壳拆分后：守卫读壳+控制器+呈现层合并文本（断言不变，只跟到新家）。
/**
 * /search 结果页：URL 状态、服务端取数与入口接线。
 *
 * 这一页补的是真实缺陷——搜索此前只有客户端浮层，结果不可分享、不可回退；
 * /me/history 的「再次搜索」链到 `/?q=`，而没有任何页面消费这个参数。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  SEARCH_MAX_OFFSET,
  SEARCH_PAGE_SIZE,
  SEARCH_QUERY_MAX_LENGTH,
  SEARCH_TAG_MAX_LENGTH,
  describeSelectedFacets,
  filterSearchFacetGroups,
  inferredConditionLabels,
  normalizeSearchCategory,
  normalizeSearchFacets,
  normalizeSearchPage,
  normalizeSearchQuery,
  normalizeSearchTag,
  overLimitSearchPage,
  searchApiPath,
  searchHref,
  searchMaxPage,
  searchPageWindow,
  sitesQueryRedirectTarget,
} from '../src/lib/search-page'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 定位并读取 overlay 里的文件；镜像副本（apps/web/test）不会被误当成源 */
function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel + '（候选：' + candidates.join(' | ') + '）')
  return readFileSync(hit, 'utf8')
}

function repoFile(rel: string): string {
  // apps/web/test 与 apps/web-overlay/test 都是仓库根往下三层
  return readFileSync(resolve(HERE, '..', '..', '..', rel), 'utf8')
}

describe('/search 的 URL 状态', () => {
  it('查询词去控制字符、折叠空白并截断到中枢上限', () => {
    expect(normalizeSearchQuery('  ai\u0000   工具  ')).toBe('ai 工具')
    expect(normalizeSearchQuery('x'.repeat(SEARCH_QUERY_MAX_LENGTH + 50))).toHaveLength(SEARCH_QUERY_MAX_LENGTH)
    // Next 对重复 query 传数组形态：取第一个，而不是渲染成 "a,b"
    expect(normalizeSearchQuery(['react', 'vue'])).toBe('react')
    expect(normalizeSearchQuery(undefined)).toBe('')
  })

  it('页码夹在 [1, 中枢 offset 上限] 之间', () => {
    expect(normalizeSearchPage(undefined)).toBe(1)
    expect(normalizeSearchPage('0')).toBe(1)
    expect(normalizeSearchPage('-3')).toBe(1)
    expect(normalizeSearchPage('abc')).toBe(1)
    expect(normalizeSearchPage('2')).toBe(2)
    expect(normalizeSearchPage('9999')).toBe(searchMaxPage())
    expect(searchMaxPage()).toBe(Math.floor(SEARCH_MAX_OFFSET / SEARCH_PAGE_SIZE) + 1)
  })

  it('可分享的 URL：第 1 页省略 page，查询词按 URL 编码', () => {
    expect(searchHref({ q: 'AI 工具' })).toBe('/search?q=AI+%E5%B7%A5%E5%85%B7')
    expect(searchHref({ q: 'AI 工具', page: 1 })).toBe('/search?q=AI+%E5%B7%A5%E5%85%B7')
    expect(searchHref({ q: 'AI 工具', page: 3 })).toBe('/search?q=AI+%E5%B7%A5%E5%85%B7&page=3')
    expect(searchHref({ q: 'react', page: 9999 })).toBe(`/search?q=react&page=${searchMaxPage()}`)
    expect(searchHref()).toBe('/search')
    expect(searchHref({ q: '   ' })).toBe('/search')
  })

  it('中枢取数路径：status=active 且 offset 由页码推出', () => {
    const params = new URLSearchParams(searchApiPath('react', 3).split('?')[1])
    expect(params.get('q')).toBe('react')
    expect(params.get('status')).toBe('active')
    expect(params.get('limit')).toBe(String(SEARCH_PAGE_SIZE))
    expect(params.get('offset')).toBe(String(2 * SEARCH_PAGE_SIZE))
  })

  it('巡检异常的补取只换 status，其余参数与主查询同口径', () => {
    const broken = new URLSearchParams(searchApiPath('ChatGPT', 1, 'ai', { status: 'broken' }).split('?')[1])
    expect(broken.get('status')).toBe('broken')
    expect(broken.get('q')).toBe('ChatGPT')
    expect(broken.get('tag')).toBe('ai')
    expect(broken.get('offset')).toBe('0')
    // 不传 opts 时仍是 active：正常检索不该把巡检打不开的站点混进来
    expect(new URLSearchParams(searchApiPath('ChatGPT', 1).split('?')[1]).get('status')).toBe('active')
  })

  it('offset 上限与中枢 zod 契约同值（改一处必须改另一处）', () => {
    const api = repoFile('apps/api/src/routes/search.ts')
    // 合并口径分两层：zod 硬上限 10000（浏览模式深翻页），
    // 关键词检索由 superRefine 夹在 SEARCH_MAX_OFFSET=5000（#631）。
    expect(api).toContain('offset: z.coerce.number().int().min(0).max(10000)')
    expect(api).toContain(`if (offset <= ${SEARCH_MAX_OFFSET}) return;`)
    expect(api).toContain(`message: "关键词检索 offset 上限 ${SEARCH_MAX_OFFSET}"`)
  })

  it('查询词上限与 core 常量同值（web 不依赖 core，只能同构一份）', () => {
    const core = repoFile('packages/core/src/search-limits.ts')
    expect(core).toContain(`MAX_SEARCH_QUERY_LENGTH = ${SEARCH_QUERY_MAX_LENGTH}`)
  })

  it('页码窗口不发明没验证过的页：hasMore 时最多多看一格', () => {
    expect(searchPageWindow(1, true)).toEqual([1, 2])
    expect(searchPageWindow(10, true)).toEqual([7, 8, 9, 10, 11])
    expect(searchPageWindow(10, false)).toEqual([6, 7, 8, 9, 10])
    expect(searchPageWindow(1, false)).toEqual([1])
  })

  it('标签归一：与查询词同一套去噪，空串表示「没有标签筛选」', () => {
    expect(normalizeSearchTag(' ai\u0000  工具 ')).toBe('ai 工具')
    expect(normalizeSearchTag('x'.repeat(SEARCH_TAG_MAX_LENGTH + 10))).toHaveLength(SEARCH_TAG_MAX_LENGTH)
    // 中枢按 slug/名称/别名三路匹配，名称里的空格必须原样保留，不能 slug 化
    expect(normalizeSearchTag('开发工具')).toBe('开发工具')
    expect(normalizeSearchTag(['ai', 'web'])).toBe('ai')
    expect(normalizeSearchTag(undefined)).toBeNull()
    expect(normalizeSearchTag('   ')).toBeNull()
  })

  it('标签进 URL 与取数路径：只浏览某个标签也是合法查询', () => {
    expect(searchHref({ tag: 'ai' })).toBe('/search?tag=ai')
    expect(searchHref({ q: 'react', tag: 'ai' })).toBe('/search?q=react&tag=ai')
    expect(searchHref({ q: 'react', tag: 'ai', page: 3 })).toBe('/search?q=react&tag=ai&page=3')
    // 换标签时调用点不传 page，页码自然回到第 1 页
    expect(searchHref({ tag: 'ai' })).not.toContain('page=')
    const tagged = new URLSearchParams(searchApiPath('', 1, 'ai').split('?')[1])
    expect(tagged.get('q')).toBe('')
    expect(tagged.get('tag')).toBe('ai')
    const untagged = new URLSearchParams(searchApiPath('react', 1).split('?')[1])
    expect(untagged.get('tag')).toBeNull()
  })

  it('标签上限与中枢 zod 契约同值', () => {
    const api = repoFile('apps/api/src/routes/search.ts')
    expect(api).toContain(`tag: z.string().max(${SEARCH_TAG_MAX_LENGTH})`)
  })

  it('中枢从查询里理解出的 #标签 / @分类 / 分面要说出来（生效与放宽共用一套措辞）', () => {
    expect(inferredConditionLabels({})).toEqual([])
    expect(inferredConditionLabels({ inferredTag: 'ai' })).toEqual(['标签「ai」'])
    expect(inferredConditionLabels({ inferredCategory: 'design' })).toEqual(['分类「design」'])
    expect(
      inferredConditionLabels({ inferredFacets: { pricing: ['free'], scene: ['dev', 'ai'], unknownKey: ['x'] } }),
    ).toEqual(['付费模式「free」', '场景「dev / ai」', 'unknownKey「x」'])
    // 空数组的分面轴不产出条件，否则会渲染成「平台「」」这种空话
    expect(inferredConditionLabels({ inferredFacets: { platform: [] } })).toEqual([])
  })
})

describe('/search 页面契约', () => {
  it('声明 noindex,follow，并带自己的标题与描述（route-titles 的口径）', () => {
    const src = overlaySource('src/app/search/page.tsx')
    expect(src).toContain('robots: { index: false, follow: true }')
    // 显式 `title:` / `description:`：route-titles.test.ts 靠这个识别标题来源
    expect(src).toMatch(/title:\s*title/)
    expect(src).toMatch(/description:\s*description/)
  })

  it('服务端直出：hubGet 走 /api/search 契约，视图不是客户端组件', () => {
    // 容空白：调用可以跨行（带 category/facets 选项时会折行），契约是「hubGet 走 searchApiPath」
    expect(overlaySource('src/lib/server/search.ts')).toMatch(/hubGet<HubSearchResult>\(\s*searchApiPath\(/)
    const view = overlaySource('src/app/search/search-results.tsx')
    expect(view).not.toContain("'use client'")
    // 2026-12-24 slug 化：详情内链走 siteDetailPath（slug 优先、缺失退 id），
    // 不再直拼 /site/${encodeURIComponent(site.id)}；意图不变——结果行链到站点详情页
    expect(view).toContain("import { siteDetailPath } from '@/lib/seo/site-url'")
    expect(view).toContain('href={siteDetailPath(site)}')
    expect(view).not.toContain('href={`/site/${encodeURIComponent(site.id)}`}')
  })

  it('整页只剩语义近似命中时如实标注（语义 KNN 对乱码也给最近邻）', () => {
    const view = overlaySource('src/app/search/search-results.tsx')
    expect(view).toContain('semanticOnly')
    expect(view).toContain('均为语义近似，无关键词命中')
    // 标签筛选/兜底路径的 contributions 是 {}，空对象 every() 恒真，必须要求通道非空
    expect(view).toContain("channels.length > 0 && channels.every((channel) => channel === 'semantic')")
  })

  it('标签筛选贯通：解析 → 取数 → 视图，提交关键词时保留筛选', () => {
    const page = overlaySource('src/app/search/page.tsx')
    expect(page).toContain('normalizeSearchTag(sp.tag)')
    // 只有「有查询条件」才取数：q / tag（新增 category、facets 也属于条件）
    expect(page).toMatch(/q \|\| tag/)
    expect(page).toContain('loadSearchPage(q, page, tag,')
    expect(page).toContain('tag={tag}')

    expect(overlaySource('src/lib/server/search.ts')).toContain('searchApiPath(q, page, tag,')

    const view = overlaySource('src/app/search/search-results.tsx')
    // 结果行的标签是筛选入口：点标签看该标签下的全部站点（保留分类/分面，只丢 q）
    expect(view).toContain('href={searchHref({ tag, category, facets })}')
    expect(view).toContain('标签：{tag}')
    expect(view).toContain('去掉筛选')
    // 隐藏域不进无障碍树，标成装饰性控件（field-names 门禁同口径）
    expect(view).toContain('<input type="hidden" name="tag" value={tag} aria-hidden="true" />')
    // 分页与重试不得丢标签（U-112：同时不得丢分类与分面）
    expect(view).toContain('searchHref({ q, page: page - 1, tag, category, facets })')
    expect(view).toContain('searchHref({ q, page, tag, category, facets })')
  })

  it('中枢放宽筛选时必须如实说明：全站结果不能冒充「在标签下」', () => {
    const view = overlaySource('src/app/search/search-results.tsx')
    // 中枢零命中会带 fallback=filter 重试（结果已不满足筛选条件）
    expect(view).toContain("result?.fallback === 'filter'")
    expect(view).toContain('const tagApplied = tag !== null && !filterRelaxed')
    expect(view).toContain('已放宽为更宽的结果')
    expect(view).toContain('不保证符合该标签')
    // 查询里的 #/@ 算子也会被放宽：放宽时要点名是哪些条件没命中
    expect(view).toContain('查询里的条件')
    expect(view).toContain('inferredConditionLabels(result)')
    // 条件真的生效时同样留痕，否则用户不知道结果为什么变少
    expect(view).toContain('已理解查询条件')
    // 放宽后不再显示生效中的标签筛选条，也不再随分页传递标签
    expect(view).toContain('{tagApplied ? <input type="hidden" name="tag"')
    // 模糊放宽（前缀→包含/逐词 OR）同样留痕
    expect(view).toContain("result?.fallback === 'fuzzy'")
    expect(view).toContain('已放宽匹配范围')
  })

  it('检索算子自带用法提示：不写出来没人会试 #标签 / @分类', () => {
    const view = overlaySource('src/app/search/search-results.tsx')
    expect(view).toContain('#标签')
    expect(view).toContain('@分类')
    // 示例必须真实可用（hub 实测 #开源 react、@开发工具 编辑器都有命中）
    expect(view).toContain('#开源 react')
    expect(view).toContain('@开发工具 编辑器')
  })

  it('负向过滤（-词）会悄悄缩小结果：用法要写出来，生效时要点名排除了什么', () => {
    const view = overlaySource('src/app/search/search-results.tsx')
    // 算子提示里补上 -词 与一个真实可用的示例
    expect(view).toContain('-词')
    expect(view).toContain('排除关键词')
    expect(view).toContain('笔记 -广告')
    // 中枢在 excludedTerms 里回报被排除的词；视图必须取出来并如实说明
    expect(view).toContain('result?.excludedTerms')
    expect(view).toContain('已排除关键词：{excluded.join')
  })

  it('巡检打不开的站点不静默消失：第 1 页补取 broken，按字面命中过滤并如实分区展示', () => {
    const server = overlaySource('src/lib/server/search.ts')
    // 容空白与新增选项：契约是「补取走的仍是同一个 searchApiPath，且 status=broken」
    expect(server).toMatch(/searchApiPath\(q, page, tag, \{[^}]*status: 'broken'/)
    expect(server).toContain('isLexicalHit')
    // 只有第 1 页非空查询才补取（翻页语义与空检索不该多打一次中枢）
    expect(server).toContain('page === 1 && q')
    // 只在 broken 池里挑字面命中：语义近邻不算
    expect(server).toContain('hit.site && isLexicalHit(hit)')
    // 主结果已经展示过的同名站点不再重复出现（Cursor 有两条记录）
    expect(server).toContain('shownTitles')
    // 补取失败保持空列表：整页的「服务没响应」只由主查询决定
    expect(server).toContain('broken?.hits')

    const page = overlaySource('src/app/search/page.tsx')
    expect(page).toContain('unavailable')

    const view = overlaySource('src/app/search/search-results.tsx')
    expect(view).toContain('巡检打不开')
    expect(view).toContain('401/403')
    expect(view).toContain('不代表站点已下线')
    // 有匹配的不可用站点时不得同时渲染「没有找到」空态，否则自相矛盾
    expect(view).toContain('hits.length === 0 && unavailable.length === 0')
    expect(view).toContain('<UnavailableSection hits={unavailable} q={q} category={category} facets={facets} />')
  })

  it('/me/history 的「再次搜索」指向真实存在的 /search，而不是无人消费的 /?q=', () => {
    const src = overlaySource('src/app/me/history/page.tsx')
    expect(src).not.toContain('/?q=')
    expect(src).toContain('/search?q=')
  })

  it('两个搜索入口都提供通往结果页的链接', () => {
    expect((overlaySource('src/components/search-palette.tsx') + overlaySource('src/hooks/use-search-palette-controller.ts') + overlaySource('src/components/search/search-palette-presentation.tsx'))).toContain('searchHref({ q: query })')
    expect((overlaySource('src/components/search-palette.tsx') + overlaySource('src/hooks/use-search-palette-controller.ts') + overlaySource('src/components/search/search-palette-presentation.tsx'))).toContain('查看全部')
    // 2026-12-07 合体后 ⌘K 的结果列表抽到 spotlight-results.tsx，「查看全部」随之迁移
    const results = overlaySource('src/components/search/spotlight-results.tsx')
    expect(results).toContain('searchHref({ q: query })')
    expect(results).toContain('查看全部')
  })
})


describe('正交分面与分类作用域（URL 即状态）', () => {
  it('f_<key>=a,b 解析为分面对象，非法键值被丢弃', () => {
    const facets = normalizeSearchFacets({
      f_pricing: 'open_source',
      f_platform: 'web,linux',
      'f_form': ['self_hosted', 'saas'],
      'f_bad key': 'x',
      f_language: '中文,',
      q: 'react',
    })
    expect(facets.pricing).toEqual(['open_source'])
    // 值按字母序归一（分面爬取防御小步 3）：同组合不同书写顺序折叠成同一形态
    expect(facets.platform).toEqual(['linux', 'web'])
    expect(facets.form).toEqual(['saas', 'self_hosted'])
    expect(normalizeSearchFacets({ f_platform: '__missing' })).toEqual({
      platform: ['__missing'],
    })
    // 受控词表的值是 ASCII 标识符；中文值非法 → 全被丢弃 → 整个键不出现（不留空数组）
    expect(facets.language).toBeUndefined()
    expect(Object.keys(facets)).not.toContain('bad key')
    expect(Object.keys(facets)).not.toContain('q')
  })

  it('分类归一：空/空白 → null，超长被截断', () => {
    expect(normalizeSearchCategory(undefined)).toBeNull()
    expect(normalizeSearchCategory('   ')).toBeNull()
    expect(normalizeSearchCategory(' frontend-tools ')).toBe('frontend-tools')
    expect(normalizeSearchCategory('x'.repeat(200))!.length).toBeLessThanOrEqual(64)
  })

  it('searchHref 带上分类与分面，且能清空', () => {
    const href = searchHref({ q: 'react', category: 'frontend-tools', facets: { pricing: ['open_source'], platform: ['web'] } })
    expect(href).toContain('q=react')
    expect(href).toContain('category=frontend-tools')
    expect(href).toContain('f_pricing=open_source')
    expect(href).toContain('f_platform=web')
    const cleared = searchHref({ q: 'react', category: 'frontend-tools' })
    expect(cleared).not.toContain('f_')
  })

  it('searchApiPath 把分面序列化成 JSON 字符串交给中枢，分类走 categoryId', () => {
    const path = searchApiPath('react', 1, null, { category: 'frontend-tools', facets: { pricing: ['open_source'] } })
    expect(path).toContain('categoryId=frontend-tools')
    expect(path).toContain('facets=')
    const params = new URLSearchParams(path.split('?')[1])
    expect(JSON.parse(params.get('facets')!)).toEqual({ pricing: ['open_source'] })
  })
})

describe('分面爬取防御小步 3：参数白名单归一化', () => {
  it('捏造轴与捏造值被丢弃，不再透传给中枢', () => {
    expect(normalizeSearchFacets({ f_xxx: 'yyy', f_pricing: 'free,not_a_price' })).toEqual({
      pricing: ['free'],
    })
    expect(normalizeSearchFacets({ f_xxx: 'yyy' })).toEqual({})
    // 受控值串轴同样丢弃（web 是 platform 的值，不是 pricing 的）
    expect(normalizeSearchFacets({ f_pricing: 'web', f_scene: 'free' })).toEqual({})
  })

  it('7 轴受控值全量保留（与 packages/core CONTROLLED_FACETS 同词表）', () => {
    expect(
      normalizeSearchFacets({
        f_pricing: 'free,freemium,paid,open_source,unknown',
        f_platform: 'web,ios,android,macos,windows,linux,extension',
        f_form: 'saas,self_hosted,cli,api,desktop,library',
        f_language: 'zh,en,multilingual',
        f_scene: 'dev,design,ai,content,productivity,ops',
        f_feature: 'no_login',
        f_access: 'cn_direct,proxy_required',
      }),
    ).toEqual({
      pricing: ['free', 'freemium', 'open_source', 'paid', 'unknown'],
      platform: ['android', 'extension', 'ios', 'linux', 'macos', 'web', 'windows'],
      form: ['api', 'cli', 'desktop', 'library', 'saas', 'self_hosted'],
      language: ['en', 'multilingual', 'zh'],
      scene: ['ai', 'content', 'design', 'dev', 'ops', 'productivity'],
      feature: ['no_login'],
      access: ['cn_direct', 'proxy_required'],
    })
  })

  it('历史自由值 watch-drama 只在 scene 轴保留，__missing/unknown 桶各轴保留', () => {
    expect(normalizeSearchFacets({ f_scene: 'watch-drama' })).toEqual({ scene: ['watch-drama'] })
    expect(normalizeSearchFacets({ f_pricing: 'watch-drama' })).toEqual({})
    expect(normalizeSearchFacets({ f_feature: '__missing', f_access: 'unknown' })).toEqual({
      feature: ['__missing'],
      access: ['unknown'],
    })
  })

  it('乱序、重复、大小写与超量值归一化为同一形态', () => {
    const a = normalizeSearchFacets({ f_platform: 'web,linux,WEB,web,linux' })
    const b = normalizeSearchFacets({ f_platform: ['linux', 'web'] })
    expect(a).toEqual({ platform: ['linux', 'web'] })
    expect(a).toEqual(b)
    // 超量捏造值不挤占合法值：合法值全保留、捏造值全丢弃
    const flood = Array.from({ length: 50 }, (_, i) => 'junk' + i).join(',')
    expect(normalizeSearchFacets({ f_platform: flood + ',web' })).toEqual({ platform: ['web'] })
    // 轴输出顺序固定（受控词表序），与 URL 参数书写顺序无关
    expect(Object.keys(normalizeSearchFacets({ f_access: 'cn_direct', f_pricing: 'free' }))).toEqual([
      'pricing',
      'access',
    ])
  })

  it('历史映射：scene=efficiency→productivity、lang 轴→language（core 归一/迁移同口径）', () => {
    // efficiency 是历史 workspaces 词表值（core normalizeSceneValues 同映射），
    // lang 是迁移 lang-to-language 前的旧轴名；旧分享链接点选后须仍生效。
    expect(normalizeSearchFacets({ f_scene: 'efficiency' })).toEqual({ scene: ['productivity'] })
    expect(normalizeSearchFacets({ f_scene: 'efficiency,productivity' })).toEqual({
      scene: ['productivity'],
    })
    expect(normalizeSearchFacets({ f_lang: 'zh,not_a_lang' })).toEqual({ language: ['zh'] })
    expect(normalizeSearchFacets({ f_lang: 'en', f_language: 'zh' })).toEqual({
      language: ['en', 'zh'],
    })
    // 映射只认原轴：efficiency 串到其它轴仍丢弃
    expect(normalizeSearchFacets({ f_pricing: 'efficiency' })).toEqual({})
  })
})

describe('分面选项数据层过滤：渲染出的可点选项点选后必生效（解死点击阻断）', () => {
  // /api/facets（listFacetsSummary）会推出非受控值与动态扩展轴；分面栏全量渲染
  // 时点这类选项会被参数白名单静默丢弃＝死点击。数据层先按同一白名单过滤。
  const payload = [
    {
      key: 'pricing',
      label: '付费模式',
      options: [
        { value: 'free', label: '完全免费', count: 10 },
        { value: 'not_a_price', label: 'not_a_price', count: 3 },
        { value: '__missing', label: '未标注', count: 5 },
      ],
    },
    {
      key: 'scene',
      label: '应用场景',
      options: [
        { value: 'productivity', label: '效率办公', count: 7 },
        { value: 'efficiency', label: 'efficiency', count: 2 },
        { value: 'watch-drama', label: '追剧', count: 4 },
      ],
    },
    {
      key: 'lang',
      label: 'lang',
      options: [{ value: 'zh', label: 'zh', count: 9 }],
    },
    {
      key: 'custom_axis',
      label: 'custom_axis',
      options: [{ value: 'whatever', label: 'whatever', count: 6 }],
    },
    {
      key: 'feature',
      label: '常见特性',
      options: [
        { value: 'no_login', label: '免注册', count: 8 },
        { value: 'no_ads', label: 'no_ads', count: 1 },
      ],
    },
  ]

  it('非受控轴/值在数据层被过滤，只剩白名单内选项', () => {
    const filtered = filterSearchFacetGroups(payload)
    expect(filtered?.map((g) => [g.key, g.options.map((o) => o.value)])).toEqual([
      ['pricing', ['free', '__missing']],
      ['scene', ['productivity', 'watch-drama']],
      ['feature', ['no_login']],
    ])
  })

  it('每个保留选项经 normalizeSearchFacets 往返不丢（点选必生效）', () => {
    for (const group of filterSearchFacetGroups(payload) ?? []) {
      for (const opt of group.options) {
        expect(normalizeSearchFacets({ ['f_' + group.key]: opt.value })).toEqual({
          [group.key]: [opt.value],
        })
      }
    }
  })

  it('取数失败 null 原样保留（整块不渲染语义不变），空数组返回空数组', () => {
    expect(filterSearchFacetGroups(null)).toBeNull()
    expect(filterSearchFacetGroups(undefined)).toBeNull()
    expect(filterSearchFacetGroups([])).toEqual([])
  })

  it('page.tsx 数据层接线：facetGroups 过滤后才进 SearchResults', () => {
    const searchPage = overlaySource('src/app/search/page.tsx')
    expect(searchPage).toContain('filterSearchFacetGroups(facetGroups?.facets ?? null)')
  })

  it('feature/access 已选 chip 有中文标签，不露原始 key/值', () => {
    expect(describeSelectedFacets({ feature: ['no_login'] })).toEqual([
      { key: 'feature', keyLabel: '常见特性', value: 'no_login', valueLabel: '免注册' },
    ])
    expect(describeSelectedFacets({ access: ['cn_direct', 'proxy_required'] })).toEqual([
      { key: 'access', keyLabel: '网络可达', value: 'cn_direct', valueLabel: '国内直连' },
      { key: 'access', keyLabel: '网络可达', value: 'proxy_required', valueLabel: '需代理' },
    ])
  })
})

describe('U-189：超限页码服务端 redirect 到归一化 URL', () => {
  const searchPage = overlaySource('src/app/search/page.tsx')

  it('超限页码返回最后一页（251）', () => {
    expect(overLimitSearchPage('999')).toBe(searchMaxPage())
    expect(overLimitSearchPage('9999')).toBe(searchMaxPage())
  })

  it('边界 251 不跳', () => {
    expect(overLimitSearchPage('251')).toBeNull()
  })

  it('252 刚超限即跳', () => {
    expect(overLimitSearchPage('252')).toBe(searchMaxPage())
  })

  it('非数字/0/负数/缺失不在超限分支处理', () => {
    expect(overLimitSearchPage('abc')).toBeNull()
    expect(overLimitSearchPage('0')).toBeNull()
    expect(overLimitSearchPage('-3')).toBeNull()
    expect(overLimitSearchPage(undefined)).toBeNull()
  })

  it('数组形态取首个，与 normalizeSearchPage 同语义', () => {
    expect(overLimitSearchPage(['999', '2'])).toBe(searchMaxPage())
    expect(overLimitSearchPage(['2', '999'])).toBeNull()
  })

  it('page.tsx 接线：redirect 导入且判断调 overLimitSearchPage(sp.page)', () => {
    expect(searchPage).toContain("import { redirect } from 'next/navigation'")
    expect(searchPage).toContain('overLimitSearchPage(sp.page)')
  })

  it('redirect 目标由 searchHref 生成且透传 nocorrect', () => {
    expect(searchPage).toContain('searchHref({ q, page: overLimit, tag, category, facets, nocorrect })')
  })

  /** 剥离注释（保留字符串字面量） */
  function stripSourceComments(src: string): string {
    let out = ''
    let i = 0
    let quote = ''
    while (i < src.length) {
      const c = src[i]
      const n = src[i + 1]
      if (quote) {
        out += c
        if (c === '\\') {
          out += n ?? ''
          i += 2
          continue
        }
        if (c === quote) quote = ''
        i++
        continue
      }
      if (c === '/' && n === '*') {
        const end = src.indexOf('*/', i + 2)
        if (end === -1) break
        out += src.slice(i, end + 2).replace(/[^\n]/g, ' ')
        i = end + 2
        continue
      }
      if (c === '/' && n === '/') {
        const end = src.indexOf('\n', i + 2)
        if (end === -1) break
        out += ' '.repeat(end - i)
        i = end
        continue
      }
      if (c === "'" || c === '"' || c === '`') quote = c
      out += c
      i++
    }
    return out
  }

  function extractBraceBlock(src: string, openIdx: number): { body: string; end: number } {
    if (src[openIdx] !== '{') throw new Error('预期左花括号')
    let depth = 0
    let quote = ''
    for (let i = openIdx; i < src.length; i++) {
      const c = src[i]
      if (quote) {
        if (c === '\\') i++
        else if (c === quote) quote = ''
        continue
      }
      if (c === "'" || c === '"' || c === '`') quote = c
      else if (c === '{') depth++
      else if (c === '}') {
        depth--
        if (depth === 0) return { body: src.slice(openIdx + 1, i), end: i }
      }
    }
    throw new Error('花括号未闭合')
  }

  function findFunctionBodyOpen(src: string, anchorAt: number): number {
    let searchFrom = anchorAt
    const parenOpen = src.indexOf('(', searchFrom)
    if (parenOpen >= 0) {
      let pDepth = 0
      let pQuote = ''
      for (let i = parenOpen; i < src.length; i++) {
        const c = src[i]
        if (pQuote) {
          if (c === '\\') i++
          else if (c === pQuote) pQuote = ''
          continue
        }
        if (c === "'" || c === '"' || c === '`') pQuote = c
        else if (c === '(') pDepth++
        else if (c === ')') {
          pDepth--
          if (pDepth === 0) {
            searchFrom = i + 1
            break
          }
        }
      }
    }
    const open = src.indexOf('{', searchFrom)
    if (open < 0) throw new Error('SearchBody 签名后缺少左花括号')
    return open
  }

  it('redirect 判断在取数之前，不浪费一次中枢往返', () => {
    const clean = stripSourceComments(searchPage)
    const bodyAnchor = clean.indexOf('async function SearchBody')
    expect(bodyAnchor).toBeGreaterThan(-1)
    const fnBodyOpen = findFunctionBodyOpen(clean, bodyAnchor)
    const searchBody = extractBraceBlock(clean, fnBodyOpen).body

    const overLimitGuardMatch = searchBody.match(/if\s*\(\s*overLimit\s*!==\s*null\s*\)\s*\{/)
    expect(overLimitGuardMatch, 'SearchBody 缺少 if (overLimit !== null) 早退守卫').toBeTruthy()
    const guardStart = overLimitGuardMatch!.index as number
    const guardOpen = guardStart + overLimitGuardMatch![0].lastIndexOf('{')
    const guardBlock = extractBraceBlock(searchBody, guardOpen)

    const beforeRedirect = searchBody.slice(0, guardStart)
    const afterRedirect = searchBody.slice(guardBlock.end + 1)
    // 超限页码判定须先于 redirect 守卫，且守卫体内部真调用 redirect(searchHref(...))
    expect(beforeRedirect).toContain('const overLimit = overLimitSearchPage(sp.page)')
    expect(guardBlock.body).toContain(
      'redirect(searchHref({ q, page: overLimit, tag, category, facets, nocorrect }))',
    )
    // 早退守卫之前不得触发任何中枢取数（Promise.all / loadSearchPage / hubGet / loadCategories）
    expect(beforeRedirect).not.toMatch(/\b(Promise\.all|loadSearchPage|hubGet|loadCategories)\b/)
    // 真实并发取数落在超限早退守卫之后
    expect(afterRedirect).toContain('await Promise.all([')
    expect(afterRedirect).toContain('loadSearchPage(')
  })
})

describe('U-210：已选分面 chips 不依赖 /api/facets 分布', () => {
  const view = overlaySource('src/app/search/search-results.tsx')

  it('已知轴取中文轴名，pricing 受控值取中文', () => {
    expect(describeSelectedFacets({ pricing: ['free'] })).toEqual([
      { key: 'pricing', keyLabel: '付费模式', value: 'free', valueLabel: '完全免费' },
    ])
    expect(describeSelectedFacets({ platform: ['web', 'linux'] })).toEqual([
      { key: 'platform', keyLabel: '平台', value: 'web', valueLabel: 'Web 网页端' },
      { key: 'platform', keyLabel: '平台', value: 'linux', valueLabel: 'Linux' },
    ])
    // 历史自由值 watch-drama 不露原始枚举（桌面深测泄漏）
    expect(describeSelectedFacets({ scene: ['watch-drama'] })).toEqual([
      { key: 'scene', keyLabel: '场景', value: 'watch-drama', valueLabel: '追剧' },
    ])
  })

  it('A-13：未标注哨兵在任意轴都显示为「未标注」，不裸露 __missing', () => {
    expect(describeSelectedFacets({ platform: ['__missing'], pricing: ['unknown'] })).toEqual([
      { key: 'platform', keyLabel: '平台', value: '__missing', valueLabel: '未标注' },
      { key: 'pricing', keyLabel: '付费模式', value: 'unknown', valueLabel: '未标注' },
    ])
  })

  it('未知键原样显示 key，不静默吞掉', () => {
    expect(describeSelectedFacets({ foo: ['bar'] })).toEqual([
      { key: 'foo', keyLabel: 'foo', value: 'bar', valueLabel: 'bar' },
    ])
  })

  it('空分面返回空数组', () => {
    expect(describeSelectedFacets({})).toEqual([])
    expect(describeSelectedFacets({ pricing: [] })).toEqual([])
  })

  it('chips 只依赖 facets prop：容器门条件不含 facetGroups', () => {
    expect(view).toContain('{tagApplied || category || facetChips.length > 0 ? (')
    expect(view).toContain('const facetChips = describeSelectedFacets(facets)')
  })

  it('每枚 chip 点后只去掉该值，「清空分面」只清 f_*', () => {
    // 单清复用 lib/facet-editing 已有的 removeFacetValue（facet-editing.test.ts 已单测），不另写一份
    expect(view).toContain("import { removeFacetValue } from '@/lib/facet-editing'")
    expect(view).toContain('facets: removeFacetValue(facets, chip.key, chip.value)')
    expect(view).toContain('href={searchHref({ q, tag, category })}')
    expect(view).toContain('清空分面')
    expect(view).toContain('去掉分面「${chip.keyLabel}')
  })
})

describe('sitesQueryRedirectTarget（FIX-QUEUE #6：/sites?q= 带词去搜索页）', () => {
  it('带词跳 /search 并编码，归一化口径与 normalizeSearchQuery 一致', () => {
    expect(sitesQueryRedirectTarget('/sites', '  开发  工具 ')).toBe(
      `/search?q=${encodeURIComponent('开发 工具')}`,
    )
    expect(sitesQueryRedirectTarget('/sites', ['a+b', 'ignored'])).toBe('/search?q=a%2Bb')
  })

  it('无词/空白词放行渲染目录，非 /sites 路径不拦', () => {
    expect(sitesQueryRedirectTarget('/sites', undefined)).toBeNull()
    expect(sitesQueryRedirectTarget('/sites', '   ')).toBeNull()
    expect(sitesQueryRedirectTarget('/sites/p/2', 'x')).toBeNull()
    expect(sitesQueryRedirectTarget('/search', 'x')).toBeNull()
  })

  it('proxy 接线、/sites 页面签名不读 searchParams（ISR 门禁）', () => {
    const proxy = overlaySource('src/proxy.ts')
    expect(proxy).toContain('sitesQueryRedirectTarget(')
    const page = overlaySource('src/app/sites/page.tsx')
    expect(page).not.toContain('searchParams')
  })
})
