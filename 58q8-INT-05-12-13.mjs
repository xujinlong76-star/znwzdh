import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

const mode = process.argv[2] || '--check'
if (!['--check', '--apply', '--reverse'].includes(mode)) throw Error('Mode')
const overlay = 'apps/web-overlay/'
const mirror = s => s.replace(overlay, 'apps/web/')
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()

function patch(diff, files) {
  const paths = []
  const blocks = []
  const add = (f, block) => {
    paths.push(f)
    blocks.push(block)
    if (f.startsWith(overlay)) {
      const twin = mirror(f)
      paths.push(twin)
      if (existsSync(f) !== existsSync(twin) ||
          (existsSync(f) && !readFileSync(f).equals(readFileSync(twin)))) throw Error('Drift ' + f)
      blocks.push(block.replaceAll('/' + f, '/' + twin))
    }
  }
  for (const block of diff.split(/(?=^diff --git )/m)) {
    add(block.split(' b/')[1].split('\n')[0], block)
  }
  for (const [key, body] of Object.entries(files)) {
    const f = key.startsWith('scripts/') ? key : overlay + key
    const lines = body.trimEnd().split('\n')
    add(f, 'diff --git a/' + f + ' b/' + f + '\nnew file mode 100644\n--- /dev/null\n+++ b/' + f +
      '\n@@ -0,0 +1,' + lines.length + ' @@\n' + lines.map(l => '+' + l + '\n').join(''))
  }
  if (git('rev-parse','--show-prefix')) throw Error('Run at root')
  if (mode !== '--reverse' && git('--literal-pathspecs','status','--porcelain','--',...paths)) throw Error('Busy paths')
  const apply = (...args) => execFileSync('git', ['apply', ...args, '-'], { input: blocks.join('') })
  const flags = mode === '--reverse' ? ['--reverse'] : []
  apply('--check', ...flags)
  if (mode !== '--check') apply(...flags)
  console.log(mode, paths.length, 'paths', git('rev-parse','HEAD'))
}

