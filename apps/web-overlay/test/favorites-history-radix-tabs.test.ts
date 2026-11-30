/**
 * W5-01 / W5-02：/favorites 与 /me/history 的手写 tablist 改 Radix Tabs。
 *
 * 环境：仓库 vitest 是 node 环境、无 jsdom / @testing-library——组件挂载
 * 测不了（见 handoff-card.test.ts 同款说明），键盘交互走源码守卫体例：
 *  - 两页都用 @/components/ui/tabs 的 Radix 原语（与 /hot 同范式），不再手写
 *    role="tablist" / role="tab" / aria-selected / onClick；
 *  - 方向键切换与 roving tabindex 由 Radix TabsList 内的 RovingFocusGroup
 *    接管：触发器上没有任何手写 onKeyDown / tabIndex，行为来自已安装的
 *    @radix-ui/react-tabs（apps/web/package.json ^1.1.1）；
 *  - 每个视图恰好一个 TabsContent（同 value 多 Content 会出重复 id，
 *    故 history 页把 visits 块整体移到了 searches 块之后，各成一个 Content）；
 *  - 切换时的副作用（favorites 的星标计数复位、history 的清武装）仍在
 *    onValueChange 回调里，点击与方向键切换都走同一条路。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 定位并读取 overlay 里的文件；镜像副本（apps/web/test）不会被误当成源 */
function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel + '（候选：' + candidates.join(' | ') + '）')
  return readFileSync(hit, 'utf8')
}

/** 去掉块注释与行注释：守卫断言的是「代码真的用了」，不是「注释里提到了」 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '$1')
}

const favorites = stripComments(overlaySource('src/app/favorites/page.tsx'))
const history = stripComments(overlaySource('src/app/me/history/page.tsx'))

/** 取 <TabsList …> … </TabsList> 之间的触发器区 */
function tabsListInner(src: string): string {
  const start = src.indexOf('<TabsList')
  const end = src.indexOf('</TabsList>', start)
  expect(start, '找不到 <TabsList').toBeGreaterThanOrEqual(0)
  expect(end, '找不到 </TabsList>').toBeGreaterThanOrEqual(0)
  return src.slice(start, end)
}

function count(src: string, sub: string): number {
  return src.split(sub).length - 1
}

describe('W5-01 /favorites：手写 tablist 已换成 Radix Tabs', () => {
  it('import Radix 原语（与 /hot 同范式），不再手写 tab 语义', () => {
    expect(favorites).toContain("from '@/components/ui/tabs'")
    expect(favorites).toContain('<Tabs value={activeView} onValueChange={handleViewChange}>')
    expect(favorites).toContain('<TabsList')
    expect(favorites).toContain('aria-label="收藏工作区视图"')
    expect(favorites).not.toContain('role="tablist"')
    expect(favorites).not.toContain('role="tab"')
    expect(favorites).not.toContain('aria-selected=')
  })

  it('触发器区无手写键盘逻辑：无 onKeyDown、无 roving tabIndex，方向键由 Radix 接管', () => {
    const inner = tabsListInner(favorites)
    expect(inner).toContain('<TabsTrigger')
    expect(inner).not.toContain('onKeyDown')
    expect(inner).not.toContain('tabIndex')
    expect(inner).not.toContain('onClick')
  })

  it('四个视图各恰好一个 TabsContent（sites / plugins / annotations / public）', () => {
    for (const value of ['sites', 'plugins', 'annotations', 'public']) {
      expect(count(favorites, `<TabsContent value="${value}"`), `TabsContent ${value}`).toBe(1)
    }
  })

  it('切视图副作用仍在 onValueChange 里（星标计数复位；?view= 同步仍由监听 activeView 的 effect 写回）', () => {
    expect(favorites).toContain("if (view === 'plugins') setStarredCountLoaded(false)")
    expect(favorites).toContain('view: activeView,')
  })
})

describe('W5-02 /me/history：手写 tablist 已换成 Radix Tabs', () => {
  it('import Radix 原语（与 /hot 同范式），不再手写 tab 语义', () => {
    expect(history).toContain("from '@/components/ui/tabs'")
    expect(history).toContain('<Tabs value={tab} onValueChange={handleTabChange}>')
    expect(history).toContain('<TabsList')
    expect(history).toContain('aria-label="历史类型"')
    expect(history).not.toContain('role="tablist"')
    expect(history).not.toContain('role="tab"')
    expect(history).not.toContain('aria-selected=')
  })

  it('触发器区无手写键盘逻辑：无 onKeyDown、无 roving tabIndex，方向键由 Radix 接管', () => {
    const inner = tabsListInner(history)
    expect(inner).toContain('<TabsTrigger')
    expect(inner).not.toContain('onKeyDown')
    expect(inner).not.toContain('tabIndex')
    expect(inner).not.toContain('onClick')
  })

  it('两个面板各恰好一个 TabsContent（searches / visits），无重复 id', () => {
    expect(count(history, '<TabsContent value="searches"')).toBe(1)
    expect(count(history, '<TabsContent value="visits"')).toBe(1)
  })

  it('切 tab 清武装仍在 onValueChange 里（U-145 / A2 / U-400 / 访问侧）', () => {
    expect(history).toContain('setConfirmDeleteId(null)')
    expect(history).toContain('setConfirmClear(false)')
    expect(history).toContain('setConfirmCleanZero(false)')
    expect(history).toContain('setConfirmClearVisits(false)')
    expect(history).toContain("setTab(next as 'searches' | 'visits')")
  })

  it('视图无关段（no-identity / 匿名提示）在两个 Content 之外，两 tab 下都可见', () => {
    const searchesAt = history.indexOf('<TabsContent value="searches"')
    const visitsAt = history.indexOf('<TabsContent value="visits"')
    const noIdentityAt = history.indexOf("{state === 'no-identity' && (")
    const anonAt = history.indexOf("identity.startsWith('anon-')")
    expect(noIdentityAt).toBeGreaterThanOrEqual(0)
    expect(anonAt).toBeGreaterThanOrEqual(0)
    expect(noIdentityAt).toBeLessThan(searchesAt)
    expect(anonAt).toBeLessThan(searchesAt)
    expect(noIdentityAt).toBeLessThan(visitsAt)
    expect(anonAt).toBeLessThan(visitsAt)
  })
})
