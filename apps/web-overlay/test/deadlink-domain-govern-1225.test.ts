import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { LOGO_TILE_MAP, resolveLogoTile } from '../src/components/site-favicon'

const REPO = fileURLToPath(new URL('../../..', import.meta.url))
const OVERLAY_PUBLIC = resolve(REPO, 'apps/web-overlay/public')
const WEB_PUBLIC = resolve(REPO, 'apps/web/public')
const NAV_PATH = resolve(REPO, 'apps/web-overlay/src/navsphere/content/navigation.json')
const CSS_PATH = resolve(REPO, 'apps/web-overlay/src/styles/globals.css')
const BASELINE_PATH = resolve(REPO, 'scripts/icon-coverage-baseline.json')

const BANNED_SHA_PREFIXES = ['6862727e78a6', 'c89562f5c206']
const BING_MAGNIFIER_SHA = '97340821c049'

/** 23 站严格 TLS 实测（含负对照 DEPTH_ZERO_SELF_SIGNED_CERT）确认新官方域 + 真实图标 */
const MIGRATED_DOMAINS: Array<[id: string, title: string, expectedHref: string, expectedIcon: string]> = [
  ['nav-2b437ebe9957', 'JoyAI', 'https://joyai-labs.jd.com/', '/brand-icons/joyai-labs.png'],
  ['nav-cdd3c7b39d73', 'RHTV', 'https://rhtv.runninghub.cn/projects', '/brand-icons/rhtv-runninghub.ico'],
  ['nav-c1f233ed46b8', 'Showrunner', 'https://www.showrunnerstudio.com/', '/brand-icons/showrunner-studio.png'],
  ['nav-94d172ee1670', 'YOCO智能制课', 'https://www.yoco.me/', '/brand-icons/yoco-me.png'],
  ['nav-d6730ab0b77f', 'likli', 'https://likli.net/', '/brand-icons/likli-net.png'],
  ['nav-2ef067a679e0', 'SkildArt', 'https://www.skildart.cn/', '/brand-icons/skildart-cn.svg'],
  ['nav-7e075a138cf4', 'Dream Machine', 'https://lumalabs.ai/dream-machine', '/brand-icons/luma.png'],
  ['nav-0aea5fa596e1', 'transpic', 'https://transpic.ai/', '/brand-icons/transpic-ai.png'],
  ['nav-c491ca2d4cde', 'ArtarchStudio', 'https://www.artarch.ai/', '/brand-icons/artarch-ai.ico'],
  ['nav-b2f4b3fd138a', 'Artssy', 'https://artiphoria.ai/', '/brand-icons/artiphoria-ai.png'],
  ['nav-45772cfb06e3', 'Holopix AI', 'https://holopix.cn/', '/brand-icons/holopix-cn.png'],
  ['nav-b0eb19c2daeb', 'MagicStudio', 'https://magicstudio.com/', '/brand-icons/magicstudio-com.svg'],
  ['nav-7397eec8c15c', 'PagePop Work', 'https://www.pagepop.ai/', '/brand-icons/pagepop-ai.png'],
  ['nav-4d7d493d661e', 'Prodia', 'https://prodia.com/', '/brand-icons/prodia-com.svg'],
  ['nav-30d1ea85f64c', 'Tavafa塔维法', 'https://www.tavafa.com/', '/brand-icons/tavafa-com.svg'],
  ['nav-1d622282114e', '飞影数字人', 'https://hifly.cc/', '/brand-icons/flyworks-hifly.webp'],
  ['nav-456c4b83d95c', 'Flow Music', 'https://www.flowmusic.app/', '/brand-icons/flowmusic.png'],
  ['nav-b909186f30d5', '气泡音扒谱', 'https://loop.qipaoyin.com/', '/brand-icons/bubbleloop-qipaoyin.png'],
  ['nav-5160e3860c32', 'Pavo', 'https://app.pavo-ai.work/', '/brand-icons/pavo-ai-work.svg'],
  ['nav-261d14098fcf', 'GemDesign', 'https://design.gemcoder.com/', '/brand-icons/gemdesign-gemcoder.png'],
  ['nav-3b7a7a364905', 'Pimento', 'https://pimento.design/', '/brand-icons/pimento-design.ico'],
  ['nav-22a82d1712d5', '简单设计', 'https://jiansheji.cn/', '/brand-icons/jiansheji-cn.ico'],
  ['nav-4d7cea10b5a3', 'Smodin AI Research Paper', 'https://smodin.io/writer/research-paper', '/brand-icons/smodin.png'],
]

const BING_REAL_ICONS: Array<[id: string, title: string, expectedIcon: string]> = [
  ['nav-11dbcf9b01d3', '必应 Bing', '/brand-icons/bing-official.ico'],
  ['nav-34a0142bf94d', 'Bing Image Creator', '/brand-icons/bing-com-nav-34.svg'],
  ['nav-0b0ccc442f6b', '必应翻译', '/brand-icons/bing-translator.svg'],
]

