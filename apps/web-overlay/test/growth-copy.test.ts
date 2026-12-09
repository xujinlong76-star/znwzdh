/**
 * /me/growth 数据层单测（A 线：growth.types / levelConfigs.json / growthCopy）。
 *
 * 事实来源（唯一）：d8bf8eaf 的 apps/web-overlay/src/lib/growth.ts ——
 * LEVELS（:190-207，16 级）与 LEVEL_UNLOCK_HINTS（:224-316，Lv.2–16）。
 * 下方 EXPECTED_LEVELS 是实施线亲手从 growth.ts:190-207 逐条抄录核对的期望值。
 *
 * 订正（REPORT.md §五比对值有 1 处出入，以文件原文为准）：
 * 侦察报告把 Lv.6 写成「疾风小猫」，growth.ts:195 原文为「云端漫游猫」/950。
 * 其余 15 级的头衔/阈值与报告 §五一致。
 *
 * 推导规则（逐级依据 LEVEL_UNLOCK_HINTS 的 perks 实质内容，三槽位归一）：
 * - titleUnlock：`解锁「{title}」头衔`（与 formatLevelPerks 第一槽同公式）。
 * - badge：perks 中的视觉物件 + 形态，统一 8 字（渲染后「解锁 + 徽标」= 10 字）。
 *   逐级来源：Lv.2 配饰槽位；Lv.3 猫爪三阶印记；Lv.4 猫爪 4 枚圆满 + 铃铛挂饰；
 *   Lv.5 铃铛阶段 + 深色徽章框；Lv.6 第 2 枚铃铛印记 + 云端；Lv.7 铃铛三阶 + 星空；
 *   Lv.8 铃铛圆满 + 传说；Lv.9 鱼干阶段金色徽记；Lv.10 第 2 枚鱼干印记 + 品鉴；
 *   Lv.11 第 3 枚鱼干印记 + 垂钓；Lv.12 鱼干 4 枚圆满 + 月光；Lv.13 猫冠阶段 + 长老；
 *   Lv.14 第 2 枚猫冠印记 + 星图；Lv.15 猫冠三阶 + 银河；Lv.16 4 枚满阶猫冠 + 守护王冠。
 * - catAction：perks 中的互动能力，统一「解锁」开头、10 字。
 *   逐级来源：Lv.3「开启小猫互动彩蛋动作」（「开启」归一为「解锁」）；其余各级
 *   按 perks 实质（配饰/摇铃/夜行/漫游/领航/传说/戏水/品鉴/垂钓/守夜/长老/
 *   绘图/放牧/守护）补互动动作；Lv.1 在 LEVEL_UNLOCK_HINTS 中无记录，按同一
 *   公式新增推导（猫爪一阶基础徽标 / 解锁小猫眨眼问候动作），不含规格五的头衔/阈值。
 * - 分叉文案一律不搬：LEVEL_UNLOCK_HINTS 同一记录内 summary 与 perks 分叉
 *   （如 Lv.3 summary「探索者主题色徽标」perks 只字未提），JSON 与渲染输出中
 *   均不得出现该文案（见下方「无分叉文案」断言）。
 *
 * badgeTier / themeAccent 映射（规格五四档扩展到 16 级）：
 * Lv.1–3 paw-1/2/3（猫爪基础）；Lv.4–5 bronze/silver（探索器物）；
 * Lv.6–9 glow-wind/glow-star/gold/aurora（流光动效，风/星/金/极光递进）；
 * Lv.10–13 gold-animated/gold-aurora/aurora-animated/crown-gold（金阶/极光动效档）；
 * Lv.14–16 legendary-star/galaxy/crown（典藏王冠档递进）。themeAccent 均为合法 hex。
 *
 * 长度口径：以 JS 字符串长度计（含「」），硬约束每条 ≤14 字，目标 10–11 字。
 * 唯二超目标的是 Lv.1 与 Lv.16 的 titleUnlock（13 / 12 字），因头衔字数固定
 * （初来乍到小奶猫 7 字、导航守护神猫 6 字），不得为凑字数改头衔，下方断言显式锁定。
 */
import { describe, expect, it } from 'vitest'
import levelConfigs from '../src/config/levelConfigs.json'
import {
  formatLevelPerks,
  formatQuickUpgradeCta,
  formatSyncBadge,
  formatTaskXp,
} from '../src/lib/growthCopy'
import type { LevelConfig } from '../src/lib/growth.types'

