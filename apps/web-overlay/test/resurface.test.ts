/**
 * 「今日重温」红线测试：选择逻辑、徽标规则、归档，以及接线守卫。
 *
 * 全部用注入的固定时钟（NOW），不读真实日期：同一份输入在任何一天跑
 * 都必须得到同一份输出。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  DAY_MS,
  RESURFACE_DAILY_LIMIT,
  STALE_THRESHOLD_DAYS,
  describeResurfaced,
  describeStale,
  daysSinceOpen,
  isStale,
  latestVisitsById,
  resolveLastOpened,
  selectDailyResurface,
  selectStaleFavorites,
  staleBadgeLabel,
  type ResurfaceFavoriteLike,
} from '../src/lib/resurface'
import {
  archiveItems,
  parseArchived,
  serializeArchived,
  unarchiveItems,
  type ArchivedFavoriteItem,
} from '../src/lib/favorites-archive'
import { mergeVisits, toResurfaceVisits } from '../src/lib/resurface-visits'
import type { HubVisitItem } from '../src/lib/navhub-api'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

/** 固定时钟：2026-11-12 12:00 UTC */
const NOW = Date.UTC(2026, 10, 12, 12, 0, 0)

function fav(
  siteId: string,
  createdDaysAgo: number,
  lastOpenedDaysAgo?: number,
): ResurfaceFavoriteLike {
  return {
    siteId,
    title: `站点 ${siteId}`,
    href: `https://example.com/${siteId}`,
    createdAt: NOW - createdDaysAgo * DAY_MS,
    ...(lastOpenedDaysAgo === undefined ? {} : { lastOpenedAt: NOW - lastOpenedDaysAgo * DAY_MS }),
  }
}

describe('stale 阈值：90 天', () => {
  it('正好 90 天不算旧，第 91 天才算（严格大于）', () => {
    const visits = latestVisitsById([])
    expect(isStale(fav('a', 200, 90), visits, NOW)).toBe(false)
    expect(isStale(fav('b', 200, 91), visits, NOW)).toBe(true)
    expect(STALE_THRESHOLD_DAYS).toBe(90)
  })

  it('从未记录到打开：按收藏当天算天数', () => {
    const visits = latestVisitsById([])
    const old = fav('old', 100)
    expect(daysSinceOpen(old, visits, NOW)).toBe(100)
    expect(isStale(old, visits, NOW)).toBe(true)
    expect(resolveLastOpened(old, visits, NOW)).toBeNull()
    const fresh = fav('fresh', 10)
    expect(daysSinceOpen(fresh, visits, NOW)).toBe(10)
    expect(isStale(fresh, visits, NOW)).toBe(false)
  })
})

describe('上次打开的解析：两处记录取较新者', () => {
  it('最近访问能救回一条旧收藏（只按收藏时间算会误判）', () => {
    const visits = latestVisitsById([{ id: 'a', visitedAt: NOW - 5 * DAY_MS }])
    expect(isStale(fav('a', 200), visits, NOW)).toBe(false)
    expect(resolveLastOpened(fav('a', 200), visits, NOW)).toBe(NOW - 5 * DAY_MS)
  })

  it('lastOpenedAt 与最近访问取较新的一方', () => {
    const visits = latestVisitsById([{ id: 'a', visitedAt: NOW - 100 * DAY_MS }])
    // lastOpenedAt 5 天前比 100 天前的访问新
    expect(isStale(fav('a', 200, 5), visits, NOW)).toBe(false)
    // 反过来：访问 2 天前比 lastOpenedAt 100 天前新
    const visits2 = latestVisitsById([{ id: 'a', visitedAt: NOW - 2 * DAY_MS }])
    expect(isStale(fav('a', 200, 100), visits2, NOW)).toBe(false)
  })

  it('其它站点的访问记录不影响本条', () => {
    const visits = latestVisitsById([{ id: 'other', visitedAt: NOW - DAY_MS }])
    expect(isStale(fav('a', 200), visits, NOW)).toBe(true)
  })

  it('晚于 now 的时间戳（时钟回拨 / 脏数据）一律忽略', () => {
    const visits = latestVisitsById([{ id: 'a', visitedAt: NOW + DAY_MS }])
    expect(resolveLastOpened(fav('a', 200, 95), visits, NOW)).toBe(NOW - 95 * DAY_MS)
    const futureFav = fav('b', 200)
    futureFav.lastOpenedAt = NOW + DAY_MS
    expect(resolveLastOpened(futureFav, latestVisitsById([]), NOW)).toBeNull()
    expect(isStale(futureFav, latestVisitsById([]), NOW)).toBe(true)
  })
})

