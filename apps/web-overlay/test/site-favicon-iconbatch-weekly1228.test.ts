import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolveSiteIcon } from '../src/components/site-favicon'

/**
 * 图标周检 2026-12-28 补图守卫（解析链真字母 151 站批次）。
 *
 * 本批电脑侧抓取通道阻塞（device net.fetch 全量 permission_denied，
 * 含 example.com 对照，疑 Clash TUN fake-IP 被判本地地址；无 SSH
 * 端点记录），146 站逐站登记待抓（verify-logs/icon-weekly-1228/
 * fill-register.tsv），不放占位图/字母图冒充。
 *
 * 先行接线 5 站：图标文件此前已本地化落盘 brand-icons（同品牌
 * 其它条目在用或该站自身图标已抓），仅 navigation.json 未接线
 * 致解析链回落字母。本守卫钉死：navigation.json 的 icon 指向
 * 本地文件、resolveSiteIcon 三参解析到该文件、文件存在且为
 * 真实 PNG（magic bytes + >32B）。
 */

const CASES: Array<{ url: string; title: string; expected: string }> = [
  // 小红书 Red Skill 平台，复用已落盘的小红书品牌图标
  { url: 'https://redskill.xiaohongshu.net/install.md', title: 'Red Skill', expected: '/brand-icons/xiaohongshu.png' },
  // 与 Imagine by Magic Studio（magicstudio.com）同品牌，已在用此图
  { url: 'https://magicstudio.ai/', title: 'MagicStudio', expected: '/brand-icons/magicstudio.png' },
  // 与 Producer.ai（flowmusic.app）同品牌，已在用此图
  { url: 'https://flowmusic.ai/', title: 'Flow Music', expected: '/brand-icons/flowmusic.png' },
  // 该站自身图标此前已抓落盘，仅 icon 字段仍指远端裸 favicon 被拦截
  { url: 'https://npmmirror.com', title: 'npmmirror', expected: '/brand-icons/npmmirror.png' },
  // 与 Smodin AI Content Detector（smodin.io）同品牌，已在用此图
  { url: 'https://smodin.com/', title: 'Smodin AI Research Paper', expected: '/brand-icons/smodin.png' },
]

function navigationIcon(title: string, href: string): string | undefined {
  const path = fileURLToPath(
    new URL('../src/navsphere/content/navigation.json', import.meta.url)
  )
  const nav = JSON.parse(readFileSync(path, 'utf8')) as {
    navigationItems: Array<{
      subCategories?: Array<{
        items?: Array<{ title?: string; href?: string; icon?: string }>
      }>
    }>
  }
  for (const top of nav.navigationItems) {
    for (const sub of top.subCategories ?? []) {
      for (const item of sub.items ?? []) {
        if (item.title === title && item.href === href) return item.icon
      }
    }
  }
  return undefined
}

describe('resolveSiteIcon（图标周检 2026-12-28 本地接线 5 站）', () => {
  it.each(CASES)('$title 解析到 $expected', ({ url, title, expected }) => {
    const icon = navigationIcon(title, url)
    expect(icon, `${title} navigation.json icon`).toBe(expected)
    expect(resolveSiteIcon(url, title, icon)).toBe(expected)
  })

  it('本地品牌资产落盘且为真实 PNG（magic + >32B）', () => {
    const dir = fileURLToPath(new URL('../public/brand-icons/', import.meta.url))
    for (const { expected } of CASES) {
      const name = expected.replace('/brand-icons/', '')
      const file = `${dir}${name}`
      // 单次读取同时验存在/大小/magic，避免 existsSync 后再读的
      // TOCTOU 模式（CodeQL js/file-system-race）；缺文件时 readFileSync
      // 直接抛错使本用例失败，断言强度不降。
      const buf = readFileSync(file)
      expect(buf.length, name).toBeGreaterThan(32)
      const head = buf.subarray(0, 8)
      expect(
        [...head],
        `${name} PNG magic`
      ).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    }
  })
})
