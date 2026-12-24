import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const SCRIPT = resolve('scripts/check-home-perf-budget.mjs')
const BUDGET_PATH = resolve('scripts/home-perf-budget.json')

const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
)

function runCli(args: string[]) {
  const res = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' })
  let json: any = null
  try {
    json = JSON.parse(res.stdout)
  } catch {
    json = null
  }
  return { code: res.status ?? -1, stdout: res.stdout, stderr: res.stderr, json }
}

function makeFixtureRoot(opts: {
  navIcon?: string
  createIcon?: { name: string; content: Buffer | string }
  cardCode?: string
}) {
  const root = mkdtempSync(join(tmpdir(), 'home-perf-budget-'))
  mkdirSync(join(root, 'apps/web-overlay/public/brand-icons'), { recursive: true })
  mkdirSync(join(root, 'apps/web-overlay/public/icons'), { recursive: true })
  mkdirSync(join(root, 'apps/web-overlay/src/navsphere/content'), { recursive: true })
  mkdirSync(join(root, 'apps/web-overlay/src/components'), { recursive: true })
  mkdirSync(join(root, 'apps/api/src'), { recursive: true })

  if (opts.createIcon) {
    writeFileSync(join(root, 'apps/web-overlay/public/brand-icons', opts.createIcon.name), opts.createIcon.content)
  }
  const nav = {
    navigationItems: [
      {
        id: 'cat-1',
        title: 'AI',
        enabled: true,
        items: [{ id: 's1', title: 'S1', href: 'https://example.com', icon: opts.navIcon ?? '/brand-icons/ok.png', enabled: true }],
      },
    ],
  }
  writeFileSync(join(root, 'apps/web-overlay/src/navsphere/content/navigation.json'), JSON.stringify(nav))
  writeFileSync(join(root, 'apps/web-overlay/src/navsphere/content/navigation-default.json'), JSON.stringify(nav))
  writeFileSync(join(root, 'apps/api/src/seed-data.json'), JSON.stringify({ sites: [] }))
  writeFileSync(
    join(root, 'apps/web-overlay/src/components/navigation-card.tsx'),
    opts.cardCode ?? '<img src={x} width={36} height={36} loading="lazy" decoding="async" />',
  )
  return root
}

