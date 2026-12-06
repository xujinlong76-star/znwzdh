/**
 * resolveLevelFromXp 单元测试（零 DOM 依赖，纯逻辑）。
 *
 * 数据源：lib/growth.ts 的 LEVELS（apps/web-overlay/src/lib/growth.ts:190-206，
 * 16 级；Lv.2=60、Lv.3=180，满级 Lv.16=16000）。审计线核查表附录 A 以代码实查
 * 确立 levelConfigs.json 在 main（d8bf8eaf）中不存在，真实单一数据源是 LEVELS
 *（~/workspace/verify-logs/me-consistency-1130/audit-checklist.md）。
 *
 * 阶梯口径说明（与第五份规格的冲突点，按紧急纠正裁决）：
 * 第五份规格的断言基于 10 级新阶梯（Lv.2=30、Lv.3=100、满级 Lv.10=4800，
 * 头衔 萌新小猫 / 极光小猫 / 星河小猫），与 LEVELS 的真实阈值矛盾，故不采用：
 * 30 XP 在 LEVELS 下仍为 Lv.1（Lv.2 门槛 60），100 XP 仍为 Lv.2（Lv.3 门槛 180），
 * 4800/9999 XP 在 LEVELS 下为 Lv.10「鱼干品鉴师」/ Lv.13「云端长老猫」（非满级，
 * 满级为 Lv.16「导航守护神猫」16000 XP）。本文件断言按 LEVELS 真实阈值编写，
 * 边界结构与第五份规格一一对应（起步边界 / 临界值与中间态 / 精准踩阈值 /
 * 满级前 1 XP / 满级与超额溢出 / 负数兜底），progressPct 仍为规格累计口径
 * currentXp / next.requiredXp。safeXp 防御微调已落地（负数兜底为 Lv.1 / 0%）。
 */
import { describe, expect, it } from 'vitest'
import { resolveLevelFromXp } from '@/components/overview/overview.types'

describe('resolveLevelFromXp（16 级阶梯：Lv.2=60、Lv.3=180、满级 Lv.16=16000）', () => {
  it('Lv.1 起步边界：0 XP → Lv.1，下一级 2，剩余 60，进度 0', () => {
    const r = resolveLevelFromXp(0)
    expect(r.currentLevel.level).toBe(1)
    expect(r.currentLevel.title).toBe('初来乍到小奶猫')
    expect(r.nextLevel?.level).toBe(2)
    expect(r.remainingXp).toBe(60)
    expect(r.progressPct).toBe(0)
  })

  it('Lv.1 满级前 1 XP：59 XP → Lv.1，下一级 2，剩余 1，进度 98（round(59/60*100)）', () => {
    const r = resolveLevelFromXp(59)
    expect(r.currentLevel.level).toBe(1)
    expect(r.nextLevel?.level).toBe(2)
    expect(r.remainingXp).toBe(1)
    expect(r.progressPct).toBe(98)
  })

  it('Lv.2 临界值：60 XP → Lv.2「好奇小猫」，下一级 3「探险小猫」，剩余 120，进度 33', () => {
    const r = resolveLevelFromXp(60)
    expect(r.currentLevel.level).toBe(2)
    expect(r.currentLevel.title).toBe('好奇小猫')
    expect(r.nextLevel?.level).toBe(3)
    expect(r.nextLevel?.title).toBe('探险小猫')
    expect(r.remainingXp).toBe(120)
    expect(r.progressPct).toBe(33)
  })

  it('Lv.2 典型中间态：85 XP → Lv.2，下一级 3，剩余 95，进度 47（round(85/180*100)）', () => {
    const r = resolveLevelFromXp(85)
    expect(r.currentLevel.level).toBe(2)
    expect(r.nextLevel?.level).toBe(3)
    expect(r.remainingXp).toBe(95)
    expect(r.progressPct).toBe(47)
  })

  it('精准踩中 Lv.3 阈值：180 XP → Lv.3「探险小猫」，下一级 4，剩余 180，进度 50', () => {
    const r = resolveLevelFromXp(180)
    expect(r.currentLevel.level).toBe(3)
    expect(r.currentLevel.title).toBe('探险小猫')
    expect(r.nextLevel?.level).toBe(4)
    expect(r.remainingXp).toBe(180)
    expect(r.progressPct).toBe(50)
  })

  it('Lv.15 满级前 1 XP 边界：15999 XP → Lv.15「银河放牧猫」，下一级 16，剩余 1，进度 100', () => {
    const r = resolveLevelFromXp(15999)
    expect(r.currentLevel.level).toBe(15)
    expect(r.currentLevel.title).toBe('银河放牧猫')
    expect(r.nextLevel?.level).toBe(16)
    expect(r.remainingXp).toBe(1)
    expect(r.progressPct).toBe(100)
  })

  it('Lv.16 满级边界与超额溢出：16000 与 99999 XP 均 → Lv.16「导航守护神猫」，nextLevel null，剩余 0，进度 100', () => {
    for (const xp of [16000, 99999]) {
      const r = resolveLevelFromXp(xp)
      expect(r.currentLevel.level).toBe(16)
      expect(r.currentLevel.title).toBe('导航守护神猫')
      expect(r.nextLevel).toBeNull()
      expect(r.remainingXp).toBe(0)
      expect(r.progressPct).toBe(100)
    }
  })

  it('防御性兜底：-5 XP → Lv.1，进度 0，剩余 60', () => {
    const r = resolveLevelFromXp(-5)
    expect(r.currentLevel.level).toBe(1)
    expect(r.progressPct).toBe(0)
    expect(r.remainingXp).toBe(60)
  })
})
