import { describe, expect, it } from 'vitest'
import { filterSitesByQuery, type SearchableSite } from '@/components/sites-directory-filterable-grid'
import type { PinyinKeys } from '@/lib/palette-pinyin'

/**
 * A-13 守卫（2026-12-11 全站深扫）：/sites 目录筛选支持拼音——
 * kaoyan 应筛出「考研帮」（全拼与首字母都命中），中文子串行为不变。
 */
const sites: SearchableSite[] = [
  { id: '1', title: '考研帮', url: 'https://exam-help.example', description: '考研资讯', tags: [], iconKey: null },
  { id: '2', title: 'ChatGPT', url: 'https://chatgpt.com', description: 'AI 对话', tags: [], iconKey: null },
  { id: '3', title: '天气网', url: 'https://tianqi.example', description: '天气预报', tags: [], iconKey: null },
]

const keys = new Map<string, PinyinKeys>([
  ['1', { pyFull: 'kaoyanbang', pyFirst: 'kyb', polyphonic: [] }],
  ['2', { pyFull: 'chatgpt', pyFirst: 'chatgpt', polyphonic: [] }],
  ['3', { pyFull: 'tianqiwang', pyFirst: 'tqw', polyphonic: [] }],
])

describe('A-13 目录筛选拼音', () => {
  it('全拼 kaoyan 命中考研帮', () => {
    expect(filterSitesByQuery(sites, 'kaoyan', keys).map((s) => s.id)).toEqual(['1'])
  })

  it('首字母 kyb 命中考研帮', () => {
    expect(filterSitesByQuery(sites, 'kyb', keys).map((s) => s.id)).toEqual(['1'])
  })

  it('中文子串行为不变', () => {
    expect(filterSitesByQuery(sites, '考研', keys).map((s) => s.id)).toEqual(['1'])
    expect(filterSitesByQuery(sites, '天气').map((s) => s.id)).toEqual(['3'])
  })

  it('无拼音键时拉丁查询不误报', () => {
    expect(filterSitesByQuery(sites, 'kaoyan')).toEqual([])
  })
})
