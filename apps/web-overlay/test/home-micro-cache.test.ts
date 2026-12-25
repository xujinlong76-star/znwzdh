/**
 * 首页 15 秒微缓存 + 填充期 hash CSP（规格 5219 路径 A′）。
 *
 * 降级守卫先红后绿（R7）：降级样本由真实组件 HubDegradedNotice 服务端
 * 渲染生成（与首页 degradedCatalog 时同一渲染路径，文案经 lib/degrade
 * 常量同源），不是手写字符串；守卫对降级样本必须拒缓存、对完整样本
 * 必须可缓存。隔离栈真实降级整页样本仍属必测 3（部署前），本文件钉
 * 信号判定与冷/暖分态逻辑。
 */
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { beforeEach, describe, expect, it } from 'vitest'
import { HubDegradedNotice } from '../src/components/hub-degraded-notice'
import { HOME_DEGRADED_CATALOG_MESSAGE } from '../src/lib/degrade'
import {
  classifyHomeCacheRequest,
  extractInlineScripts,
  getOrFillHomeMicroCache,
  inspectHomeHtml,
  invalidateHomeMicroCache,
  peekHomeMicroCache,
  resetHomeMicroCacheForTest,
  sha256ScriptHash,
  type HomeFillResult,
} from '../src/lib/home-micro-cache'

const FLIGHT = 'self.__next_f.push([1,"flight-payload"])'
const FILLER = `<!--${'x'.repeat(600_000)}-->`

function completeHtml(extra = ''): string {
  return `<!doctype html><html><head><script>${FLIGHT}</script></head><body>${extra}${FILLER}</body></html>`
}

function degradedHtml(): string {
  // 真实降级横幅组件渲染（首页 degradedCatalog=true 时的同一组件与文案）
  const banner = renderToString(
    createElement(HubDegradedNotice, {
      notice: { message: HOME_DEGRADED_CATALOG_MESSAGE, retryable: true },
      subject: '首页导航',
    }),
  )
  return completeHtml(
    `${banner}<script>self.__next_f.push([1,"{\\"degradedCatalog\\":true}"])</script>`,
  )
}

function fillResult(html: string): HomeFillResult {
  return { status: 200, html, contentType: 'text/html; charset=utf-8', setCookie: false }
}

const baseInput = {
  method: 'GET',
  pathname: '/',
  search: '',
  cookie: null,
  authorization: null,
  acceptLanguage: 'zh-CN,zh;q=0.9',
}

beforeEach(() => resetHomeMicroCacheForTest())

describe('资格闸（匿名零 Cookie）', () => {
  it('匿名 GET/HEAD / 无 query 可缓存', () => {
    expect(classifyHomeCacheRequest(baseInput, {})).toEqual({ eligible: true })
    expect(classifyHomeCacheRequest({ ...baseInput, method: 'HEAD' }, {})).toEqual({ eligible: true })
  })

  it('Cookie/query/POST/非首页/Authorization/非中文语言一律 BYPASS', () => {
    expect(classifyHomeCacheRequest({ ...baseInput, cookie: 'session=1' }, {})).toEqual({
      eligible: false,
      reason: 'cookie',
    })
    expect(classifyHomeCacheRequest({ ...baseInput, search: '?utm=x' }, {})).toEqual({
      eligible: false,
      reason: 'query',
    })
    expect(classifyHomeCacheRequest({ ...baseInput, method: 'POST' }, {})).toEqual({
      eligible: false,
      reason: 'method',
    })
    expect(classifyHomeCacheRequest({ ...baseInput, pathname: '/sites' }, {})).toEqual({
      eligible: false,
      reason: 'path',
    })
    expect(classifyHomeCacheRequest({ ...baseInput, authorization: 'Bearer x' }, {})).toEqual({
      eligible: false,
      reason: 'authorization',
    })
    expect(classifyHomeCacheRequest({ ...baseInput, acceptLanguage: 'en-US' }, {})).toEqual({
      eligible: false,
      reason: 'language',
    })
  })

  it('逃生门 NAVHUB_HOME_MICRO_CACHE=0 关微缓存回 nonce 直连', () => {
    expect(classifyHomeCacheRequest(baseInput, { NAVHUB_HOME_MICRO_CACHE: '0' })).toEqual({
      eligible: false,
      reason: 'disabled',
    })
    // dev/test 默认关（HMR/单测不被微缓存干扰），=1 显式强制
    expect(classifyHomeCacheRequest(baseInput, { NODE_ENV: 'development' })).toEqual({
      eligible: false,
      reason: 'disabled',
    })
    expect(
      classifyHomeCacheRequest(baseInput, { NODE_ENV: 'development', NAVHUB_HOME_MICRO_CACHE: '1' }),
    ).toEqual({ eligible: true })
  })
})