const configs: LevelConfig[] = levelConfigs

/** 亲手从 growth.ts:190-207 抄录的 LEVELS 期望值（level, title, requiredXp）。 */
const EXPECTED_LEVELS: ReadonlyArray<readonly [number, string, number]> = [
  [1, '初来乍到小奶猫', 0],
  [2, '好奇小猫', 60],
  [3, '探险小猫', 180],
  [4, '铃铛收藏家', 360],
  [5, '夜行捕手', 600],
  [6, '云端漫游猫', 950],
  [7, '星空领航猫', 1400],
  [8, '传说大猫猫', 2000],
  [9, '浅滩试水猫', 2900],
  [10, '鱼干品鉴师', 4000],
  [11, '深海垂钓猫', 5300],
  [12, '月光守夜猫', 6800],
  [13, '云端长老猫', 8500],
  [14, '星图绘制者', 10500],
  [15, '银河放牧猫', 13000],
  [16, '导航守护神猫', 16000],
]

describe('formatLevelPerks', () => {
  it('以 levelConfigs.json 的真实 Lv.3 配置为输入，三槽位齐全', () => {
    const lv3 = configs.find((c) => c.level === 3)
    expect(lv3).toBeDefined()
    expect(formatLevelPerks(lv3!)).toEqual([
      '解锁「探险小猫」头衔',
      '解锁猫爪三阶主题徽标',
      '解锁小猫彩蛋互动动作',
    ])
  })

  it('catAction 未以「解锁」开头时补前缀、已开头时不重复', () => {
    const base: LevelConfig = {
      level: 3,
      title: '探险小猫',
      requiredXp: 180,
      badgeTier: 'paw-3',
      themeAccent: '#E85D8A',
      rewards: { titleUnlock: '解锁「探险小猫」头衔', badge: '猫爪三阶主题徽标' },
    }
    expect(
      formatLevelPerks({ ...base, rewards: { ...base.rewards, catAction: '小猫彩蛋互动动作' } }),
    ).toEqual(['解锁「探险小猫」头衔', '解锁猫爪三阶主题徽标', '解锁小猫彩蛋互动动作'])
    expect(
      formatLevelPerks({ ...base, rewards: { ...base.rewards, catAction: '解锁小猫彩蛋互动动作' } }),
    ).toEqual(['解锁「探险小猫」头衔', '解锁猫爪三阶主题徽标', '解锁小猫彩蛋互动动作'])
  })

  it('无 catAction 时只返回头衔与徽标两条', () => {
    const noAction: LevelConfig = {
      level: 2,
      title: '好奇小猫',
      requiredXp: 60,
      badgeTier: 'paw-2',
      themeAccent: '#F27D9D',
      rewards: { titleUnlock: '解锁「好奇小猫」头衔', badge: '猫爪二阶配饰徽标' },
    }
    expect(formatLevelPerks(noAction)).toEqual(['解锁「好奇小猫」头衔', '解锁猫爪二阶配饰徽标'])
  })
})

describe('formatTaskXp', () => {
  it('×1.0 → 固定值 + breakdown null', () => {
    expect(formatTaskXp(10, 1.0)).toEqual({ primary: '+10 XP', breakdown: null })
    expect(formatTaskXp(10, 1)).toEqual({ primary: '+10 XP', breakdown: null })
  })

  it('×1.2 → 实得 Math.round(base*1.2) + 基础可追溯', () => {
    expect(formatTaskXp(10, 1.2)).toEqual({ primary: '+12 XP', breakdown: '基础 10 ×1.2' })
    expect(formatTaskXp(30, 1.2)).toEqual({ primary: '+36 XP', breakdown: '基础 30 ×1.2' })
    expect(formatTaskXp(25, 1.2)).toEqual({ primary: '+30 XP', breakdown: '基础 25 ×1.2' })
  })

  it('applyMultiplier=false → 固定值 + breakdown null（宝箱/新手/周里程碑口径）', () => {
    expect(formatTaskXp(10, 1.2, false)).toEqual({ primary: '+10 XP', breakdown: null })
    expect(formatTaskXp(40, 1.5, false)).toEqual({ primary: '+40 XP', breakdown: null })
  })

  it('倍率 ≤1 时不放大（防御分支）', () => {
    expect(formatTaskXp(10, 0.8)).toEqual({ primary: '+10 XP', breakdown: null })
  })
})

