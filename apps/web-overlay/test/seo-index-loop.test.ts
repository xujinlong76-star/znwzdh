import { describe, expect, it, vi, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import robots from '../src/app/robots'
import { STATIC_PATHS } from '../src/lib/seo/sitemap-entries'

// 只隔离 Next 请求头；使用实际生成的全部规则组。
vi.mock('@/lib/seo/origin', () => ({ siteOrigin: async () => 'https://58q8.com' }))

/**
 * SEO 收录闭环守卫：sitemap 里的页必须可索引。
 *
 * 判定口径（写在这里，避免"锁字符串"式的假绿）：
 * 1. 路径清单直接使用 sitemap-entries.ts 导出的 STATIC_PATHS，不在测试里
 *    硬编码一份"应该有哪些路径"的副本——那样实现改了测试还绿。
 * 2. "顶层写死 noindex" 的判定：把注释与字符串遮罩成空格（保留长度与换行），
 *    对剩下的代码找出所有 `index: false`；若某处落在 `if (...) { ... }` 块或
 *    三元 `cond ? ... : ...` 表达式内部，视为**条件态**（正常态仍可索引，允许；
 *    例如 /brief、/scenes 的中枢不可达降级，/marketplace 的筛选视图），
 *    否则视为无条件顶层声明 → 判红。
 *    为什么把三元也算条件态：/marketplace 的 filtered 视图就是
 *    `...(filtered ? { robots: { index: false } } : {})`，默认态不带 robots。
 * 3. 线上审计口径（scripts/seo-audit.mjs 头部检查项清单）与本守卫必须同源。
 * 4. robots.txt 的 Disallow 不得命中任何收录路径。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..', '..')
const OVERLAY = path.join(ROOT, 'apps', 'web-overlay')
const APP_DIR = path.join(OVERLAY, 'src', 'app')
const SEO_AUDIT = path.join(ROOT, 'scripts', 'seo-audit.mjs')

function read(file: string): string {
  return fs.readFileSync(file, 'utf8')
}

/** robots 默认前缀匹配；仅 * 和末尾 $ 有特殊含义，查询串的 ? 是字面量。 */
function disallowPattern(rule: string): RegExp {
  const exact = rule.endsWith('$')
  const prefix = exact ? rule.slice(0, -1) : rule
  const pattern = prefix.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')
  return new RegExp(`^${pattern}${exact ? '$' : ''}`)
}

/** '/' → app/page.tsx；'/a/b' → app/a/b/page.tsx */
function pageFileFor(route: string): string {
  if (route === '/') return path.join(APP_DIR, 'page.tsx')
  return path.join(APP_DIR, ...route.split('/').filter(Boolean), 'page.tsx')
}

/** 把注释与字符串字面量遮成空格（长度/换行不变，便于按原下标定位） */
function maskNonCode(src: string): string {
  let out = ''
  let i = 0
  let state: 'code' | 'line' | 'block' | 'string' = 'code'
  while (i < src.length) {
    const c = src[i]
    const n = src[i + 1]
    if (state === 'code') {
      if (c === '/' && n === '/') { out += '  '; i += 2; state = 'line'; continue }
      if (c === '/' && n === '*') { out += '  '; i += 2; state = 'block'; continue }
      if (c === "'" || c === '"' || c === '`') { out += ' '; i += 1; state = 'string'; continue }
      out += c; i += 1; continue
    }
    if (state === 'line') {
      if (c === '\n') { out += '\n'; state = 'code' } else out += ' '
      i += 1; continue
    }
    if (state === 'block') {
      if (c === '*' && n === '/') { out += '  '; i += 2; state = 'code'; continue }
      out += c === '\n' ? '\n' : ' '; i += 1; continue
    }
    // string
    if (c === '\\') { out += n === '\n' ? '\n ' : '  '; i += 2; continue }
    if (c === "'" || c === '"' || c === '`') { out += ' '; i += 1; state = 'code'; continue }
    out += c === '\n' ? '\n' : ' '; i += 1; continue
  }
  return out
}

function matchingClose(code: string, openIdx: number, open: string, close: string): number {
  let depth = 0
  for (let i = openIdx; i < code.length; i++) {
    if (code[i] === open) depth += 1
    else if (code[i] === close) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

/** 收集 if 块与三元表达式的 [start,end) 区间——落在里面即"条件态 noindex" */
function conditionalRanges(code: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  const ifRe = /\bif\s*\(/g
  let m: RegExpExecArray | null
  while ((m = ifRe.exec(code))) {
    const parenOpen = code.indexOf('(', m.index)
    const parenClose = matchingClose(code, parenOpen, '(', ')')
    if (parenClose < 0) continue
    const braceOpen = code.indexOf('{', parenClose)
    if (braceOpen < 0) continue
    const braceClose = matchingClose(code, braceOpen, '{', '}')
    if (braceClose < 0) continue
    ranges.push([braceOpen, braceClose])
  }

  const depthP = new Int32Array(code.length + 1)
  const depthB = new Int32Array(code.length + 1)
  const depthC = new Int32Array(code.length + 1)
  let p = 0; let b = 0; let c = 0
  for (let i = 0; i < code.length; i++) {
    depthP[i] = p; depthB[i] = b; depthC[i] = c
    const ch = code[i]
    if (ch === '(') p += 1; else if (ch === ')') p = Math.max(0, p - 1)
    else if (ch === '[') b += 1; else if (ch === ']') b = Math.max(0, b - 1)
    else if (ch === '{') c += 1; else if (ch === '}') c = Math.max(0, c - 1)
  }
  for (let i = 0; i < code.length; i++) {
    if (code[i] !== '?' || code[i + 1] === '.' || code[i + 1] === '?' || code[i - 1] === '?') continue
    const tp = depthP[i]; const tb = depthB[i]; const tc = depthC[i]
    for (let j = i + 1; j < code.length; j++) {
      if (code[j] === ':' && depthP[j] === tp && depthB[j] === tb && depthC[j] === tc) {
        ranges.push([i, j]); break
      }
    }
  }
  return ranges
}

/** 返回该文件里所有"无条件 index: false"的行号 */
function unconditionalNoindexLines(file: string): number[] {
  const code = maskNonCode(read(file))
  const ranges = conditionalRanges(code)
  const bad: number[] = []
  const re = /\bindex\s*:\s*false\b/g
  let m: RegExpExecArray | null = re.exec(code)
  while (m) {
    const at = m.index
    // 早返回守卫同属条件态：同函数内先有 if (...) { ... return ... }，
    // 其后的兜底 return 只在守卫不成立时到达（如 /brief 热榜为空才 noindex）。
    const fnStart = Math.max(code.lastIndexOf('function ', at), code.lastIndexOf('export async function', at))
    const guardBefore = fnStart >= 0 && /if\s*\([^)]*\)\s*\{[\s\S]*?\breturn\b/.test(code.slice(fnStart, at))
    const inside = guardBefore || ranges.some(([s, e]) => s < at && at < e)
    if (!inside) {
      let line = 1
      for (let k = 0; k < at; k++) if (code[k] === '\n') line += 1
      bad.push(line)
    }
    m = re.exec(code)
  }
  return bad
}

// mock 卫生兜底：isolate:false 下同 worker 的后续文件会看到本文件留下的
// 跨模块 mock 与 process.env 改写，这里统一清掉。
afterAll(() => {
  vi.resetModules();
});

describe('SEO 收录闭环：sitemap 收录的页必须可索引', () => {
  it('STATIC_PATHS 的每条路径都有对应 page.tsx（含 19 条基线）', () => {
    const paths = STATIC_PATHS
    // 2026-12-11 删除批：/algorithms、/exam、/exam/guokao-checklist 随功能删除；
    // 2026-12-12 新增 /about、/privacy、/terms。基线 18 − 3 = 15；
    // 2026-12-22 基线订正 15 → 16：STATIC_PATHS 已有意新增 /similar
    // （平替枢纽可索引、canonical 自指，#884 登记跟进），此前基线未同步。
    // 2026-12-17 新增 /marketplace/categories（#856），基线 16 + 1 = 17。
    // 2026-12-23 新增 /changelog（更新日记入 sitemap 静态清单），基线 17 + 1 = 18。
    // 2026-12-23 新增 /en（英文入口，INT 波次），基线 18 + 1 = 19。
    // sitemap 不得再收录已删页面。
    expect(paths).toHaveLength(19)
    const missing = paths.filter((p) => !fs.existsSync(pageFileFor(p)))
    expect(missing).toEqual([])
  })

  it('19 页均无"顶层写死"的 robots.index:false（条件态降级不算）', () => {
    const violations: string[] = []
    for (const p of STATIC_PATHS) {
      const file = pageFileFor(p)
      if (!fs.existsSync(file)) continue // 由上一条负责报缺失
      const lines = unconditionalNoindexLines(file)
      if (lines.length) violations.push(`${p} (${path.relative(ROOT, file)}:${lines.join(',')})`)
    }
    expect(violations).toEqual([])
  })

  it('线上 SEO 审计清单与本地守卫同口径：含 sitemap 页面不得声明 noindex', () => {
    const header = read(SEO_AUDIT).split('*/')[0] ?? ''
    // 注释里的检查项形如 ` *   - xxx`（星号后多个空格），用宽松空白匹配。
    const items = header
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^\*\s+-\s+/.test(l))
      .map((l) => l.replace(/^\*\s+-\s+/, '').trim())
    expect(items.length).toBeGreaterThanOrEqual(3)
    expect(items.some((i) => i.startsWith('sitemap 页面不得声明 noindex'))).toBe(true)
  })

  it('Disallow 区分前缀、通配符、终止符和查询串', () => {
    expect('/marketplace').toMatch(disallowPattern('/market'))
    expect('/marketplace/categories').toMatch(disallowPattern('/*/categories$'))
    expect('/videos').not.toMatch(disallowPattern('/videos?*'))
    expect('/videos?page=2').toMatch(disallowPattern('/videos?*'))
    expect('/videos/1').not.toMatch(disallowPattern('/videos$'))
  })

  it('robots.ts 各组 Disallow 均保留关键禁爬前缀，且不命中任何 sitemap 静态路径', async () => {
    const { rules } = await robots()
    const groups = Array.isArray(rules) ? rules : [rules]
    expect(groups.flatMap((group) => group.userAgent)).toEqual(
      expect.arrayContaining(['*', 'Googlebot', 'GPTBot']),
    )
    for (const group of groups) {
      const agents = String(group.userAgent)
      const disallow = typeof group.disallow === 'string' ? [group.disallow] : group.disallow ?? []
      expect(disallow, agents).toEqual(expect.arrayContaining(['/admin', '/api/', '/s/', '/search', '/videos?*']))
      for (const rule of disallow) {
        const pattern = disallowPattern(rule)
        expect(STATIC_PATHS.filter((p) => pattern.test(p)), `${agents} Disallow: ${rule}`).toEqual([])
      }
    }
  })
})