describe('单29 首页性能预算守卫（先红证伪 + 真实仓库审计）', () => {
  it('预算配置与脚本存在，且首页 HTML/gzip/RSC/图片阈值按单A收紧', () => {
    expect(existsSync(SCRIPT)).toBe(true)
    expect(existsSync(BUDGET_PATH)).toBe(true)
    const budget = JSON.parse(readFileSync(BUDGET_PATH, 'utf8'))
    expect(budget.html.maxBytes).toBeLessThanOrEqual(600_000)
    expect(budget.html.maxGzipBytes).toBeLessThanOrEqual(150_000)
    expect(budget.rsc.maxFlightBytes).toBeLessThanOrEqual(102_400)
    expect(budget.rsc.maxChunks).toBeLessThanOrEqual(40)
    expect(budget.images.maxBrokenLocalRefs).toBe(0)
  })

  it('HTML / RSC / gzip 在预算内全绿，且能复现单A 53KB 档', () => {
    const dir = mkdtempSync(join(tmpdir(), 'home-perf-html-'))
    try {
      const f = join(dir, 'home.html')
      const rscPayload = 'a'.repeat(53 * 1024)
      writeFileSync(f, `<!doctype html><html><body><script>self.__next_f.push([1,"${rscPayload}"])</script></body></html>`)
      const { code, json } = runCli([`--file=${f}`, '--json'])
      expect(code).toBe(0)
      expect(json.ok).toBe(true)
      expect(json.html.flightBytes).toBe(53 * 1024)
      expect(json.html.gzipBytes).toBeGreaterThan(0)
      expect(json.html.gzipBytes).toBeLessThan(json.html.bytes)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('超预算必红：RSC flight 371KB 回退（即便总 HTML < 600KB）、HTML 超 600KB、gzip 超 150KB、截断均判 exit 1', () => {
    const dir = mkdtempSync(join(tmpdir(), 'home-perf-red-'))
    try {
      // 1) RSC flight regression (371KB > 100KB, total HTML < 600KB)
      const fRsc = join(dir, 'rsc-over.html')
      writeFileSync(fRsc, `<!doctype html><html><body><script>self.__next_f.push([1,"${'b'.repeat(371 * 1024)}"])</script></body></html>`)
      const rRsc = runCli([`--file=${fRsc}`, '--json'])
      expect(rRsc.code).toBe(1)
      expect(rRsc.json.errors.join(' ')).toContain('flight')

      // 2) HTML total > 600KB
      const fHtml = join(dir, 'html-over.html')
      writeFileSync(fHtml, `<!doctype html><html><body>${'x'.repeat(610 * 1024)}</body></html>`)
      const rHtml = runCli([`--file=${fHtml}`, '--json'])
      expect(rHtml.code).toBe(1)
      expect(rHtml.json.errors.join(' ')).toContain('html')

      // 3) Incompressible payload triggers gzip > 150KB even if HTML <= 600KB
      const fGzip = join(dir, 'gzip-over.html')
      const noisy = randomBytes(180_000).toString('base64')
      writeFileSync(fGzip, `<!doctype html><html><body>${noisy}</body></html>`)
      const rGzip = runCli([`--file=${fGzip}`, '--json'])
      expect(rGzip.code).toBe(1)
      expect(rGzip.json.errors.join(' ')).toContain('gzip')

      // 4) Truncated HTML (no </html>)
      const fTrunc = join(dir, 'trunc.html')
      writeFileSync(fTrunc, '<!doctype html><html><body>cut off')
      const rTrunc = runCli([`--file=${fTrunc}`, '--json'])
      expect(rTrunc.code).toBe(1)
      expect(rTrunc.json.errors.join(' ')).toContain('截断')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('图片审计坏夹具必红：破图引用、SVG > 50KB、核心卡片缺 loading="lazy" 均判 exit 1', () => {
    const brokenRoot = makeFixtureRoot({ navIcon: '/brand-icons/missing.png' })
    const bigSvgRoot = makeFixtureRoot({
      navIcon: '/brand-icons/big.svg',
      createIcon: { name: 'big.svg', content: `<svg xmlns="http://www.w3.org/2000/svg">${'a'.repeat(55 * 1024)}</svg>` },
    })
    const eagerCardRoot = makeFixtureRoot({
      navIcon: '/brand-icons/ok.png',
      createIcon: { name: 'ok.png', content: PNG_1X1 },
      cardCode: '<img src={x} width={36} height={36} />',
    })
    try {
      const rBroken = runCli([`--root=${brokenRoot}`, '--audit-images', '--json'])
      expect(rBroken.code).toBe(1)
      expect(rBroken.json.errors.join(' ')).toContain('破图')
      const rSvg = runCli([`--root=${bigSvgRoot}`, '--audit-images', '--json'])
      expect(rSvg.code).toBe(1)
      expect(rSvg.json.errors.join(' ')).toContain('SVG')
      const rLazy = runCli([`--root=${eagerCardRoot}`, '--audit-images', '--json'])
      expect(rLazy.code).toBe(1)
      expect(rLazy.json.errors.join(' ')).toContain('loading="lazy"')
    } finally {
      rmSync(brokenRoot, { recursive: true, force: true })
      rmSync(bigSvgRoot, { recursive: true, force: true })
      rmSync(eagerCardRoot, { recursive: true, force: true })
    }
  })

  it('真实仓库 --audit-images 通过：破图 0、超大图清单与 lazy 审计输出完整', () => {
    const { code, json } = runCli(['--audit-images', '--json'])
    expect(code).toBe(0)
    expect(json.ok).toBe(true)
    expect(json.images.brokenLocalRefs).toBe(0)
    expect(json.images.overLimitFiles).toHaveLength(0)
    expect(json.images.totalFiles).toBeGreaterThan(7000)
    expect(Array.isArray(json.images.oversizeTop)).toBe(true)
    expect(json.images.lazyAudit.failed).toHaveLength(0)
  })

  it('响应头缓存隔离审计：禁 unsafe-inline、禁 public/s-maxage、必带 Vary: Cookie、BYPASS 必带 no-store', async () => {
    const mod = await import(pathToFileURL(SCRIPT).href)
    const okHit = mod.auditHomeCacheHeaders({
      'cache-control': 'private, no-cache, must-revalidate',
      vary: 'Cookie, Authorization, RSC',
      'x-home-cache': 'HIT',
      'content-security-policy': "script-src 'nonce-abc123' 'self'",
    }, 'hit')
    expect(okHit.ok).toBe(true)

    const badPublic = mod.auditHomeCacheHeaders({
      'cache-control': 'public, s-maxage=60',
      vary: 'Cookie',
      'x-home-cache': 'HIT',
      'content-security-policy': "script-src 'nonce-abc123' 'unsafe-inline'",
    }, 'hit')
    expect(badPublic.ok).toBe(false)
    expect(badPublic.errors.join(' ')).toContain('s-maxage')
    expect(badPublic.errors.join(' ')).toContain('unsafe-inline')

    const badBypass = mod.auditHomeCacheHeaders({
      'cache-control': 'private, max-age=60',
      vary: 'Accept-Encoding',
      'x-home-cache': 'BYPASS',
      'content-security-policy': "script-src 'nonce-abc123'",
    }, 'bypass')
    expect(badBypass.ok).toBe(false)
    expect(badBypass.errors.join(' ')).toContain('no-store')
    expect(badBypass.errors.join(' ')).toContain('Vary')
  })
})
