import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  readAnonymousSnapshot,
  type LocalSnapshotStore,
} from '../src/lib/anonymous-account-snapshot'
import { FAVORITES_STORAGE_KEY } from '../src/lib/favorites-storage'
import { WATCHLIST_STORAGE_KEY } from '../src/lib/watchlist'

/**
 * P1-⑫：匿名态账号页不再只有一张登录卡。
 *
 * 三项承诺的匿名态落点（见 account-view.tsx 与 anonymous-account-sections.tsx）：
 * - 资料修改：匿名改不了云端资料，文案收起承诺（副标题按 anonymous 态换写，
 *   本机区明写「需登录后修改」），不渲染表单；
 * - 联合自检：本机部分真实可跑（runClientStorageDiagnostics，纯本机），
 *   云端部分明写需登录，绝不假装已做联合自检；
 * - 合并结果：本机数据一览是真实只读计数 +「尚未合并」状态。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

function fakeStore(entries: Record<string, string>): LocalSnapshotStore {
  return { getItem: (key: string) => entries[key] ?? null }
}

const validWatchEntry = {
  title: '测试剧',
  platformSiteId: 'nav-test',
  playUrl: 'https://example.com/play',
}

describe('readAnonymousSnapshot 本机数据快照', () => {
  it('空存储：收藏 0 条、追剧 0 部、可读', () => {
    const snap = readAnonymousSnapshot(fakeStore({}))
    expect(snap).toEqual({
      favoritesCount: 0,
      favoritesCorrupt: false,
      watchlistCount: 0,
      watchlistCorrupt: false,
      readable: true,
    })
  })

  it('有数据：只计有效条目，无效追剧条目不计入', () => {
    const snap = readAnonymousSnapshot(
      fakeStore({
        [FAVORITES_STORAGE_KEY]: JSON.stringify([{ id: 'a' }, { id: 'b' }, { id: 'c' }]),
        [WATCHLIST_STORAGE_KEY]: JSON.stringify([
          validWatchEntry,
          { ...validWatchEntry, title: '第二部' },
          { title: '缺平台与链接' },
          'not-an-object',
        ]),
      }),
    )
    expect(snap.favoritesCount).toBe(3)
    expect(snap.watchlistCount).toBe(2)
    expect(snap.favoritesCorrupt).toBe(false)
    expect(snap.watchlistCorrupt).toBe(false)
    expect(snap.readable).toBe(true)
  })

  it('收藏损坏：不伪造成 0 条，置 corrupt、计数为 null', () => {
    const snap = readAnonymousSnapshot(
      fakeStore({ [FAVORITES_STORAGE_KEY]: '{"half-written' }),
    )
    expect(snap.favoritesCorrupt).toBe(true)
    expect(snap.favoritesCount).toBeNull()
    expect(snap.watchlistCount).toBe(0)
    expect(snap.readable).toBe(true)
  })

  it('追剧清单损坏：置 corrupt、计数为 null；非数组同样 corrupt', () => {
    const badJson = readAnonymousSnapshot(
      fakeStore({ [WATCHLIST_STORAGE_KEY]: '[{broken' }),
    )
    expect(badJson.watchlistCorrupt).toBe(true)
    expect(badJson.watchlistCount).toBeNull()
    const notArray = readAnonymousSnapshot(
      fakeStore({ [WATCHLIST_STORAGE_KEY]: JSON.stringify({ title: 'x' }) }),
    )
    expect(notArray.watchlistCorrupt).toBe(true)
    expect(notArray.watchlistCount).toBeNull()
  })

  it('存储本身读不到：readable 为 false，计数为 null', () => {
    const throwing: LocalSnapshotStore = {
      getItem: () => {
        throw new Error('denied')
      },
    }
    const snap = readAnonymousSnapshot(throwing)
    expect(snap.readable).toBe(false)
    expect(snap.favoritesCount).toBeNull()
    expect(snap.watchlistCount).toBeNull()
  })
})

describe('/me/account 匿名态三项承诺落点', () => {
  it('副标题按 anonymous 态换写，不再承诺未登录可做的事', () => {
    const view = read('src/app/me/account/account-view.tsx')
    expect(view).toContain("state === 'anonymous'")
    expect(view).toContain('当前是匿名身份：先看本机数据与本机自检')
    expect(view).toContain('登录后可修改展示资料、查看合并结果并做云端联合自检')
  })

  it('匿名态渲染本机数据一览与本机自检（登录提示之后）', () => {
    const view = read('src/app/me/account/account-view.tsx')
    expect(view).toContain('AnonymousLocalSnapshot')
    expect(view).toContain('AnonymousLocalDiagnostics')
    expect(existsSync(join(ROOT, 'src/app/me/account/anonymous-account-sections.tsx'))).toBe(true)
    const sections = read('src/app/me/account/anonymous-account-sections.tsx')
    expect(sections).toContain('本机数据一览')
    expect(sections).toContain('尚未合并')
    expect(sections).toContain('需登录后修改')
    expect(sections).toContain('本机自检')
    expect(sections).toContain('云端联合自检需登录后进行')
    expect(sections).toContain('runClientStorageDiagnostics')
  })

  it('匿名态不调云端接口、不渲染资料表单', () => {
    const sections = read('src/app/me/account/anonymous-account-sections.tsx')
    expect(sections).not.toContain('/api/me/diagnostics')
    expect(sections).not.toContain('/api/me/profile')
    expect(sections).not.toContain('account-username')
    expect(sections).not.toContain('saveProfile')
  })

  it('登录态自检结果列表与匿名态共用同一份渲染', () => {
    const view = read('src/app/me/account/account-view.tsx')
    expect(view).toContain('DiagnosticCheckList')
    expect(view).toContain('<DiagnosticCheckList checks={diagChecks} repaired={diagRepaired} />')
  })
})
