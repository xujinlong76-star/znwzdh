/**
 * 「失败」与「空」必须是两个状态（2026-10-23 全站排查收口）。
 *
 * 反复出现的同一类缺陷：请求失败被折叠成空数组，页面于是渲染「暂无数据 / 共收录 0 个 /
 * 队列已处理完毕」——用户和管理员读到的结论是「数据没了」，而事实只是「这一次没拉到」。
 * 本文件按页面钉住三条规则：
 *   1. 取数函数把「失败」与「截断」分开返回（`failed` / `truncated`）；
 *   2. 渲染顺序上，失败分支必须在「暂无」分支之前（否则永远走不到）；
 *   3. 失败分支的文案不许出现「共收录 N 个 / 已处理完毕」这类结论，且必须给重试出口。
 *
 * 另含两条同源约束：分页深度（超出中枢 offset 上限的页码不该链过去）与
 * 管理台「只 import 不调用」的死代码回归锁（预警/漏斗/评价治理都必须真的渲染）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  CATEGORY_PAGE_SEARCH_MAX_OFFSET,
  categoryPageOffsetIsReachable,
  maxReachableCategoryPage,
} from '../src/lib/seo/category-pagination'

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

function read(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8')
}

/** 剥注释但保留行列位置：注释里正当地写着「以前会说共收录 N 个」这类反例 */
function stripComments(src: string): string {
  const noBlock = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  return noBlock
    .split(/\r?\n/)
    .map((line) => (line.trim().startsWith('//') ? ' '.repeat(line.length) : line))
    .join('\n')
}

describe('/sites 站点目录：失败 ≠ 截断 ≠ 空', () => {
  const FILE = 'src/app/sites/sites-directory.tsx'
  const src = stripComments(read(FILE))

  it('取数结果同时带 truncated 与 failed 两个独立标记', () => {
    expect(src).toContain('truncated: boolean')
    expect(src).toContain('failed: boolean')
    expect(src).toContain('truncated: catalog.truncated')
    expect(src).toContain('failed: catalog.failed')
  })

  it('头部计数：失败时不报「共收录 N 个」，截断时也不报总数', () => {
    // 头部描述是「失败 / 截断 / 常态」三段式（2026-11-25 阶段 B 后收进 PageHeader 的
    // description prop）：以三段式的第二分叉 `: truncated` 反向定位分叉条件 `failed`，
    // 再切出失败分支——写法定位随重构走，口径不变：失败分支只能如实说「没取回」。
    const truncatedAt = src.indexOf(': truncated')
    expect(truncatedAt).toBeGreaterThan(-1)
    const headerAt = src.lastIndexOf('failed', truncatedAt)
    expect(headerAt).toBeGreaterThan(-1)
    const headerBlock = src.slice(headerAt, truncatedAt)
    expect(headerBlock).toContain('目录数据这次没能从58q8中枢取回')
    expect(headerBlock).not.toContain('共收录')
    expect(src).toContain('已列出前')
  })

  it('失败态排在「暂无可展示的站点」之前，并给出重新加载入口', () => {
    const failureAt = src.indexOf('{failed ? (')
    const emptyAt = src.indexOf('暂无可展示的站点')
    expect(failureAt).toBeGreaterThan(-1)
    expect(emptyAt).toBeGreaterThan(-1)
    expect(failureAt).toBeLessThan(emptyAt)
    const failureBlock = src.slice(failureAt, emptyAt)
    expect(failureBlock).toContain('不是本站没有收录')
    expect(failureBlock).toContain('重新加载目录')
    expect(failureBlock).not.toContain('暂无')
  })

  it('失败时不渲染分页器（半截数据算不出真实页数）', () => {
    expect(src).toContain('{!failed && totalPages > 1 ? (')
  })

  it('筛选空态不断言空引号：无词或取回 0 站时不渲染「未匹配到」', () => {
    // 空态标题是 `未匹配到「${filterQuery}」`：filterQuery 为 '' 时会渲染出
    // 「未匹配到「」」，且与父级「暂无可展示的站点。」叠成双重空态；0 站有词
    // 时「收录的 0 个站点中暂未包含该关键词」又把「本来就没站点」说成
    // 「关键词没匹配上」。两种情况都只剩父级空行 / 失败横幅。
    // 改写原因（升级第 2 条）：被筛的集合从当前页（initialSites）换成已取回
    // 的全部站点（searchableSites），空态标题也从「当前第 X 页」改为全站口
    // 径；但上面两条守卫的意图不变——无词不渲染、取回 0 站不渲染。
    // 再改写（2026-12-26 瘦身方案 2）：全量改懒加载索引，空态条件多一
    // 道 indexState ready 门控（索引未到绝不闪假空态），条件形态从
    // 裸 `{visibleSites...` 变成加载/失败三元链的一环，定位串随之更新；
    // 守卫意图不变且更严——无词/未取回/取回 0 站都不渲染。
    const grid = stripComments(read('src/components/sites-directory-filterable-grid.tsx'))
    const emptyAt = grid.indexOf('未匹配到')
    expect(emptyAt).toBeGreaterThan(-1)
    const branchAt = grid.lastIndexOf('visibleSites.length === 0', emptyAt)
    expect(branchAt).toBeGreaterThan(-1)
    const branch = grid.slice(branchAt, emptyAt)
    // 有词才渲染：isFiltering 的定义就是 filterQuery.trim() !== ''。
    expect(branch).toContain('isFiltering')
    expect(grid).toContain("filterQuery.trim() !== ''")
    // 索引真的到达才渲染空态（加载中/失败走各自诚实状态）。
    expect(branch).toContain("indexState.status === 'ready'")
    // 取回的集合真的有站才渲染空态（0 站时只剩父级空行 / 失败横幅）。
    expect(branch).toContain('searchableSites.length > 0')
    // 旧写法是裸条件，两个守卫缺一不可。
    expect(grid).not.toContain('{filteredSites.length === 0 ? (')
  })
})

