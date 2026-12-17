/**
 * W494 守卫：出站链路（搜索→详情→外链）的 rel/noopener 与跳转语义。
 *
 * 现状核对（2026-12-17）：SiteOutboundLink 的「上报行为」已由
 * fullscan-a8-visit-reporting.test.ts、fullscan-round39-review.test.ts 覆盖，
 * externalLinkRelAttr 的返回值已由 site-settings.test.ts 覆盖。
 * 残留缺口是**渲染属性契约本身**从未被断言：
 *  - 组件的 target/rel 默认值一旦被改弱（去掉 noopener 或 target），
 *    没有任何测试会红；
 *  - 19 个调用点里有人把 rel 覆写成 `rel="nofollow"` 这类丢掉 opener
 *    保护的串，也没有测试会红；
 *  - 详情页「立即直达」的 siteId/href/rel 三件套（跳转链路）没有绑定断言。
 * 本文件补这三类语义不变量。断言占结构关系（属性是否被透传、取值是否
 * 含保护词），不钉整段文案。
 *
 * 选择文本结构而非 import：本仓 vitest 只收 apps/web/test 镜像，提交树
 * worktree 无 node_modules/无 apps/web/src，import 型守卫在提交树形态跑不了；
 * 文本守卫在两棵树都能过（与 W466 同口径）。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

const isOverlayDir = (p: string): boolean => {
  const s = p.replace(/\\/g, '/')
  return s.endsWith('/web-overlay')
}

/** 定位 web-overlay 事实源：overlay 侧直读，镜像侧回退到 ../../web-overlay。 */
function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p))
  if (!hit) throw new Error(`无法定位 web-overlay 根目录（候选：${candidates.join(' | ')}）`)
  return hit
}

const ROOT = overlayRoot()
const src = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

/** 递归收集 src 下的 .tsx 源码（相对 ROOT）。 */
function listTsx(dir = 'src'): string[] {
  const out: string[] = []
  const walk = (rel: string) => {
    for (const name of readdirSync(join(ROOT, rel))) {
      const child = `${rel}/${name}`
      if (statSync(join(ROOT, child)).isDirectory()) walk(child)
      else if (name.endsWith('.tsx')) out.push(child)
    }
  }
  walk(dir)
  return out
}

/**
 * 抽出所有 <SiteOutboundLink ...> 开标签（花括号感知，防被 onClick 箭头 `=>`
 * 的 `>` 截断）。返回开标签原文。
 */
function outboundTags(text: string): string[] {
  const tags: string[] = []
  const OPEN = '<SiteOutboundLink'
  let from = 0
  for (;;) {
    const start = text.indexOf(OPEN, from)
    if (start < 0) break
    let i = start + OPEN.length
    let depth = 0
    for (; i < text.length; i++) {
      const ch = text[i]
      if (ch === '{') depth++
      else if (ch === '}') depth--
      else if (ch === '>' && depth === 0) break
    }
    tags.push(text.slice(start, i))
    from = i + 1
  }
  return tags
}

const COMPONENT = 'src/components/site-outbound-link.tsx'
const SETTINGS = 'src/lib/site-settings.ts'
const DETAIL = 'src/components/site-detail-view.tsx'

