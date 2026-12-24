/**
 * 别名 301 守卫（线200 §2.1 无条件先行切片，2026-12-25）。
 *
 * 旧分类 slug 的 301 真机制是 lib/seo/category-match.ts 的
 * CATEGORY_SLUG_ALIASES 别名表（经 category-url.ts:categoryAliasRedirect
 * → 页面 permanentRedirect），legacyTitles 只作旧标题展示、不能替代。
 * 本守卫对每条别名断言：resolveCategoryAliasRef(旧 slug) 落到现行
 * slug、目标 slug 在注册表快照中真实存在、别名键本身不是现行 slug
 * （防自指/死链/把现行 slug 误登记成别名）。后续一切薄叶合并动作
 * 新增的别名自动被本守卫覆盖，先于合并落地作安全网。
 */
import { describe, expect, it } from 'vitest'
import {
  CATEGORY_SLUG_ALIASES,
  resolveCategoryAliasRef,
} from '../src/lib/seo/category-match'
import { REGISTRY_BY_SLUG_SNAPSHOT } from '@/lib/category-registry-snapshot'

describe('CATEGORY_SLUG_ALIASES 别名 301 守卫', () => {
  const entries = Object.entries(CATEGORY_SLUG_ALIASES)

  it('别名表非空（守卫不空转）', () => {
    expect(entries.length).toBeGreaterThan(0)
  })

  it('每条别名 resolve 到其现行 slug（含 reg- 前缀形态）', () => {
    for (const [legacy, current] of entries) {
      expect(resolveCategoryAliasRef(legacy), `别名 ${legacy}`).toBe(current)
      expect(resolveCategoryAliasRef(`reg-${legacy}`), `别名 reg-${legacy}`).toBe(
        current,
      )
    }
  })

  it('每条别名的目标 slug 在注册表快照中存在', () => {
    for (const [legacy, current] of entries) {
      expect(
        REGISTRY_BY_SLUG_SNAPSHOT.has(current),
        `别名 ${legacy} → ${current} 目标不在注册表快照`,
      ).toBe(true)
    }
  })

  it('别名键不是现行 slug（防自指/误登记）', () => {
    for (const [legacy, current] of entries) {
      expect(
        REGISTRY_BY_SLUG_SNAPSHOT.has(legacy),
        `别名键 ${legacy} 本身是现行 slug`,
      ).toBe(false)
      expect(legacy).not.toBe(current)
    }
  })

  it('目标 slug 不再是另一条别名的键（无别名链，301 一跳到位）', () => {
    for (const [legacy, current] of entries) {
      expect(
        Object.hasOwn(CATEGORY_SLUG_ALIASES, current),
        `别名 ${legacy} → ${current} 形成别名链`,
      ).toBe(false)
      expect(resolveCategoryAliasRef(current)).toBe(current)
    }
  })
})