describe('选择与排序', () => {
  it('最久没打开的排前面；并列时先收藏的排前面；输出确定', () => {
    const list = [fav('mid', 300, 120), fav('oldest', 400, 200), fav('new', 150, 95), fav('fresh', 10, 2)]
    const stale = selectStaleFavorites(list, [], NOW)
    expect(stale.map((s) => s.siteId)).toEqual(['oldest', 'mid', 'new'])
    // 同一份输入再跑一次，结果完全一致
    expect(selectStaleFavorites(list, [], NOW).map((s) => s.siteId)).toEqual(['oldest', 'mid', 'new'])
  })

  it('同 siteId 只留一条（最久没打开的那条），不重复出现', () => {
    const list = [fav('dup', 300, 100), fav('dup', 300, 150)]
    const stale = selectStaleFavorites(list, [], NOW)
    expect(stale).toHaveLength(1)
    expect(stale[0].daysSinceOpen).toBe(150)
  })

  it('每日重温只取前 3 条', () => {
    expect(RESURFACE_DAILY_LIMIT).toBe(3)
    const list = [1, 2, 3, 4, 5].map((n) => fav(`s${n}`, 300, 100 + n))
    expect(selectDailyResurface(list, [], NOW)).toHaveLength(3)
    expect(selectDailyResurface(list, [], NOW).map((s) => s.siteId)).toEqual(['s5', 's4', 's3'])
  })

  it('一条都没有旧的时候，每日重温为空（岛安静消失，不放空盒子）', () => {
    expect(selectDailyResurface([fav('fresh', 10, 2)], [], NOW)).toEqual([])
    expect(selectStaleFavorites([], [], NOW)).toEqual([])
  })
})

describe('徽标与文案：诚实口径', () => {
  it('徽标只写天数，不渲染指责', () => {
    expect(staleBadgeLabel(120)).toBe('好久没打开 · 120天')
  })

  it('从未记录到打开：说「收藏 N 天了，还没重温过」，不说「你 N 天没看」', () => {
    const text = describeStale(fav('a', 100), latestVisitsById([]), NOW)
    expect(text).toBe('收藏 100 天了，还没从这里重温过')
    expect(text).not.toContain('没看')
  })

  it('文案按登录态分流：登录用户用跨设备口径，匿名用户保留本机口径', () => {
    // 从未打开过：登录去掉「从这里」的限定（本机 + 云端都没记录到）；
    // 匿名保留「从这里」（另一台设备上打开的本机看不到）。
    expect(describeStale(fav('a', 100), latestVisitsById([]), NOW, true)).toBe('收藏 100 天了，还没重温过')
    expect(describeStale(fav('a', 100), latestVisitsById([]), NOW, false)).toBe(
      '收藏 100 天了，还没从这里重温过',
    )
    // 打开过：两种口径同一句话（「上次打开」本身已是合并后的记录）。
    expect(describeStale(fav('a', 200, 120), latestVisitsById([]), NOW, true)).toBe('上次打开是 120 天前')
    const [never] = selectStaleFavorites([fav('b', 200)], [], NOW)
    expect(describeResurfaced(never, true)).toBe('收藏 200 天了，还没重温过')
    expect(describeResurfaced(never, false)).toBe('收藏 200 天了，还没从这里重温过')
    expect(describeResurfaced(never)).toBe('收藏 200 天了，还没从这里重温过')
  })

  it('打开过：说「上次打开是 N 天前」', () => {
    expect(describeStale(fav('a', 200, 120), latestVisitsById([]), NOW)).toBe('上次打开是 120 天前')
  })

  it('已选出的条目直接按解析好的天数取文案，不重算（靠访问记录救回的条目天数不能算错）', () => {
    const [item] = selectStaleFavorites([fav('a', 200, 150)], [], NOW)
    expect(describeResurfaced(item)).toBe('上次打开是 150 天前')
    const [never] = selectStaleFavorites([fav('b', 200)], [], NOW)
    expect(never.lastOpenedAtResolved).toBeNull()
    expect(describeResurfaced(never)).toBe('收藏 200 天了，还没从这里重温过')
  })
})

