import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { escapeXml } from '@/lib/seo/feed'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')

/**
 * 守卫（2026-12-29 维护轮）：/api/og/video 的 title/author/time/tag 来自 query，
 * 本地 escapeXml 只转义 &<>"' 不剥 C0 控制字符，%00–%1F 可使分享卡 SVG 成非法
 * XML（图片损坏）。必须复用 feed 的硬化实现（先剥 INVALID_XML_CHARS 再转义），
 * 不得回退到本地弱实现。
 */
describe('og/video escapeXml 控制字符', () => {
  it('剥除 C0 控制字符，保留制表/换行', () => {
    expect(escapeXml('a\u0000b\u001fc\td\ne')).toBe('abc\td\ne')
  })

  it('特殊字符仍转义', () => {
    expect(escapeXml('<a href="x">&\'</a>')).toBe(
      '&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;',
    )
  })

  it('route 复用 feed 实现且无本地弱实现', () => {
    const src = readFileSync(resolve(ROOT, 'src/app/api/og/video/route.ts'), 'utf8')
    expect(src).toContain("import { escapeXml } from '@/lib/seo/feed'")
    expect(src).not.toMatch(/const escapeXml\s*=/)
  })
})
