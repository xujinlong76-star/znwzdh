/**
 * GrowthHeroBar 契约单测（B 线）+ page.tsx 横幅移除（P0-3）守卫。
 *
 * 本仓库 vitest 是 node 环境、无 jsdom / Testing Library（见
 * skin-picker.test.ts 文件头：根 vitest.config.ts environment:"node"，
 * 根与 overlay 的 package.json 均无 jsdom / happy-dom /
 * @testing-library/react），组件无法渲染挂载；交互与渲染分支按仓库既有
 * 约定用源码守卫覆盖，纯函数与数值口径直接测真函数/真配置。
 * 视觉验证（1280×800 首屏、切 Tab 折叠态）不在本线范围，须组装线挂载后
 * 由 E2E/浏览器线实测。
 *
 * 事实来源（唯一）：A 线交付的 apps/web-overlay/src/lib/growth.types.ts、
 * src/lib/growthCopy.ts、src/config/levelConfigs.json（16 级，按 main
 * LEVELS 重推导，Lv.6 云端漫游猫/950；Lv.16 导航守护神猫/16000 为满级）。
 *
 * 裁决口径（最终裁决，已定）：
 * - 进度为累计口径：progressPct = currentXp / nextLevel.requiredXp；
 *   成长页现为段内口径，此处改动仅展示层，growth.ts 结算不动。
 * - 任务奖励固定、不吃倍率；倍率只放大使用类经验与专注浏览——Hero 内
 *   不得出现“任务实得 = 基础 × 倍率”的数字；专注达成态 +{focusRewardXp} XP
 *   由组装线按真实倍率计算传入，不得写死 +36。
 * - 精简态为 56px 单行条（h-14；64px 为上限、56px 为目标形态）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import levelConfigs from '../src/config/levelConfigs.json'
import { formatLevelPerks, formatQuickUpgradeCta } from '../src/lib/growthCopy'
import type { LevelConfig } from '../src/lib/growth.types'

const configs: LevelConfig[] = levelConfigs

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
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

const HERO = read('src/components/growth/GrowthHeroBar.tsx')
const PAGE = read('src/app/me/growth/page.tsx')

/** 与组件内同一公式：累计口径，满级（nextLevel null）为 100。 */
function progressPct(currentXp: number, nextLevel: LevelConfig | null): number {
  return nextLevel ? Math.min(100, Math.round((currentXp / nextLevel.requiredXp) * 100)) : 100
}

