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
 * 先行接线 5 站中 3 站已于 2026-12-29 撤销（同图异域审计）：
 * 原注释以「同品牌，已在用此图」一句无来源断言，把他站图标接到了
 * 第二域名条目上——flowmusic.ai 误用 Google Flow Music
 * （flowmusic.app，原 ProducerAI）的图，属错引已证实；
 * magicstudio.ai 复用 magicstudio.com 的图、smodin.com 复用
 * smodin.io 的图，同品牌均无任何证据（官方域名/条款未提第二
 * 域名）。错图比字母更糟：三站 icon 已撤回字母兜底并登记
 * scripts/icon-coverage-baseline.json pendingQueue（maxMissing
 * 149→152 如实回升），待抓自有 favicon 实证后以独立文件名接线。
 * 本守卫改写（R7 不删意图）：保留真接线 2 站断言，新增撤销
 * 回归断言与通用同图异域登记断言——同一 icon 被不同 registrable
 * domain 引用必须登记在 SHARED_ICON_ALLOWLIST 且附证据 URL，
 * 清单外判红。
 */

const CASES: Array<{ url: string; title: string; expected: string }> = [
  // 小红书 Red Skill 平台，复用已落盘的小红书品牌图标
  { url: 'https://redskill.xiaohongshu.net/install.md', title: 'Red Skill', expected: '/brand-icons/xiaohongshu.png' },
  // 该站自身图标此前已抓落盘，仅 icon 字段仍指远端裸 favicon 被拦截
  { url: 'https://npmmirror.com', title: 'npmmirror', expected: '/brand-icons/npmmirror.png' },
]

/** 2026-12-29 撤销的同图异域接线：不得再引他站图标（回字母兜底）。 */
const REVOKED: Array<{ url: string; title: string; forbidden: string }> = [
  { url: 'https://flowmusic.ai/', title: 'Flow Music', forbidden: '/brand-icons/flowmusic.png' },
  { url: 'https://magicstudio.ai/', title: 'MagicStudio', forbidden: '/brand-icons/magicstudio.png' },
  { url: 'https://smodin.com/', title: 'Smodin AI Research Paper', forbidden: '/brand-icons/smodin.png' },
]

/**
 * 同图异域登记清单：同一 icon 路径被 ≥2 个 registrable domain
 * 引用时，必须在此登记全部域名并附同品牌证据 URL（官网条款/
 * 官方声明等可复核来源），否则通用断言判红。当前为空——
 * 2026-12-29 全量排查 3 组（flowmusic/magicstudio/smodin）
 * 均无同品牌证据，已撤第二域名 icon。
 */
const SHARED_ICON_ALLOWLIST: Array<{
  icon: string
  domains: string[]
  evidence: string
}> = []

type NavItem = { title?: string; href?: string; icon?: string }

function loadItems(file: string): NavItem[] {
  const path = fileURLToPath(
    new URL(`../src/navsphere/content/${file}`, import.meta.url)
  )
  const nav = JSON.parse(readFileSync(path, 'utf8')) as unknown
  const out: NavItem[] = []
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const v of node) walk(v)
    } else if (node && typeof node === 'object') {
      const rec = node as Record<string, unknown>
      if (typeof rec.href === 'string' && typeof rec.title === 'string') {
        out.push(rec as NavItem)
      }
      for (const v of Object.values(rec)) walk(v)
    }
  }
  walk(nav)
  return out
}

function navigationIcon(title: string, href: string): string | undefined {
  return loadItems('navigation.json').find(
    (item) => item.title === title && item.href === href
  )?.icon
}

const SECOND_LEVEL_SUFFIXES = new Set([
  'co.uk',
  'com.cn',
  'com.tw',
  'com.hk',
  'co.jp',
  'co.kr',
  'com.au',
  'com.br',
  'co.in',
])

function registrableDomain(hostname: string): string {
  const parts = hostname.toLowerCase().split('.')
  if (parts.length <= 2) return hostname.toLowerCase()
  return SECOND_LEVEL_SUFFIXES.has(parts.slice(-2).join('.'))
    ? parts.slice(-3).join('.')
    : parts.slice(-2).join('.')
}

describe('resolveSiteIcon（图标周检 2026-12-28 本地接线，2026-12-29 撤销 3 站错引）', () => {
  it.each(CASES)('$title 解析到 $expected', ({ url, title, expected }) => {
    const icon = navigationIcon(title, url)
    expect(icon, `${title} navigation.json icon`).toBe(expected)
    expect(resolveSiteIcon(url, title, icon)).toBe(expected)
  })

  it.each(REVOKED)(
    '$title 不得再引他站图标 $forbidden（回字母兜底）',
    ({ url, title, forbidden }) => {
      const icon = navigationIcon(title, url)
      expect(icon, `${title} navigation.json icon`).not.toBe(forbidden)
      expect(icon, `${title} 应无 icon 字段回字母`).toBeUndefined()
    }
  )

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

  it.each(['navigation.json', 'navigation-default.json'])(
    '%s 同图异域引用必须登记（附证据 URL），清单外判红',
    (file) => {
      const byIcon = new Map<string, Map<string, string>>()
      for (const item of loadItems(file)) {
        if (!item.icon || !item.href) continue
        let domain: string
        try {
          domain = registrableDomain(new URL(item.href).hostname)
        } catch {
          continue
        }
        if (!byIcon.has(item.icon)) byIcon.set(item.icon, new Map())
        byIcon.get(item.icon)?.set(domain, item.title ?? '')
      }
      const unregistered: string[] = []
      for (const [icon, domains] of byIcon) {
        if (domains.size < 2) continue
        const entry = SHARED_ICON_ALLOWLIST.find((e) => e.icon === icon)
        const covered =
          entry &&
          entry.evidence.startsWith('http') &&
          [...domains.keys()].every((d) => entry.domains.includes(d))
        if (!covered) {
          unregistered.push(
            `${icon} -> ${[...domains]
              .map(([d, t]) => `${t}(${d})`)
              .join(' vs ')}`
          )
        }
      }
      expect(
        unregistered,
        '同图异域未登记（须附同品牌证据 URL 登记 SHARED_ICON_ALLOWLIST，或撤第二域名 icon）'
      ).toEqual([])
    }
  )
})