describe('归档柜', () => {
  const item = (siteId: string): ArchivedFavoriteItem => ({
    siteId,
    title: `站点 ${siteId}`,
    href: `https://example.com/${siteId}`,
    createdAt: NOW - 200 * DAY_MS,
    archivedAt: NOW,
  })

  it('归档放最前；重复归档同站不占两个格子，只刷新时间', () => {
    const once = archiveItems([], fav('a', 200), NOW)
    expect(once).toHaveLength(1)
    expect(once[0].archivedAt).toBe(NOW)
    const twice = archiveItems(once, fav('a', 200), NOW + DAY_MS)
    expect(twice).toHaveLength(1)
    expect(twice[0].archivedAt).toBe(NOW + DAY_MS)
  })

  it('取出返回条目并从列表移除；取不到的返回 null 且列表不动', () => {
    const list = [item('a'), item('b')]
    const { items, restored } = unarchiveItems(list, 'a')
    expect(restored?.siteId).toBe('a')
    expect(items.map((i) => i.siteId)).toEqual(['b'])
    const miss = unarchiveItems(list, 'zzz')
    expect(miss.restored).toBeNull()
    expect(miss.items).toEqual(list)
  })

  it('序列化往返不丢字段；坏 JSON / 非数组按空列表，不抛', () => {
    const list = [item('a')]
    expect(parseArchived(serializeArchived(list))).toEqual(list)
    expect(parseArchived('{"broken')).toEqual([])
    expect(parseArchived('{"version":1}')).toEqual([])
    expect(parseArchived(null)).toEqual([])
    expect(parseArchived('')).toEqual([])
  })

  it('解析时丢弃缺字段的残行、同站重复只留第一条', () => {
    const raw = JSON.stringify([item('a'), { siteId: 'a', title: 'x', href: 'y', createdAt: 1, archivedAt: 2 }, { siteId: 'bad' }])
    expect(parseArchived(raw)).toEqual([item('a')])
  })

  it('带备注 / 标签 / 收藏夹的收藏归档再恢复，三样原样回来（不静默洗掉）', () => {
    const decorated: ResurfaceFavoriteLike = {
      ...fav('a', 200),
      note: '周末慢慢读',
      tags: ['教程', '待读'],
      folderId: 'folder-1',
    }
    // 重温选择先把三样带进归档入口的条目（两个归档入口都走这条路）
    const [picked] = selectStaleFavorites([decorated], [], NOW)
    expect(picked.note).toBe('周末慢慢读')
    expect(picked.tags).toEqual(['教程', '待读'])
    expect(picked.folderId).toBe('folder-1')
    // 归档 → 落盘序列化 → 读回 → 取出，全程不丢
    const archived = archiveItems([], picked, NOW)
    const roundTripped = parseArchived(serializeArchived(archived))
    expect(roundTripped).toHaveLength(1)
    expect(roundTripped[0].note).toBe('周末慢慢读')
    expect(roundTripped[0].tags).toEqual(['教程', '待读'])
    expect(roundTripped[0].folderId).toBe('folder-1')
    const { items, restored } = unarchiveItems(roundTripped, 'a')
    expect(items).toEqual([])
    expect(restored?.note).toBe('周末慢慢读')
    expect(restored?.tags).toEqual(['教程', '待读'])
    expect(restored?.folderId).toBe('folder-1')
  })

  it('解析时备注 / 标签 / 收藏夹只认形状对的值，脏值丢字段不丢整条', () => {
    const raw = JSON.stringify([
      {
        ...item('a'),
        note: 42,
        tags: ['有效', 7, null, '标签'],
        folderId: 123,
      },
      { ...item('b'), note: '保留', tags: [], folderId: null },
    ])
    const [a, b] = parseArchived(raw)
    expect(a.note).toBeUndefined()
    expect(a.tags).toEqual(['有效', '标签'])
    expect(a.folderId).toBeUndefined()
    expect(b.note).toBe('保留')
    expect(b.tags).toBeUndefined()
    expect(b.folderId).toBeNull()
  })
})

