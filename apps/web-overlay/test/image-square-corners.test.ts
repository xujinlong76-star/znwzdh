/**
 * 全站图片直角守卫（William 定版 2026-12-17）：图片容器一律直角。
 *
 * 口径：图片盒 / 截图框 / favicon 容器 / 视频画面框去圆角；卡片面板壳、进度条、
 * 控件、href 覆盖层壳、字母徽标底块（设计师字母兜底）不在口径内，不动。
 *
 * 机制断言（不钉字面量）：
 *   1. 剥注释后，8 个图片容器组件文件里任何含 object-contain/cover 的类串
 *      都不带 rounded-* token——新增图片类漏带圆角或旧圆角回潮都红；
 *   2. 关键容器结构类串（盒尺寸、overflow-hidden、object-* 等）在位——
 *      删圆角不得顺手删掉其他结构类；
 *   3. 剥注释防护自检：注释里写出 rounded-* 不误红。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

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
const readSrc = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

/** 剥掉块注释与行注释（URL 里的 // 不当注释），守卫只匹配真实类串。 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

/**
 * 抽出「纯类串」引号段：内容只由类 token（字母/数字/:/.//%/#/[ ]/-/_/空格）组成，
 * 排除代码段被误当成类串。
 */
function extractClassStrings(src: string): string[] {
  const re = /['\"`]([a-z][\w:/.%#\[\]-]*(?:\s+[\w:/.%#\[\]-]+)*?)['\"`]/g
  const out: string[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) out.push(m[1])
  return out
}

const IMAGE_FILES = [
  'src/components/navigation-card.tsx',
  'src/components/navigation-card-variants.tsx',
  'src/components/site-card.tsx',
  'src/components/site-favicon.tsx',
  'src/components/site-screenshot.tsx',
  'src/components/site-detail-view.tsx',
  'src/components/handoff-card.tsx',
  'src/components/site-peek-dialog.tsx',
] as const

describe('全站图片直角（William 定版 2026-12-17）', () => {
  it('机制：8 个图片容器文件内，任何 object-contain/cover 类串都不带圆角 token', () => {
    for (const file of IMAGE_FILES) {
      const src = stripComments(readSrc(file))
      const imageStrings = extractClassStrings(src).filter((s) =>
        /object-(?:contain|cover)/.test(s)
      )
      // 每个文件都应有图片类串（site-card 的图片由 SiteFavicon 渲染，
      // 其文件内无 object-* 类串，只做结构断言，见下一个 it）
      if (file.endsWith('site-card.tsx')) continue
      expect(imageStrings.length, file + ' 应至少有一条图片类串').toBeGreaterThan(0)
      const offenders = imageStrings.filter((s) => /\brounded-/.test(s))
      expect(offenders, file + ' 的图片类串不得带圆角：' + offenders.join(' | ')).toEqual([])
    }
  })

  it('机制：关键图片容器结构类串在位（删圆角不得删掉其他结构类）', () => {
    // navigation-card.tsx
    const card = stripComments(readSrc('src/components/navigation-card.tsx'))
    expect(card).toContain('boxClassName="h-full w-full"')
    expect(card.match(/h-full w-full object-contain/g)?.length).toBeGreaterThanOrEqual(2)
    expect(card.match(/w-full h-full object-contain/g)?.length).toBeGreaterThanOrEqual(3)
    expect(card).toContain("'h-full w-full object-cover'")
    expect(card).toContain(
      'flex shrink-0 items-center justify-center overflow-hidden border border-border/50 bg-muted/40 p-1.5 shadow-2xs'
    )
    // navigation-card-variants.tsx
    const variants = stripComments(readSrc('src/components/navigation-card-variants.tsx'))
    expect(variants).toContain(
      'relative flex h-12 w-12 items-center justify-center overflow-hidden transition-transform duration-200 group-hover/card:scale-[1.06]'
    )
    expect(variants).toContain(
      'relative flex h-12 w-12 items-center justify-center transition-transform duration-200 group-hover/card:scale-[1.06]'
    )
    expect(variants.match(/h-full w-full object-contain/g)?.length).toBeGreaterThanOrEqual(8)
    // site-card.tsx
    const siteCard = stripComments(readSrc('src/components/site-card.tsx'))
    expect(siteCard).toContain(
      'shrink-0 w-[var(--density-icon-size,2.5rem)] h-[var(--density-icon-size,2.5rem)] p-1.5 bg-muted/40 border border-border/50 flex items-center justify-center transition-transform duration-200 group-hover:scale-105 shadow-xs overflow-hidden'
    )
    expect(siteCard.match(/shrink-0 w-6 h-6 overflow-hidden flex items-center justify-center/g)?.length).toBe(2)
    // site-favicon.tsx：外层裁切容器
    const favicon = stripComments(readSrc('src/components/site-favicon.tsx'))
    expect(favicon).toContain(
      'relative w-full h-full flex items-center justify-center overflow-hidden select-none'
    )
    // site-screenshot.tsx：截图框
    const shot = stripComments(readSrc('src/components/site-screenshot.tsx'))
    expect(shot).toContain(
      'relative overflow-hidden border border-border/60 bg-background/60 aspect-[16/10] max-h-[320px] w-full'
    )
    // site-detail-view.tsx：hero 图 + 两张缩略图
    const detail = stripComments(readSrc('src/components/site-detail-view.tsx'))
    expect(detail.match(/w-full h-full object-contain/g)?.length).toBeGreaterThanOrEqual(3)
    // handoff-card.tsx：交接卡缩略图
    const handoff = stripComments(readSrc('src/components/handoff-card.tsx'))
    expect(handoff).toContain('h-14 w-14 shrink-0 object-cover')
    // site-peek-dialog.tsx：预览截图框 + 大预览框
    const peek = stripComments(readSrc('src/components/site-peek-dialog.tsx'))
    expect(peek).toContain('relative overflow-hidden border border-border/60 aspect-video bg-muted/40 max-h-56 shadow-md')
    expect(peek).toContain('relative w-full h-80 border border-border/70 overflow-hidden bg-muted/20 shadow-inner')
  })

  it('剥注释防护：注释里写出 rounded-* 不误红（真实用法仍被抓）', () => {
    const src = '// 先例：rounded-xs p-0.5\nconst x = \'object-contain\''
    expect(stripComments(src)).not.toContain('rounded-xs')
    expect(extractClassStrings(stripComments(src))).toContain('object-contain')
  })
})
