import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolveSiteIcon } from '../src/components/site-favicon'

/**
 * 图标 A 类接线第二批守卫（2026-12-29，叠首批 a0d0dfaf 之上）。
 *
 * 首批后字母兜底预期 130 站，A 类（本地 brand-icons 已有同域名
 * 文件、icon 未接线）余 75 站。本批 20 站逐图验：sha256 查同内容
 * 占位组（icon-coverage duplicateIcons，仅 Arena 与 lmarena-ai
 * 同图属改名同品牌、合法）+ PIL 拼图目视品牌归属，20/20 通过
 * 无剔除（NLTK 为书封图、DeepSpeed/Accio 为 SVG 靠结构与配色
 * 判定，标注局限）。navigation / navigation-default 两源同改
 * （20 站均不在 seed-data，跳过）。本守卫钉死：两源 icon 指向
 * 本地文件、resolveSiteIcon 解析到该文件、文件落盘且为真实
 * PNG/SVG（magic + >32B）。
 */

const CASES: Array<{ url: string; title: string; expected: string }> = [
  { url: 'https://pi.ai/', title: 'Pi', expected: '/brand-icons/pi-ai.png' },
  { url: 'https://codepen.io/', title: 'CodePen', expected: '/brand-icons/codepen-io.png' },
  { url: 'https://arena.ai/', title: 'Arena（原 LMArena）', expected: '/brand-icons/arena-ai.png' },
  { url: 'https://scikit-learn.org/', title: 'Scikit-learn', expected: '/brand-icons/scikit-learn-org.png' },
  { url: 'https://www.nltk.org/', title: 'NLTK', expected: '/brand-icons/nltk-org-fix-nav-6ee42940.png' },
  { url: 'https://www.deepspeed.ai/', title: 'DeepSpeed', expected: '/brand-icons/deepspeed-ai.svg' },
  { url: 'https://www.fast.ai/', title: 'fast.ai', expected: '/brand-icons/fast-ai-fix-nav-abae989a.png' },
  { url: 'https://promptbase.com/', title: 'PromptBase', expected: '/brand-icons/promptbase-com.png' },
  { url: 'https://pictory.ai/', title: 'Pictory', expected: '/brand-icons/pictory-ai.png' },
  { url: 'https://lumen5.com/', title: 'Lumen5', expected: '/brand-icons/lumen5-com.png' },
  { url: 'https://nightcafe.studio/', title: 'NightCafe', expected: '/brand-icons/nightcafe-studio.png' },
  { url: 'https://www.dora.run/', title: 'Dora AI', expected: '/brand-icons/dora-run.png' },
  { url: 'https://looka.com/', title: 'Looka', expected: '/brand-icons/looka-com.png' },
  { url: 'https://immersivetranslate.com/', title: '沉浸式翻译', expected: '/brand-icons/immersivetranslate-com.png' },
  { url: 'https://www.operaneon.com/restricted', title: 'Opera Neon', expected: '/brand-icons/operaneon-com.png' },
  { url: 'https://www.erase.bg/', title: 'Erase.bg', expected: '/brand-icons/erase-bg.png' },
  { url: 'https://www.slazzer.com/', title: 'Slazzer', expected: '/brand-icons/slazzer-com.png' },
  { url: 'https://www.watermarkremover.io/', title: 'WatermarkRemover', expected: '/brand-icons/watermarkremover-io.png' },
  { url: 'https://www.accio.com/', title: 'Accio Work', expected: '/brand-icons/accio-com.svg' },
  { url: 'https://www.wordware.ai/', title: 'Wordware', expected: '/brand-icons/wordware-ai.png' },
]

function findIcon(
  relPath: string,
  title: string,
  url: string
): string | null | undefined {
  const path = fileURLToPath(new URL(relPath, import.meta.url))
  const data: unknown = JSON.parse(readFileSync(path, 'utf8'))
  let found: string | null | undefined
  const walk = (node: unknown): void => {
    if (found !== undefined) return
    if (Array.isArray(node)) {
      node.forEach(walk)
    } else if (node && typeof node === 'object') {
      const rec = node as Record<string, unknown>
      if (rec.title === title && (rec.href === url || rec.url === url)) {
        found = typeof rec.icon === 'string' ? rec.icon : null
        return
      }
      Object.values(rec).forEach(walk)
    }
  }
  walk(data)
  return found
}

const SOURCES = [
  '../src/navsphere/content/navigation.json',
  '../src/navsphere/content/navigation-default.json',
  '../../api/src/seed-data.json',
]

describe('resolveSiteIcon（图标 A 类接线第二批 20 站 2026-12-29）', () => {
  it.each(CASES)('$title 三源 icon 接线到 $expected', ({ url, title, expected }) => {
    let present = 0
    for (const src of SOURCES) {
      const icon = findIcon(src, title, url)
      if (icon === undefined) continue // 该站不在此源
      present++
      expect(icon, `${title} ${src} icon`).toBe(expected)
    }
    expect(present, `${title} 至少在一个源`).toBeGreaterThan(0)
    expect(resolveSiteIcon(url, title, expected)).toBe(expected)
  })

  it('本地品牌资产落盘且为真实 PNG/SVG（magic + >32B）', () => {
    const dir = fileURLToPath(new URL('../public/brand-icons/', import.meta.url))
    for (const { expected } of CASES) {
      const name = expected.replace('/brand-icons/', '')
      const buf = readFileSync(`${dir}${name}`)
      expect(buf.length, name).toBeGreaterThan(32)
      if (name.endsWith('.svg')) {
        expect(buf.toString('utf8', 0, 512), `${name} SVG 头`).toContain('<svg')
      } else {
        expect(
          [...buf.subarray(0, 8)],
          `${name} PNG magic`
        ).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      }
    }
  })
})
