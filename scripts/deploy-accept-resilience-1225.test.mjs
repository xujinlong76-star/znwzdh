import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as verdictMod from './deploy-accept-verdict.mjs'

const ROOT = resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const DEPLOY_YML = readFileSync(resolve(ROOT, '.github/workflows/deploy.yml'), 'utf8')
const DEPLOY_ATOMIC = readFileSync(resolve(ROOT, 'scripts/ops/deploy-atomic.sh'), 'utf8')
const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'
const BASH = process.platform === 'win32' && existsSync(GIT_BASH) ? GIT_BASH : 'bash'

const NEW_SHA = 'e7535a0e76926082672ef3029bbe49616da0b79d'
const tempDirs = []
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop(), { recursive: true, force: true })
})

function runVerifyLocal(scenario) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-resil-'))
  tempDirs.push(dir)
  const cases = Object.entries(scenario)
    .map(([url, rule]) => {
      const code = String(rule.code ?? 200).padStart(3, '0')
      const rc = rule.rc ?? 0
      const redir = rule.redirect ?? ''
      const bodyFile = join(dir, `b-${Math.random().toString(36).slice(2)}.txt`).replace(/\\/g, '/')
      writeFileSync(bodyFile, rule.body ?? '', 'utf8')
      return `    "${url}") _body_file="${bodyFile}"; _code="${code}"; _rc=${rc}; _redir="${redir}" ;;`
    })
    .join('\n')
  const start = DEPLOY_ATOMIC.indexOf('verify_local() {')
  const fnSrc = DEPLOY_ATOMIC.slice(start, DEPLOY_ATOMIC.indexOf('\n}\n', start) + 2)
  const shPath = join(dir, 'run.sh')
  writeFileSync(
    shPath,
    `set -uo pipefail
BUILD_SHA="${NEW_SHA}"
APP_VERSION="1.6.0"
TARGET="web"
curl() {
  local out="" fmt="" url="" _body_file="" _code="200" _rc=0 _redir=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      -o) out="$2"; shift 2 ;;
      -w) fmt="$2"; shift 2 ;;
      --max-time) shift 2 ;;
      http://*|https://*) url="$1"; shift ;;
      *) shift ;;
    esac
  done
  case "$url" in
${cases}
    *) _code="200"; _rc=0 ;;
  esac
  if [[ -n "$out" && "$out" != "/dev/null" ]]; then
    if [[ -n "$_body_file" ]]; then cp "$_body_file" "$out"; else printf '<html>ok</html>' > "$out"; fi
  elif [[ -z "$fmt" && -z "$out" ]]; then
    if [[ -n "$_body_file" ]]; then cat "$_body_file"; else printf '<html>ok</html>'; fi
  fi
  if [[ -n "$fmt" ]]; then
    local rendered="$fmt"
    rendered="\${rendered//%\\{http_code\\}/$_code}"
    rendered="\${rendered//%\\{redirect_url\\}/$_redir}"
    printf '%s' "$rendered"
  fi
  return "$_rc"
}
sleep() { :; }
dump_container_logs() { echo "stub-logs"; }
${fnSrc}
verify_local web
echo "LOCAL_EXIT=$?"
`,
    'utf8',
  )
  const res = spawnSync(BASH, [shPath], { cwd: ROOT, encoding: 'utf8', timeout: 60_000 })
  return { out: `${res.stdout}\n${res.stderr}` }
}

const okHealth = JSON.stringify({ status: 'ok', build: { sha: NEW_SHA, version: '1.6.0' } })
const baseLocalRoutes = {
  'http://127.0.0.1:8787/api/health': { code: 200, body: okHealth },
  'http://127.0.0.1:3000/api/health': { code: 200, body: okHealth },
  'http://127.0.0.1:3000/marketplace': { code: 200, body: '<html>ok</html>' },
  'http://127.0.0.1:3000/changelog': { code: 200, body: '<html>ok</html>' },
  'http://127.0.0.1:3000/api/similar?q=cp.baidu.com': { code: 200, body: '{}' },
  'http://127.0.0.1:3000/site/nav-13c7322f7903': { code: 301, redirect: 'http://127.0.0.1:3000/site/baidu', body: '' },
  'http://127.0.0.1:3000/site/baidu': { code: 200, body: '<section data-sub-links>旗下产品与服务</section>' },
  'http://127.0.0.1:3000/sitemap.xml': { code: 200, body: '<?xml version="1.0"?><sitemapindex><sitemap><loc>https://www.58q8.com/sitemap/0.xml</loc></sitemap></sitemapindex>' },
  'http://127.0.0.1:3000/robots.txt': { code: 200, body: 'User-agent: *\nAllow: /\nSitemap: https://www.58q8.com/sitemap.xml\n' },
  'http://127.0.0.1:3000/en': { code: 200, body: '<html><head><link rel="alternate" hrefLang="zh-CN" href="/"/><script type="application/ld+json">{"@type":"WebSite"}</script></head><body>ok</body></html>' },
}

