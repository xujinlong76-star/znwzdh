import { execFileSync as run } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, isAbsolute } from 'node:path'

const mode = process.argv[2] || '--check'
const git = (...a) => run('git', a, { encoding: 'utf8' }).trim()
const read = f => readFileSync(f, 'utf8')
const sha = s => createHash('sha256').update(s).digest('hex')
const must = (ok, s) => { if (!ok) throw Error(s) }
const head = git('rev-parse', 'HEAD')
must(!git('rev-parse', '--show-prefix') && head === '168eff00e4177211384e41376efb0cfa61fcf20d', 'Expected 168eff00e at repo root')
const src = 'apps/web-overlay/public/sw.js', dst = 'apps/web/public/sw.js'
if (mode === '--align-sw') {
  const data = readFileSync(src)
  must(data.equals(run('git', ['show', 'HEAD:' + src])), 'Overlay has edits')
  if (!existsSync(dst) || !data.equals(readFileSync(dst))) {
    if (existsSync(dst)) {
      const backup = process.argv[3]
      must(backup && isAbsolute(backup), 'Pass unused absolute backup filename')
      writeFileSync(backup, readFileSync(dst), { flag: 'wx' })
    }
    mkdirSync(dirname(dst), { recursive: true })
    writeFileSync(dst, data)
  }
  must(data.equals(readFileSync(dst)), 'SW drift')
  console.log('sw.js', sha(data))
  process.exit(0)
}
must(['--check', '--apply', '--reverse'].includes(mode), 'Unknown mode')
const old = read(new URL('./58q8-INT-05-12-13.mjs', import.meta.url)).replace(/\r\n/g, '\n')
must(sha(old) === '568027c0c2d85081224b781e5d796de26c45ca71f8c0ae7589923b6e4ab739f3', 'Wrong input')
if (mode !== '--reverse') {
  const f = 'packages/core/src/site-locale.ts'
  must(sha(read(f).replace(/\r\n/g, '\n')) === 'cbcec1948db5c681006acc9a593ea2656b9d27ad4872016edaa8dc97aed9919e', 'Check INT-02')
  must(read('packages/core/src/index.ts').includes('export * from "./site-locale.ts";'), 'INT-02 export')
}
function edit(s, a, b) {
  const parts = s.split(a)
  must(parts.length === 2, 'Anchor ' + a)
  return parts.join(b)
}
const tick = String.fromCharCode(96)
let diff = old.split('patch(String.raw' + tick)[1].split(tick)[0].replace(/^~$/gm, ' ')
diff = edit(diff, '@@ -369,3 +370,3 @@\n     keywords: siteKeywords({ title: site.title, categoryName, tags: site.tags }),',
  '@@ -348,3 +349,3 @@\n     description,')