describe('W494 ① SiteOutboundLink 渲染属性契约（默认值 + 透传）', () => {
  const comp = src(COMPONENT)

  it('默认 rel 含 noopener+noreferrer、默认 target=_blank', () => {
    expect(comp).toMatch(/rel\s*=\s*['"]noopener noreferrer['"]/)
    expect(comp).toMatch(/target\s*=\s*['"]_blank['"]/)
  })

  it('props 被透传到锚点：target={target} 与 rel={rel} 都在 <a> 上', () => {
    expect(comp).toContain('target={target}')
    expect(comp).toContain('rel={rel}')
  })

  it('href 先经 safeHref 清洗，被拦时退回 # 而非原串', () => {
    expect(comp).toContain("safeHref(href, '')")
    expect(comp).toMatch(/href=\{safeTarget\s*\|\|\s*['"]#['"]\}/)
  })
})

describe('W494 ② 全部出站调用点保留 opener 保护', () => {
  const files = listTsx().filter((f) => src(f).includes('<SiteOutboundLink'))

  it('至少 10 个调用点（防止扫描面被缩水后静默全绿）', () => {
    expect(files.length, `调用点文件：${files.join(', ')}`).toBeGreaterThanOrEqual(10)
  })

  it('每个调用文件都从统一组件导入，且字面量 rel 不丢 noopener/noreferrer', () => {
    const violations: string[] = []
    for (const f of files) {
      const text = src(f)
      if (!text.includes("@/components/site-outbound-link")) violations.push(`${f}: 未导入 SiteOutboundLink`)
      for (const tag of outboundTags(text)) {
        for (const m of tag.matchAll(/rel="([^"]*)"/g)) {
          const value = m[1]!
          if (!/noopener|noreferrer/.test(value)) violations.push(`${f}: rel="${value}" 缺 opener 保护`)
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('externalRel 的字面量赋值/默认值都必须保留 opener 保护', () => {
    const violations: string[] = []
    for (const f of listTsx()) {
      const text = src(f)
      if (!text.includes('rel={externalRel}')) continue
      // 捕获 `externalRel = '...'`（prop 默认值）与 `const externalRel = '...'`（常量）；
      // 由 externalLinkRelAttr() 计算的赋值不含字面量，不在此列。
      for (const m of text.matchAll(/(?<![=\w])externalRel\s*=\s*['"]([^'"]*)['"]/g)) {
        const value = m[1]!
        if (!/noopener|noreferrer/.test(value)) {
          violations.push(`${f}: externalRel='${value}' 缺 opener 保护`)
        }
      }
    }
    expect(violations).toEqual([])
  })
})

describe('W494 ③ externalLinkRelAttr 任何档位都不省 noopener/noreferrer', () => {
  it('函数体的所有 rel 档位取值都同时含 noopener 与 noreferrer', () => {
    const text = src(SETTINGS)
    const marker = 'export function externalLinkRelAttr'
    const at = text.indexOf(marker)
    expect(at, 'externalLinkRelAttr 锚点存在').toBeGreaterThanOrEqual(0)
    const rest = text.slice(at)
    const close = rest.indexOf('\n}\n')
    expect(close, '函数体在列 0 处闭合').toBeGreaterThan(0)
    const body = rest.slice(0, close)
    // 去掉比较操作数（该函数用它判档位，不是 rel 取值），余下字面量即各档位返回值。
    const bodyWithoutOperand = body.replace(/(?:===|!==|==|!=)\s*['"][^'"]*['"]/g, '')
    const values = [...bodyWithoutOperand.matchAll(/['"]([^'"]*)['"]/g)].map((m) => m[1]!)
    expect(values.length, '至少两个 rel 档位取值').toBeGreaterThanOrEqual(2)
    for (const v of values) {
      expect(v, `档位取值 ${v} 必须含 noopener`).toContain('noopener')
      expect(v, `档位取值 ${v} 必须含 noreferrer`).toContain('noreferrer')
    }
  })
})

describe('W494 ④ 详情页→外链跳转链路（siteId / safeHref / rel 三件套）', () => {
  const detail = src(DETAIL)

  it('externalRel 由 externalLinkRelAttr 统一取值', () => {
    expect(detail).toMatch(/const externalRel\s*=\s*externalLinkRelAttr\(/)
  })

  it('主出站锚点带 siteId + safeHref 清洗后的 href + externalRel', () => {
    const tags = outboundTags(detail).filter((t) => t.includes('href={safeHref(site.url)}'))
    expect(tags.length, '主出站锚点存在').toBeGreaterThan(0)
    const main = tags.find((t) => t.includes('siteId={site.id}'))
    expect(main, '主出站锚点绑定 siteId={site.id}（缺失则点击不进访问历史）').toBeTruthy()
    expect(main!).toContain('rel={externalRel}')
  })

  it('遗留内联锚点同样带 target/_blank + externalRel + 上报', () => {
    const at = detail.indexOf('reportVisit(')
    expect(at, 'reportVisit 存在').toBeGreaterThanOrEqual(0)
    // 找内联锚点：从 reportVisit 调用点向前回溯最近的 <a 开标签
    const anchorAt = detail.lastIndexOf('<a', at)
    expect(anchorAt, '内联锚点存在').toBeGreaterThanOrEqual(0)
    const block = detail.slice(anchorAt, at + 80)
    expect(block).toContain('target="_blank"')
    expect(block).toContain('rel={externalRel}')
  })

  it('详情页不得出现未经 safeHref 的裸出站 href={site.url}', () => {
    expect(detail).not.toContain('href={site.url}')
    expect(detail).toContain('safeHref(site.url)')
  })
})