/** 剥离 JS/JSX 注释并保留字符串字面量 */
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
    if (c === '{' && n === '/' && src[i + 2] === '*') {
      const end = src.indexOf('*/}', i + 3)
      if (end === -1) break
      out += src.slice(i, end + 3).replace(/[^\n]/g, ' ')
      i = end + 3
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

function extractBalancedBlock(src: string, anchor: string): string {
  const at = src.indexOf(anchor)
  if (at < 0) throw new Error(`找不到锚点：${anchor}`)
  let searchFrom = at + anchor.length
  const nextBrace = src.indexOf('{', searchFrom)
  const parenOpen = src.indexOf('(', searchFrom)
  if (parenOpen >= 0 && (nextBrace < 0 || parenOpen < nextBrace)) {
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
  if (open < 0) throw new Error(`锚点后缺少左花括号：${anchor}`)
  let depth = 0
  let quote = ''
  for (let i = open; i < src.length; i++) {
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
      if (depth === 0) return src.slice(at, i + 1)
    }
  }
  throw new Error(`代码块花括号未闭合：${anchor}`)
}

function findJsxOpenTagEnd(src: string, start: number): { end: number; selfClosing: boolean } {
  let braceDepth = 0
  let quote = ''
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = ''
      continue
    }
    if (c === "'" || c === '"' || c === '`') quote = c
    else if (c === '{') braceDepth++
    else if (c === '}') braceDepth--
    else if (braceDepth === 0 && c === '>') {
      return { end: i, selfClosing: src[i - 1] === '/' }
    }
  }
  throw new Error(`JSX 开始标签未闭合：${src.slice(start, start + 40)}`)
}

function extractDirectJsxChildren(jsxInner: string): Array<{ tag: string; raw: string }> {
  const children: Array<{ tag: string; raw: string }> = []
  let i = 0
  while (i < jsxInner.length) {
    if (jsxInner[i] === '{') {
      let depth = 1
      let quote = ''
      i++
      while (i < jsxInner.length && depth > 0) {
        const c = jsxInner[i]
        if (quote) {
          if (c === '\\') i++
          else if (c === quote) quote = ''
        } else if (c === "'" || c === '"' || c === '`') quote = c
        else if (c === '{') depth++
        else if (c === '}') depth--
        i++
      }
      continue
    }
    const openMatch = jsxInner.slice(i).match(/^<([A-Za-z][A-Za-z0-9.]*)(?=[\s/>])/)
    if (!openMatch) {
      i++
      continue
    }
    const tag = openMatch[1]
    const open = findJsxOpenTagEnd(jsxInner, i)
    if (open.selfClosing) {
      children.push({ tag, raw: jsxInner.slice(i, open.end + 1) })
      i = open.end + 1
      continue
    }
    const escapedTag = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    let nest = 1
    let j = open.end + 1
    while (j < jsxInner.length && nest > 0) {
      if (jsxInner[j] === '{') {
        let depth = 1
        let quote = ''
        j++
        while (j < jsxInner.length && depth > 0) {
          const c = jsxInner[j]
          if (quote) {
            if (c === '\\') j++
            else if (c === quote) quote = ''
          } else if (c === "'" || c === '"' || c === '`') quote = c
          else if (c === '{') depth++
          else if (c === '}') depth--
          j++
        }
        continue
      }
      const closeMatch = jsxInner.slice(j).match(new RegExp(`^</${escapedTag}\\s*>`))
      if (closeMatch) {
        nest--
        j += closeMatch[0].length
        continue
      }
      const nestedOpen = jsxInner.slice(j).match(new RegExp(`^<${escapedTag}(?=[\\s/>])`))
      if (nestedOpen) {
        const nestedEnd = findJsxOpenTagEnd(jsxInner, j)
        if (!nestedEnd.selfClosing) nest++
        j = nestedEnd.end + 1
        continue
      }
      j++
    }
    if (nest !== 0) throw new Error(`JSX 标签 <${tag}> 未闭合`)
    children.push({ tag, raw: jsxInner.slice(i, j) })
    i = j
  }
  return children
}