diff = edit(diff, '@@ -387,2 +388,3 @@', '@@ -388,2 +389,3 @@')
diff = edit(diff, '@@ -208,3 +209,3 @@', '@@ -207,3 +208,3 @@')
diff = edit(diff, '@@ -226,2 +227,3 @@', '@@ -223,2 +224,3 @@')
diff = edit(diff, '@@ -4324,2 +4330,6 @@', `@@ -2609,3 +2615,3 @@
       msw: ^2.4.9 || ^3.0.0
-      vite: ^6.0.0 || ^7.0.0 || ^8.0.0
+      vite: 7.3.8
     peerDependenciesMeta:
@@ -4325,2 +4331,6 @@`)
diff = edit(diff, '@@ -9461,2 +9475,7 @@', `@@ -5569,3 +5583,3 @@
       jsdom: '*'
-      vite: ^6.4.0 || ^7.0.0 || ^8.0.0
+      vite: 7.3.8
     peerDependenciesMeta:
@@ -9462,2 +9476,7 @@`)
const files = Object.fromEntries([...old.matchAll(/^'([^']+)': String\.raw\x60([^\x60]*)\x60,/gm)].map(m => [m[1], m[2]]))
must(Object.keys(files).length === 19, 'Template mismatch')
const change = (f, a, b) => { files[f] = edit(files[f], a, b) }
const geo = 'src/lib/geo-country.ts'
change(geo, "process.env.GEOIP_TRUSTED_PROXY !== '1'", "process.env.GEOIP_TRUSTED_PROXY !== '1' || process.env.GEOIP_ORIGIN_ISOLATED !== '1'")
change('test/int-05.test.ts', "vi.stubEnv('GEOIP_TRUSTED_PROXY', '1')",
  "vi.stubEnv('GEOIP_TRUSTED_PROXY', '1')\n  vi.stubEnv('GEOIP_ORIGIN_ISOLATED', '1')")
change('test/intl-input.ts', "contentVersion: 'c1'", "locales: [], contentVersion: 'c1'")
const render = 'scripts/intl/render.ts'
files[render] = `import {
  countryRelevanceTier, unknownSiteLocale, validateSiteLocaleRecord, type SiteLocaleRecord
} from '../../packages/core/src/site-locale.ts'
` + files[render]
change(render, 'pages: Page[],', 'locales: SiteLocaleRecord[], pages: Page[],')
change(render, 'const release = hash(JSON.stringify([contentVersion, indexVersion, js, css]))',
  'const release = hash(JSON.stringify([input, js, css]))')
change(render, "  const manifest: Manifest", `  const records = new Map<string, SiteLocaleRecord>()
  const today = new Date().toISOString().slice(0,10)
  for (const rec of input.locales) {
    if (records.has(rec.siteId)) throw Error('Duplicate locale ' + rec.siteId)
    records.set(rec.siteId, rec)
  }
  const manifest: Manifest`)
change(render, `      const known = !g.unknown.includes(key)
      return [{ id: key, title: item.titleEn, local: known ? codes(g.local, key) : '',
        global: known && g.global.includes(key), exclude: codes(g.exclude, key) }]`,
`      const rec = records.get(key) ?? unknownSiteLocale(key, 'unlabelled')
      const eligible = rec.status === 'verified' && rec.scope !== 'unknown' &&
        !g.unknown.includes(key) && validateSiteLocaleRecord(rec).length === 0 &&
        rec.checkedAt <= today && (!rec.reviewDueAt || rec.reviewDueAt > today)
      const proven = (field: string) => eligible && rec.evidence.some(e =>
        e.field === field && e.checkedAt <= today && isSafeHttpUrl(e.sourceUrl))
      const exclude = choices.filter(c => g.exclude[c]?.includes(key) ||
        (rec.allowedCountries !== undefined && !rec.allowedCountries.includes(c)) ||
        rec.availability.some(a => a.country === c && a.status === 'unsupported'))
      const local = (rec.scope === 'local' || rec.scope === 'regional') && proven('countries')
        ? choices.filter(c => !exclude.includes(c) && g.local[c]?.includes(key) &&
          countryRelevanceTier(rec, c) === 0).join(' ') : ''
      const global = rec.scope === 'global' && proven('scope') &&
        countryRelevanceTier(rec, null) === 1 && g.global.includes(key)
      return [{ id: key, title: item.titleEn, local, global, exclude: exclude.join(' ') }]`)
change(render, "const codes = (b: Buckets, id: string) => Object.keys(b).filter(c => b[c].includes(id)).sort().join(' ')\n", '')
const cli = 'scripts/intl/run.mts'
change(cli, 'current: live.current', 'current: live.current, locales: live.locales')
change(cli, "const pack = buildEdition", `if (!Array.isArray(live.locales)) throw Error('Expected current.locales')
const pack = buildEdition`)

files['scripts/intl/int-replay.test.ts'] = String.raw`import { test, expect, vi } from 'vitest'
import { unknownSiteLocale, type SiteLocaleRecord } from '../../packages/core/src/site-locale.ts'
import { sample } from '../../apps/web/test/intl-input'
import { buildEdition } from './render'
import { GET } from '../../apps/web/src/app/api/geo/route'

const date = '2026-01-01'
const proof = { field: 'scope', confidence: 'high' as const, sourceUrl: 'https://example.org/', checkedAt: date }
const verified: SiteLocaleRecord = {
  ...unknownSiteLocale('a', 'unit'), scope: 'global', status: 'verified', confidence: 'high',
  checkedAt: date, evidence: [proof]
}
function card(rows: SiteLocaleRecord[]) {
  const s = sample()
  Object.assign(s.groups[0], { global: ['a'], local: { JP: ['a'] }, unknown: [] })
  const p = buildEdition({ ...s, locales: rows }, 'x')
  return p.files[p.manifest.routes[0].htmlKey]
}
test('an incorrect global index cannot promote an unverified record', () => {
  for (const rows of [[], [unknownSiteLocale('a', 'unit')], ...[
    {status:'stale'}, {status:'pending_review'}, {scope:'unknown'}, {evidence:[]},
    {evidence:[{...proof,field:'languages'}]}, {reviewDueAt:'2026-01-02'}, {countries:['JP']}
  ].map(p => [{...verified,...p} as SiteLocaleRecord])]) {
    const html = card(rows)
    expect(html).toContain('data-global="0"')
    expect(html).toContain('data-local=""')
    expect(html).toContain('/en/site/a')
  }
})
test('scope, country evidence and availability constrain the offline buckets', () => {
  const html = card([{...verified,allowedCountries:['GB']}])
  expect(html).toContain('data-global="1"')
  expect(html).toContain('data-local=""')
  expect(html).toContain('data-exclude="JP"')
  const local = card([{...verified, scope:'regional', countries:['JP'],
    evidence:[{...proof,field:'countries'}], availability:[{country:'JP',status:'unsupported',checkedAt:date}]}])
  expect(local).toContain('data-global="0"')
  expect(local).toContain('data-exclude="JP"')
  expect(card([{...verified,scope:'local',countries:['JP'],evidence:[{...proof,field:'countries'}]}]))
    .toContain('data-local="JP"')
  expect(() => card([verified,verified])).toThrow(/Duplicate/)
})
test('location is off until both trust conditions hold', async () => {
  const open = vi.fn()
  vi.resetModules()
  vi.doMock('maxmind', () => ({ open }))
  try {
    vi.stubEnv('GEOIP_COUNTRY_DB', process.cwd() + '/fixture.mmdb')
    vi.stubEnv('GEOIP_TRUSTED_PROXY', '1')
    vi.stubEnv('GEOIP_ORIGIN_ISOLATED', undefined)
    const route: { GET: typeof GET } = await import('../../apps/web/src/app/api/geo/route')
    const res = await route.GET(new Request('https://www.58q8.com/api/geo',
      {headers:{'X-58q8-Client-IP':'8.8.8.8'}}))
    expect(await res.json()).toEqual({country:null})
    expect(open).not.toHaveBeenCalled()
  } finally { vi.unstubAllEnvs(); vi.doUnmock('maxmind') }
})
`
const overlay = 'apps/web-overlay/'
const blocks = [], paths = []
function add(f, block) {
  blocks.push(block)
  paths.push(f)
  if (f.startsWith(overlay)) {
    const twin = 'apps/web/' + f.slice(overlay.length)
    must(existsSync(f) === existsSync(twin) &&
      (!existsSync(f) || readFileSync(f).equals(readFileSync(twin))), 'Drift ' + f)
    blocks.push(block.replaceAll('/' + f, '/' + twin))
    paths.push(twin)
  }
}
for (const block of diff.split(/(?=^diff --git )/m)) add(block.split(' b/')[1].split('\n')[0], block)
for (const [key, body] of Object.entries(files)) {
  const f = key.startsWith('scripts/') ? key : overlay + key
  const lines = body.trimEnd().split('\n')
  add(f, 'diff --git a/' + f + ' b/' + f + '\nnew file mode 100644\n--- /dev/null\n+++ b/' + f +
    '\n@@ -0,0 +1,' + lines.length + ' @@\n' + lines.map(x => '+' + x + '\n').join(''))
}
if (mode !== '--reverse') must(!git('--literal-pathspecs','status','--porcelain','--',...paths), 'Busy targets')
const apply = (...args) => run('git', ['apply', ...args, '-'], { input: blocks.join(''), stdio: ['pipe','inherit','inherit'] })
const flags = mode === '--reverse' ? ['--reverse'] : []
apply('--check', ...flags)
if (mode !== '--check') apply(...flags)
console.log(mode, paths.length, 'paths', head)