patch(String.raw`diff --git a/apps/web-overlay/package.json b/apps/web-overlay/package.json
--- a/apps/web-overlay/package.json
+++ b/apps/web-overlay/package.json
@@ -44,2 +44,3 @@
     "input-otp": "^1.4.1",
+    "ipaddr.js": "2.5.0",
     "isomorphic-dompurify": "^4.10.0",
@@ -47,2 +48,3 @@
     "lunar-javascript": "1.7.9",
+    "maxmind": "5.1.1",
     "next": "16.5.1",
diff --git a/apps/web-overlay/public/sw.js b/apps/web-overlay/public/sw.js
--- a/apps/web-overlay/public/sw.js
+++ b/apps/web-overlay/public/sw.js
@@ -84,2 +84,3 @@
     if (url.origin !== self.location.origin) return
+    if (url.pathname === '/en' || url.pathname.startsWith('/en/') || url.pathname.startsWith('/intl-assets/')) return
~
diff --git a/apps/web-overlay/src/app/page.tsx b/apps/web-overlay/src/app/page.tsx
--- a/apps/web-overlay/src/app/page.tsx
+++ b/apps/web-overlay/src/app/page.tsx
@@ -1 +1,2 @@
+import { languageTags } from '@/lib/seo/english'
 import { cache } from "react";
@@ -387,2 +388,3 @@
       canonical: '/',
+      ...languageTags('/'),
       types: { 'application/rss+xml': '/feed.xml' },
diff --git a/apps/web-overlay/src/app/site/[id]/page.tsx b/apps/web-overlay/src/app/site/[id]/page.tsx
--- a/apps/web-overlay/src/app/site/[id]/page.tsx
+++ b/apps/web-overlay/src/app/site/[id]/page.tsx
@@ -1 +1,2 @@
+import { languageTags } from '@/lib/seo/english'
 import type { Metadata } from 'next'
@@ -369,3 +370,3 @@
     keywords: siteKeywords({ title: site.title, categoryName, tags: site.tags }),
-    alternates: { canonical },
+    alternates: { canonical, ...(site.status === 'active' && site.id === safeId ? languageTags(canonical) : {}) },
     ...(await pageShareMetadata({
diff --git a/apps/web-overlay/src/app/category/[slug]/page.tsx b/apps/web-overlay/src/app/category/[slug]/page.tsx
--- a/apps/web-overlay/src/app/category/[slug]/page.tsx
+++ b/apps/web-overlay/src/app/category/[slug]/page.tsx
@@ -1 +1,2 @@
+import { languageTags } from '@/lib/seo/english'
 import type { Metadata } from 'next'
@@ -119,3 +120,3 @@
     description,
-    alternates: { canonical },
+    alternates: { canonical, ...(!data.degraded && data.category && !categoryAliasRedirect(safeRef, data.category) ? languageTags(canonical) : {}) },
     ...(await pageShareMetadata({
diff --git a/apps/web-overlay/src/app/sitemap.ts b/apps/web-overlay/src/app/sitemap.ts
--- a/apps/web-overlay/src/app/sitemap.ts
+++ b/apps/web-overlay/src/app/sitemap.ts
@@ -1 +1,2 @@
+import { englishSitemap } from '@/lib/seo/english'
 import type { MetadataRoute } from 'next'
@@ -208,3 +209,3 @@
~
-  return [
+  const entries = [
     ...staticEntries(origin),
@@ -226,2 +227,3 @@
   ]
+  return [...entries, ...englishSitemap(origin, entries.map(e => e.url))]
 }
diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml
--- a/pnpm-lock.yaml
+++ b/pnpm-lock.yaml
@@ -199,2 +199,5 @@
         version: 1.5.0(@types/react@19.3.3)(react-dom@19.3.1(react@19.3.1))(react@19.3.1)
+      ipaddr.js:
+        specifier: 2.5.0
+        version: 2.5.0
       isomorphic-dompurify:
@@ -208,2 +211,5 @@
         version: 1.7.9
+      maxmind:
+        specifier: 5.1.1
+        version: 5.1.1
       next:
@@ -4324,2 +4330,6 @@
~
+  maxmind@5.1.1:
+    resolution: {integrity: sha512-CBMmUBFQfeHhkQEsN+UXkACekBf6QoG3N9EBiSnAV23ic0PNoBAg/y9iJrURqmHlK9t1mevCtMmMEATKuC6unQ==}
+    engines: {node: '>=12', npm: '>=6'}
+
   media-typer@1.1.1:
@@ -4373,2 +4383,6 @@
~
+  mmdb-lib@3.0.5:
+    resolution: {integrity: sha512-fBhq5SQHKXwL4dPwF4/Xesw6Ai5nsPlft7RWQwBOm5fhfrQs0r1dR7FbLCaaKH9pkub2s4BKrHAeZUjq+KrX7g==}
+    engines: {node: '>=10', npm: '>=6'}
+
   ms@2.1.3:
@@ -5132,6 +5146,2 @@
~
-  source-map@0.6.0:
-    resolution: {integrity: sha512-mTozplhTX4tLKIHYji92OTZzVyZvi+Z1qRZDeBvQFI2XUB89wrRoj/xXad3c9NZ1GPJXXRvB+k41PQCPTMC+aA==}
-    engines: {node: '>=0.10.0'}
-
   source-map@0.6.1:
@@ -5310,2 +5320,6 @@
~
+  tiny-lru@13.1.1:
+    resolution: {integrity: sha512-5yPLGQspKXPoVMbUj+o/JWV3FJA1WdQAtU7CWvHb+B+RSInhzGs+W2H6FOt3Z0uNnf2DC8BJExJa7AWPW1bzFw==}
+    engines: {node: '>=14'}
+
   tinybench@6.2.3:
@@ -9461,2 +9475,7 @@
~
+  maxmind@5.1.1:
+    dependencies:
+      mmdb-lib: 3.0.5
+      tiny-lru: 13.1.1
+
   media-typer@1.1.1: {}
@@ -9497,2 +9516,4 @@
~
+  mmdb-lib@3.0.5: {}
+
   ms@2.1.3: {}
@@ -10406,5 +10427,3 @@
       buffer-from: 1.1.2
-      source-map: 0.6.0
-
-  source-map@0.6.0: {}
+      source-map: 0.6.1
~
@@ -10583,2 +10602,4 @@
~
+  tiny-lru@13.1.1: {}
+
   tinybench@6.2.3: {}
`.replace(/^~$/gm,' '), {
'src/lib/geo-country.ts': String.raw`import { isIP } from 'node:net'
import { isAbsolute } from 'node:path'
import ipaddr from 'ipaddr.js'
import { open, type CountryResponse, type Reader } from 'maxmind'

import { validCode } from './intl/country'

const day = 86_400_000
function countryDB(path: string) {
  let current: Reader<CountryResponse> | undefined
  let pending: Promise<void> | undefined
  let checkAt = 0
  let builtAt = 0
  async function refresh() {
    checkAt = Date.now() + 60_000
    try {
      const next = await open<CountryResponse>(path, { cache: { max: 512 } })
      const built = next.metadata.buildEpoch.getTime()
      const now = Date.now()
      if (next.metadata.databaseType !== 'GeoLite2-Country' || !Number.isFinite(built) ||
          built < builtAt || built > now || now >= built + 30 * day) return
      current = next
      builtAt = built
      checkAt = Math.min(now + day, built + 30 * day)
    } catch {
      // A missing or corrupt replacement must never displace a working reader.
    }
  }
  return {
    path,
    async lookup(ip: string) {
      if (!pending && Date.now() >= checkAt) pending = refresh().finally(() => { pending = undefined })
      if (pending) await pending
      if (!current || Date.now() >= builtAt + 30 * day) return null
      const code = current.get(ip)?.country?.iso_code
      return validCode(code) ? code : null
    },
  }
}

let db: ReturnType<typeof countryDB> | undefined
export async function geoCountry(headers: Headers): Promise<string | null> {
  const ip = headers.get('X-58q8-Client-IP')
  const path = process.env.GEOIP_COUNTRY_DB
  // Enable only behind an isolated origin whose proxy overwrites this header.
  if (process.env.GEOIP_TRUSTED_PROXY !== '1' || !path || !isAbsolute(path) ||
      !ip || !isIP(ip) || ip.includes('%')) return null
  const choice = headers.get('cookie')?.match(/(?:^|;\s*)pref_country=([^;]+)/)?.[1]
  if (choice === 'GLOBAL' || validCode(choice)) return null
  try {
    const addr = ipaddr.process(ip)
    if (addr.range() !== 'unicast') return null
    // Limit IPv6 to the currently allocated global unicast prefix 2000::/3.
    if (addr.kind() === 'ipv6' && (addr.toByteArray()[0] >> 5) !== 1) return null
    if (db?.path !== path) db = countryDB(path)
    return await db.lookup(addr.toString())
  } catch {
    return null
  }
}
`,
'src/app/api/geo/route.ts': String.raw`import { geoCountry } from '../../../lib/geo-country'

export async function GET(request: Request) {
  const country = await geoCountry(request.headers)
  return Response.json({ country }, { headers: { 'Cache-Control': 'private, no-store' } })
}
`,
'test/int-05.test.ts': String.raw`import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const open = vi.hoisted(() => vi.fn())
vi.mock('maxmind', () => ({ open }))
const day = 86_400_000
const get = vi.fn((ip: string) => ({ country: { iso_code: ip.includes(':') ? 'JP' : 'US' } }))
const header = 'X-58q8-Client-IP'
let GET: typeof import('../src/app/api/geo/route').GET
beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.stubEnv('GEOIP_TRUSTED_PROXY', '1')
  vi.stubEnv('GEOIP_COUNTRY_DB', resolve('GeoLite2-Country.mmdb'))
  open.mockReset().mockResolvedValue({ metadata: { databaseType: 'GeoLite2-Country', buildEpoch: new Date() }, get })
  get.mockClear()
  GET = (await import('../src/app/api/geo/route')).GET
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

async function lookup(ip = '8.8.8.8', extra: Record<string, string> = {}) {
  const res = await GET(new Request('https://www.58q8.com/api/geo', { headers: { [header]: ip, ...extra } }))
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toBe('private, no-store')
  expect(res.headers.has('set-cookie')).toBe(false)
  const body = await res.json()
  expect(Object.keys(body)).toEqual(['country'])
  return body.country
}

it('keeps executable guards and sources identical in both mirrors', () => {
  for (const file of ['package.json', 'src/lib/geo-country.ts', 'src/app/api/geo/route.ts', 'test/int-05.test.ts']) {
    expect(readFileSync('apps/web/' + file).equals(readFileSync('apps/web-overlay/' + file))).toBe(true)
  }
})
it('rejects spoofed proxy headers and respects explicit choices before opening the database', async () => {
  await expect(lookup('', { 'x-forwarded-for': '8.8.8.8', 'CF-IPCountry': 'US' })).resolves.toBeNull()
  for (const country of ['JP', 'GLOBAL']) {
    await expect(lookup('8.8.8.8', { cookie: 'a=1; pref_country=' + country })).resolves.toBeNull()
  }
  vi.stubEnv('GEOIP_TRUSTED_PROXY', undefined)
  await expect(lookup()).resolves.toBeNull()
  expect(open).not.toHaveBeenCalled()
})
it('rejects ambiguous, private, reserved and scoped addresses before lookup', async () => {
  for (const ip of ['8.8.8.8, 1.1.1.1', '127.0.0.1', '169.254.1.1', '10.0.0.1', '100.64.0.1', '192.0.2.3',
    '::ffff:127.0.0.1', '::1', 'fe80::1', 'fd00::1', '2001:db8::1', '4000::1', '2606:4700::1%eth0']) {
    await expect(lookup(ip)).resolves.toBeNull()
  }
  expect(open).not.toHaveBeenCalled()
})
it('shares only the reader, never the country, across concurrent IPv4/IPv6 requests', async () => {
  const v6 = '2606:4700:4700::1111'
  await expect(Promise.all([lookup(), lookup(v6), lookup('::ffff:8.8.8.8')])).resolves.toEqual(['US', 'JP', 'US'])
  await expect(lookup(v6)).resolves.toBe('JP')
  expect(open).toHaveBeenCalledTimes(1)
})
it('ignores invalid codes and read errors without poisoning the next lookup', async () => {
  for (const iso_code of ['ZZ', 'XX', 'EU', 'T1', 'uk', 'UK', '']) {
    get.mockReturnValueOnce({ country: { iso_code } })
    await expect(lookup()).resolves.toBeNull()
  }
  get.mockImplementationOnce(() => { throw Error('read') })
  await expect(lookup()).resolves.toBeNull()
  await expect(lookup()).resolves.toBe('US')
})
it('fails closed for absent files and refuses a wrong database type', async () => {
  vi.stubEnv('GEOIP_COUNTRY_DB', '')
  await expect(lookup()).resolves.toBeNull()
  expect(open).not.toHaveBeenCalled()
  vi.stubEnv('GEOIP_COUNTRY_DB', resolve('missing.mmdb'))
  open.mockRejectedValueOnce(Error('missing'))
  await expect(lookup()).resolves.toBeNull()
  vi.setSystemTime(Date.now() + day)
  open.mockResolvedValueOnce({ metadata: { databaseType: 'GeoLite2-ASN', buildEpoch: new Date() }, get })
  await expect(lookup()).resolves.toBeNull()
  expect(open).toHaveBeenCalledTimes(2)
})
it('retains only unexpired data after a failed refresh and recovers with a valid update', async () => {
  await expect(lookup()).resolves.toBe('US')
  open.mockRejectedValue(Error('broken update'))
  vi.setSystemTime(Date.now() + day)
  await expect(lookup()).resolves.toBe('US')
  expect(open).toHaveBeenCalledTimes(2)
  vi.setSystemTime(Date.now() + 29 * day)
  await expect(lookup()).resolves.toBeNull()
  vi.setSystemTime(Date.now() + day)
  open.mockResolvedValueOnce({ metadata: { databaseType: 'GeoLite2-Country', buildEpoch: new Date() }, get })
  await expect(lookup()).resolves.toBe('US')
})
`,
'test/int-12.test.ts': String.raw`// @vitest-environment jsdom
import { expect, test } from 'vitest'
import { buildEdition, sampleAsset } from '../../../scripts/intl/render'
import { reply } from '../src/lib/intl/edition'
import { ordered, choose } from '../src/lib/intl/client'
import { sample } from './intl-input'

test('public HTML ignores location, escapes text and works without JS', async () => {
  const pack = buildEdition(sample(), 'void 0')
  const get = (cc: string) => reply(new Request('https://www.58q8.com/en/site/a', { headers: { Cookie: 'pref_country=' + cc } }),
    pack.manifest, sampleAsset(pack), false)
  const a = await get('JP')
  expect(a.status).toBe(200)
  expect(a.headers.get('cache-control')).toContain('s-maxage=60')
  expect(a.headers.has('location')).toBe(false)
  const html = await a.text()
  expect(await (await get('US')).text()).toBe(html)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  expect(doc.documentElement.lang).toBe('en')
  expect(doc.querySelector('main')?.textContent).toContain('<img src=x>')
  expect(doc.querySelector('main img')).toBeNull()
  expect(doc.querySelector('a[href="https://example.org/"]')).toBeTruthy()
  expect(doc.querySelector('script[src]')).toBeTruthy()
})

test('strict paths, assets and corrupted bytes', async () => {
  const p = buildEdition(sample(), 'void 0')
  const send = (path: string, asset = false) => reply(new Request('https://www.58q8.com' + path), p.manifest, sampleAsset(p), asset)
  for (const path of ['/en/site/z', '/en/%2e%2e', '/en/category/a/b', '/en/site/a/']) {
    expect((await send(path)).status).toBe(404)
  }
  expect((await send('/en')).status).toBe(200)
  expect((await send('/en/category/art')).status).toBe(200)
  const url = '/intl-assets/' + p.manifest.release + '/client.js'
  expect((await send(url, true)).status).toBe(200)
  expect((await send(url + '.bad', true)).status).toBe(404)
  const bad = await reply(new Request('https://www.58q8.com/en'), p.manifest, async () => 'bad', false)
  expect(bad.status).toBe(503)
  expect(bad.headers.get('cache-control')).toContain('no-store')
})

test('late IP is only a suggestion, GLOBAL and manual selection win', () => {
  expect(choose('JP', 'US')).toEqual({ country: 'JP', suggestion: null })
  expect(choose('GLOBAL', 'US')).toEqual({ country: null, suggestion: null })
  expect(choose('', 'US')).toEqual({ country: null, suggestion: 'US' })
})

test('rank all before page cut, unknown stays behind verified global', () => {
  const rows = Array.from({ length: 121 }, (_, i) => ({ id: String(i), local: i === 99 ? 'JP' : '',
    global: i === 80 || i === 70, exclude: i === 70 ? 'JP' : '' }))
  const ids = ordered(rows, 'JP').map(x => x.id)
  expect(ids.slice(0, 3)).toEqual(['99', '80', '0'])
  expect(new Set(ids).size).toBe(121)
  expect(ordered(rows, null)).toEqual(rows)
})

test('a known preference cannot be replaced by an unsupported IP or invalid cookie', () => {
  expect(choose('ZZ', 'US')).toEqual({ country: null, suggestion: 'US' })
  expect(choose('JP', 'XX')).toEqual({ country: 'JP', suggestion: null })
  expect(choose('', 'XX')).toEqual({ country: null, suggestion: null })
})

test('unknown cannot be promoted, even by inconsistent upstream buckets', () => {
  const s = sample()
  Object.assign(s.groups[0], { global: ['a'], local: { JP: ['a'] } })
  const p = buildEdition(s, '')
  const doc = new DOMParser().parseFromString(p.files[p.manifest.routes[0].htmlKey], 'text/html')
  expect(doc.querySelector('li')?.dataset.global).toBe('0')
  expect(doc.querySelector('li')?.dataset.local).toBe('')
})

test('service worker never redirects English requests to the offline fallback', async () => {
  const { readFileSync } = await import('node:fs')
  const { runInNewContext } = await import('node:vm')
  for (const d of ['web', 'web-overlay']) {
    let fire!: (event: object) => void
    const origin = 'https://www.58q8.com'
    const self = { location: new URL(origin), addEventListener(name: string, fn: typeof fire) {
      if (name === 'fetch') fire = fn
    } }
    runInNewContext(readFileSync('apps/' + d + '/public/sw.js', 'utf8'), { self, URL, fetch: () => new Promise(() => {}) })
    for (const path of ['/en', '/en/site/a', '/intl-assets/v/client.js', '/']) {
      let intercepted = false
      fire({ request: { method: 'GET', url: origin + path, mode: 'navigate', headers: new Headers() },
        respondWith() { intercepted = true } })
      expect(intercepted).toBe(path === '/')
    }
  }
})

test('never promote from a truncated home list', () => {
  const s = sample()
  s.groups[0].base = []
  expect(() => buildEdition(s, '')).toThrow(/Incomplete/)
})
`,
'test/intl-input.ts': String.raw`export function sample() {
  const paths = ['/', '/category/art', '/site/a']
  const sourceHash = 'a'.repeat(64)
  return {
    contentVersion: 'c1', indexVersion: 'i1', glossaryVersion: 'v1',
    pages: paths.map(path => ({
      path, status: 'approved', sourceHash, glossaryVersion: 'v1',
      titleEn: 'Art guide', descriptionEn: 'Find books and references <img src=x>',
      useCaseEn: 'Explore collections', limitationsEn: 'Requires registration',
      sourceUrl: 'https://example.org/', translator: 'T', reviewer: 'R',
      reviewedAt: '2026-01-01T00:00:00Z'
    })),
    current: paths.map(path => ({ path, sourceHash, active: true, indexable: true,
      status: 200, equivalent: path !== '/', original: '原文', url: 'https://example.org/' })),
    groups: paths.slice(0, 2).map(path => ({ path, base: ['a'], local: {}, global: [],
      unknown: ['a'], exclude: {} }))
  }
}
`,
'test/int-13.test.ts': String.raw`// @vitest-environment jsdom
import { test, expect } from 'vitest'
import { sample } from './intl-input'
import { buildEdition } from '../../../scripts/intl/render'
import { links, englishEntries, origin } from '../src/lib/seo/locale-pairs'
import { verifyPage, verifyMap } from '../../../scripts/intl/check'

test('alternate set is identical in both heads, canonical is English, no false home pair', () => {
  const { manifest, files } = buildEdition(sample(), '')
  const row = manifest.routes.find(r => r.path === '/en/site/a')!
  const doc = new DOMParser().parseFromString(files[row.htmlKey], 'text/html')
  const zh = links(manifest, '/site/a', origin)
  expect(zh).toEqual({ 'zh-Hans': origin + '/site/a', en: origin + row.path, 'x-default': origin + '/site/a' })
  expect(links(manifest, '/', origin)).toBeUndefined()
  expect(links(manifest, '/site/a', 'https://example.org')).toBeUndefined()
  expect(doc.querySelector('link[rel=canonical]')?.getAttribute('href')).toBe(origin + row.path)
  verifyPage(doc, row.canonical, zh)
  doc.querySelector('link[hreflang=en]')!.remove()
  expect(() => verifyPage(doc, row.canonical, zh)).toThrow(/alternate/)
  expect(() => verifyPage(doc, origin, zh)).toThrow(/canonical/)
})

test('unapproved, stale, self-reviewed, copied, unsafe, disabled or 404 never enter sitemap', () => {
  for (const patch of [{ status: 'draft' }, { sourceHash: 'bad' }, { reviewer: 'T' },
    { descriptionEn: '原文' }, { sourceUrl: 'javascript:alert(1)' }, { useCaseEn: '' }]) {
    const data = sample()
    Object.assign(data.pages[2], patch)
    expect(buildEdition(data, '').manifest.routes.some(r => r.path === '/en/site/a')).toBe(false)
  }
  for (const patch of [{ status: 404 }, { active: false }, { indexable: false }]) {
    const data = sample()
    Object.assign(data.current[2], patch)
    const m = buildEdition(data, '').manifest
    expect(links(m, '/site/a', origin)).toBeUndefined()
    expect(englishEntries(m, origin, [origin + '/site/a'])).toEqual([])
  }
})

test('no duplicate, missing counterpart, unpublished or dead URL in sitemap', () => {
  const m = buildEdition(sample(), '').manifest
  expect(englishEntries(m, origin, [origin + '/site/a']).map(x => x.url)).toEqual([origin + '/en/site/a'])
  const urls = m.routes.map(r => r.canonical)
  verifyMap(m, urls)
  for (const extra of [urls[0], origin + '/en/site/dead']) expect(() => verifyMap(m, [...urls, extra])).toThrow()
})

test('archive cannot promote an unapproved alias, empty English title or placeholders', () => {
  for (const patch of [{ titleEn: 'TODO' }, { titleEn: '中文标题' }, { status: 'revoked' }]) {
    const s = sample()
    Object.assign(s.pages[2], patch)
    expect(buildEdition(s, '').manifest.routes).toHaveLength(0)
  }
})
`,
'src/lib/intl/edition.ts': String.raw`import { createHash } from 'node:crypto'

export type Route = {
  path: string, kind: string, id: string, canonical: string, zhPath: string,
  pair: boolean, indexable: boolean, htmlKey: string, lastModified: string
}
export type Manifest = {
  release: string, contentVersion: string, indexVersion: string, routes: Route[],
  assets: Record<string, { bytes: number, sha256: string, mime: string }>
}
export type Load = (key: string) => Promise<string>
export const hash = (s: string) => createHash('sha256').update(s).digest('hex')

export async function reply(req: Request, m: Manifest, load: Load, asset: boolean) {
  const path = new URL(req.url).pathname
  const prefix = '/intl-assets/' + m.release + '/'
  const key = asset ? (path.startsWith(prefix) ? path.slice(prefix.length) : '')
    : m.routes.find(r => r.path === path)?.htmlKey
  const error = (status: number) => new Response(status === 404 ? 'Not found' : 'Unavailable',
    { status, headers: { 'Cache-Control': 'no-store' } })
  if (!key || (asset && !['client.js', 'style.css'].includes(key))) return error(404)
  try {
    const meta = m.assets[key]
    const body = await load(key)
    if (Buffer.byteLength(body) !== meta.bytes || hash(body) !== meta.sha256) return error(503)
    return new Response(body, { headers: {
      'Content-Type': meta.mime + '; charset=utf-8', 'X-Content-Type-Options': 'nosniff',
      'Cache-Control': asset ? 'public, max-age=31536000, immutable' : 'public, max-age=0, s-maxage=60'
    } })
  } catch { return error(503) }
}
`,
'src/lib/intl/generated/index.ts': String.raw`import type { Manifest, Load } from '../edition'
export const manifest: Manifest = { release: '', contentVersion: '', indexVersion: '', routes: [], assets: {} }
export const load: Load = async () => { throw Error('No edition') }
`,
'src/app/en/[[...path]]/route.ts': String.raw`import { serve } from '../../../lib/intl/serve'
export function GET(request: Request) { return serve(request, false) }
`,
'src/app/intl-assets/[version]/[key]/route.ts': String.raw`import { serve } from '../../../../lib/intl/serve'
export function GET(request: Request) { return serve(request, true) }
`,
'src/lib/intl/serve.ts': String.raw`import { configuredSiteOrigin } from '../seo/origin'
import { origin } from '../seo/locale-pairs'
import { manifest, load } from './generated'
import { reply } from './edition'

export function serve(req: Request, asset: boolean) {
  if (configuredSiteOrigin() !== origin || !manifest.release) {
    return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
  }
  return reply(req, manifest, load, asset)
}
`,
'src/lib/seo/locale-pairs.ts': String.raw`import type { Manifest } from '../intl/edition'
export const origin = 'https://www.58q8.com'

export function links(m: Manifest, path: string, base: string | null) {
  const r = m.routes.find(x => x.zhPath === path && x.indexable && x.pair)
  if (base === origin && r) {
    return { 'zh-Hans': origin + path, en: r.canonical, 'x-default': origin + path }
  }
}

export function englishEntries(m: Manifest, base: string, chinese: string[]) {
  if (base !== origin) return []
  const seen = new Set(chinese)
  return m.routes.filter(r => r.indexable && seen.has(base + r.zhPath) && !seen.has(r.canonical))
    .map(r => ({ url: r.canonical, lastModified: new Date(r.lastModified) }))
}
`,
'src/lib/seo/english.ts': String.raw`import { configuredSiteOrigin } from './origin'
import { manifest } from '../intl/generated'
import { links, englishEntries } from './locale-pairs'

export function languageTags(path: string) {
  const languages = links(manifest, path, configuredSiteOrigin())
  return languages ? { languages } : {}
}
export function englishSitemap(base: string, zh: string[]) {
  return configuredSiteOrigin() === base ? englishEntries(manifest, base, zh) : []
}
`,
'src/lib/intl/client.ts': String.raw`import { validCode } from './country'
type Card = { local: string, global: boolean, exclude: string }
const has = (list: string, code: string) => list.split(' ').includes(code)
export function ordered<T extends Card>(rows: T[], cc: string | null) {
  if (!cc) return rows
  const buckets: T[][] = [[], [], []]
  for (const r of rows) {
    buckets[has(r.exclude, cc) ? 2 : has(r.local, cc) ? 0 : r.global ? 1 : 2].push(r)
  }
  return buckets.flat()
}
export function choose(value: string, ip: string | null) {
  const country = validCode(value) ? value : null
  return { country, suggestion: country || value === 'GLOBAL' || !validCode(ip) ? null : ip }
}

async function start(list: HTMLElement) {
  const rows = Array.from(list.querySelectorAll('li'), el => ({
    el, local: el.dataset.local || '', global: el.dataset.global === '1', exclude: el.dataset.exclude || ''
  }))
  const select = document.querySelector<HTMLSelectElement>('#region')!
  const button = document.querySelector<HTMLButtonElement>('#hint')!
  const more = document.querySelector<HTMLButtonElement>('#more')!
  const allowed = (v: string) => Array.from(select.options).some(x => x.value === v) ? v : ''
  const saved = () => {
    try { return allowed(document.cookie.match(/(?:^|;\s*)pref_country=([^;]*)/)?.[1] || '') }
    catch { return '' }
  }
  let count = 60, changed = false
  function show() {
    const cards = ordered(rows, choose(select.value, null).country)
    list.replaceChildren(...cards.slice(0, count).map(r => r.el))
    more.hidden = cards.length <= count
  }
  select.value = saved()
  more.onclick = () => { count += 60; show() }
  select.onchange = () => {
    changed = true
    button.hidden = true
    try {
      document.cookie = 'pref_country=' + select.value + '; Path=/; SameSite=Lax; Max-Age=' +
        (select.value ? 15552000 : 0) + (location.protocol === 'https:' ? '; Secure' : '')
    } catch { /* Keep the in-page choice. */ }
    show()
  }
  show()
  select.hidden = false
  if (select.value) return
  try { if (/(?:^|;\s*)pref_hint_closed=1(?:;|$)/.test(document.cookie)) return } catch { return }
  try {
    const res = await fetch('/api/geo', { cache: 'no-store', signal: AbortSignal.timeout(800) })
    const code = (await res.json()).country
    const hint = choose(saved(), allowed(code)).suggestion
    if (!changed && hint && rows.some(r => has(r.local, hint) && !has(r.exclude, hint))) {
      button.textContent = 'Prioritize ' + hint + '?'
      button.hidden = false
      button.onclick = () => { select.value = hint; select.dispatchEvent(new Event('change')) }
    }
  } catch { /* No suggestion. */ }
}
if (typeof document !== 'undefined') {
  const list = document.getElementById('cards')
  if (list) void start(list)
}
`,
'src/lib/intl/country.ts': String.raw`// ICU also knows obsolete aliases, pseudo-locales and supranational regions.
const regions = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' })
const nonCountries = new Set('AC CP CQ DG EA EU EZ IC QO TA UN XA XB XK ZZ'.split(' '))
export function validCode(code?: string | null): code is string {
  return !!code && /^[A-Z]{2}$/.test(code) && !nonCountries.has(code) &&
    new Intl.Locale('und-' + code).region === code && !!regions.of(code)
}
`,
'src/lib/intl/document.tsx': String.raw`import { breadcrumbLd } from '../seo/json-ld'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { JsonLd } from '../../components/json-ld'
import { links, origin } from '../seo/locale-pairs'
import type { Manifest, Route } from './edition'

type Copy = { titleEn: string, descriptionEn: string, useCaseEn: string, limitationsEn: string, sourceUrl: string }
type Card = { id: string, title: string, local: string, global: boolean, exclude: string }
export function documentHtml(m: Manifest, r: Route, page: Copy, cards: Card[], countries: string[]) {
  const title = page.titleEn + ' | 58q8'
  const dir = '/intl-assets/' + m.release + '/'
  const tags = links(m, r.zhPath, origin)
  return '<!doctype html>' + renderToStaticMarkup(<html lang="en">
    <head>
      <meta charSet="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/>
      <title>{title}</title><meta name="description" content={page.descriptionEn}/>
      <link rel="canonical" href={r.canonical}/>
      {Object.entries(tags || {}).map(([k,v]) => <link key={k} rel="alternate" hrefLang={k} href={v}/>)}
      <meta property="og:locale" content="en_US"/><meta property="og:title" content={title}/>
      <meta property="og:url" content={r.canonical}/><meta property="og:description" content={page.descriptionEn}/>
      <link rel="stylesheet" href={dir + 'style.css'}/><script defer src={dir + 'client.js'}/>
      {r.kind !== 'home' && <JsonLd data={breadcrumbLd(origin, [
        { label: '58q8', path: '/en' }, { label: page.titleEn, path: r.path }
      ])}/>}
      <JsonLd data={{ '@context': 'https://schema.org', '@type': 'WebPage', url: r.canonical,
        name: title, description: page.descriptionEn, inLanguage: 'en' }}/>
    </head>
    <body><nav><a href="/en">58q8</a> / {page.titleEn} · <a lang="zh-Hans" href={r.zhPath}>中文</a></nav>
      <main data-page={r.kind}><h1>{page.titleEn}</h1><p>{page.descriptionEn}</p>
        <p>{page.useCaseEn}</p><p>{page.limitationsEn}</p>
        {r.kind === 'site' ? <a rel="noopener noreferrer" href={page.sourceUrl}>Visit website</a> : <>
          <select hidden id="region" aria-label="Preferred country">
            <option value="">Automatic suggestions</option><option value="GLOBAL">Global</option>
            {countries.map(c => <option key={c}>{c}</option>)}
          </select><button hidden id="hint"/>
          <ul id="cards">{cards.map(x => <li key={x.id} data-local={x.local}
            data-global={x.global ? '1' : '0'} data-exclude={x.exclude}>
            <a href={'/en/site/' + x.id}>{x.title}</a></li>)}</ul>
          <button hidden id="more">Show more</button>
        </>}
      </main></body>
  </html>)
}
`,
'scripts/intl/render.ts': String.raw`import { validCode } from '../../apps/web/src/lib/intl/country'
import { documentHtml } from '../../apps/web/src/lib/intl/document'
import { hash, type Manifest } from '../../apps/web/src/lib/intl/edition'
import { origin } from '../../apps/web/src/lib/seo/locale-pairs'
import { isSafeHttpUrl } from '../../apps/web/src/lib/safe-url'

type Page = Parameters<typeof documentHtml>[2] & {
  path: string, status: string, translator: string, reviewer: string, reviewedAt: string,
  sourceHash: string, glossaryVersion: string
}
type Buckets = Record<string, string[]>
type Input = {
  pages: Page[], contentVersion: string, indexVersion: string, glossaryVersion: string,
  current: { path: string, active: boolean, status: number, indexable: boolean,
    equivalent: boolean, sourceHash: string, original: string, url: string }[],
  groups: { path: string, base: string[], global: string[], local: Buckets, unknown: string[], exclude: Buckets }[]
}
function keyed<T extends {path: string}>(rows: T[]) {
  const map = new Map(rows.map(row => [row.path, row]))
  if (rows.length !== map.size) throw Error('Duplicate path')
  return map
}
const codes = (b: Buckets, id: string) => Object.keys(b).filter(c => b[c].includes(id)).sort().join(' ')
const clean = (s: string) => typeof s === 'string' && s.trim() && /[a-z]/i.test(s) &&
  !/\p{Script=Han}|^(todo|tbd|placeholder|n\/a)$/iu.test(s.trim())

export function buildEdition(input: Input, js: string) {
  const { contentVersion, indexVersion, glossaryVersion } = input
  if (!contentVersion || !indexVersion || !glossaryVersion) throw Error('Missing version')
  const current = keyed(input.current), groups = keyed(input.groups), pages = keyed(input.pages)
  for (const [path, a] of pages) {
    const b = current.get(path)
    if (!/^\/(?:(?:site|category)\/[A-Za-z0-9_-]+)?$/.test(path) || !b || b.active !== true ||
      b.status !== 200 || b.indexable !== true || a.status !== 'approved' ||
      !/^[a-f0-9]{64}$/.test(a.sourceHash) || a.sourceHash !== b.sourceHash ||
      a.glossaryVersion !== glossaryVersion || !a.translator?.trim() || !a.reviewer?.trim() ||
      a.translator.trim().toLowerCase() === a.reviewer.trim().toLowerCase() ||
      !(Date.parse(a.reviewedAt) > 0 && Date.parse(a.reviewedAt) <= Date.now()) ||
      !isSafeHttpUrl(a.sourceUrl) || b.url !== a.sourceUrl || !b.original?.trim() ||
      a.descriptionEn?.trim() === b.original.trim() ||
      ![a.titleEn, a.descriptionEn, a.useCaseEn, a.limitationsEn].every(clean)) pages.delete(path)
  }
  const css = 'body{max-width:52rem;margin:4vh auto;padding:0 1rem;font:1rem/1.6 system-ui;overflow-wrap:anywhere}a{color:#1554ab}button,select{padding:.55rem;margin:.4rem}'
  const release = hash(JSON.stringify([contentVersion, indexVersion, js, css]))
  const choices = [...new Set(input.groups.flatMap(x => Object.keys({ ...x.local, ...x.exclude })))].sort()
  if (choices.some(c => !validCode(c))) throw Error('Invalid country')
  const manifest: Manifest = { release, contentVersion, indexVersion, routes: [], assets: {} }
  const files: Record<string, string> = {}
  function add(key: string, body: string, mime: string) {
    files[key] = body
    manifest.assets[key] = { mime, bytes: Buffer.byteLength(body), sha256: hash(body) }
  }
  add('client.js', js, 'text/javascript')
  add('style.css', css, 'text/css')
  for (const [zhPath, page] of pages) {
    const [,kind = '',id = ''] = zhPath.split('/')
    const path = zhPath === '/' ? '/en' : '/en' + zhPath
    const g = groups.get(zhPath)
    if (kind !== 'site' && !g) throw Error('Incomplete index')
    const cards = kind === 'site' || !g ? [] : [...new Set(g.base)].flatMap(key => {
      const item = pages.get('/site/' + key)
      if (!item) return []
      const known = !g.unknown.includes(key)
      return [{ id: key, title: item.titleEn, local: known ? codes(g.local, key) : '',
        global: known && g.global.includes(key), exclude: codes(g.exclude, key) }]
    })
    if (zhPath === '/' && cards.length !== [...pages.keys()].filter(k => k.startsWith('/site/')).length) {
      throw Error('Incomplete home index')
    }
    if (kind !== 'site' && !cards.length) continue
    const row = { path, zhPath, kind: kind || 'home', id, canonical: origin + path,
      htmlKey: 'h' + manifest.routes.length, indexable: true, pair: current.get(zhPath)!.equivalent === true,
      lastModified: new Date(page.reviewedAt).toISOString() }
    manifest.routes.push(row)
    add(row.htmlKey, documentHtml(manifest, row, page, cards, choices), 'text/html')
  }
  if (!manifest.routes.some(x => x.path === '/en')) {
    manifest.routes = []
    manifest.assets = {}
    manifest.release = ''
    return { manifest, files: {} as Record<string, string> }
  }
  return { manifest, files }
}
export const sampleAsset = (p: ReturnType<typeof buildEdition>) => async (key: string) => p.files[key]
`,
'scripts/intl/check.ts': String.raw`import type { Manifest } from '../../apps/web/src/lib/intl/edition'
import { origin } from '../../apps/web/src/lib/seo/locale-pairs.ts'

export function verifyPage(doc: Document, canonical: string, tags?: Record<string, string>) {
  const head = doc.head
  const self = head.querySelectorAll('link[rel="canonical"]')
  if (self.length !== 1 || self[0].getAttribute('href') !== canonical) throw Error('canonical ' + canonical)
  if (/noindex|none/i.test(head.querySelector('meta[name=robots]')?.getAttribute('content') || '')) throw Error('robots')
  const alts = head.querySelectorAll('link[rel=alternate][hreflang]')
  if (alts.length !== Object.keys(tags || {}).length || Object.entries(tags || {}).some(([k,v]) =>
    !Array.from(alts).some(a => a.getAttribute('hreflang') === k && a.getAttribute('href') === v))) {
    throw Error('alternate ' + canonical)
  }
}
export function verifyMap(m: Manifest, urls: string[]) {
  const want = m.routes.filter(r => r.indexable).map(r => r.canonical).sort()
  const got = urls.filter(x => x === origin + '/en' || x.startsWith(origin + '/en/')).sort()
  if (JSON.stringify(want) !== JSON.stringify(got)) throw Error('sitemap')
}
`,
'scripts/intl/run.mts': String.raw`import { buildSync } from 'esbuild'
import { createRequire } from 'node:module'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { readFileSync, realpathSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { verifyMap, verifyPage } from './check.ts'

const [, , cmd, opt, arg] = process.argv
const dir = process.env.INTL_RUN_DIR
if (!dir || !isAbsolute(dir)) throw Error('INTL_RUN_DIR')
const root = realpathSync(dir)
const rel = relative(realpathSync('.'), root)
if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) throw Error('Use external inputs')
const out = join(root, 'out')
const read = (f: string) => readFileSync(f, 'utf8')
const json = (name: string) => JSON.parse(read(join(out, name + '.json')))
function save(file: string, body: string, check: boolean) {
  if (check) {
    if (read(file) !== body) throw Error('Stale ' + file)
  } else {
    writeFileSync(file + '.new', body, { flag: 'wx', flush: true })
    renameSync(file + '.new', file)
    if (read(file) !== body) throw Error('Write failed ' + file)
  }
}
const require = createRequire(import.meta.url)
const lib = 'apps/web/src/lib/intl/'
const js = buildSync({entryPoints: [lib + 'client.ts'], bundle: true, write: false, minify: true}).outputFiles[0].text
const code = buildSync({ entryPoints: ['scripts/intl/render.ts'], platform: 'node', bundle: true,
  alias: { '@': resolve('apps/web/src') }, jsx: 'automatic', write: false, format: 'cjs',
  define: { 'process.env.NODE_ENV': '"production"' } }).outputFiles[0].text
const api = { exports: {} }
type Renderer = typeof import('./render.ts')
new Function('module', 'require', code)(api, require)
const { buildEdition } = api.exports as Renderer
const pub = json('published'), index = json('index'), live = json('current')
if (!live.snapshot || live.snapshot !== index.snapshot || live.snapshot !== pub.snapshot ||
  index.indexVersion !== live.indexVersion || pub.contentVersion !== live.contentVersion) throw Error('Version mismatch')
const pack = buildEdition({pages: pub.pages, contentVersion: pub.contentVersion, glossaryVersion: pub.glossaryVersion,
  groups: index.groups, indexVersion: index.indexVersion, current: live.current}, js)
const m = pack.manifest
const ids = m.routes.filter(r => r.kind === 'site').map(r => r.id).sort()
const expected = [...live.approvedIds].sort()
if (JSON.stringify(ids) !== JSON.stringify(expected) ||
    (live.phase !== 'update' && ids.length !== 120)) throw Error('Approval set or launch count')
if (!['render','release','seo'].includes(cmd) || (cmd !== 'seo' && opt && opt !== '--check')) throw Error('Usage')
save(join(out,'render.json'), JSON.stringify(pack), cmd !== 'render' || opt === '--check')

if (cmd === 'release' || cmd === 'seo') {
  const check = opt === '--check' || cmd === 'seo'
  for (const app of ['web-overlay','web']) {
    const d = 'apps/' + app + '/src/lib/intl/generated'
    const version = m.release && m.release + '-' + m.assets.h0.sha256.slice(0,16)
    if (!check) mkdirSync(join(d, version), {recursive:true})
    let src = "import type { Manifest, Load } from '../edition'\nexport const manifest: Manifest = " +
      JSON.stringify(m) + "\nexport const load: Load = async key => {\n  switch (key) {\n"
    for (const [key, body] of Object.entries(pack.files)) {
      const mod = './' + version + '/' + key.replace('.', '_') + '_' + m.assets[key].sha256.slice(0,16)
      save(join(d, mod + '.ts'), 'export default ' + JSON.stringify(body) + '\n', check)
      src += "    case '" + key + "': return (await import('" + mod + "')).default\n"
    }
    save(join(d,'index.ts'), src + "    default: throw Error('Missing file')\n  }\n}\n", check)
  }
}
if (cmd === 'seo') {
  if (opt !== '--base' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(arg)) throw Error('Loopback only')
  const { JSDOM } = require('jsdom')
  async function get(path: string) {
    const res = await fetch(arg + path, {redirect:'manual',signal:AbortSignal.timeout(10000)})
    if (res.status !== 200 || /noindex|none/i.test(res.headers.get('x-robots-tag') || '')) throw Error(path)
    return res.text()
  }
  const robots = await get('/robots.txt')
  const xml = new JSDOM(await get('/sitemap.xml'), {contentType:'text/xml'}).window.document
  const urls = Array.from(xml.querySelectorAll('url > loc'), (x: any) => String(x.textContent))
  verifyMap(m, urls)
  const base = 'https://www.58q8.com'
  const baseline: string[] = json('zh-baseline')
  if (!baseline.length || baseline.some(url => !urls.includes(url))) throw Error('Chinese sitemap loss')
  for (const r of m.routes) {
    const zh = base + r.zhPath
    if (!urls.includes(zh)) throw Error('Missing ' + zh)
    const tags = r.pair ? {'zh-Hans':zh, en:r.canonical, 'x-default':zh} : undefined
    for (const path of [r.path,r.zhPath]) {
      for (const [,prefix] of robots.matchAll(/^disallow:\s*(\/\S*)/gim)) if (path.startsWith(prefix)) throw Error(path)
      const doc = new JSDOM(await get(path)).window.document
      verifyPage(doc, base + path, tags)
      if (path === r.path && doc.documentElement.lang !== 'en') throw Error(path)
    }
  }
}
console.log(cmd, m.release, ids.length, 'sites', m.routes.length, 'routes')
`,
})