describe('接线守卫', () => {
  it('/brief 挂了今日重温岛（在 BriefWatch 之后），SSR 壳本身不带用户数据', () => {
    const page = read('src/app/brief/page.tsx')
    expect(page).toContain("import BriefResurface from './brief-resurface'")
    const clean = stripSourceComments(page)
    // 定位 BriefIslands 真实 JSX 片段，解析其中直接子组件顺序（兼容带 props/成对标签），并验证 BriefBody 实际挂载 <BriefIslands />
    const islandsFn = extractBalancedBlock(clean, 'function BriefIslands')
    const fragOpen = islandsFn.indexOf('<>')
    const fragClose = islandsFn.lastIndexOf('</>')
    expect(fragOpen).toBeGreaterThan(-1)
    expect(fragClose).toBeGreaterThan(fragOpen)
    const mountedIslands = extractDirectJsxChildren(islandsFn.slice(fragOpen + 2, fragClose)).map((c) => c.tag)
    expect(mountedIslands.filter((t) => t === 'BriefWatch' || t === 'BriefResurface')).toEqual([
      'BriefWatch',
      'BriefResurface',
    ])
    const briefBody = extractBalancedBlock(clean, 'async function BriefBody')
    expect(briefBody).toContain('<BriefIslands />')
    const island = read('src/app/brief/brief-resurface.tsx')
    expect(island).toContain('selectDailyResurface')
    expect(island).toContain('/favorites/stale')
    expect(island).not.toContain('localStorage.getItem')
  })

  it('/favorites/stale 是完整分拣台：重开记打开、归档可恢复、删除不确认（可撤销 + 可在回收站恢复）', () => {
    const stale = read('src/app/favorites/stale/page.tsx')
    expect(stale).toContain('selectStaleFavorites')
    expect(stale).toContain('recordOpened')
    expect(stale).toContain('已归档')
    expect(stale).toContain('恢复')
    // 软删除不确认：favorites.remove() 已推撤销条 + 写回收站快照，
    // 8 秒内可撤销，30 天内可在回收站恢复——只对 handleDelete 的软删除
    // 路径断言不含确认；不可恢复的彻底删除仍在 shelved / trash 页确认。
    const softDelete = stale.slice(stale.indexOf('handleDelete'), stale.indexOf('handleRestore'))
    expect(softDelete).not.toContain('window.confirm')
    expect(softDelete).toContain('8 秒内可撤销')
    expect(softDelete).toContain('回收站恢复')
    expect(stale).toContain("href=\"/favorites\"")
    const shelved = read('src/app/favorites/shelved/page.tsx')
    expect(shelved).toContain('window.confirm')
    expect(shelved).toContain('删除后无法恢复')
    const trash = read('src/app/favorites/trash/page.tsx')
    expect(trash).toContain('window.confirm')
    expect(trash).toContain('彻底删除后无法恢复')
  })

  it('恢复的 importJson 负载带备注 / 标签 / 收藏夹：归档过的收藏恢复后不丢装饰', () => {
    const stale = read('src/app/favorites/stale/page.tsx')
    const restore = stale.slice(stale.indexOf('handleRestore'))
    expect(restore).toContain('note: item.note')
    expect(restore).toContain('tags: item.tags')
    expect(restore).toContain('folderId: item.folderId')
  })

  it('/favorites 列表有旧徽标与去重温的横幅入口', () => {
    const page = read('src/app/favorites/page.tsx')
    expect(page).toContain('staleBadgeLabel')
    expect(page).toContain('staleById')
    expect(page).toContain('href="/favorites/stale"')
    expect(page).toContain('去重温')
  })

  it('重温行共用组件：标题即重开链接，归档/删除带无障碍标签', () => {
    const row = read('src/components/resurface-row.tsx')
    expect(row).toContain('onReopen(item.siteId)')
    expect(row).toContain('aria-label={`归档')
    expect(row).toContain('aria-label={`删除')
    expect(row).toContain('safeHref(item.href)')
  })

  it('新代码没有显式 any，且选择逻辑不读真实时钟（now 一律注入）', () => {
    for (const rel of [
      'src/lib/resurface.ts',
      'src/lib/favorites-archive.ts',
      'src/components/resurface-row.tsx',
      'src/app/brief/brief-resurface.tsx',
      'src/app/favorites/stale/page.tsx',
    ]) {
      expect(read(rel)).not.toContain(': any')
    }
    expect(read('src/lib/resurface.ts')).not.toContain('Date.now()')
  })
})