describe('标签结果页：一次最多 100 条要说出来', () => {
  it('SSR 把 hasMore 作为 initialTruncated 下发给岛', () => {
    const page = stripComments(read('src/app/tags/[slug]/page.tsx'))
    const board = stripComments(read('src/components/tag-results-board.tsx'))
    expect(page).toContain('initialTruncated={Boolean(res?.hasMore)}')
    expect(board).toContain('initialTruncated = false')
    expect(board).toContain('setTruncated(Boolean(res.hasMore))')
    // 上限内还有余量时不许写「共 N 个站点」
    expect(board).toContain('本页列出 ${sites.length} 个站点（可能还有更多）')
  })
})

describe('插件市场「加载更多」：失败不许改写总数', () => {
  const src = stripComments(read('src/components/plugin-market-board.tsx'))

  it('追加分页失败时保留原有 items 与 total', () => {
    // 接线变更（P1-2 重构进 helper，行为未变、断言跟随接线）：内联守卫
    // `if (!(append && failed)` + 其后 `setTotal(res.total)` 已从 board
    // 消失（setTotal 已不存在），board 改走
    // setList((prev) => applyMarketplaceListLoad(prev, res, { failed, append, silent, silentMerge: mergeSilentSync }))，
    // 追加失败时 helper 原样返回旧快照（同一引用），总数不被改写。
    // 意图不变：追加失败仍不许改写总数。静默分支见
    // plugin-install-ux.test.ts「SSR 首帧没有身份」一节。
    // 2026-11-20 d52a36ec（#418 修复）：静默同步改合并式，board 调用多传
    // silentMerge: mergeSilentSync，断言跟随接线更新。
    expect(src).toContain('applyMarketplaceListLoad(prev, res, { failed, append, silent, silentMerge: mergeSilentSync })')
    const helper = stripComments(read('src/lib/plugins/marketplace-load-state.ts'))
    expect(helper).toContain('if (opts.append || opts.silent) return prev')
    // 追加失败分支在首屏失败分支之前：追加失败不立 loadFailed、不写空兜底。
    expect(helper.indexOf('if (opts.append || opts.silent) return prev')).toBeLessThan(
      helper.indexOf('return { ...prev, loadFailed: true }'),
    )
  })

  it('失败通过 onDegraded 记下来，而不是静默返回空块', () => {
    expect(src).toContain('const onDegraded = (error: unknown) => {')
    expect(src).toContain('failed = true')
  })
})

describe('管理台插件页：预警 / 漏斗 / 评价治理必须真的接上', () => {
  const FILE = 'src/app/admin/plugins/page.tsx'
  const raw = read(FILE)
  const src = stripComments(raw)

  it('三个已导入的管理端 API 不再是死代码（曾被 import 却从未调用）', () => {
    // A-3/A-4 分页后调用改多行并带 offset（仍是同一调用）：fetchAdminPluginReviews(
    //   { status: reviewStatus, limit: 20, offset },
    expect(src).toContain('fetchAdminPluginReviews(')
    expect(src).toContain('{ status: reviewStatus, limit: 20, offset }')
    expect(src).toContain('moderatePluginReview(review.id,')
    expect(src).toContain('setPluginFeatured(plugin.slug, next, rank)')
    expect(src).toContain('<FunnelPanel funnel={funnel} />')
    expect(src).toContain('alerts={governance}')
  })

  it('治理预警用 generatedAt===0 区分「没取回」与「没有预警」', () => {
    expect(src).toContain('failed={governanceGeneratedAt === 0}')
    expect(src).toContain('setGovernanceGeneratedAt(governanceRes.generatedAt)')
    const failedCopy = src.indexOf('预警聚合这次没能从中枢取回')
    const emptyCopy = src.indexOf('当前没有触发阈值的预警')
    expect(failedCopy).toBeGreaterThan(-1)
    expect(emptyCopy).toBeGreaterThan(failedCopy)
  })

  it('主列表失败态在「队列已处理完毕」之前', () => {
    const failureAt = src.indexOf(') : listFailed ? (')
    const emptyAt = src.indexOf('所有插件已处理完毕')
    expect(failureAt).toBeGreaterThan(-1)
    expect(emptyAt).toBeGreaterThan(failureAt)
    const failureBlock = src.slice(failureAt, emptyAt)
    expect(failureBlock).toContain('不代表待审插件已被处理完')
    expect(failureBlock).toContain('重新加载队列')
    expect(failureBlock).not.toContain('已处理完毕')
  })

  it('评价列表单独记失败，不复用主列表的降级横幅', () => {
    expect(src).toContain('setReviewsFailed(true)')
    const failureAt = src.indexOf('reviewsFailed ? (')
    expect(src.slice(failureAt, src.indexOf('当前没有展示中的评价'))).toContain('不代表评价被清空')
  })

  it('精选位次输入按服务端同一钳制范围（0..9999）', () => {
    expect(raw).toContain('max={9999}')
    expect(raw).toContain('min={0}')
  })
})

