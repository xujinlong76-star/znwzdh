import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 仓库内 Nginx 首页 15s 微缓存模板守卫（需求 ③ + 防降级/防串话双层一致）：
 * 直接从 apps/web-overlay/src/lib/home-micro-cache-classify.ts 动态抽取
 * PROXY_IDENTITY_HEADERS / RSC_INTERNAL_HEADERS / SENSITIVE_QUERY_KEYS，
 * 避免 Nginx map 与应用层资格闸漂移。含反向变异自检（删锁/删 use_stale/放行降级/放行 unsafe-inline）。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const HTTP_CONF = resolve(ROOT, 'deploy/nginx/58q8-home-microcache-http.conf')
const LOC_CONF = resolve(ROOT, 'deploy/nginx/58q8-home-microcache-location.conf')
const CLASSIFY_TS = resolve(ROOT, 'apps/web-overlay/src/lib/home-micro-cache-classify.ts')

function extractTsStringArray(src, constName) {
  const re = new RegExp(`const\\s+${constName}\\s*=\\s*\\[([\\s\\S]*?)\\]`)
  const m = re.exec(src)
  if (!m) throw new Error(`Anchor missing in classify module: ${constName}`)
  const items = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1])
  if (!items.length) throw new Error(`Empty array extracted for ${constName}`)
  return items
}

function extractTsStringSet(src, constName) {
  const re = new RegExp(`const\\s+${constName}\\s*=\\s*new\\s+Set\\(\\[([\\s\\S]*?)\\]\\)`)
  const m = re.exec(src)
  if (!m) throw new Error(`Anchor missing in classify module: ${constName}`)
  const items = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1])
  if (!items.length) throw new Error(`Empty set extracted for ${constName}`)
  return items
}

function toNginxHttpVar(headerName) {
  return `$http_${headerName.toLowerCase().replace(/-/g, '_')}`
}

