import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * SEO 收录闭环守卫：sitemap 里的页必须可索引。
 *
 * 判定口径（写在这里，避免"锁字符串"式的假绿）：
 * 1. 路径清单一律从 sitemap-entries.ts 的 STATIC_PATHS **解析**出来，不在测试里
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
const SITEMAP_SRC = path.join(OVERLAY, 'src', 'lib', 'seo', 'sitemap-entries.ts')
const ROBOTS_SRC = path.join(APP_DIR, 'robots.ts')
const SEO_AUDIT = path.join(ROOT, 'scripts', 'seo-audit.mjs')

function read(file: string): string {
  return fs.readFileSync(file, 'utf8')
}

/** 从源码解析 STATIC_PATHS（不复制一份常量到测试里） */
function parseStaticPaths(): string[] {
  const src = read(SITEMAP_SRC)
  const marker = src.indexOf('STATIC_PATHS')
  if (marker < 0) throw new Error('STATIC_PATHS 未找到')
  const open = src.indexOf('[', marker)
  const close = src.indexOf(']', open)
  if (open < 0 || close < 0) throw new Error('STATIC_PATHS 数组括号未找到')
  const body = src.slice(open + 1, close)
  const paths = [...body.matchAll(/'([^']+)'/g)].map((m) => m[1])
  return paths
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

describe('SEO 收录闭环：sitemap 收录的页必须可索引', () => {
  it('STATIC_PATHS 的每条路径都有对应 page.tsx（含 19 条基线）', () => {
    const paths = parseStaticPaths()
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
    for (const p of parseStaticPaths()) {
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

  it('robots.ts 的 Disallow 不命中任何 sitemap 收录路径', () => {
    const src = read(ROBOTS_SRC)
    // 2026-12-24 起三组 rules 共用 DISALLOW 常量（分引擎显式分组），
    // 清单只在常量定义处出现一次；旧形态是 disallow: [...] 内联数组。
    // 两种形态都解析真实清单，不在测试里复制一份期望清单。
    const block =
      src.match(/const\s+DISALLOW\s*=\s*\[([\s\S]*?)\]/) ??
      src.match(/disallow\s*:\s*\[([\s\S]*?)\]/)
    expect(block).toBeTruthy()
    const disallow = [...(block?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1])
    expect(disallow).toEqual(expect.arrayContaining(['/admin', '/api/', '/s/']))
    // 共用常量形态下，每组 rules 必须引用同一 DISALLOW，不许某组私自
    // 换一份更严的清单（分引擎只做显式声明，口径与 * 逐字一致）。
    if (/const\s+DISALLOW\s*=/.test(src)) {
      const refs = [...src.matchAll(/disallow\s*:\s*([A-Za-z_$][\w$]*|\[)/g)].map((m) => m[1])
      expect(refs.length).toBeGreaterThanOrEqual(1)
      expect(refs.every((r) => r === 'DISALLOW')).toBe(true)
    }
    const conflicts = parseStaticPaths().filter((p) =>
      disallow.some((d) => (d.endsWith('/') ? p.startsWith(d) : p === d || p.startsWith(`${d}/`))),
    )
    expect(conflicts).toEqual([])
  })
})
