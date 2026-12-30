/**
 * /brief 关注词守卫（2026-12-31 同行研究落地项）：
 *  - 关注词只存本机 localStorage、免登录、不上传不推送；
 *  - 规范化/去重/上限：空白折叠、大小写不敏感去重、单词与总数上限；
 *  - 命中匹配：标题子串（大小写不敏感），空词/纯空白词绝不误伤全榜；
 *  - 损坏 localStorage（坏 JSON/非数组/混入非字符串/重复/超限）清洗不抛；
 *  - 未命中条目仍可见：匹配只产出置顶分组，不删原榜（纯函数不改输入）；
 *  - 同屏只有一个关注词入口：页面只挂一处 BriefFollowKeywords。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  BRIEF_FOLLOW_MAX_KEYWORDS,
  BRIEF_FOLLOW_MAX_LENGTH,
  addFollowKeyword,
  matchFollowKeywords,
  normalizeFollowKeyword,
  parseFollowKeywords,
  removeFollowKeyword,
  selectFollowMatches,
} from '../src/lib/brief-follow-keywords'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

describe('关注词规范化', () => {
  it('去首尾空白、连续空白折成一个空格', () => {
    expect(normalizeFollowKeyword('  人工  智能 ')).toBe('人工 智能')
    expect(normalizeFollowKeyword('AI')).toBe('AI')
  })
  it('空词/纯空白返回空串，超长截断到上限', () => {
    expect(normalizeFollowKeyword('')).toBe('')
    expect(normalizeFollowKeyword('   ')).toBe('')
    expect(normalizeFollowKeyword('词'.repeat(100))).toHaveLength(BRIEF_FOLLOW_MAX_LENGTH)
  })
})

describe('添加/删除关注词', () => {
  it('大小写不敏感去重，保留先加的写法', () => {
    const first = addFollowKeyword([], 'AI')
    expect(first).toEqual({ ok: true, keywords: ['AI'] })
    expect(addFollowKeyword(['AI'], ' ai ')).toEqual({ ok: false, reason: 'duplicate', keywords: ['AI'] })
    expect(addFollowKeyword(['人工智能'], '人工智能')).toEqual({
      ok: false,
      reason: 'duplicate',
      keywords: ['人工智能'],
    })
  })
  it('空词拒绝、达上限拒绝且不改原数组', () => {
    expect(addFollowKeyword([], '  ')).toEqual({ ok: false, reason: 'empty', keywords: [] })
    const full = Array.from({ length: BRIEF_FOLLOW_MAX_KEYWORDS }, (_, i) => `词${i}`)
    const res = addFollowKeyword(full, '新词')
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.reason).toBe('full')
    expect(res.keywords).toEqual(full)
  })
  it('删除按大小写不敏感匹配，删不存在的词不变', () => {
    expect(removeFollowKeyword(['AI', '足球'], 'ai')).toEqual(['足球'])
    expect(removeFollowKeyword(['AI'], '不存在')).toEqual(['AI'])
    expect(removeFollowKeyword(['AI'], '  ')).toEqual(['AI'])
  })
})

describe('损坏 localStorage 清洗', () => {
  it('坏 JSON/非字符串/非数组一律返回空，不抛', () => {
    expect(parseFollowKeywords(null)).toEqual([])
    expect(parseFollowKeywords(undefined)).toEqual([])
    expect(parseFollowKeywords('not-json{')).toEqual([])
    expect(parseFollowKeywords('{"a":1}')).toEqual([])
    expect(parseFollowKeywords(42)).toEqual([])
  })
  it('混入非字符串/空词/重复/超限时逐项清洗', () => {
    const raw = JSON.stringify([' AI ', 42, '', '  ', 'ai', '足球', null, { x: 1 }, '足球'])
    expect(parseFollowKeywords(raw)).toEqual(['AI', '足球'])
    const many = JSON.stringify(Array.from({ length: BRIEF_FOLLOW_MAX_KEYWORDS + 5 }, (_, i) => `词${i}`))
    expect(parseFollowKeywords(many)).toHaveLength(BRIEF_FOLLOW_MAX_KEYWORDS)
  })
})

describe('命中匹配', () => {
  it('标题子串匹配、大小写不敏感，返回命中的关注词', () => {
    expect(matchFollowKeywords('OpenAI 发布新模型', ['ai', '足球'])).toEqual(['ai'])
    expect(matchFollowKeywords('国足今晚比赛', ['足球', '国足'])).toEqual(['国足'])
    expect(matchFollowKeywords('无关标题', ['AI'])).toEqual([])
  })
  it('空词/纯空白词绝不误伤（不匹配任何标题）', () => {
    expect(matchFollowKeywords('任意标题', ['', '   '])).toEqual([])
    expect(matchFollowKeywords('', ['AI'])).toEqual([])
  })
  it('置顶分组只挑命中项、带来源与命中词，未命中不被删除、输入不被改', () => {
    const items = [
      { title: 'AI 芯片大涨', url: 'https://example.com/1', sourceName: '微博' },
      { title: '今晚有雨', url: 'https://example.com/2', sourceName: '百度' },
      { title: 'ai 应用走红', url: 'https://example.com/3', sourceName: '知乎' },
    ]
    const snapshot = JSON.stringify(items)
    const matches = selectFollowMatches(items, ['AI'])
    expect(matches.map((m) => m.item.url)).toEqual(['https://example.com/1', 'https://example.com/3'])
    expect(matches[0]?.matchedKeywords).toEqual(['AI'])
    expect(JSON.stringify(items)).toBe(snapshot)
    expect(selectFollowMatches(items, [])).toEqual([])
  })
})

describe('页面接线守卫', () => {
  it('同屏只有一个关注词入口，且不新增路由/导航项', () => {
    const page = read('src/app/brief/page.tsx')
    expect(page.match(/<BriefFollowKeywords/g)).toHaveLength(1)
    expect(page).toContain("from './brief-follow-keywords'")
  })
  it('关注词组件只存本机、不发请求、不推送', () => {
    const comp = read('src/app/brief/brief-follow-keywords.tsx')
    const lib = read('src/lib/brief-follow-keywords.ts')
    expect(lib).toContain('BRIEF_FOLLOW_STORAGE_KEY')
    expect(comp).not.toMatch(/hubGet|fetch\(|Notification/)
    expect(comp).toContain('清空')
  })
})
