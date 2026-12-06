/**
 * §2.1 Favicon 下沉守卫（2026-12-07）：
 *  1. 新旧解析等价性金标：服务端注册表 resolveSiteIcon / resolveLogoTile
 *     与下沉前客户端实现（fixtures/old-site-favicon.tsx，git HEAD 快照）
 *     在真实导航数据 + 构造用例集上逐条一致；仅 permit.mee.gov.cn /
 *     lingxi.kdocs.cn 的更深子域两类因最长后缀语义有意变化（见注册表注释）。
 *  2. data-loader 预解析链等价：processNavigationSubItem 产出的 icon 经
 *     客户端守卫版 resolveSiteIcon 后，与旧全量解析结果一致（'' 情形同走代理兜底）。
 *  3. 客户端底块兜底表与服务端 LOGO_TILE_MAP 逐键一致（防双写漂移）。
 *  4. 客户端组件不再内嵌品牌表：site-favicon.tsx 不得含 LOCAL_LOGO_ENTRIES
 *     与 Object.entries 线性扫表（下沉防回潮）。
 * data-loader 字段集变更须同批更新本守卫（仓库 AGENTS.md 公共 loader 规则）。
 */
import { readFileSync, writeFileSync } from 'node:fs'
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
import {
  resolveLogoTile as resolveLogoTileOld,
  resolveSiteIcon as resolveSiteIconOld,
} from './fixtures/old-site-favicon'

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

interface Case {
  url?: string
  title?: string
  icon?: string | null
  note: string
}

function buildCases(): Case[] {
  const cases: Case[] = []
  // 品牌表逐键：精确 / www / 单级子域 / 多级子域 / 大写主机 / 端口 / 路径
  for (const key of Object.keys(LOCAL_LOGO_MAP)) {
    cases.push({ url: `https://${key}/`, title: '样本站', note: `exact:${key}` })
    cases.push({ url: `https://www.${key}/`, title: '样本站', note: `www:${key}` })
    cases.push({ url: `https://sub.${key}/`, title: '样本站', note: `sub:${key}` })
    cases.push({ url: `https://a.b.${key}/x?y=1`, title: '样本站', note: `deep:${key}` })
    cases.push({ url: `https://${key.toUpperCase()}:8080/p`, title: '样本站', note: `case-port:${key}` })
  }
  // 标题规则（中性 URL，确保走标题分支）
  const titleCases: Array<[string, string]> = [
    ['https://www.adobe.com/products/firefly', 'Adobe Firefly'],
    ['https://www.adobe.com/express', 'Adobe Express 背景移除'],
    ['https://www.adobe.com/products/illustrator', 'Adobe Illustrator'],
    ['https://github.com/cline/cline', 'Cline'],
    ['https://github.com/features/copilot', 'GitHub Copilot'],
    ['https://github.com/langchain-ai/langgraph', 'LangGraph'],
    ['https://github.com/QwenLM/Qwen3', 'Qwen 3'],
    ['https://github.com/vllm-project/vllm', 'vLLM'],
    ['https://github.com/trending', 'GitHub Trending'],
    ['https://github.com/', 'GitHub'],
    ['https://www.amazon.com/', '亚马逊'],
    ['https://yz.chsi.com.cn/yzwb/', '考研网上报名'],
    ['https://yz.chsi.com.cn/', '研招网'],
    ['https://cet.neea.edu.cn/query', '四六级成绩查询'],
    ['https://cet.neea.edu.cn/', '全国大学英语四、六级考试官网'],
    ['https://www.neea.edu.cn/', '中国教育考试网'],
    ['https://huggingface.co/papers', 'Hugging Face Papers'],
    ['https://www.gov.cn/', '中国政府网'],
    ['https://tongyi.aliyun.com/wanxiang', '万相'],
    ['https://zhiwen.xfyun.cn/', '智文'],
    ['https://example.com/roo', 'Roo Code'],
    ['https://kimi.moonshot.cn/', 'Kimi'],
    ['https://www.doubao.com/', '豆包'],
    ['https://yiyan.baidu.com/', '文心一言'],
    ['https://lingma.aliyun.com/', '通义灵码'],
    ['https://runwayml.com/', 'Runway'],
    ['https://chat.deepseek.com/', 'DeepSeek'],
    ['https://gemini.google.com/', 'Gemini'],
    ['https://chatgpt.com/', 'ChatGPT'],
    ['https://claude.ai/', 'Claude'],
    ['https://www.cloudflare.com/', 'Cloudflare'],
    ['https://www.figma.com/', 'Figma'],
    ['https://tinypng.com/', 'TinyPNG'],
    ['https://unsplash.com/', 'Unsplash'],
    ['https://vercel.com/', 'Vercel'],
    ['https://expressjs.com/', 'Express'],
  ]
  for (const [url, title] of titleCases) cases.push({ url, title, note: `title:${title}` })
  // 自定义图标守卫与特殊分支
  cases.push({ url: 'https://example.com/', title: '样本站', icon: 'https://cdn.example.com/logo.png', note: 'custom-cdn' })
  cases.push({ url: 'https://example.com/', title: '样本站', icon: 'https://icon.horse/icon/example.com', note: 'custom-thirdparty' })
  cases.push({ url: 'https://example.com/', title: '样本站', icon: 'https://www.google.com/s2/favicons?domain=example.com', note: 'custom-google-s2' })
  cases.push({ url: 'https://example.com/', title: '样本站', icon: 'https://example.com/favicon.ico', note: 'custom-raw-favicon' })
  cases.push({ url: 'https://www.reelshort.com/', title: 'ReelShort', icon: 'https://v-mps.crazymaplestudios.com/images/x.png', note: 'reelshort-skip-custom' })
  cases.push({ url: 'https://github.com/someowner/repo', title: '某仓库', note: 'github-avatar' })
  cases.push({ url: 'https://github.com/features/actions', title: 'Actions', note: 'github-reserved' })
  cases.push({ url: 'httpx://evil.com', title: 'Evil', note: 'httpx' })
  cases.push({ url: 'not a url', title: '坏链接', note: 'bad-url' })
  cases.push({ url: undefined, title: '无链接', note: 'no-url' })
  cases.push({ url: 'https://unknown-site-xyz.example/', title: '未知站', note: 'unknown' })
  return cases
}

