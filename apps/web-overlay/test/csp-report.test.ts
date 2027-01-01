import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST, __resetCspRateLimiter } from '../src/app/api/csp-report/route'
import {
  GLOBAL_PER_MINUTE,
  PER_IP_PER_MINUTE,
  RateLimiter,
  parseCspReport,
  parseCspReports,
  readCappedBody,
  sanitizeUri,
} from '../src/lib/csp-report'

const REPORT = JSON.stringify({
  'csp-report': {
    'document-uri': 'https://example.com/admin/navigation?token=secret',
    'blocked-uri': 'inline',
    'violated-directive': 'script-src-elem',
    'source-file': 'https://example.com/_next/static/chunks/app.js',
    'line-number': 12,
  },
})

describe('CSP 上报解析与脱敏', () => {
  it('解析 report-uri 格式', () => {
    const summary = parseCspReport(REPORT)
    expect(summary?.violatedDirective).toBe('script-src-elem')
    expect(summary?.lineNumber).toBe(12)
  })

  it('解析 report-to 格式', () => {
    const summary = parseCspReport(
      JSON.stringify({
        type: 'csp-violation',
        body: { effectiveDirective: 'script-src', blockedURL: 'https://cdn.example/x.js' },
      }),
    )
    expect(summary?.violatedDirective).toBe('script-src')
    expect(summary?.blockedUri).toBe('https://cdn.example/x.js')
  })

  it('violatedDirective/disposition 剥控制字符并截断，防日志放大', () => {
    const summary = parseCspReport(
      JSON.stringify({
        'csp-report': {
          'violated-directive': 'script-src\u0000\u001b[31m' + 'x'.repeat(500),
          disposition: 'enforce\n' + 'y'.repeat(200),
        },
      }),
    )
    expect(summary?.violatedDirective.startsWith('script-src[31m')).toBe(true)
    expect(summary?.violatedDirective).not.toMatch(/[\u0000-\u001f\u007f]/)
    expect(summary?.violatedDirective.length).toBeLessThanOrEqual(201)
    expect(summary?.disposition.startsWith('enforce')).toBe(true)
    expect(summary?.disposition).not.toMatch(/[\u0000-\u001f\u007f]/)
    expect(summary?.disposition.length).toBeLessThanOrEqual(51)
  })

  it('非法 JSON 返回 null', () => {
    expect(parseCspReport('not json')).toBeNull()
    expect(parseCspReport('{"type":"other"}')).toBeNull()
  })

  it('解析 report-to 数组载荷（Reporting API 实际形态：报告数组）', () => {
    // Reporting API（report-to）以 JSON 数组批量发送，单对象解析会把整批丢掉；
    // §6.1 接入 report-to 后收集端点必须吃数组形态。
    const summaries = parseCspReports(
      JSON.stringify([
        {
          type: 'csp-violation',
          body: { effectiveDirective: 'script-src-elem', blockedURL: 'inline', documentURL: 'https://example.com/' },
        },
        {
          type: 'csp-violation',
          body: { effectiveDirective: 'img-src', blockedURL: 'https://cdn.example/x.png' },
        },
        { type: 'deprecation', body: {} },
      ]),
    )
    expect(summaries).toHaveLength(2)
    expect(summaries[0]?.violatedDirective).toBe('script-src-elem')
    expect(summaries[1]?.blockedUri).toBe('https://cdn.example/x.png')
    // 单报告入口保持兼容：数组载荷返回首条
    expect(parseCspReport(JSON.stringify([{ type: 'csp-violation', body: { effectiveDirective: 'media-src' } }]))?.violatedDirective).toBe('media-src')
    expect(parseCspReports('not json')).toEqual([])
  })

  it('脱敏去掉 query 与 hash 并截断', () => {
    expect(sanitizeUri('https://a.example/p?token=secret')).toBe('https://a.example/p')
    expect(sanitizeUri('https://a.example/p#frag')).toBe('https://a.example/p')
    expect(sanitizeUri('x'.repeat(500)).length).toBeLessThanOrEqual(201)
  })
})

describe('CSP 上报限流与体积上限', () => {
  beforeEach(() => {
    __resetCspRateLimiter()
  })

  it('单 IP 超额后拒绝', () => {
    const limiter = new RateLimiter(3, 100)
    expect(limiter.allow('1.1.1.1')).toBe(true)
    expect(limiter.allow('1.1.1.1')).toBe(true)
    expect(limiter.allow('1.1.1.1')).toBe(true)
    expect(limiter.allow('1.1.1.1')).toBe(false)
  })

  it('全局闸门生效', () => {
    const limiter = new RateLimiter(100, 2)
    expect(limiter.allow('a')).toBe(true)
    expect(limiter.allow('b')).toBe(true)
    expect(limiter.allow('c')).toBe(false)
  })

  it('超过体积上限的请求体被标记', async () => {
    const request = new Request('https://example.com/api/csp-report', {
      method: 'POST',
      body: 'x'.repeat(1024),
    })
    const result = await readCappedBody(request, 512)
    expect(result.tooLarge).toBe(true)
  })
})

describe('CSP 上报端点', () => {
  let warn: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    __resetCspRateLimiter()
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    warn.mockRestore()
  })

  it('合法上报返回 204 并写脱敏日志', async () => {
    const res = await POST(
      new Request('https://example.com/api/csp-report', {
        method: 'POST',
        headers: { 'content-type': 'application/csp-report' },
        body: REPORT,
      }),
    )
    expect(res.status).toBe(204)
    const logged = String(warn.mock.calls[0]?.[0] ?? '')
    expect(logged).toContain('csp-report')
    expect(logged).not.toContain('secret')
  })

  it('report-to 数组载荷逐条落日志并返回 204', async () => {
    const res = await POST(
      new Request('https://example.com/api/csp-report', {
        method: 'POST',
        headers: { 'content-type': 'application/reports+json' },
        body: JSON.stringify([
          { type: 'csp-violation', body: { effectiveDirective: 'script-src', blockedURL: 'eval' } },
          { type: 'csp-violation', body: { effectiveDirective: 'frame-src', blockedURL: 'https://evil.example/' } },
        ]),
      }),
    )
    expect(res.status).toBe(204)
    expect(warn.mock.calls.length).toBe(2)
  })

  it('非法正文返回 400', async () => {
    const res = await POST(
      new Request('https://example.com/api/csp-report', { method: 'POST', body: 'nope' }),
    )
    expect(res.status).toBe(400)
  })

  it('超限正文返回 413', async () => {
    const res = await POST(
      new Request('https://example.com/api/csp-report', {
        method: 'POST',
        headers: { 'content-length': String(10 * 1024 * 1024) },
        body: 'x',
      }),
    )
    expect(res.status).toBe(413)
  })

  it('同一 IP 超过配额后返回 429', async () => {
    const make = () =>
      new Request('https://example.com/api/csp-report', {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.9' },
        body: REPORT,
      })
    for (let i = 0; i < PER_IP_PER_MINUTE; i++) {
      const ok = await POST(make())
      expect(ok.status).toBe(204)
    }
    const limited = await POST(make())
    expect(limited.status).toBe(429)
    expect(GLOBAL_PER_MINUTE).toBeGreaterThan(PER_IP_PER_MINUTE)
  })
})
