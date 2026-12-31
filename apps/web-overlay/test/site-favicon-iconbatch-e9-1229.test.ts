import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolveSiteIcon } from '../src/components/site-favicon'

/**
 * 图标 A 类接线第五批守卫（2026-12-29，叠第四批 76d3b184 之上）。
 *
 * 第四批后 A 类（本地有文件未接线）余 9 站，本批清零。9 站逐图验
 * 全过无剔除：sha256 均不在 duplicateIcons 占位组（489 组）内；
 * PIL 拼图目视品牌归属——造剧「剧」字+播放键、排版小星星形吉祥物、
 * 蓝字典蓝书、ClickPrompt / AI Prompt Library 为宽幅横幅图但含
 * 品牌字样（局限：非方形 favicon，后续 B 类抓取可换方形真图）；
 * Excelly-AI / 灵夕翻译 / AI面试帮 为抽象标（域名精确文件名 +
 * 唯一 hash + 无矛盾文字）；XCell 为 SVG，<title> 自述
 * "XCell Terminal Cell mark"、结构判定。navigation /
 * navigation-default 两源同改（9 站均不在 seed-data，跳过）。
 * 本守卫钉死：两源 icon 指向本地文件、resolveSiteIcon 解析到该
 * 文件、文件落盘且为真实 PNG/SVG（magic + >32B）。
 */

const CASES: Array<{ url: string; title: string; expected: string }> = [
  { url: "https://www.clickprompt.org/", title: "ClickPrompt", expected: "/brand-icons/clickprompt-org.png" },
  { url: "https://aipromptlibrary.org/", title: "AI Prompt Library", expected: "/brand-icons/aipromptlibrary-org.png" },
  { url: "https://zaoju.art/", title: "造剧", expected: "/brand-icons/zaoju-art.png" },
  { url: "https://excelly-ai.io/", title: "Excelly-AI", expected: "/brand-icons/excelly-ai-io.png" },
  { url: "https://xcell.boxindx.cn/", title: "XCell", expected: "/brand-icons/xcell-boxindx-cn.svg" },
  { url: "https://lingxifanyi.com/", title: "灵夕翻译", expected: "/brand-icons/lingxifanyi-com.png" },
  { url: "https://www.lanzidian.com/", title: "蓝字典AI求职", expected: "/brand-icons/lanzidian-com.png" },
  { url: "https://aimianshibang.com/", title: "AI面试帮", expected: "/brand-icons/aimianshibang-com.png" },
  { url: "https://paibanxiaoxing.com/", title: "排版小星", expected: "/brand-icons/paibanxiaoxing-com.png" },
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

describe('resolveSiteIcon（图标 A 类接线第五批 9 站 2026-12-29）', () => {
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
