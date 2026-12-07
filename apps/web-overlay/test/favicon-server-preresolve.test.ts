/**
 * §2.1 Favicon 下沉守卫（2026-12-07）：
 *  1. 注册表解析契约：服务端 brand-icon-registry 覆盖全部 LOCAL_LOGO_MAP
 *     精确/www/子域/大小写端口、标题规则、自定义图标守卫、最长后缀优先语义；
 *  2. data-loader 预解析链等价：processNavigationSubItem 产出的 icon 与
 *     logoTile 经客户端 SiteFavicon 守卫后与服务端注册表逐条一致；
 *  3. API 直喂表面零退化：/api/hub/assets/icon 对命中品牌表的站点直接 302
 *     返回本地 /brand-icons/… 相对路径，未命中再透传中枢代理；
 *  4. 客户端底块兜底表与服务端 LOGO_TILE_MAP 逐键一致；
 *  5. 下沉防回潮：site-favicon.tsx 不再内嵌 LOCAL_LOGO_ENTRIES 与
 *     Object.entries 线性扫表。
 * data-loader 字段集变更须同批更新本守卫（AGENTS.md 公共 loader 规则）。
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  LOCAL_LOGO_MAP,
  LOGO_TILE_MAP,
  resolveLogoTile as resolveLogoTileServer,
  resolveSiteIcon as resolveSiteIconServer,
} from '@/lib/server/brand-icon-registry'
import {
  resolveLogoTile as resolveLogoTileClient,
  resolveSiteIcon as resolveSiteIconClient,
} from '@/components/site-favicon'
import { processNavigationSubItem } from '@/lib/data-loader'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const hit = candidates.find((p) => {
    const s = p.replace(/\\/g, '/')
    return (s.includes('/web-overlay/') || s.endsWith('/web-overlay')) && readFileSync(join(p, 'package.json'), 'utf8')
  })
  if (!hit) throw new Error('无法定位 web-overlay 根目录')
  return hit
}

const ROOT = overlayRoot()

interface NavItem {
  id: string
  title: string
  href: string
  icon?: string
  useDefaultIcon?: boolean
}

function loadNavigationItems(): NavItem[] {
  const raw = JSON.parse(readFileSync(join(ROOT, 'src/navsphere/content/navigation.json'), 'utf8')) as {
    navigationItems: Array<{
      items?: NavItem[]
      subCategories?: Array<{ items?: NavItem[] }>
    }>
  }
  const items: NavItem[] = []
  for (const cat of raw.navigationItems) {
    for (const it of cat.items ?? []) items.push(it)
    for (const sub of cat.subCategories ?? []) for (const it of sub.items ?? []) items.push(it)
  }
  return items
}

describe('§2.1 服务端品牌注册表契约与 O(labels) 后缀匹配', () => {
  it('LOCAL_LOGO_MAP 精确/www/大写端口均命中对应资产', () => {
    const entries = Object.entries(LOCAL_LOGO_MAP)
    expect(entries.length).toBeGreaterThan(300)
    for (const [host, asset] of entries) {
      expect(resolveSiteIconServer(`https://${host}/`, '样本站')).toBe(asset)
      expect(resolveSiteIconServer(`https://${host.toUpperCase()}:8080/p`, '样本站')).toBe(asset)
    }
  })

  it('最长后缀优先：深子域命中更具体的品牌键而非泛根域', () => {
    expect(resolveSiteIconServer('https://sub.permit.mee.gov.cn/', '样本站')).toBe(
      LOCAL_LOGO_MAP['permit.mee.gov.cn'],
    )
    expect(resolveSiteIconServer('https://sub.lingxi.kdocs.cn/', '样本站')).toBe(
      LOCAL_LOGO_MAP['lingxi.kdocs.cn'],
    )
  })

  it('标题规则、自定义图标守卫与 GitHub 头像行为正确', () => {
    expect(resolveSiteIconServer('https://www.gov.cn/', '中国政府网')).toBe('/brand-icons/gov.png')
    expect(resolveSiteIconServer('https://huggingface.co/papers', 'Hugging Face Papers')).toBe(
      '/brand-icons/huggingface-papers.svg',
    )
    expect(resolveSiteIconServer('https://example.com/', '样本站', 'https://cdn.example.com/logo.png')).toBe(
      'https://cdn.example.com/logo.png',
    )
    expect(resolveSiteIconServer('https://example.com/', '样本站', 'https://icon.horse/icon/example.com')).toBe('')
    expect(resolveSiteIconServer('https://example.com/', '样本站', 'https://example.com/favicon.ico')).toBe('')
    expect(resolveSiteIconServer('https://github.com/someowner/repo', '某仓库')).toBe(
      'https://github.com/someowner.png?size=64',
    )
    expect(resolveSiteIconServer('https://unknown-site-xyz.example/', '未知站')).toBe('')
  })

  it('客户端底块兜底表与服务端 LOGO_TILE_MAP 逐键一致', () => {
    const hosts = [
      ...Object.keys(LOGO_TILE_MAP),
      ...Object.keys(LOGO_TILE_MAP).map((k) => `sub.${k}`),
      ...Object.keys(LOGO_TILE_MAP).map((k) => `a.b.${k}`),
      'example.com',
      'www.ollama.com',
    ]
    for (const h of hosts) {
      const url = `https://${h}/`
      expect(resolveLogoTileClient(url)).toBe(resolveLogoTileServer(url))
    }
  })
})

describe('§2.1 data-loader 预解析链等价', () => {
  it('真实导航数据：processNavigationSubItem 预解析 icon 经客户端守卫后与服务端注册表逐条一致', () => {
    const items = loadNavigationItems()
    expect(items.length).toBeGreaterThan(1000)
    const diffs: Array<{ id: string; href: string; expected: string; chained: string }> = []
    let brandHits = 0
    let proxyFallbacks = 0
    for (const it of items) {
      if (it.useDefaultIcon === true) continue
      const processed = processNavigationSubItem(it as never)
      const chained = resolveSiteIconClient(processed.href, processed.title, processed.icon)
      const expected = resolveSiteIconServer(it.href, it.title, it.icon)
      if (expected.startsWith('/brand-icons/')) brandHits++
      if (expected === '') proxyFallbacks++
      if (chained !== expected) diffs.push({ id: it.id, href: it.href, expected, chained })
    }
    expect(brandHits).toBeGreaterThan(0)
    expect(proxyFallbacks).toBeGreaterThan(0)
    expect(diffs).toEqual([])
  })

  it('预解析 logoTile 与服务端注册表逐条一致', () => {
    const items = loadNavigationItems()
    for (const it of items) {
      if (it.useDefaultIcon === true) continue
      const processed = processNavigationSubItem(it as never)
      expect(processed.logoTile ?? null).toBe(resolveLogoTileServer(it.href))
    }
  })
})

describe('§2.1 API 直喂表面 BFF 品牌图标兜底与下沉防回潮', () => {
  it('/api/hub/assets/icon 在网关路由内接入服务端品牌表直出 302 相对路径', () => {
    const route = readFileSync(join(ROOT, 'src/app/api/hub/[...path]/route.ts'), 'utf8')
    expect(route).toContain("from '@/lib/server/brand-icon-registry'")
    expect(route).toContain("cleanPath[0] === 'assets'")
    expect(route).toContain("cleanPath[1] === 'icon'")
    expect(route).toContain('status: 302')
  })

  it('客户端组件不再内嵌品牌表与线性扫表', () => {
    const client = readFileSync(join(ROOT, 'src/components/site-favicon.tsx'), 'utf8')
    expect(client).not.toContain('LOCAL_LOGO_ENTRIES')
    expect(client).not.toContain('Object.entries(LOCAL_LOGO_MAP)')
    expect(client).not.toContain('Object.entries(LOGO_TILE_MAP)')
    expect(client).not.toContain("from '@/lib/server/brand-icon-registry'")
  })

  it('注册表后缀匹配只走 lookupBySuffix（无 Object.entries 遍历映射表）', () => {
    const registry = readFileSync(join(ROOT, 'src/lib/server/brand-icon-registry.ts'), 'utf8')
    const code = registry.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
    expect(code).not.toContain('Object.entries(LOCAL_LOGO_MAP)')
    expect(code).not.toContain('Object.entries(LOGO_TILE_MAP)')
    expect(code).toContain('lookupBySuffix(LOCAL_LOGO_MAP, hostname)')
  })
})