function walkSites(items: any[], map = new Map<string, any>()) {
  for (const it of items ?? []) {
    if (it && typeof it.href === 'string' && it.href) {
      map.set(String(it.id ?? it.href), it)
    }
    walkSites(it?.items, map)
    walkSites(it?.subCategories, map)
  }
  return map
}

function isValidImageBuffer(buf: Buffer, iconPath: string): boolean {
  if (buf.length < 100) return false
  if (iconPath.endsWith('.svg')) {
    const text = buf.toString('utf8')
    return /<svg[\s>]/i.test(text) && /<\/svg>/i.test(text) && !/<!doctype\s+html/i.test(text)
  }
  if (iconPath.endsWith('.png')) {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
  }
  if (iconPath.endsWith('.ico')) {
    const isIco = buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    return isIco || isPng
  }
  if (iconPath.endsWith('.webp')) {
    return buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP'
  }
  return false
}

describe('单26 死链新域名迁移、子站 order 过渡修复与必应图标去碰撞守卫', () => {
  it('globals.css [data-sub-links-wall] > a 禁止 transition-all（防误动画 CSS order）', () => {
    const css = readFileSync(CSS_PATH, 'utf8')
    const anchor = '[data-sub-links-wall] > a {'
    const start = css.indexOf(anchor)
    expect(start).toBeGreaterThan(-1)
    const block = css.slice(start, css.indexOf('}', start))
    expect(block).not.toContain('transition-all')
    expect(block).toContain('transition-[border-color,background-color,box-shadow]')
  })

  it('23 站已迁移至严格 TLS 验活新官方域并同步真实图标（零停放/零错图 SHA）', () => {
    const navMap = walkSites(JSON.parse(readFileSync(NAV_PATH, 'utf8')).navigationItems)
    expect(MIGRATED_DOMAINS.length).toBe(23)

    for (const [id, title, expectedHref, expectedIcon] of MIGRATED_DOMAINS) {
      const n = navMap.get(id)
      expect(n, `${title}(${id}) 应在 navigation.json 中`).toBeTruthy()
      expect(n.href, `${title}(${id}) href`).toBe(expectedHref)
      expect(n.icon, `${title}(${id}) icon`).toBe(expectedIcon)

      const overlayFile = resolve(OVERLAY_PUBLIC, `.${expectedIcon}`)
      const webFile = resolve(WEB_PUBLIC, `.${expectedIcon}`)
      expect(existsSync(overlayFile), `${expectedIcon} overlay 存在`).toBe(true)
      expect(existsSync(webFile), `${expectedIcon} web 镜像存在`).toBe(true)

      const buf = readFileSync(overlayFile)
      expect(isValidImageBuffer(buf, expectedIcon), `${expectedIcon} 魔数合法`).toBe(true)
      const sha = createHash('sha256').update(buf).digest('hex')
      for (const bad of BANNED_SHA_PREFIXES) {
        expect(sha.startsWith(bad), `${expectedIcon} 禁用 SHA ${bad}`).toBe(false)
      }
      expect(buf.equals(readFileSync(webFile)), `${expectedIcon} 双端逐字节一致`).toBe(true)
    }
  })

  it('必应三站在 navigation.json 指向各自独立真标且零放大镜碰撞', () => {
    const navMap = walkSites(JSON.parse(readFileSync(NAV_PATH, 'utf8')).navigationItems)
    const shas = new Set<string>()
    for (const [id, title, expectedIcon] of BING_REAL_ICONS) {
      const n = navMap.get(id)
      expect(n, `${title}(${id})`).toBeTruthy()
      expect(n.icon, `${title}(${id}) icon`).toBe(expectedIcon)
      const buf = readFileSync(resolve(OVERLAY_PUBLIC, `.${expectedIcon}`))
      expect(isValidImageBuffer(buf, expectedIcon)).toBe(true)
      const sha = createHash('sha256').update(buf).digest('hex')
      expect(sha.startsWith(BING_MAGNIFIER_SHA), `${expectedIcon} 不得为放大镜占位`).toBe(false)
      expect(shas.has(sha), `${expectedIcon} 三站之间 SHA 唯一`).toBe(false)
      shas.add(sha)
      expect(buf.equals(readFileSync(resolve(WEB_PUBLIC, `.${expectedIcon}`)))).toBe(true)
    }
  })

  it('Prodia/Pavo/Pimento 新官方域纯黑透明标配置 light 固定白底块防深色隐身', () => {
    for (const [host, url] of [
      ['prodia.com', 'https://prodia.com/'],
      ['pavo-ai.work', 'https://app.pavo-ai.work/'],
      ['pimento.design', 'https://pimento.design/'],
    ] as const) {
      expect(LOGO_TILE_MAP[host], `${host} in LOGO_TILE_MAP`).toBe('light')
      expect(resolveLogoTile(url), `${url} resolveLogoTile`).toBe('light')
    }
  })

  it('图标覆盖棘轮基线收紧（maxMissing<=14, maxMissingDefault<=37, maxRemote<=499）', () => {
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))
    expect(baseline.maxMissing).toBeLessThanOrEqual(14)
    expect(baseline.maxMissingDefault).toBeLessThanOrEqual(37)
    expect(baseline.maxRemote).toBeLessThanOrEqual(499)
  })
})
