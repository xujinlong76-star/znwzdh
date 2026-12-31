import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolveSiteIcon } from '../src/components/site-favicon'

/**
 * 图标 A 类接线第四批守卫（2026-12-29，叠第三批 7670dd84 之上）。
 *
 * 第三批后字母兜底预期 90 站。A 类真剩余实测 30 站（第三批报告
 * 「余 35」未扣其剔除 5 站，本批订正：151 字母站已接 61、本地
 * 有文件未接 39 含历批剔除 9、B 类无文件 51）。本批候选 21 站
 * 逐图验：Playform 文件为异品牌花体字标（非 Playform 字样）、
 * 剔除降 B 类待抓真图，补位 AI Short 后 20 站全过——sha256 查
 * 同内容占位组（19 站不在 duplicateIcons 组内；Magnific AI 与
 * freepik/wepik 同组属同公司家族、合法同图）+ PIL 拼图目视
 * 品牌归属（Magnific/J1 Assistant/Aippy/AI Short 为 SVG 靠结构
 * 判定，标注局限）。navigation / navigation-default 两源同改
 * （20 站均不在 seed-data，跳过）。本守卫钉死：两源 icon 指向
 * 本地文件、resolveSiteIcon 解析到该文件、文件落盘且为真实
 * PNG/SVG（magic + >32B）。
 */

const CASES: Array<{ url: string; title: string; expected: string }> = [
  { url: "https://magnific.ai/", title: "Magnific AI", expected: "/brand-icons/magnific-ai.svg" },
  { url: "https://www.iopaint.com/", title: "IOPaint", expected: "/brand-icons/iopaint-com-fix-nav-b21a196a.png" },
  { url: "https://nijijourney.com/", title: "niji・journey", expected: "/brand-icons/nijijourney-com.png" },
  { url: "https://hourone.ai/", title: "Hour One", expected: "/brand-icons/hourone-ai.png" },
  { url: "https://6pen.art/", title: "6pen Art", expected: "/brand-icons/6pen-art.png" },
  { url: "https://cliclic.ai/", title: "Cliclic AI", expected: "/brand-icons/cliclic-ai-fix-nav-995a9c4c.png" },
  { url: "https://www.tiamat.world/", title: "Tiamat", expected: "/brand-icons/tiamat-world.png" },
  { url: "https://douchu.ai/", title: "触手AI绘画", expected: "/brand-icons/douchu-ai.png" },
  { url: "https://booltool.com/", title: "Booltool", expected: "/brand-icons/booltool-com.png" },
  { url: "https://chatart.ai/", title: "ChatArt", expected: "/brand-icons/chatart-ai.png" },
  { url: "https://nextcut.ai/", title: "NextCut AI", expected: "/brand-icons/nextcut-ai.png" },
  { url: "https://sekotalk.com/", title: "SekoTalk", expected: "/brand-icons/sekotalk-com.png" },
  { url: "https://www.tokenpony.cn/", title: "小马算力", expected: "/brand-icons/tokenpony-cn.png" },
  { url: "https://www.tarkcloud.com/zh-CN", title: "TArk元舟", expected: "/brand-icons/tarkcloud-com.png" },
  { url: "https://www.x-aio.com/", title: "X-All in one", expected: "/brand-icons/x-aio-com.png" },
  { url: "https://matter.ai/", title: "J1 Assistant", expected: "/brand-icons/matter-ai.svg" },
  { url: "https://www.mooliv.com/", title: "模力视频", expected: "/brand-icons/mooliv-com.png" },
  { url: "https://anylang.ai/", title: "Anylang.ai", expected: "/brand-icons/anylang-ai.png" },
  { url: "https://aippy.ai/", title: "Aippy", expected: "/brand-icons/aippy-ai.svg" },
  { url: "https://www.aishort.top/", title: "AI Short", expected: "/brand-icons/aishort-top.svg" },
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

describe('resolveSiteIcon（图标 A 类接线第四批 20 站 2026-12-29）', () => {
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
