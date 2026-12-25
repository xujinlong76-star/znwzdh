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
const NAV_DEF_PATH = resolve(REPO, 'apps/web-overlay/src/navsphere/content/navigation-default.json')
const BASELINE_PATH = resolve(REPO, 'scripts/icon-coverage-baseline.json')

const BANNED_SHA_PREFIXES = ['6862727e78a6', 'c89562f5c206']

const RECOVERED: Array<[id: string, title: string, icon: string]> = [
  ['nav-51f7e1072642', 'KroWork', '/brand-icons/krowork.svg'],
  ['nav-2b437ebe9957', 'JoyAI', '/brand-icons/joyai-labs.png'],
  ['nav-d0ef2e494d58', 'Lumina', '/brand-icons/byteplus.png'],
  ['nav-cdd3c7b39d73', 'RHTV', '/brand-icons/rhtv-runninghub.ico'],
  ['nav-c1f233ed46b8', 'Showrunner', '/brand-icons/showrunner-studio.png'],
  ['nav-94d172ee1670', 'YOCO智能制课', '/brand-icons/yoco-me.png'],
  ['nav-d6730ab0b77f', 'likli', '/brand-icons/likli-net.png'],
  ['nav-65b2385f9169', 'Fitten Code', '/brand-icons/fitten-code.svg'],
  ['nav-2ef067a679e0', 'SkildArt', '/brand-icons/skildart-cn.svg'],
  ['nav-7e075a138cf4', 'Dream Machine', '/brand-icons/luma.png'],
  ['nav-0aea5fa596e1', 'transpic', '/brand-icons/transpic-ai.png'],
  ['nav-c491ca2d4cde', 'ArtarchStudio', '/brand-icons/artarch-ai.ico'],
  ['nav-b2f4b3fd138a', 'Artssy', '/brand-icons/artiphoria-ai.png'],
  ['nav-45772cfb06e3', 'Holopix AI', '/brand-icons/holopix-cn.png'],
  ['nav-b0eb19c2daeb', 'MagicStudio', '/brand-icons/magicstudio-com.svg'],
  ['nav-7397eec8c15c', 'PagePop Work', '/brand-icons/pagepop-ai.png'],
  ['nav-4d7d493d661e', 'Prodia', '/brand-icons/prodia-com.svg'],
  ['nav-30d1ea85f64c', 'Tavafa塔维法', '/brand-icons/tavafa-com.svg'],
  ['nav-1d622282114e', '飞影数字人', '/brand-icons/flyworks-hifly.webp'],
  ['nav-456c4b83d95c', 'Flow Music', '/brand-icons/flowmusic.png'],
  ['nav-b909186f30d5', '气泡音扒谱', '/brand-icons/bubbleloop-qipaoyin.png'],
  ['nav-65ffa0dd20ca', 'Phind', '/brand-icons/phind.svg'],
  ['nav-5160e3860c32', 'Pavo', '/brand-icons/pavo-ai-work.svg'],
  ['nav-261d14098fcf', 'GemDesign', '/brand-icons/gemdesign-gemcoder.png'],
  ['nav-6de39f2ff3f5', 'Magic Design', '/brand-icons/canva.png'],
  ['nav-3b7a7a364905', 'Pimento', '/brand-icons/pimento-design.ico'],
  ['nav-22a82d1712d5', '简单设计', '/brand-icons/jiansheji-cn.ico'],
  ['nav-4d7cea10b5a3', 'Smodin AI Research Paper', '/brand-icons/smodin.png'],
]

