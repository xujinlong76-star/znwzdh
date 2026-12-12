import { describe, expect, it } from 'vitest'
import {
  buildQuicklinkState,
  classifyOmniIntent,
  filterOmniCommands,
  moveOmniSelection,
  parseOmniCommand,
  parseOmniMode,
} from '@/lib/search/omni-command-router'

describe('parseOmniMode', () => {
  it('默认查询是检索模式', () => {
    const s = parseOmniMode('github')
    expect(s.mode).toBe('search')
    expect(s.isCommandMode).toBe(false)
    expect(s.isAiMode).toBe(false)
    expect(s.geekTool).toBeNull()
  })

  it('> 开头是指令模式，cleanCmd 去前缀并小写', () => {
    const s = parseOmniMode('> B64 hello')
    expect(s.mode).toBe('command')
    expect(s.cleanCmd).toBe('b64 hello')
    expect(s.geekTool).toBe('b64')
  })

  it('指令模式非极客前缀不命中 geekTool', () => {
    expect(parseOmniMode('> theme').geekTool).toBeNull()
  })

  it('? 与 ai 前缀是 AI 模式，cleanAiPrompt 去前缀', () => {
    expect(parseOmniMode('? 怎么部署').cleanAiPrompt).toBe('怎么部署')
    expect(parseOmniMode('ai 怎么部署').mode).toBe('ai')
    expect(parseOmniMode('ai 怎么部署').cleanAiPrompt).toBe('怎么部署')
  })
})

describe('parseOmniCommand', () => {
  it('内置 bang 引擎命中返回结构化结果', () => {
    const hit = parseOmniCommand('gh react')
    expect(hit).not.toBeNull()
    expect(hit?.engine).toBe('gh')
    expect(hit?.term).toBe('react')
    expect(hit?.url).toContain('react')
  })

  it('未知前缀返回 null', () => {
    expect(parseOmniCommand('zzzz react')).toBeNull()
  })

  it('/gh 形式不解析（裁决 D2）', () => {
    expect(parseOmniCommand('/gh react')).toBeNull()
  })
})

describe('filterOmniCommands', () => {
  const commands = [
    { title: '切换主题', description: '深色/浅色', category: '外观' },
    { title: '健康巡检', description: '扫描死链', category: '智能自愈' },
  ]
  it('空指令返回全量', () => {
    expect(filterOmniCommands(commands, '')).toHaveLength(2)
  })
  it('按标题/描述/分类子串过滤', () => {
    expect(filterOmniCommands(commands, '主题')).toHaveLength(1)
    expect(filterOmniCommands(commands, '死链')).toHaveLength(1)
    expect(filterOmniCommands(commands, '智能')).toHaveLength(1)
    expect(filterOmniCommands(commands, '不存在')).toHaveLength(0)
  })
})

describe('moveOmniSelection', () => {
  it('向下：未选到首项，末项包裹回首项', () => {
    expect(moveOmniSelection(-1, 1, 3)).toBe(0)
    expect(moveOmniSelection(0, 1, 3)).toBe(1)
    expect(moveOmniSelection(2, 1, 3)).toBe(0)
  })
  it('向上：未选或首项到末项', () => {
    expect(moveOmniSelection(-1, -1, 3)).toBe(2)
    expect(moveOmniSelection(0, -1, 3)).toBe(2)
    expect(moveOmniSelection(2, -1, 3)).toBe(1)
  })
  it('空列表保持未选', () => {
    expect(moveOmniSelection(0, 1, 0)).toBe(-1)
  })
})

describe('buildQuicklinkState', () => {
  const favorites = [
    {
      siteId: 'yt-site',
      title: 'YouTube',
      href: 'https://youtube.com',
      quickPrefix: 'yt',
      templateUrl: 'https://youtube.com/results?search_query={q}',
    },
    { siteId: 'plain', title: '普通收藏', href: 'https://example.com' },
  ]
  it('检索模式命中带 URL 的 quicklink 时 offset=1', () => {
    const s = buildQuicklinkState(favorites, 'yt lofi', 'search')
    expect(s.active).toBe(true)
    expect(s.offset).toBe(1)
    expect(s.match.kind).toBe('hit')
  })
  it('指令模式不激活 quicklink', () => {
    const s = buildQuicklinkState(favorites, '> yt lofi', 'command')
    expect(s.active).toBe(false)
    expect(s.offset).toBe(0)
  })
  it('未命中时 offset=0', () => {
    const s = buildQuicklinkState(favorites, 'github', 'search')
    expect(s.offset).toBe(0)
  })
})

describe('classifyOmniIntent', () => {
  it('投机开关关闭时不产出即时结果', () => {
    expect(classifyOmniIntent('1+2', false).speculative).toBeNull()
  })
  it('对比查询命中 comparison', () => {
    expect(classifyOmniIntent('react vs vue', true).comparison).not.toBeNull()
  })
  it('普通查询三项皆空', () => {
    const s = classifyOmniIntent('github', true)
    expect(s.comparison).toBeNull()
    expect(s.architecture).toBeNull()
  })
})
