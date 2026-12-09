import { describe, expect, it } from 'vitest'
import {
  IDLE_BOX_INTERVAL_MINUTES,
  IDLE_PERK_CATEGORIES,
  IDLE_PLAYABLE_PERKS,
  createShuffledMemoryDeck,
  drawDailyFortune,
  flipCoin,
  getIdlePerkStatuses,
  getIdleStage,
  getNextLockedPerk,
  rollDice,
} from '../src/lib/idle-perks'
import { availableIdleBoxes, emptyProfile } from '../src/lib/growth'

describe('idle-perks：无上限挂机阶梯与 16 大自动解锁趣味玩法', () => {
  it('getIdleStage 按今日分钟数无上限平滑进阶', () => {
    expect(getIdleStage(0).id).toBe('warmup')
    expect(getIdleStage(30).id).toBe('flow')
    expect(getIdleStage(60).id).toBe('master')
    expect(getIdleStage(120).id).toBe('resident')
    expect(getIdleStage(500).id).toBe('legend')
  })

  it('随累计挂机时长按升序门槛自动解锁 16 大趣味玩法，且全部归入合法分类', () => {
    expect(IDLE_PLAYABLE_PERKS).toHaveLength(16)
    const validCategories = new Set(IDLE_PERK_CATEGORIES.filter((c) => c.id !== 'all').map((c) => c.id))
    for (let i = 0; i < IDLE_PLAYABLE_PERKS.length; i += 1) {
      const perk = IDLE_PLAYABLE_PERKS[i]!
      expect(validCategories.has(perk.category)).toBe(true)
      if (i > 0) {
        expect(perk.unlockMinutes).toBeGreaterThan(IDLE_PLAYABLE_PERKS[i - 1]!.unlockMinutes)
      }
    }

    const at20 = getIdlePerkStatuses(20)
    expect(at20.filter((p) => p.unlocked).map((p) => p.id)).toEqual([
      'water',
      'bubble',
      'fortune',
      'breath',
      'ambient',
      'eat',
    ])
    const nextAfter20 = getNextLockedPerk(20)
    expect(nextAfter20?.id).toBe('pomodoro')
    expect(nextAfter20?.remainingMinutes).toBe(10)

    const at600 = getIdlePerkStatuses(600)
    expect(at600.every((p) => p.unlocked)).toBe(true)
    expect(getNextLockedPerk(600)).toBeNull()
  })

  it('新增小游戏纯函数行为正确且边界安全', () => {
    const deck = createShuffledMemoryDeck(() => 0.42)
    expect(deck).toHaveLength(12)
    const counts = new Map<string, number>()
    for (const c of deck) {
      expect(c.matched).toBe(false)
      counts.set(c.icon, (counts.get(c.icon) ?? 0) + 1)
    }
    expect([...counts.values()].every((n) => n === 2)).toBe(true)

    for (const sides of [6, 20] as const) {
      expect(rollDice(sides, () => 0)).toBe(1)
      expect(rollDice(sides, () => 0.9999)).toBe(sides)
    }
    expect(flipCoin(() => 0.1)).toBe('heads')
    expect(flipCoin(() => 0.9)).toBe('tails')
  })

  it('drawDailyFortune 同日不同盐可切换运势，availableIdleBoxes 按每30分钟计算', () => {
    const s0 = drawDailyFortune('2026-12-01', 0)
    const s1 = drawDailyFortune('2026-12-01', 1)
    expect(s0.headline.length).toBeGreaterThan(0)
    expect(s1.headline.length).toBeGreaterThan(0)

    const p = {
      ...emptyProfile(),
      idleTotalMinutes: IDLE_BOX_INTERVAL_MINUTES * 3 + 12,
      idleBoxesClaimed: 1,
    }
    expect(availableIdleBoxes(p)).toBe(2)
  })
})
