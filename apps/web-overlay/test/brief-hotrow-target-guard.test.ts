/**
 * /brief 热榜行「站内搜」按钮可点目标守卫（进化第 71 轮 F2）：
 *  - 按钮可点目标 ≥44×44px（min-h-11 min-w-11，WCAG 2.5.5 增强档；
 *    旧版只有图标 14px + p-1 = 22×22，手机端与标题外链只隔 4px，
 *    误点一次即跳外站新标签、回访流失）；
 *  - 按钮带可见「站内搜」文字（图标 + 文字，不再是纯图标）；
 *  - 标题外链行为一字不改（仍 target=_blank 直达原平台），站内搜仍是
 *    独立 <Link>、绝不嵌进标题 <a> 里；href、aria-label、title 语义不变；
 *  - 按钮仍 shrink-0，360px 行内不挤掉标题截断。
 * 行高代价：标题链 28px → 按钮 44px 主导，行高 +16px/行（见源码注释）。
 * 源码断言模式照 me-growth-panel-lazy-guard.test.ts / brief-page.test.ts。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

/** 剥离 JS/JSX 注释并保留字符串字面量，避免注释里的标签字面量干扰结构解析 */
function stripSourceComments(src: string): string {
  let out = ''
  let i = 0
  let quote = ''
  while (i < src.length) {
    const c = src[i]
    const n = src[i + 1]
    if (quote) {
      out += c
      if (c === '\\') {
        out += n ?? ''
        i += 2
        continue
      }
      if (c === quote) quote = ''
      i++
      continue
    }
    if (c === '{' && n === '/' && src[i + 2] === '*') {
      const end = src.indexOf('*/}', i + 3)
      if (end === -1) break
      out += src.slice(i, end + 3).replace(/[^\n]/g, ' ')
      i = end + 3
      continue
    }
    if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2)
      if (end === -1) break
      out += src.slice(i, end + 2).replace(/[^\n]/g, ' ')
      i = end + 2
      continue
    }
    if (c === '/' && n === '/') {
      const end = src.indexOf('\n', i + 2)
      if (end === -1) break
      out += ' '.repeat(end - i)
      i = end
      continue
    }
    if (c === "'" || c === '"' || c === '`') quote = c
    out += c
    i++
  }
  return out
}

/** 按花括号配平提取函数定义体（先跳过函数参数列表 (...)，避免被解构参数里的 { 截断） */
function extractBalancedBlock(src: string, anchor: string): string {
  const at = src.indexOf(anchor)
  if (at < 0) throw new Error(`找不到锚点：${anchor}`)
  let searchFrom = at + anchor.length
  const parenOpen = src.indexOf('(', searchFrom)
  if (parenOpen >= 0 && parenOpen < src.indexOf('{', searchFrom)) {
    let pDepth = 0
    let pQuote = ''
    for (let i = parenOpen; i < src.length; i++) {
      const c = src[i]
      if (pQuote) {
        if (c === '\\') i++
        else if (c === pQuote) pQuote = ''
        continue
      }
      if (c === "'" || c === '"' || c === '`') pQuote = c
      else if (c === '(') pDepth++
      else if (c === ')') {
        pDepth--
        if (pDepth === 0) {
          searchFrom = i + 1
          break
        }
      }
    }
  }
  const open = src.indexOf('{', searchFrom)
  if (open < 0) throw new Error(`锚点后缺少左花括号：${anchor}`)
  let depth = 0
  let quote = ''
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = ''
      continue
    }
    if (c === "'" || c === '"' || c === '`') quote = c
    else if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return src.slice(at, i + 1)
    }
  }
  throw new Error(`代码块花括号未闭合：${anchor}`)
}

/** 扫描 JSX 开始标签的结束位置（跳过属性值字符串与 {...} 表达式内的 >） */
function findJsxOpenTagEnd(src: string, start: number): { end: number; selfClosing: boolean } {
  let braceDepth = 0
  let quote = ''
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = ''
      continue
    }
    if (c === "'" || c === '"' || c === '`') quote = c
    else if (c === '{') braceDepth++
    else if (c === '}') braceDepth--
    else if (braceDepth === 0 && c === '>') {
      return { end: i, selfClosing: src[i - 1] === '/' }
    }
  }
  throw new Error(`JSX 开始标签未闭合：${src.slice(start, start + 40)}`)
}