describe('降级多信号守卫（先红后绿）', () => {
  it('完整页样本可缓存，hash 与内联脚本字节逐段配对', async () => {
    const inspection = await inspectHomeHtml(completeHtml())
    expect(inspection.cacheable).toBe(true)
    expect(inspection.signals).toEqual([])
    expect(inspection.hashes).toContain(await sha256ScriptHash(FLIGHT))
  })

  it('真实降级组件样本拒缓存：横幅 + degradedCatalog 转义标记双信号', async () => {
    const inspection = await inspectHomeHtml(degradedHtml())
    expect(inspection.cacheable).toBe(false)
    expect(inspection.signals).toContain('degraded-banner')
    expect(inspection.signals).toContain('degraded-catalog')
  })

  it('低体积/截断/未知内联脚本/nonce 残留各拒缓存', async () => {
    const small = await inspectHomeHtml(`<html><body><script>${FLIGHT}</script></body></html>`)
    expect(small.signals).toContain('low-volume')
    const truncated = await inspectHomeHtml(completeHtml().replace('</html>', ''))
    expect(truncated.signals).toContain('truncated')
    const unknown = await inspectHomeHtml(completeHtml('<script>alert(1)</script>'))
    expect(unknown.signals).toContain('unknown-inline-script')
    const nonce = await inspectHomeHtml(
      completeHtml(`<script nonce="abc">${FLIGHT}</script>`),
    )
    expect(nonce.signals).toContain('nonce-present')
  })

  it('外链脚本不提取；JSON-LD 入 hash 清单', async () => {
    const html = completeHtml(
      '<script src="/_next/static/chunk.js"></script><script type="application/ld+json">{"@type":"WebSite"}</script>',
    )
    expect(extractInlineScripts(html)).toHaveLength(2)
    const inspection = await inspectHomeHtml(html)
    expect(inspection.cacheable).toBe(true)
    expect(inspection.hashes).toContain(await sha256ScriptHash('{"@type":"WebSite"}'))
  })
})