const STILL_PENDING_IDS = [
  'nav-be7fa9a764f1', // Video Studio (GoDaddy parked)
  'nav-7bab831c376a', // Booth.ai (shut down, Atom sale)
  'nav-c0793fd68e81', // Stylized (GoDaddy parked)
  'nav-e86978221b1f', // VoxCraft (CERT_HAS_EXPIRED)
  'nav-ac5a44d3a032', // AI Photos (GoDaddy parked)
  'nav-51b90898d5a0', // Kacha AI (GoDaddy parked)
  'nav-8b94171d99c6', // MetaDig (ECONNRESET)
  'nav-f6d7965f4a11', // AI设计神器 (GoDaddy parked)
  'nav-a8240e6bac4e', // TelehireAI面试 (ECONNRESET)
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

describe('单23 剩余37无图标站真实图标二轮守卫（37→9）', () => {
  it('覆盖率棘轮基线严格收紧（maxMissing<=9, maxMissingDefault<=9, maxRemote<=499, maxDuplicateFiles<=1374）', () => {
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))
    expect(baseline.maxMissing).toBeLessThanOrEqual(9)
    expect(baseline.maxMissingDefault).toBeLessThanOrEqual(9)
    expect(baseline.maxRemote).toBeLessThanOrEqual(499)
    expect(baseline.duplicateIcons?.maxDuplicateFiles).toBeLessThanOrEqual(1374)
    expect(baseline.pendingQueue.length).toBe(STILL_PENDING_IDS.length * 2)
  })

  it('28 站真标双向对齐落盘于 navigation.json 与 navigation-default.json，且零停放/零通用错图 SHA', () => {
    const navMap = walkSites(JSON.parse(readFileSync(NAV_PATH, 'utf8')).navigationItems)
    const defMap = walkSites(JSON.parse(readFileSync(NAV_DEF_PATH, 'utf8')).navigationItems)
    expect(RECOVERED.length).toBe(28)

    for (const [id, title, expectedIcon] of RECOVERED) {
      const n = navMap.get(id)
      const d = defMap.get(id)
      expect(n, `${title}(${id}) 应在 navigation.json 中`).toBeTruthy()
      expect(d, `${title}(${id}) 应在 navigation-default.json 中`).toBeTruthy()
      expect(n.icon, `${title}(${id}) navigation.icon`).toBe(expectedIcon)
      expect(d.icon, `${title}(${id}) navigation-default.icon`).toBe(expectedIcon)

      const overlayFile = resolve(OVERLAY_PUBLIC, `.${expectedIcon}`)
      const webFile = resolve(WEB_PUBLIC, `.${expectedIcon}`)
      expect(existsSync(overlayFile), `${expectedIcon} overlay 文件存在`).toBe(true)
      expect(existsSync(webFile), `${expectedIcon} web 镜像文件存在`).toBe(true)

      const buf = readFileSync(overlayFile)
      expect(isValidImageBuffer(buf, expectedIcon), `${expectedIcon} 魔数/SVG 合法`).toBe(true)
      const maxBytes = expectedIcon.endsWith('.svg') ? 50 * 1024 : 120 * 1024
      expect(buf.length, `${expectedIcon} 体积不超限`).toBeLessThanOrEqual(maxBytes)

      const sha = createHash('sha256').update(buf).digest('hex')
      for (const bad of BANNED_SHA_PREFIXES) {
        expect(sha.startsWith(bad), `${expectedIcon} 不得命中禁用错图 SHA ${bad}`).toBe(false)
      }
      expect(buf.equals(readFileSync(webFile)), `${expectedIcon} overlay/web 逐字节一致`).toBe(true)
    }
  })

  it('其余 9 站如实登记于 pendingQueue（两源各 9 条），且含 2026-12-25 实探证据', () => {
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))
    const byKey = new Map<string, any>(baseline.pendingQueue.map((q: any) => [`${q.source}:${q.id}`, q]))
    for (const id of STILL_PENDING_IDS) {
      for (const src of ['navigation', 'navigation-default']) {
        const entry = byKey.get(`${src}:${id}`)
        expect(entry, `缺失登记 ${src}:${id}`).toBeTruthy()
        expect(String(entry.reason)).toContain('2026-12-25')
        expect(String(entry.reason).length).toBeGreaterThanOrEqual(20)
      }
    }
  })

  it('4 个纯黑透明标（Prodia/Phind/Pavo/Pimento）配置 light 固定底块防深色隐身', () => {
    for (const [host, url] of [
      ['prodia.ai', 'https://prodia.ai/'],
      ['phind.com', 'https://www.phind.com/'],
      ['pavo.co', 'https://pavo.co/'],
      ['pimento.ai', 'https://pimento.ai/'],
    ] as const) {
      expect(LOGO_TILE_MAP[host], `${host} in LOGO_TILE_MAP`).toBe('light')
      expect(resolveLogoTile(url), `${url} resolveLogoTile`).toBe('light')
    }
  })
})