function validateNginxMicrocache(httpConf, locConf, classify) {
  const problems = []
  const stripComments = (s) =>
    s
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*#.*$/, ''))
      .join('\n')
  const h = stripComments(httpConf)
  const l = stripComments(locConf)

  // 1) 缓存路径与 15s TTL / canonical key（zone 名与现网 58q8-cache-zone.conf navhub_html 对齐）
  if (!/proxy_cache_path\s+\/www\/server\/nginx\/proxy_cache\/navhub\b[\s\S]*keys_zone=navhub_html:/.test(h)) {
    problems.push('http: proxy_cache_path 须匹配 /www/server/nginx/proxy_cache/navhub 且 keys_zone=navhub_html')
  }
  if (!/proxy_cache\s+navhub_html\s*;/.test(l)) problems.push('loc: 缺 proxy_cache navhub_html;')
  if (/keys_zone=navhub_home:|proxy_cache\s+navhub_home\s*;/.test(h + '\n' + l)) {
    problems.push('http/loc: 不得使用与现网冲突的旧 zone 名 navhub_home')
  }
  if (!/proxy_cache_key\s+"\$scheme\$proxy_host\/"\s*;/.test(l)) {
    problems.push('loc: proxy_cache_key 须归一到规范 "/" 槽位')
  }
  if (!/proxy_cache_valid\s+200\s+15s\s*;/.test(l)) {
    problems.push('loc: 缺 proxy_cache_valid 200 15s;')
  }
  if (/proxy_cache_valid\s+(?:any|4\d\d|5\d\d|3\d\d)/.test(l)) {
    problems.push('loc: 严禁缓存非 200 响应')
  }

  // 2) 防击穿：proxy_cache_lock 20s + use_stale + background_update
  if (!/proxy_cache_lock\s+on\s*;/.test(l)) problems.push('loc: 缺 proxy_cache_lock on;')
  if (!/proxy_cache_lock_timeout\s+20s\s*;/.test(l)) problems.push('loc: 缺 proxy_cache_lock_timeout 20s;')
  if (!/proxy_cache_lock_age\s+20s\s*;/.test(l)) problems.push('loc: 缺 proxy_cache_lock_age 20s;')
  const staleMatch = /proxy_cache_use_stale\s+([^;]+);/.exec(l)
  if (!staleMatch) {
    problems.push('loc: 缺 proxy_cache_use_stale 指令')
  } else {
    for (const tok of ['error', 'timeout', 'updating', 'http_500', 'http_502', 'http_503', 'http_504']) {
      if (!staleMatch[1].split(/\s+/).includes(tok)) {
        problems.push(`loc: proxy_cache_use_stale 缺少 ${tok}`)
      }
    }
  }
  if (!/proxy_cache_background_update\s+on\s*;/.test(l)) {
    problems.push('loc: 缺 proxy_cache_background_update on;')
  }

  // 3) 请求级旁路与应用层资格闸同源
  for (const hdr of [...classify.proxyIdentityHeaders, ...classify.rscInternalHeaders]) {
    const v = toNginxHttpVar(hdr)
    if (!h.includes(v)) problems.push(`http: map 漏覆盖请求头 ${hdr} (${v})`)
  }
  for (const key of classify.sensitiveQueryKeys) {
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')
    const re = new RegExp(`(?:^|[|(])${escapedKey}(?:[|)])`, 'i')
    if (!re.test(h)) problems.push(`http: sensitive query map 漏覆盖参数 ${key}`)
  }

  // 4) 响应级 proxy_no_cache：降级/circuit-open/Set-Cookie/弱 CSP 绝不入缓存
  const mapBody = (sourceVar, targetVar) => {
    const m = new RegExp(`map\\s+\\$${sourceVar}\\s+\\$${targetVar}\\s*\\{([^}]*)\\}`).exec(h)
    return m ? m[1] : null
  }
  const xCacheMap = mapBody('upstream_http_x_home_cache', 'navhub_home_x_cache_uncacheable')
  if (!xCacheMap || !/"MISS"\s+0;/.test(xCacheMap) || !/default\s+1;/.test(xCacheMap)) {
    problems.push('http: 缺 X-Home-Cache 仅放行新鲜 MISS 的 uncacheable map')
  }
  if (xCacheMap && /"HIT"\s+0;/.test(xCacheMap)) {
    problems.push('http: 严禁把应用层已命中的 "HIT" 再次写入 Nginx 缓存（防 15s+15s=30s 叠加陈旧）')
  }
  if (xCacheMap && /BYPASS-degraded/i.test(xCacheMap)) {
    problems.push('http: 严禁把 BYPASS-degraded-* 写入 X-Home-Cache map')
  }
  const edgeEnabledMap = mapBody('host', 'navhub_edge_microcache_enabled')
  if (!edgeEnabledMap || !/default\s+0;/.test(edgeEnabledMap)) {
    problems.push('http: 互斥开关 $navhub_edge_microcache_enabled 须默认 0（默认仅留应用层 15s 微缓存）')
  }
  const edgeDisabledMap = mapBody('navhub_edge_microcache_enabled', 'navhub_home_edge_disabled')
  if (!edgeDisabledMap || !/default\s+1;/.test(edgeDisabledMap) || !/"1"\s+0;/.test(edgeDisabledMap)) {
    problems.push('http: 缺互斥派生态 $navhub_home_edge_disabled（default 1 / "1" 0）')
  }
  const circuitMap = mapBody('upstream_http_x_home_cache_circuit', 'navhub_home_circuit_uncacheable')
  if (!circuitMap || !/"closed"\s+0;/.test(circuitMap) || !/"recovered"\s+0;/.test(circuitMap) || !/default\s+1;/.test(circuitMap)) {
    problems.push('http: 缺 X-Home-Cache-Circuit 仅放行 closed/recovered 的 uncacheable map')
  }
  const setCookieMap = mapBody('upstream_http_set_cookie', 'navhub_home_set_cookie_uncacheable')
  if (!setCookieMap || !/""\s+0;/.test(setCookieMap) || !/default\s+1;/.test(setCookieMap)) {
    problems.push('http: 缺 Set-Cookie 拒缓存 map')
  }
  const cspMissingMap = mapBody('upstream_http_content_security_policy', 'navhub_home_csp_missing_hash')
  if (!cspMissingMap || !/"~\*script-src\[\^;\]\*'sha256-"\s+0;/.test(cspMissingMap) || !/default\s+1;/.test(cspMissingMap)) {
    problems.push('http: 缺 CSP 必含 sha256- hash 校验 map')
  }
  const cspWeakMap = mapBody('upstream_http_content_security_policy', 'navhub_home_csp_weak')
  if (!cspWeakMap || !/unsafe-inline/.test(cspWeakMap) || !/nonce-/.test(cspWeakMap) || !/strict-dynamic/.test(cspWeakMap) || !/unsafe-eval/.test(cspWeakMap) || !/default\s+0;/.test(cspWeakMap)) {
    problems.push('http: 缺 CSP 禁 unsafe-inline/nonce-/strict-dynamic/unsafe-eval map')
  }
  if (!/proxy_cache_bypass\b[\s\S]*?\$navhub_home_edge_disabled[\s\S]*?\$navhub_home_cookie_bypass[\s\S]*?\$navhub_home_auth_bypass[\s\S]*?\$navhub_home_proxy_id_bypass[\s\S]*?\$navhub_home_rsc_bypass[\s\S]*?\$navhub_home_sensitive_qs_bypass\s*;/.test(l)) {
    problems.push('loc: proxy_cache_bypass 缺互斥开关或完整个性化/身份/RSC/敏感 query 守卫')
  }
  if (!/proxy_no_cache\b[\s\S]*?\$navhub_home_edge_disabled[\s\S]*?\$navhub_home_x_cache_uncacheable[\s\S]*?\$navhub_home_circuit_uncacheable[\s\S]*?\$navhub_home_set_cookie_uncacheable[\s\S]*?\$navhub_home_csp_missing_hash[\s\S]*?\$navhub_home_csp_weak\s*;/.test(l)) {
    problems.push('loc: proxy_no_cache 缺互斥开关或完整上游降级/熔断/Set-Cookie/弱 CSP 守卫')
  }

  // 5) 纵深防御：剥离外部伪造内部 CSP/填充头 + 安全头去重（先 hide 上游同名头再统一 always 输出，防重复）+ 可观测头
  for (const hName of ['X-CSP-Mode', 'X-Home-Fill-Token', 'X-Nonce', 'X-Navhub-Html-Lang']) {
    if (!new RegExp(`proxy_set_header\\s+${hName}\\s+""\\s*;`).test(l)) {
      problems.push(`loc: 缺剥离外部伪造头 ${hName}`)
    }
  }
  for (const hName of ['X-Content-Type-Options', 'Referrer-Policy', 'Strict-Transport-Security']) {
    if (!new RegExp(`proxy_hide_header\\s+${hName}\\s*;`).test(l)) {
      problems.push(`loc: 缺 proxy_hide_header ${hName}（防与 Next.js 上游安全头重复）`)
    }
  }
  const hstsMap = mapBody('scheme', 'navhub_home_hsts_header')
  if (
    !hstsMap ||
    !/default\s+"";/.test(hstsMap) ||
    !/https\s+"max-age=31536000;\s*includeSubDomains";/.test(hstsMap)
  ) {
    problems.push('http: 缺 map $scheme $navhub_home_hsts_header（仅 HTTPS 输出一次 HSTS）')
  }
  if (!/add_header\s+Strict-Transport-Security\s+\$navhub_home_hsts_header\s+always\s*;/.test(l)) {
    problems.push('loc: 缺 add_header Strict-Transport-Security $navhub_home_hsts_header always;')
  }
  if (/add_header\s+Content-Security-Policy/i.test(h + '\n' + l)) {
    problems.push('http/loc: 严禁在 Nginx 重复下发 Content-Security-Policy（CSP 唯一事实源在应用层）')
  }
  const addHeaderCounts = new Map()
  for (const m of l.matchAll(/add_header\s+([A-Za-z0-9-]+)\s+/gi)) {
    const key = m[1].toLowerCase()
    addHeaderCounts.set(key, (addHeaderCounts.get(key) ?? 0) + 1)
  }
  for (const [key, cnt] of addHeaderCounts) {
    if (cnt > 1) problems.push(`loc: add_header ${key} 重复声明 ${cnt} 次`)
  }
  if (!/add_header\s+X-Edge-Cache\s+\$upstream_cache_status\s+always\s*;/.test(l)) {
    problems.push('loc: 缺 X-Edge-Cache 可观测头')
  }
  return problems
}