describe('管理台：类目根选项与前端错误卡片不许静默变空', () => {
  it('一级类目拉取失败给出原因 + 重试，而不是 .catch(() => setRoots([]))', () => {
    const src = stripComments(read('src/app/admin/taxonomy/page.tsx'))
    expect(src).toContain("describeLoadFailure(err, '一级类目')")
    expect(src).toContain('setRootsError(describeLoadFailure')
    expect(src).toContain('setRootsRetryToken((n) => n + 1)')
    expect(src).not.toContain('catch(() => setRoots([]))')
  })

  it('前端错误聚合用 loadFailed 标记，而不是把 undefined 当失败哨兵', () => {
    const src = stripComments(read('src/app/admin/AdminDashboardClient.tsx'))
    expect(src).toContain('loadFailed: true')
    expect(src).toContain('clientErrors?.loadFailed')
    expect(src).toContain('这里不能读成「没有崩溃被捕获」')
  })
})

describe('分页深度与可达性同口径', () => {
  it('下一页链接不会链向必然越界的深页', () => {
    const src = stripComments(read('src/app/category/[slug]/category-board.tsx'))
    expect(src).toContain('maxReachableCategoryPage(PAGE_SIZE)')
    expect(src).toContain('res?.hasMore && requested < deepestPage')
    expect(src).toContain('翻页最深只到第')
  })

  it('路由在取数之前先按 offset 可达性判 404', () => {
    const src = stripComments(read('src/app/category/[slug]/p/[n]/page.tsx'))
    const reachableAt = src.indexOf('categoryPageOffsetIsReachable(n, PAGE_SIZE)')
    const loadAt = src.indexOf('loadCategoryPage(safeRef, n)')
    expect(reachableAt).toBeGreaterThan(-1)
    expect(loadAt).toBeGreaterThan(reachableAt)
    expect(src.slice(reachableAt, loadAt)).toContain('notFound()')
  })

  it('最深可达页与可达性判定一致（A-09 浏览上限 10000，#631 非浏览 5000）', () => {
    expect(CATEGORY_PAGE_SEARCH_MAX_OFFSET).toBe(10000)
    for (const pageSize of [12, 24, 60, 100]) {
      const deepest = maxReachableCategoryPage(pageSize)
      expect(categoryPageOffsetIsReachable(deepest, pageSize)).toBe(true)
      expect(categoryPageOffsetIsReachable(deepest + 1, pageSize)).toBe(false)
    }
  })

  it('/sites 翻页按钮显隐只认当前页：窗口边缘不藏按钮，且有首页', () => {
    const src = stripComments(read('src/app/sites/sites-directory.tsx'))
    // 首页与上一页只在第 1 页之后出现，下一页与末页只在末页之前出现。
    expect(src.match(/\{\s*current > 1 \? \(/g)).toHaveLength(2)
    expect(src.match(/\{\s*current < totalPages \? \(/g)).toHaveLength(2)
    // 首页链接在上一页之前、指向第 1 页（面包屑的「首页」指向站首页，不算）。
    const homeAt = src.indexOf('sitesPageHref(1)')
    const prevAt = src.indexOf('上一页')
    expect(homeAt).toBeGreaterThan(-1)
    expect(prevAt).toBeGreaterThan(homeAt)
    expect(src.slice(homeAt, prevAt)).toContain('首页')
    // 旧写法按页码窗口边缘判断：第 2、3 页无上一页、倒数第 2、3 页无下一页与
    // 末页，总页数 ≤5 时三个按钮全程不出现；窗口边缘只该决定显示哪几个数字。
    expect(src).not.toContain('{from > 1 ? (')
    expect(src).not.toContain('{to < totalPages ? (')
  })
})