describe('待读分流不进重温：selectStaleFavorites 只看 permanent', () => {
  it('待读箱条目即使 100 天没打开也不进重温', () => {
    const inbox = { ...fav('inbox-old', 100), triageStatus: 'inbox', triageAt: NOW - 100 * DAY_MS }
    const read = { ...fav('read-old', 100), triageStatus: 'read', triageAt: NOW - 100 * DAY_MS }
    const permanent = fav('perm-old', 100)
    const picked = selectStaleFavorites([inbox, read, permanent], [], NOW)
    expect(picked.map((i) => i.siteId)).toEqual(['perm-old'])
  })

  it('每日重温同样只推 permanent', () => {
    const inbox = { ...fav('inbox-old', 100), triageStatus: 'inbox', triageAt: NOW - 100 * DAY_MS }
    const permanent = fav('perm-old', 100)
    expect(selectDailyResurface([inbox, permanent], [], NOW).map((i) => i.siteId)).toEqual(['perm-old'])
  })

  it('triageAt 在未来的 inbox 按祖父规则算 permanent，参与重温', () => {
    const futureInbox = { ...fav('future-inbox', 100), triageStatus: 'inbox', triageAt: NOW + DAY_MS }
    expect(selectStaleFavorites([futureInbox], [], NOW).map((i) => i.siteId)).toEqual(['future-inbox'])
  })

  it('缺字段的老收藏仍按 permanent 参与重温（祖父规则）', () => {
    const legacy = fav('legacy-old', 100)
    expect(legacy.triageStatus).toBeUndefined()
    expect(selectStaleFavorites([legacy], [], NOW).map((i) => i.siteId)).toEqual(['legacy-old'])
  })
})

describe('本机 + 云端 visits 合并（2026-11-16，第 90 轮）', () => {
  /** 云端一条访问：{ siteId, at }（GET /api/me/visits 的形状） */
  function cloud(siteId: string, daysAgo: number): HubVisitItem {
    return {
      id: 1,
      siteId,
      at: NOW - daysAgo * DAY_MS,
      site: { id: siteId, title: `站点 ${siteId}`, url: `https://example.com/${siteId}`, description: null },
    }
  }

  it('云端较新胜出：另一台设备上 10 天前打开过，本机 100 天前打开过，不再算旧', () => {
    const local = [{ id: 'a', visitedAt: NOW - 100 * DAY_MS }]
    const merged = mergeVisits(local, [cloud('a', 10)])
    // 下游取最新一次：云端 10 天前胜出
    expect(latestVisitsById(merged).get('a')).toBe(NOW - 10 * DAY_MS)
    // 只喂本机时会误判为旧（100 天 > 90 天）；合并后不再是旧收藏
    expect(selectStaleFavorites([fav('a', 200)], local, NOW).map((i) => i.siteId)).toEqual(['a'])
    expect(selectStaleFavorites([fav('a', 200)], merged, NOW)).toEqual([])
    expect(selectDailyResurface([fav('a', 200)], merged, NOW)).toEqual([])
  })

  it('本机较新胜出：云端 100 天前、本机 10 天前，取本机', () => {
    const local = [{ id: 'a', visitedAt: NOW - 10 * DAY_MS }]
    const merged = mergeVisits(local, [cloud('a', 100)])
    expect(latestVisitsById(merged).get('a')).toBe(NOW - 10 * DAY_MS)
    expect(selectStaleFavorites([fav('a', 200)], merged, NOW)).toEqual([])
  })

  it('云端取不到（null）时回落本机-only：绝不把 null 当空数组', () => {
    const local = [{ id: 'a', visitedAt: NOW - 100 * DAY_MS }]
    // null 必须原样保留本机记录——若当成空数组拼进去，「取不到」会被算成
    // 「没打开过」，误判比接线前更严重（本机 100 天前的记录也会被丢掉）。
    const merged = mergeVisits(local, null)
    expect(merged).toEqual(local)
    expect(selectStaleFavorites([fav('a', 200)], merged, NOW).map((i) => i.siteId)).toEqual(['a'])
    // 云端确实没有记录（空数组）时同样只剩本机记录，判定与 null 一致
    expect(mergeVisits(local, [])).toEqual(local)
    // 两路都空：只按收藏时间算旧
    expect(mergeVisits([], null)).toEqual([])
  })

  it('云端形状映射：{siteId, at} → {id, visitedAt}，不丢字段、不改时间', () => {
    expect(toResurfaceVisits([cloud('a', 5), cloud('b', 20)])).toEqual([
      { id: 'a', visitedAt: NOW - 5 * DAY_MS },
      { id: 'b', visitedAt: NOW - 20 * DAY_MS },
    ])
    expect(toResurfaceVisits([])).toEqual([])
  })
})
