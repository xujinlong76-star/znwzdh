/**
 * P20 找站问卷 v1（W5）：命令面板入口 —— 注册 / 关键词召回 / 分发。
 * 只测 lib/palette-actions.ts 的纯函数 + search-palette.tsx 的分发结构；
 * 问卷弹窗本体的行为（3 题可跳过、完成跳 /search）由组件/E2E 覆盖，不在这里重复测。
 *
 * 注意：本文件在 apps/web-overlay/test 与 apps/web/test 各有一份逐字节镜像
 *（根 vitest 不收集 overlay 测试，执行面是 web 镜像；见 W1 计划 §7.1）。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildPaletteActions, matchPaletteActions } from '@/lib/palette-actions'

const OPTS = { isDark: false, elderOn: false, densityLabel: '舒适' }

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')

describe('find-site-quiz palette registration', () => {
  it('buildPaletteActions 含 find-site-quiz，文案按 W1 计划 §1.2 定稿，无快捷键提示', () => {
    const entry = buildPaletteActions(OPTS).find((a) => a.id === 'find-site-quiz')
    expect(entry).toBeDefined()
    expect(entry!.label).toBe('找站问卷：找免费小说站')
    expect(entry!.description).toBe('答 3 道题，按规则筛出免费小说站；只筛选、不排名、不推荐')
    expect(entry!.keywords).toContain('找站')
    expect(entry!.keywords).toContain('免费小说')
    expect(entry!.hint).toBeUndefined()
  })

  it('空查询返回全部 5 个操作，问卷行随其余操作出现在空面板', () => {
    expect(matchPaletteActions('', OPTS).map((i) => i.id)).toEqual([
      'theme',
      'elder',
      'add-site',
      'density',
      'find-site-quiz',
    ])
  })
})

describe('find-site-quiz palette keyword matching', () => {
  it.each(['找站', '问卷', '找小说', '免费小说', '帮我找站', '小说', 'quiz', 'zhaozhan'])(
    '查询 %s 命中问卷行',
    (q) => {
      expect(matchPaletteActions(q, OPTS).map((i) => i.id)).toContain('find-site-quiz')
    },
  )

  it('单字查询不命中（与现有操作同一条规矩）', () => {
    expect(matchPaletteActions('问', OPTS)).toEqual([])
    expect(matchPaletteActions('q', OPTS)).toEqual([])
  })

  it('无关查询不命中问卷行', () => {
    expect(matchPaletteActions('天气预报', OPTS).map((i) => i.id)).not.toContain('find-site-quiz')
    expect(matchPaletteActions('github', OPTS).map((i) => i.id)).not.toContain('find-site-quiz')
  })
})

describe('find-site-quiz palette dispatch (structural)', () => {
  it('handlePaletteAction 的问卷分支在默认分支（setAddSiteOpen(true)）之前，不误开“添加站点”弹窗', () => {
    const src = readFileSync(resolve(ROOT, 'src/components/search-palette.tsx'), 'utf8')
    const handlerAt = src.indexOf('const handlePaletteAction')
    expect(handlerAt).toBeGreaterThan(-1)
    const handler = src.slice(handlerAt)
    const quizBranchAt = handler.indexOf("action.id === 'find-site-quiz'")
    const defaultAt = handler.indexOf('setAddSiteOpen(true)')
    expect(quizBranchAt).toBeGreaterThan(-1)
    expect(defaultAt).toBeGreaterThan(-1)
    expect(quizBranchAt).toBeLessThan(defaultAt)
    expect(handler.slice(quizBranchAt, quizBranchAt + 200)).toContain('setQuizOpen(true)')
  })

  it('PALETTE_ACTION_ICONS 含问卷 id（缺 key 会在 typecheck 失败，此处再锁一遍）', () => {
    const src = readFileSync(resolve(ROOT, 'src/components/search-palette.tsx'), 'utf8')
    expect(src).toContain("'find-site-quiz': ClipboardList")
    expect(src).toContain('FindSiteQuizDialog')
  })
})