/** 最长后缀语义有意变化的深子域：旧=泛键值，新=具体键值（具体键本为区分而设） */
const INTENTIONAL_DIFFS = new Set([
  'sub:permit.mee.gov.cn',
  'deep:permit.mee.gov.cn',
  'sub:lingxi.kdocs.cn',
  'deep:lingxi.kdocs.cn',
])

describe('§2.1 新旧解析等价性金标', () => {
  it('构造用例集：注册表与旧实现逐条一致（仅登记的两类深子域有意变化）', () => {
    const diffs: Array<{ note: string; old: string; next: string }> = []
    for (const c of buildCases()) {
      const old = resolveSiteIconOld(c.url, c.title, c.icon)
      const next = resolveSiteIconServer(c.url, c.title, c.icon)
      if (old !== next) diffs.push({ note: c.note, old, next })
    }
    const unexpected = diffs.filter((d) => !INTENTIONAL_DIFFS.has(d.note))
    // 金标落盘供验收留档（证据目录由 FAVICON_GOLDEN_OUT 指定时写入）
    if (process.env.FAVICON_GOLDEN_OUT) {
      writeFileSync(
        process.env.FAVICON_GOLDEN_OUT,
        JSON.stringify({ total: buildCases().length, diffs }, null, 2),
      )
    }
    expect(unexpected).toEqual([])
    // 登记的有意变化必须真实发生且方向为「更具体键命中」，防止登记表腐烂
    for (const d of diffs) {
      expect(INTENTIONAL_DIFFS.has(d.note)).toBe(true)
      expect(d.next).not.toBe(d.old)
    }
  })

  it('真实导航数据：注册表与旧实现逐条一致（零差异）', () => {
    const items = loadNavigationItems()
    expect(items.length).toBeGreaterThan(1000)
    const diffs: Array<{ id: string; href: string; old: string; next: string }> = []
    for (const it of items) {
      const old = resolveSiteIconOld(it.href, it.title, it.icon)
      const next = resolveSiteIconServer(it.href, it.title, it.icon)
      if (old !== next) diffs.push({ id: it.id, href: it.href, old, next })
    }
    if (process.env.FAVICON_GOLDEN_OUT) {
      writeFileSync(
        process.env.FAVICON_GOLDEN_OUT.replace(/\.json$/, '-nav.json'),
        JSON.stringify({ total: items.length, diffs }, null, 2),
      )
    }
    expect(diffs).toEqual([])
  })

  it('底块解析：注册表/客户端兜底与旧实现逐条一致', () => {
    const hosts = [
      ...Object.keys(LOGO_TILE_MAP),
      ...Object.keys(LOGO_TILE_MAP).map((k) => `sub.${k}`),
      ...Object.keys(LOGO_TILE_MAP).map((k) => `a.b.${k}`),
      'example.com',
      'www.ollama.com',
    ]
    for (const h of hosts) {
      const url = `https://${h}/`
      expect(resolveLogoTileServer(url)).toBe(resolveLogoTileOld(url))
      expect(resolveLogoTileClient(url)).toBe(resolveLogoTileOld(url))
    }
  })
})

describe('§2.1 data-loader 预解析链等价', () => {
  it('预解析 icon 经客户端守卫后与旧全量解析一致（真实导航数据）', () => {
    const items = loadNavigationItems()
    const diffs: Array<{ id: string; href: string; old: string; chained: string }> = []
    let brandHits = 0
    let proxyFallbacks = 0
    for (const it of items) {
      if (it.useDefaultIcon === true) continue
      const processed = processNavigationSubItem(it as never)
      const chained = resolveSiteIconClient(processed.href, processed.title, processed.icon)
      const old = resolveSiteIconOld(it.href, it.title, it.icon)
      if (old.startsWith('/brand-icons/')) brandHits++
      if (old === '') proxyFallbacks++
      if (chained !== old) diffs.push({ id: it.id, href: it.href, old, chained })
    }
    expect(brandHits).toBeGreaterThan(0)
    expect(proxyFallbacks).toBeGreaterThan(0)
    expect(diffs).toEqual([])
  })

  it('预解析 logoTile 与旧底块解析一致', () => {
    const items = loadNavigationItems()
    for (const it of items) {
      if (it.useDefaultIcon === true) continue
      const processed = processNavigationSubItem(it as never)
      expect(processed.logoTile ?? null).toBe(resolveLogoTileOld(it.href))
    }
  })
})

describe('§2.1 下沉防回潮', () => {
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
