import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolveSiteIcon } from '../src/components/site-favicon'

/**
 * 图标 A 类接线首批守卫（2026-12-29，字母兜底 146 站批次）。
 *
 * 146 站中 95 站本地 brand-icons 已有同域名图标文件、仅 icon 字段
 * 未接线（verify-logs/self30-1229-0257/icons-next.md）。本批候选
 * 20 站逐图验：sha256 查同内容占位组（icon-coverage duplicateIcons）
 * + 目视品牌归属。验不过剔除 4 站不接：SiteInspire（纯红圆占位）、
 * Ansible Collaborative（文件实为 Red Hat 红帽、错品牌）、伊对
 * （粉色播放键、品牌不可证）、Grok（白标透明底、浅色卡不可见）。
 * 其余 16 站接线：navigation / navigation-default / seed-data
 * 三源同改（不在该源的站跳过，华为不在 default、多数不在 seed）。
 * 中公教育与 kaoyan365 同图（中公旗下考研365，同品牌系）、
 * Kaggle 三变体同图、Replit Agent 与 Replit 同域同图，均合法。
 * 本守卫钉死：三源 icon 指向本地文件、resolveSiteIcon 解析到
 * 该文件、文件落盘且为真实 PNG/SVG（magic + >32B）。
 */

const CASES: Array<{ url: string; title: string; expected: string }> = [
  { url: 'https://pixabay.com', title: 'Pixabay', expected: '/brand-icons/pixabay-com.png' },
  { url: 'https://www.huawei.com/', title: '华为', expected: '/brand-icons/huawei-com.svg' },
  { url: 'https://www.mps.gov.cn', title: '公安部', expected: '/brand-icons/mps-gov-cn.png' },
  { url: 'https://www.12377.cn', title: '国家网信办举报中心', expected: '/brand-icons/12377-cn.png' },
  { url: 'https://www.shuqi.com', title: '书旗小说', expected: '/brand-icons/shuqi-com.png' },
  { url: 'https://www.17k.com', title: '17K小说网', expected: '/brand-icons/17k-com.png' },
  { url: 'https://www.offcn.com', title: '中公教育', expected: '/brand-icons/offcn-com.png' },
  { url: 'https://www.gutenberg.org', title: 'Project Gutenberg', expected: '/brand-icons/gutenberg-org.png' },
  { url: 'https://www.genspark.ai/', title: 'Genspark', expected: '/brand-icons/genspark-ai.png' },
  { url: 'https://quillbot.com/', title: 'QuillBot', expected: '/brand-icons/quillbot-com.png' },
  { url: 'https://writer.com/', title: 'Writer', expected: '/brand-icons/writer-com.png' },
  { url: 'https://replit.com/', title: 'Replit', expected: '/brand-icons/replit-com.png' },
  { url: 'https://replit.com/products/agent', title: 'Replit Agent', expected: '/brand-icons/replit-com.png' },
  { url: 'https://www.kaggle.com/', title: 'Kaggle', expected: '/brand-icons/kaggle-com.png' },
  { url: 'https://numpy.org/', title: 'NumPy', expected: '/brand-icons/numpy-org.png' },
  { url: 'https://picsart.com/', title: 'Picsart AI', expected: '/brand-icons/picsart-com.svg' },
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

describe('resolveSiteIcon（图标 A 类接线首批 16 站 2026-12-29）', () => {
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
