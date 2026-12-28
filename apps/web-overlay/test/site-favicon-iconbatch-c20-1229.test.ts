import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolveSiteIcon } from '../src/components/site-favicon'

/**
 * 图标 A 类接线第三批守卫（2026-12-29，叠第二批 d6916991 之上）。
 *
 * 第二批后字母兜底预期 110 站，A 类（本地 brand-icons 已有同域名
 * 文件、icon 未接线）余 55 站。本批候选含同图嫌疑 4 站
 * （Booth.ai/Magic Design/Pimento/Prodia 共用同一 3724B 通用星芒
 * 图，目视验为占位、全部剔除降 B 类待抓真图）与 Nile（文件为真人
 * 照片非品牌标、剔除降 B），补位后 20 站逐图验：sha256 查同内容
 * 占位组（20 站均不在 duplicateIcons 组内）+ PIL 拼图目视品牌
 * 归属全过（Wonder Studio 为 SVG 靠结构判定，标注局限）。
 * navigation / navigation-default 两源同改（20 站均不在
 * seed-data，跳过）。本守卫钉死：两源 icon 指向本地文件、
 * resolveSiteIcon 解析到该文件、文件落盘且为真实 PNG/SVG
 * （magic + >32B）。
 */

const CASES: Array<{ url: string; title: string; expected: string }> = [
  { url: 'https://capafy.ai/', title: 'Capafy', expected: '/brand-icons/capafy-ai.png' },
  { url: 'https://crepal.ai/', title: 'CrePal', expected: '/brand-icons/crepal-ai.png' },
  { url: 'https://www.haisnap.com/', title: '响指HaiSnap', expected: '/brand-icons/haisnap-com.png' },
  { url: 'https://shuyanai.com/', title: '数眼智能AI', expected: '/brand-icons/shuyanai-com.png' },
  { url: 'https://contentatscale.ai/', title: 'Content at Scale', expected: '/brand-icons/contentatscale-ai.png' },
  { url: 'https://www.xiaoyuxiezuo.com/', title: '小鱼AI写作', expected: '/brand-icons/xiaoyuxiezuo-com.png' },
  { url: 'https://www.mindshow.vip/', title: 'MindShow', expected: '/brand-icons/mindshow-vip.png' },
  { url: 'https://miaobi.xinhuaskl.com/', title: '新华妙笔', expected: '/brand-icons/miaobi-xinhuaskl-com-fix-nav-84e7ae2f.png' },
  { url: 'https://komiko.app/', title: 'KomikoAI', expected: '/brand-icons/komiko-app.png' },
  { url: 'https://wonderdynamics.com/', title: 'Wonder Studio', expected: '/brand-icons/wonderdynamics-com.svg' },
  { url: 'https://www.kreadoai.com/', title: 'KreadoAI', expected: '/brand-icons/kreadoai-com.png' },
  { url: 'https://flowstudio.ai/', title: 'Flow Studio', expected: '/brand-icons/flowstudio-ai.png' },
  { url: 'https://tagomovie.com/', title: 'TagoMovie', expected: '/brand-icons/tagomovie-com.png' },
  { url: 'https://fronty.com/', title: 'Fronty', expected: '/brand-icons/fronty-com.png' },
  { url: 'https://www.cosine.sh/', title: 'Genie', expected: '/brand-icons/cosine-sh.png' },
  { url: 'https://www.heycli.com/', title: 'HeyCLI', expected: '/brand-icons/heycli-com.png' },
  { url: 'https://quest.ai/', title: 'Quest AI', expected: '/brand-icons/quest-ai.png' },
  { url: 'https://www.codeflicker.ai/', title: 'CodeFlicker', expected: '/brand-icons/codeflicker-ai.png' },
  { url: 'https://sky-code.singularity-ai.com/index.html', title: '天工智码Skycode', expected: '/brand-icons/sky-code-singularity-ai-com.png' },
  { url: 'https://www.upscale.media:443/zh', title: 'Upscale.media', expected: '/brand-icons/upscale-media.png' },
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

describe('resolveSiteIcon（图标 A 类接线第三批 20 站 2026-12-29）', () => {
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