/** 提取某 JSX 元素的顶层直接子元素列表（真实匹配开闭标签，拦截嵌套与错序） */
function extractDirectJsxChildren(jsxInner: string): Array<{ tag: string; raw: string }> {
  const children: Array<{ tag: string; raw: string }> = []
  let i = 0
  while (i < jsxInner.length) {
    if (jsxInner[i] === '{') {
      let depth = 1
      let quote = ''
      i++
      while (i < jsxInner.length && depth > 0) {
        const c = jsxInner[i]
        if (quote) {
          if (c === '\\') i++
          else if (c === quote) quote = ''
        } else if (c === "'" || c === '"' || c === '`') quote = c
        else if (c === '{') depth++
        else if (c === '}') depth--
        i++
      }
      continue
    }
    const openMatch = jsxInner.slice(i).match(/^<([A-Za-z][A-Za-z0-9.]*)(?=[\s/>])/)
    if (!openMatch) {
      i++
      continue
    }
    const tag = openMatch[1]
    const open = findJsxOpenTagEnd(jsxInner, i)
    if (open.selfClosing) {
      children.push({ tag, raw: jsxInner.slice(i, open.end + 1) })
      i = open.end + 1
      continue
    }
    let nest = 1
    let j = open.end + 1
    while (j < jsxInner.length && nest > 0) {
      if (jsxInner[j] === '{') {
        let depth = 1
        let quote = ''
        j++
        while (j < jsxInner.length && depth > 0) {
          const c = jsxInner[j]
          if (quote) {
            if (c === '\\') j++
            else if (c === quote) quote = ''
          } else if (c === "'" || c === '"' || c === '`') quote = c
          else if (c === '{') depth++
          else if (c === '}') depth--
          j++
        }
        continue
      }
      const escapedTag = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const closeMatch = jsxInner.slice(j).match(new RegExp(`^</${escapedTag}\\s*>`))
      if (closeMatch) {
        nest--
        j += closeMatch[0].length
        continue
      }
      const nestedOpen = jsxInner.slice(j).match(new RegExp(`^<${escapedTag}(?=[\\s/>])`))
      if (nestedOpen) {
        const nestedEnd = findJsxOpenTagEnd(jsxInner, j)
        if (!nestedEnd.selfClosing) nest++
        j = nestedEnd.end + 1
        continue
      }
      j++
    }
    if (nest !== 0) throw new Error(`JSX 标签 <${tag}> 未闭合`)
    children.push({ tag, raw: jsxInner.slice(i, j) })
    i = j
  }
  return children
}

/** 提取 HotRow 返回的 <li>...</li> 直接子元素 */
function parseHotRowListChildren(pageSrc: string): { hotRow: string; children: Array<{ tag: string; raw: string }> } {
  const hotRow = extractBalancedBlock(stripSourceComments(pageSrc), 'function HotRow')
  const liMatch = hotRow.match(/<li(?=[\s>])/)
  if (!liMatch || liMatch.index === undefined) throw new Error('HotRow 缺少 <li> 容器')
  const liOpen = findJsxOpenTagEnd(hotRow, liMatch.index)
  const liClose = hotRow.lastIndexOf('</li>')
  if (liClose < liOpen.end) throw new Error('HotRow 缺少闭合 </li>')
  return { hotRow, children: extractDirectJsxChildren(hotRow.slice(liOpen.end + 1, liClose)) }
}

describe('/brief 站内搜按钮可点目标守卫（F2）', () => {
  const page = read('src/app/brief/page.tsx')
  const { hotRow, children } = parseHotRowListChildren(page)
  const titleAnchor = children.find((c) => c.tag === 'a')
  const searchLink = children.find((c) => c.tag === 'Link')
  const linkBlock = searchLink?.raw ?? ''

  it('可点目标 ≥44×44：min-h-11 min-w-11，图标仍 14px', () => {
    expect(hotRow).toContain('function HotRow')
    expect(searchLink, 'HotRow <li> 内缺少独立的 <Link>').toBeDefined()
    expect(linkBlock).toContain('min-h-11')
    expect(linkBlock).toContain('min-w-11')
    // 44px 是 Tailwind h-11/w-11（2.75rem）；图标本身不放大，只放大外框
    expect(linkBlock).toContain('className="h-3.5 w-3.5"')
    // 旧版 22×22 形态（p-1 + 纯图标）不得回潮
    expect(hotRow).not.toContain('rounded-md p-1 text-muted-foreground')
  })

  it('按钮带可见「站内搜」文字：图标 + 文字，文字用现有 token、不引新颜色', () => {
    expect(linkBlock).toContain('<span>站内搜</span>')
    expect(linkBlock).toContain('text-muted-foreground')
    expect(linkBlock).toContain('hover:text-link')
    expect(linkBlock).not.toContain('text-primary')
    expect(linkBlock).not.toContain('hover:text-primary')
  })

  it('站内搜仍是独立 <Link>：href/语义不变，不嵌进标题 <a>、不开新标签', () => {
    // <li> 的直接子元素顺序与结构锁定为 [<a>, <Link>]：既防嵌套进 <a>，也防错序或丢失
    expect(children.map((c) => c.tag)).toEqual(['a', 'Link'])
    expect(titleAnchor, 'HotRow <li> 内缺少标题外链 <a>').toBeDefined()
    expect(searchLink, 'HotRow <li> 内缺少站内搜 <Link>').toBeDefined()
    expect(titleAnchor!.raw).toContain('safeHref(item.url)')
    expect(titleAnchor!.raw).toContain('target="_blank"')
    expect(titleAnchor!.raw).not.toContain('<Link')
    expect(titleAnchor!.raw).not.toContain('</Link>')
    expect(linkBlock).toContain('href={`/search?q=${encodeURIComponent(item.title)}`}')
    expect(linkBlock).toContain('aria-label={`站内搜「${item.title}」`}')
    expect(linkBlock).toContain('title={`站内搜「${item.title}」`}')
    // Link 上无 target（Next Link 默认同页跳转）；HotRow 里唯一的
    // target="_blank" 是标题直达原平台的那个 <a>
    expect(linkBlock).not.toContain('target=')
    expect(linkBlock).not.toContain('<a')
    expect(hotRow.match(/target="_blank"/g)?.length ?? 0).toBe(1)
  })

  it('行内不溢出：按钮 shrink-0，标题仍可截断', () => {
    expect(linkBlock).toContain('shrink-0')
    expect(hotRow).toContain('min-w-0 flex-1')
    expect(hotRow).toContain('truncate')
  })
})