describe('Nginx 首页 15s 微缓存配置模板守卫（先红后绿）', () => {
  it('deploy/nginx 双片段存在且与 home-micro-cache-classify.ts 同源、含 20s 锁与防降级/防串话闸门', () => {
    expect(existsSync(HTTP_CONF), HTTP_CONF).toBe(true)
    expect(existsSync(LOC_CONF), LOC_CONF).toBe(true)
    const classifySrc = readFileSync(CLASSIFY_TS, 'utf8')
    const classify = {
      proxyIdentityHeaders: extractTsStringArray(classifySrc, 'PROXY_IDENTITY_HEADERS'),
      rscInternalHeaders: extractTsStringArray(classifySrc, 'RSC_INTERNAL_HEADERS'),
      sensitiveQueryKeys: extractTsStringSet(classifySrc, 'SENSITIVE_QUERY_KEYS'),
    }
    const httpConf = readFileSync(HTTP_CONF, 'utf8')
    const locConf = readFileSync(LOC_CONF, 'utf8')
    const problems = validateNginxMicrocache(httpConf, locConf, classify)
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('反向变异：删 lock / 删 updating / 漏头 / 放行降级页 / 放行 unsafe-inline 均判红', () => {
    expect(existsSync(HTTP_CONF), HTTP_CONF).toBe(true)
    expect(existsSync(LOC_CONF), LOC_CONF).toBe(true)
    const classifySrc = readFileSync(CLASSIFY_TS, 'utf8')
    const classify = {
      proxyIdentityHeaders: extractTsStringArray(classifySrc, 'PROXY_IDENTITY_HEADERS'),
      rscInternalHeaders: extractTsStringArray(classifySrc, 'RSC_INTERNAL_HEADERS'),
      sensitiveQueryKeys: extractTsStringSet(classifySrc, 'SENSITIVE_QUERY_KEYS'),
    }
    const httpConf = readFileSync(HTTP_CONF, 'utf8')
    const locConf = readFileSync(LOC_CONF, 'utf8')

    const mutate = (src, target, repl) => {
      const out = src.replace(target, repl)
      expect(out, `mutation must alter source: ${String(target)}`).not.toBe(src)
      return out
    }
    expect(validateNginxMicrocache(httpConf, mutate(locConf, 'proxy_cache_lock on;', ''), classify).length).toBeGreaterThan(0)
    expect(validateNginxMicrocache(httpConf, mutate(locConf, 'updating ', ''), classify).length).toBeGreaterThan(0)
    expect(validateNginxMicrocache(mutate(httpConf, '$http_x_navhub_session', ''), locConf, classify).length).toBeGreaterThan(0)
    expect(validateNginxMicrocache(mutate(httpConf, /"MISS"\s+0;/, '"MISS"  0;\n  "BYPASS-degraded-catalog" 0;'), locConf, classify).length).toBeGreaterThan(0)
    expect(validateNginxMicrocache(mutate(httpConf, 'unsafe-inline|', ''), locConf, classify).length).toBeGreaterThan(0)
    expect(validateNginxMicrocache(httpConf, mutate(locConf, 'proxy_set_header X-CSP-Mode "";', ''), classify).length).toBeGreaterThan(0)
    expect(validateNginxMicrocache(httpConf, mutate(locConf, 'proxy_hide_header X-Content-Type-Options;', ''), classify).length).toBeGreaterThan(0)
    expect(validateNginxMicrocache(httpConf, mutate(locConf, 'proxy_hide_header Referrer-Policy;', ''), classify).length).toBeGreaterThan(0)
    expect(validateNginxMicrocache(httpConf, mutate(locConf, 'proxy_hide_header Strict-Transport-Security;', ''), classify).length).toBeGreaterThan(0)
    expect(validateNginxMicrocache(mutate(httpConf, '$navhub_home_hsts_header', '$navhub_other_hsts'), locConf, classify).length).toBeGreaterThan(0)
    expect(
      validateNginxMicrocache(
        httpConf,
        mutate(locConf, 'add_header Referrer-Policy "strict-origin-when-cross-origin" always;', 'add_header Referrer-Policy "strict-origin-when-cross-origin" always;\n  add_header Referrer-Policy "same-origin" always;'),
        classify,
      ).length,
    ).toBeGreaterThan(0)
    expect(
      validateNginxMicrocache(
        httpConf,
        mutate(locConf, 'add_header X-Edge-Cache $upstream_cache_status always;', 'add_header X-Edge-Cache $upstream_cache_status always;\n  add_header Content-Security-Policy "default-src \'self\'" always;'),
        classify,
      ).length,
    ).toBeGreaterThan(0)
    expect(
      validateNginxMicrocache(
        mutate(httpConf, /map\s+\$host\s+\$navhub_edge_microcache_enabled\s*\{\s*default\s+0;/, 'map $host $navhub_edge_microcache_enabled {\n  default 1;'),
        locConf,
        classify,
      ).length,
    ).toBeGreaterThan(0)
    expect(
      validateNginxMicrocache(
        mutate(httpConf, /"MISS"\s+0;/, '"MISS"  0;\n  "HIT"   0;'),
        locConf,
        classify,
      ).length,
    ).toBeGreaterThan(0)
    expect(validateNginxMicrocache(httpConf, mutate(locConf, '$navhub_home_edge_disabled ', ''), classify).length).toBeGreaterThan(0)
  })
})
