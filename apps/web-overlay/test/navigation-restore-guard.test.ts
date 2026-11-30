/**
 * CS-P0-01 回归：navigation/restore 不许把 392 站写回 55 站陈旧默认。
 *
 * 事故形态（2026-11-30 扫描）：restore 路由以 navigation-default.json
 *（13 分类 / 55 站）覆盖 navigation.json（14 分类 / 392 站），check-default
 * 只验数组不验条数。本文件钉住三道防线：
 * 1. 守卫纯函数：陈旧默认拒绝、等量放行、90% 边界正确；
 * 2. 数据：默认文件已同步到 392 站，与当前站表一致，恢复是无损操作；
 * 3. 路由源码：restore 确实调了守卫并返回 409，check-default 确实上报条数。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  countNavigationCategories,
  countNavigationHrefs,
  evaluateNavigationRestore,
  NAVIGATION_RESTORE_KEEP_RATIO,
} from '../src/lib/navigation-restore-guard'

const ROOT = join(import.meta.dirname, '..')
const NAV_PATH = join(ROOT, 'src/navsphere/content/navigation.json')
const DEFAULT_PATH = join(ROOT, 'src/navsphere/content/navigation-default.json')
const RESTORE_ROUTE = join(ROOT, 'src/app/api/navigation/restore/route.ts')
const CHECK_ROUTE = join(ROOT, 'src/app/api/navigation/check-default/route.ts')

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'))
}

describe('navigation-restore-guard 纯函数', () => {
  it('保留率 90%（比中枢写路径的 80% 更严一档，见 lib 注释）', () => {
    expect(NAVIGATION_RESTORE_KEEP_RATIO).toBe(0.9)
  })

  it('陈旧默认 55 vs 当前 392：拒绝，下限为 353', () => {
    const verdict = evaluateNavigationRestore(392, 55)
    expect(verdict).not.toBeNull()
    expect(verdict).toEqual({ currentCount: 392, defaultCount: 55, minimumAllowed: 353 })
  })

  it('90% 边界：353 放行，352 拒绝', () => {
    expect(evaluateNavigationRestore(392, 353)).toBeNull()
    expect(evaluateNavigationRestore(392, 352)).not.toBeNull()
  })

  it('等量与增量放行', () => {
    expect(evaluateNavigationRestore(392, 392)).toBeNull()
    expect(evaluateNavigationRestore(392, 400)).toBeNull()
  })

  it('当前站数为 0（文件不可读）时不比对，交给路由的恢复场景分支', () => {
    expect(evaluateNavigationRestore(0, 55)).toBeNull()
  })

  it('计数口径：顶级 items + 二级 items 的 href 数', () => {
    const doc = {
      navigationItems: [
        { id: 'a', items: [{ href: 'https://a.example' }, { title: '无 href' }], subCategories: [] },
        {
          id: 'b',
          items: [],
          subCategories: [
            { id: 'b1', items: [{ href: 'https://b1.example' }, { href: 'https://b2.example' }] },
            { id: 'b2', items: [] },
          ],
        },
      ],
    }
    expect(countNavigationHrefs(doc)).toBe(3)
    expect(countNavigationCategories(doc)).toBe(4)
    expect(countNavigationHrefs(null)).toBe(0)
    expect(countNavigationHrefs({})).toBe(0)
  })
})

describe('默认文件已同步到当前站表（恢复是无损操作）', () => {
  it('navigation-default.json 与 navigation.json 站数一致，均为 392', () => {
    const nav = readJson(NAV_PATH)
    const def = readJson(DEFAULT_PATH)
    expect(countNavigationHrefs(nav)).toBe(392)
    expect(countNavigationHrefs(def)).toBe(392)
    expect(countNavigationCategories(def)).toBe(71) // 14 一级 + 57 二级
  })

  it('默认文件内容与当前站表逐站一致（不是只数对了）', () => {
    expect(readJson(DEFAULT_PATH)).toEqual(readJson(NAV_PATH))
  })

  it('断言 restore 后站数不低于恢复前 90%（按当前两份文件实测）', () => {
    const before = countNavigationHrefs(readJson(NAV_PATH))
    const after = countNavigationHrefs(readJson(DEFAULT_PATH))
    expect(after).toBeGreaterThanOrEqual(Math.ceil(before * NAVIGATION_RESTORE_KEEP_RATIO))
    expect(evaluateNavigationRestore(before, after)).toBeNull()
  })
})

describe('路由源码已接守卫（结构守卫：防后人把比对删了）', () => {
  it('restore 路由调守卫、陈旧默认返回 409 + 错误码', () => {
    expect(existsSync(RESTORE_ROUTE)).toBe(true)
    const src = readFileSync(RESTORE_ROUTE, 'utf8')
    expect(src).toContain('evaluateNavigationRestore')
    expect(src).toContain('countNavigationHrefs')
    expect(src).toContain('navigation_restore_shrink_blocked')
    expect(src).toContain("status: 409")
    expect(src).toContain("src/navsphere/content/navigation.json")
  })

  it('check-default 上报条数口径与是否会被拦下', () => {
    expect(existsSync(CHECK_ROUTE)).toBe(true)
    const src = readFileSync(CHECK_ROUTE, 'utf8')
    expect(src).toContain('hrefCount')
    expect(src).toContain('currentHrefCount')
    expect(src).toContain('restoreBlocked')
    expect(src).toContain('minimumAllowed')
  })
})