describe('填充/命中/TTL/冷暖分态', () => {
  it('MISS 入缓存配对 hash CSP，15s 内 HIT 不再填充，过期重填', async () => {
    let fills = 0
    const fill = async () => {
      fills += 1
      return fillResult(completeHtml())
    }
    const miss = await getOrFillHomeMicroCache(fill, {}, () => 1_000)
    expect(miss.kind).toBe('miss')
    if (miss.kind === 'miss') {
      expect(miss.entry.cspHeaderName).toBe('Content-Security-Policy')
      expect(miss.entry.cspValue).toContain(`'${await sha256ScriptHash(FLIGHT)}'`)
      expect(miss.entry.cspValue).not.toContain('nonce-')
      expect(miss.entry.cspValue).not.toContain("'unsafe-inline' https://www.googletagmanager.com")
      expect(miss.entry.expiresAt - miss.entry.storedAt).toBe(15_000)
    }
    const hit = await getOrFillHomeMicroCache(fill, {}, () => 10_000)
    expect(hit.kind).toBe('hit')
    expect(fills).toBe(1)
    const refill = await getOrFillHomeMicroCache(fill, {}, () => 17_000)
    expect(refill.kind).toBe('miss')
    expect(fills).toBe(2)
  })

  it('single-flight：并发填充只打源站一次', async () => {
    let fills = 0
    const fill = async () => {
      fills += 1
      await new Promise((resolve) => setTimeout(resolve, 20))
      return fillResult(completeHtml())
    }
    const outcomes = await Promise.all([
      getOrFillHomeMicroCache(fill, {}, () => 1_000),
      getOrFillHomeMicroCache(fill, {}, () => 1_000),
      getOrFillHomeMicroCache(fill, {}, () => 1_000),
    ])
    expect(fills).toBe(1)
    expect(outcomes.every((o) => o.kind === 'miss')).toBe(true)
  })

  it('冷态降级拒缓存透传，下个请求重试填充', async () => {
    const cold = await getOrFillHomeMicroCache(async () => fillResult(degradedHtml()), {}, () => 1_000)
    expect(cold.kind).toBe('rejected')
    expect(peekHomeMicroCache().hasEntry).toBe(false)
    const recovered = await getOrFillHomeMicroCache(
      async () => fillResult(completeHtml()),
      {},
      () => 2_000,
    )
    expect(recovered.kind).toBe('miss')
  })

  it('暖态失效后填充撞降级不覆盖好模板；TTL 到期不续命', async () => {
    await getOrFillHomeMicroCache(async () => fillResult(completeHtml()), {}, () => 1_000)
    invalidateHomeMicroCache()
    const warm = await getOrFillHomeMicroCache(
      async () => fillResult(degradedHtml()),
      {},
      () => 2_000,
    )
    expect(warm.kind).toBe('stale-good')
    const expired = await getOrFillHomeMicroCache(
      async () => fillResult(degradedHtml()),
      {},
      () => 17_000,
    )
    expect(expired.kind).toBe('rejected')
  })

  it('填充期间失效（generation 变化）不回写旧模板', async () => {
    const fill = async () => {
      invalidateHomeMicroCache()
      return fillResult(completeHtml())
    }
    const outcome = await getOrFillHomeMicroCache(fill, {}, () => 1_000)
    expect(outcome.kind).toBe('miss')
    expect(peekHomeMicroCache().dirty).toBe(true)
    let fills = 0
    await getOrFillHomeMicroCache(
      async () => {
        fills += 1
        return fillResult(completeHtml())
      },
      {},
      () => 2_000,
    )
    expect(fills).toBe(1)
  })

  it('未知内联脚本填充不可用（回落 nonce 直连），非 200/Set-Cookie 同理', async () => {
    const unknown = await getOrFillHomeMicroCache(
      async () => fillResult(completeHtml('<script>alert(1)</script>')),
      {},
      () => 1_000,
    )
    expect(unknown.kind).toBe('unavailable')
    const setCookie = await getOrFillHomeMicroCache(
      async () => ({ ...fillResult(completeHtml()), setCookie: true }),
      {},
      () => 1_000,
    )
    expect(setCookie.kind).toBe('unavailable')
  })

  it('report-only hash 进 Report-Only 头；off 不下发 CSP 但缓存照常', async () => {
    const ro = await getOrFillHomeMicroCache(
      async () => fillResult(completeHtml()),
      { NAVHUB_CSP_REPORT_ONLY: '1' },
      () => 1_000,
    )
    expect(ro.kind === 'miss' && ro.entry.cspHeaderName).toBe(
      'Content-Security-Policy-Report-Only',
    )
    resetHomeMicroCacheForTest()
    const off = await getOrFillHomeMicroCache(
      async () => fillResult(completeHtml()),
      { NAVHUB_CSP: 'off' },
      () => 1_000,
    )
    expect(off.kind === 'miss' && off.entry.cspValue).toBeNull()
  })
})