describe('单35 部署验收截断韧性根治（历史样本回归 + 瘦身防误杀 + 六项探针 + 基底滚动）', () => {
  it('历史三次误回滚样本（#1488 63716B / #1498 30986B / #1508 80082B）配新版动态站数均判 VERIFIED_VERSION 不回滚', () => {
    for (const [id, bytes] of [['#1488', 63716], ['#1498', 30986], ['#1508', 80082]]) {
      const html = `<title>58q8 导航</title><span>收录：1,792</span>${'a'.repeat(bytes)}`
      const markers = verdictMod.extractHomeMarkers(html)
      expect(markers.siteCount, `${id} 动态站数 1,792 应识别`).toBe(true)
      const r = verdictMod.judgeDeployAccept({
        expectedSha: NEW_SHA,
        healthSha: NEW_SHA,
        httpCode: 200,
        bytesReceived: bytes,
        elapsedMs: 60000,
        timeoutMs: 60000,
        transferComplete: false,
        markers,
      })
      expect(r.verdict, id).toBe('VERIFIED_VERSION')
      expect(r.rollback, id).toBe(false)
    }
  })

  it('瘦身后完整页 280KB（<500KB 但 transferComplete=true 且含 </html>）→ VERIFIED_VERSION 且零截断误警', () => {
    const html = `<title>58q8 导航</title><span>1,792 站</span><footer>京ICP备13037175号</footer>${'a'.repeat(280000)}</html>`
    expect(verdictMod.hasCompleteHtmlClose?.(html)).toBe(true)
    const r = verdictMod.judgeDeployAccept({
      expectedSha: NEW_SHA,
      healthSha: NEW_SHA,
      httpCode: 200,
      bytesReceived: Buffer.byteLength(html),
      elapsedMs: 2500,
      timeoutMs: 60000,
      transferComplete: true,
      htmlClose: true,
      markers: verdictMod.extractHomeMarkers(html),
    })
    expect(r.verdict).toBe('VERIFIED_VERSION')
    expect(r.warnings).toEqual([])
  })

  it('静默截断（curl_rc=0 但缺少 </html>）不得当完整页放行：无标记判 INCONCLUSIVE 而非误回滚', () => {
    const r = verdictMod.judgeDeployAccept({
      expectedSha: NEW_SHA,
      healthSha: NEW_SHA,
      httpCode: 200,
      bytesReceived: 120000,
      elapsedMs: 9000,
      timeoutMs: 60000,
      transferComplete: true,
      htmlClose: false,
      markers: { title: true, categoryBadge: false, siteCount: false, beian: false, degradedBanner: false },
    })
    expect(r.verdict).toBe('INCONCLUSIVE')
    expect(r.rollback).toBe(false)
  })

  it('六项功能探针纯判定 judgeFunctionalProbes（slug301/sitemapIndex/robots/beian/subLinks/enJsonLd）', () => {
    expect(typeof verdictMod.judgeFunctionalProbes).toBe('function')
    const pass = verdictMod.judgeFunctionalProbes({
      slug301: { status: 301, location: 'https://www.58q8.com/site/baidu', selfUrl: 'https://www.58q8.com/site/nav-13c7322f7903', targetStatus: 200 },
      sitemapIndex: { status: 200, body: '<sitemapindex></sitemapindex>' },
      robots: { status: 200, body: 'User-agent: *\nSitemap: https://www.58q8.com/sitemap.xml' },
      beian: { present: true, complete: true },
      subLinks: { status: 200, body: '<section data-sub-links>旗下产品与服务</section>' },
      enJsonLd: { status: 200, body: '<script type="application/ld+json">{"@type":"WebSite"}</script>' },
    })
    expect(pass.verdict).toBe('VERIFIED_VERSION')
    expect(pass.rollback).toBe(false)

    const badSitemap = verdictMod.judgeFunctionalProbes({
      sitemapIndex: { status: 500, body: 'boom' },
    })
    expect(badSitemap.verdict).toBe('VERSION_BAD')
    expect(badSitemap.rollback).toBe(true)

    const transientRobots = verdictMod.judgeFunctionalProbes({
      robots: { status: 503, body: '' },
    })
    expect(transientRobots.verdict).toBe('INCONCLUSIVE')
    expect(transientRobots.rollback).toBe(false)
  })

  it('deploy-atomic.sh verify_local：280KB 完整瘦身页通过；无 </html> 截断页与 sitemap 500 均阻断', { timeout: 120_000 }, () => {
    const slimHome = `<title>58q8</title><span>1,792 站</span>${'x'.repeat(280000)}</html>`
    expect(runVerifyLocal({ ...baseLocalRoutes, 'http://127.0.0.1:3000/': { code: 200, body: slimHome } }).out).toContain('LOCAL_EXIT=0')

    const truncHome = `<title>58q8</title><span>1,792 站</span>${'x'.repeat(600000)}`
    expect(runVerifyLocal({ ...baseLocalRoutes, 'http://127.0.0.1:3000/': { code: 200, body: truncHome } }).out).toContain('LOCAL_EXIT=1')

    expect(
      runVerifyLocal({
        ...baseLocalRoutes,
        'http://127.0.0.1:3000/': { code: 200, body: slimHome },
        'http://127.0.0.1:3000/sitemap.xml': { code: 500, body: 'error' },
      }).out,
    ).toContain('LOCAL_EXIT=1')
  })

  it('deploy.yml 接线：祖先链滚动校验、next_base_sha、四项功能探针与扩展 prime', () => {
    expect(DEPLOY_YML).toContain('merge-base --is-ancestor')
    expect(DEPLOY_YML).toContain('next_base_sha=')
    expect(DEPLOY_YML).toContain('/sitemap.xml')
    expect(DEPLOY_YML).toContain('/robots.txt')
    expect(DEPLOY_YML).toContain('application/ld\\\\+json')
    expect(DEPLOY_YML).toContain('data-sub-links')
    expect(DEPLOY_YML).toContain('"/en" "/sitemap.xml" "/robots.txt"')
  })
})
