import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  describeAnonymousWatchlistNote,
  WATCHLIST_CLEAR_TIERS,
  WATCHLIST_PRIVACY_ANCHOR,
} from '../src/lib/watchlist-sync-copy'

/**
 * 追剧 C1 文案守卫（209 单 C 前半 / 291 C1 派单包，2026-12-24）：
 *  - 清除四档不混：清本机（下次同步拉回）/ 清云端追剧（其它设备变空、
 *    离线改动不再上传、清除前先导出）/ 清全部个性化（逐项列）/ 注销；
 *  - 隐私三锚点（/privacy、/me/data、/me/watchlist）同文：三页共用
 *    WATCHLIST_PRIVACY_ANCHOR 同一常量，任一页改字或漏挂即红；
 *  - 未登录明示「仅本机」；
 *  - 禁断言集数：无真实证据不写「更新至 N 集 / 已更 / 今日更新」。
 * 先红证据：实施前清单页无清除/仅本机文案、privacy 无追剧锚点，
 * 本文件断言必红（真实旧缺口，209 缺口 2 客户端半）。
 */

const here = dirname(fileURLToPath(import.meta.url))
const readSrc = (rel: string) => readFileSync(join(here, '..', 'src', rel), 'utf8')

describe('追剧清除文案四档不混', () => {
  it('四档齐全且顺序为本机→云端→全部个性化→注销', () => {
    expect(WATCHLIST_CLEAR_TIERS.map((t) => t.id)).toEqual(['local', 'cloud', 'all', 'account'])
    for (const tier of WATCHLIST_CLEAR_TIERS) {
      expect(tier.title.length).toBeGreaterThan(0)
      expect(tier.body.length).toBeGreaterThan(0)
    }
  })

  it('清本机：明说云端还在、下次同步会拉回', () => {
    const local = WATCHLIST_CLEAR_TIERS.find((t) => t.id === 'local')!
    expect(local.body).toContain('下次同步')
    expect(local.body).toContain('拉回')
    expect(local.body).toContain('云端')
  })

  it('清云端追剧：其它设备变空、离线改动不再上传、清除前先导出', () => {
    const cloud = WATCHLIST_CLEAR_TIERS.find((t) => t.id === 'cloud')!
    expect(cloud.body).toContain('其它设备')
    expect(cloud.body).toContain('先导出')
    expect(cloud.body).toContain('离线')
    expect(cloud.body).toContain('不再上传')
  })

  it('清全部个性化：逐项列收藏+追剧+历史+画像+偏好', () => {
    const all = WATCHLIST_CLEAR_TIERS.find((t) => t.id === 'all')!
    for (const word of ['收藏', '追剧', '历史', '画像', '偏好']) {
      expect(all.body).toContain(word)
    }
  })

  it('注销：明说账号本身一并删除，与清数据分开', () => {
    const account = WATCHLIST_CLEAR_TIERS.find((t) => t.id === 'account')!
    expect(account.title).toContain('注销')
    expect(account.body).toContain('账号')
  })
})

describe('追剧隐私三锚点同文', () => {
  it('锚点文案：服务端明文字段+字段清单+与 E2EE 金库二分+导出含 watchEntries', () => {
    for (const word of ['明文字段', '剧名', '平台', '集数', '节奏', 'E2EE', 'watchEntries', '导出']) {
      expect(WATCHLIST_PRIVACY_ANCHOR).toContain(word)
    }
  })

  it('三页共用同一锚点常量（同文由构造保证）', () => {
    for (const page of ['app/privacy/page.tsx', 'app/me/data/page.tsx', 'app/me/watchlist/page.tsx']) {
      const src = readSrc(page)
      expect(src, page).toContain('WATCHLIST_PRIVACY_ANCHOR')
      expect(src, page).toContain('watchlist-sync-copy')
    }
  })

  it('未登录明示仅本机', () => {
    expect(describeAnonymousWatchlistNote()).toContain('仅本机')
  })

  it('清单页挂四档且云端清除未开放时明示暂未开放（禁假功能）', () => {
    const src = readSrc('app/me/watchlist/page.tsx')
    expect(src).toContain('WATCHLIST_CLEAR_TIERS')
    expect(src).toContain('暂未开放')
  })
})

describe('禁断言集数红线', () => {
  it('新文案无「更新至 N 集/已更/今日更新」式断言', () => {
    const banned = /更新至\s*(第\s*)?\d+\s*集|已更\s*\d|今日更新|已更新至/
    const allCopy = [
      WATCHLIST_PRIVACY_ANCHOR,
      describeAnonymousWatchlistNote(),
      ...WATCHLIST_CLEAR_TIERS.flatMap((t) => [t.title, t.body]),
    ].join('\n')
    expect(allCopy).not.toMatch(banned)
    expect(readSrc('lib/watchlist-sync-copy.ts')).not.toMatch(banned)
  })
})