describe('formatSyncBadge', () => {
  it('空数组 → 双 null', () => {
    expect(formatSyncBadge([])).toEqual({ label: null, tooltip: null })
  })

  it('单轨 → 同步 · {轨}、tooltip 列出该轨', () => {
    expect(formatSyncBadge(['新手第2天'])).toEqual({
      label: '同步 · 新手第2天',
      tooltip: '完成此动作将同步推进：新手第2天',
    })
  })

  it('多轨 → 主轨 + +N 后缀、tooltip 列出全部轨道', () => {
    expect(formatSyncBadge(['新手第2天', '本周任务'])).toEqual({
      label: '同步 · 新手第2天 +1',
      tooltip: '完成此动作将同步推进：新手第2天、本周任务',
    })
    expect(formatSyncBadge(['新手第2天', '本周任务', '赛季进度'])).toEqual({
      label: '同步 · 新手第2天 +2',
      tooltip: '完成此动作将同步推进：新手第2天、本周任务、赛季进度',
    })
  })
})

describe('formatQuickUpgradeCta', () => {
  it('差 {N} XP 升级 · {动作} →', () => {
    expect(formatQuickUpgradeCta(15, '用 AI 找站')).toBe('差 15 XP 升级 · 用 AI 找站 →')
    expect(formatQuickUpgradeCta(1, '收藏 1 个站')).toBe('差 1 XP 升级 · 收藏 1 个站 →')
  })
})

describe('levelConfigs.json', () => {
  it('16 条记录，(level, title, requiredXp) 逐条与 main LEVELS 文件原文一致', () => {
    expect(configs).toHaveLength(16)
    for (const [level, title, requiredXp] of EXPECTED_LEVELS) {
      const record = configs.find((c) => c.level === level)
      expect(record).toBeDefined()
      expect(record!.title).toBe(title)
      expect(record!.requiredXp).toBe(requiredXp)
    }
    expect(configs.map((c) => c.level)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])
    // 阈值严格递增，Lv.1 为 0 起点
    for (let i = 1; i < configs.length; i++) {
      expect(configs[i]!.requiredXp).toBeGreaterThan(configs[i - 1]!.requiredXp)
    }
  })

  it('titleUnlock 与 title 同公式，无分叉文案', () => {
    for (const record of configs) {
      expect(record.rewards.titleUnlock).toBe(`解锁「${record.title}」头衔`)
    }
    expect(JSON.stringify(configs)).not.toContain('探索者主题色徽标')
    const allPerks = configs.flatMap((c) => formatLevelPerks(c))
    expect(allPerks.join('')).not.toContain('探索者主题色徽标')
    // badge 与 catAction 均以「解锁」渲染，不残留 perks 原文的「开启」开头
    expect(allPerks.every((p) => p.startsWith('解锁'))).toBe(true)
  })

  it('badgeTier / themeAccent：tier 逐级唯一、themeAccent 为合法 hex', () => {
    const tiers = configs.map((c) => c.badgeTier)
    expect(new Set(tiers).size).toBe(16)
    for (const record of configs) {
      expect(record.badgeTier.length).toBeGreaterThan(0)
      expect(record.themeAccent).toMatch(/^#[0-9A-Fa-f]{6}$/)
    }
  })

  it('formatLevelPerks 对全部 16 条渲染后每条 ≤14 字；46/48 条达到 10–11 字目标', () => {
    const rendered = configs.flatMap((c) => formatLevelPerks(c))
    expect(rendered).toHaveLength(48)
    for (const perk of rendered) {
      expect(perk.length).toBeLessThanOrEqual(14)
    }
    const inTarget = rendered.filter((p) => p.length >= 10 && p.length <= 11)
    expect(inTarget).toHaveLength(46)
    // 唯二超目标的均系头衔字数固定、不得改头衔凑字数：Lv.1 13 字、Lv.16 12 字
    const overTarget = rendered.filter((p) => p.length > 11)
    expect(overTarget).toEqual(['解锁「初来乍到小奶猫」头衔', '解锁「导航守护神猫」头衔'])
  })

  it('第 16 条为满级记录且无第 17 条（Lv.16 nextLevel 语义由 LevelConfig | null 表达）', () => {
    expect(configs).toHaveLength(16)
    const last = configs[15]!
    expect(last.level).toBe(16)
    expect(last.title).toBe('导航守护神猫')
    expect(last.requiredXp).toBe(16000)
    expect(configs.find((c) => c.level === 17)).toBeUndefined()
  })
})