describe('GrowthHeroBar 契约（B 线）', () => {
  it('data-testid 齐全：完整态 growth-hero-bar、精简态 growth-hero-compact', () => {
    expect(HERO).toContain('data-testid="growth-hero-bar"')
    expect(HERO).toContain('data-testid="growth-hero-compact"')
  })

  it('精简态为 56px 单行条（h-14；64px 为上限、56px 为目标形态）', () => {
    const compact = HERO.slice(HERO.indexOf('growth-hero-compact') - 200, HERO.indexOf('growth-hero-compact') + 200)
    expect(compact).toContain('h-14')
    expect(compact).not.toContain('h-16')
  })

  it('nextLevel 为 LevelConfig | null；Lv.16 满级时为 MAX 态且隐藏权益预览与临门 CTA', () => {
    expect(HERO).toContain('nextLevel: LevelConfig | null')
    // 满级：进度 100、remainingXp 0、MAX 文案；权益 Popover 与临门 CTA 均以 nextLevel 非空为条件
    expect(HERO).toContain('MAX · ${currentXp} XP')
    expect(HERO).toContain('已满级 · Lv.16')
    expect(HERO).toContain('{nextLevel && (')
    expect(HERO).toContain('nextLevel !== null && remainingXp > 0')
  })

  it('进度为累计口径 currentXp / nextLevel.requiredXp；不得用段内口径', () => {
    expect(HERO).toContain('(currentXp / nextLevel.requiredXp) * 100')
    expect(HERO).not.toContain('currentXp - currentLevel.requiredXp')
    expect(HERO).not.toContain('(currentXp - ')
  })

  it('权益只经 formatLevelPerks(nextLevel) 渲染；组件内无手写权益文案、无分叉文案', () => {
    expect(HERO).toContain("from '../../lib/growthCopy'")
    expect(HERO).toContain('formatLevelPerks(nextLevel)')
    expect(HERO).not.toContain('解锁「')
    expect(HERO).not.toContain('探索者主题色徽标')
    expect(HERO).toContain('role="dialog"')
  })

  it('临门 CTA 只在剩余 XP ≤ 30 时出现，文案走 formatQuickUpgradeCta，链接复用任务自身 href', () => {
    expect(HERO).toContain('remainingXp <= 30')
    expect(HERO).toContain('formatQuickUpgradeCta(remainingXp,')
    // 2026-11-30 组装线：url-hygiene 门禁要求裸 href 出口过安全闸，链接仍复用
    // 任务自身 href，只是经 safeHref（站内路径/锚点原样放行）包一层。
    expect(HERO).toContain('href={safeHref(quickLevelUpTask.href)}')
    // 不新建链接：组件内不得出现写死的 /?from=growth_task 链接
    expect(HERO).not.toContain('from=growth_task')
  })

  it('KPI 微提示全部取 props 真实值：今日获得、专注达成态、倍率、冻结卡、7 天连签条', () => {
    expect(HERO).toContain('metrics.todayXp')
    expect(HERO).toContain('metrics.dailyXpCap')
    expect(HERO).toContain('差 ${metrics.dailyXpCap - metrics.todayXp} XP 达成「满格一天」')
    expect(HERO).toContain('今日已满格 ✓')
    expect(HERO).toContain('+{metrics.focusRewardXp} XP ✓')
    expect(HERO).toContain('metrics.nextMultiplierHint')
    expect(HERO).toContain('metrics.freezeCardHint')
    expect(HERO).toContain('metrics.recent7Days.map')
    expect(HERO).toContain('近 4 周日历 →')
  })

  it('组件内无写死示例数字：85/100、+86、+36、×1.2、差 15 XP 均不得出现', () => {
    for (const literal of ['85/100', '+86', '86/120', '+36', '×1.2', '差 15 XP']) {
      expect(HERO).not.toContain(literal)
    }
  })

  it('shadow-xs 保留（Tailwind 4.3.5 合法，不替换为 shadow-sm）', () => {
    expect(HERO).toContain('shadow-xs')
    expect(HERO).not.toContain('shadow-sm')
  })

  it('色彩走语义 Token，不新增 raw palette 类（no-raw-palette 门禁）', () => {
    // 与 scripts/check-no-raw-palette.mjs 同口径：彩色 hue + 数字档位。
    // 灰阶（slate 等）与 bg-white 不在该守卫范围内，不在此断言。
    const rawPaletteRe =
      /(?:text|bg|border|ring|fill|stroke|from|to|via|decoration|outline|divide|accent|caret|shadow|placeholder|underline|selection)-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+/g
    expect(HERO.match(rawPaletteRe)).toBeNull()
    // 骨架的 orange 系 → pinned 系、emerald 系 → success 系（1:1 映射，见组件头注释）
    expect(HERO).toContain('bg-pinned')
    expect(HERO).toContain('text-pinned-foreground')
    expect(HERO).toContain('bg-success/10')
    expect(HERO).toContain('text-success-foreground')
  })

  it('formatLevelPerks 对 16 级真配置逐级渲染：2–3 条、每条 ≤14 字、无分叉文案', () => {
    for (const cfg of configs) {
      const perks = formatLevelPerks(cfg)
      expect(perks.length).toBeGreaterThanOrEqual(2)
      expect(perks.length).toBeLessThanOrEqual(3)
      for (const perk of perks) {
        expect(perk.length).toBeLessThanOrEqual(14)
        expect(perk).not.toContain('探索者主题色徽标')
      }
    }
    expect(formatLevelPerks(configs[2])).toEqual([
      '解锁「探险小猫」头衔',
      '解锁猫爪三阶主题徽标',
      '解锁小猫彩蛋互动动作',
    ])
  })

  it('formatQuickUpgradeCta 临门文案公式：差 N XP 升级 · 动作 →', () => {
    expect(formatQuickUpgradeCta(15, '用 AI 找站')).toBe('差 15 XP 升级 · 用 AI 找站 →')
    expect(formatQuickUpgradeCta(30, '做今日任务')).toBe('差 30 XP 升级 · 做今日任务 →')
  })

  it('累计口径数值：Lv.2→Lv.3 段内 60→180，满级 Lv.16 时进度 100、剩余 0', () => {
    expect(configs[1]).toMatchObject({ level: 2, title: '好奇小猫', requiredXp: 60 })
    expect(configs[2]).toMatchObject({ level: 3, title: '探险小猫', requiredXp: 180 })
    expect(configs[15]).toMatchObject({ level: 16, title: '导航守护神猫', requiredXp: 16000 })
    // Lv.2 用户 60 XP 看 Lv.3：累计口径 60/180 = 33%，剩余 120（段内口径会是 0%，须区分）
    expect(progressPct(60, configs[2])).toBe(33)
    expect(Math.max(0, configs[2].requiredXp - 60)).toBe(120)
    // 满级：nextLevel null → 100、剩余 0
    expect(progressPct(16000, null)).toBe(100)
    expect(progressPct(17500, null)).toBe(100)
    // 超出下一级阈值时截断 100
    expect(progressPct(200, configs[2])).toBe(100)
  })
})

describe('page.tsx 横幅移除（P0-3）', () => {
  it('本页无 CenterPageHeader 挂载、无重复返回链接残留', () => {
    expect(PAGE).not.toContain('CenterPageHeader')
    expect(PAGE).not.toContain("back={{ href: '/me'")
    expect(PAGE).not.toContain("label: '用户中心'")
    expect(PAGE).not.toContain('Sparkles')
  })

  it('路由挂载逻辑完好：仍经 GrowthPanelLazy 挂载，metadata 与主容器保留', () => {
    expect(PAGE).toContain('GrowthPanelLazy')
    expect(PAGE).toContain('<GrowthPanelLazy />')
    expect(PAGE).toContain('export default function MeGrowthPage()')
    expect(PAGE).toContain("title: '成长与任务 · 用户中心'")
    expect(PAGE).toContain('id="main-content"')
  })

  it('共享组件未删：CenterPageHeader 仍在，其他页面挂载不受影响（本文件只读断言）', () => {
    const header = read('src/components/user-center/center-page-header.tsx')
    expect(header).toContain('export function CenterPageHeader')
  })
})
