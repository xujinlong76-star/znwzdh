import { NextResponse, type NextRequest } from 'next/server'
import { guardedFetch, readBodyLimited, SsrfBlockedError } from '@/lib/ssrf-guard'
import { acquireFaviconBudget, extractFaviconHostname, releaseFaviconBudget } from '@/lib/favicon-host'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。
const MAX_FAVICON_BYTES = 2 * 1024 * 1024
const SAFE_FAVICON_TYPE_REGEX = /^image\/(png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|avif)$/

/**
 * GET /api/favicon：经 Google favicon 服务取指定域名的 favicon，校验类型后回传。
 * @returns 图标字节流；域名无效返回 400
 */
export async function GET(req: NextRequest) {
  const hostname = extractFaviconHostname(req.nextUrl.searchParams.get('domain'))
  if (!hostname) return NextResponse.json({ error: '缺少有效的 domain 参数' }, { status: 400 })
  const denial = acquireFaviconBudget(req.headers)
  if (denial === 'rate_limited') {
    return NextResponse.json({ error: '请求过于频繁，请稍后再试' }, { status: 429, headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' } })
  }
  if (denial === 'saturated') {
    return NextResponse.json({ error: '服务繁忙，请稍后再试' }, { status: 503, headers: { 'Retry-After': '5', 'Cache-Control': 'no-store' } })
  }
  const faviconUrl = `https://www.google.com/s2/favicons?sz=128&domain=${encodeURIComponent(hostname)}`
  try {
    const { response } = await guardedFetch(faviconUrl, { timeoutMs: 8000, maxBytes: MAX_FAVICON_BYTES })
    if (!response.ok) return NextResponse.json({ error: '无法访问该网站或未找到 Favicon' }, { status: response.status })
    const rawType = (response.headers.get('content-type') || 'image/x-icon').split(';')[0].trim().toLowerCase()
    if (!SAFE_FAVICON_TYPE_REGEX.test(rawType)) {
      return NextResponse.json({ error: '上游图标类型不受支持' }, { status: 502 })
    }
    const { bytes, truncated } = await readBodyLimited(response, MAX_FAVICON_BYTES)
    // 截断/空体是残缺图标，不得以 public max-age=86400 钉死一天。
    if (truncated || bytes.length === 0) {
      return NextResponse.json(
        { error: '上游图标不完整' },
        { status: 502, headers: { 'Cache-Control': 'no-store' } },
      )
    }
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        'Content-Type': rawType,
        'Cache-Control': 'public, max-age=86400',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    if (error instanceof SsrfBlockedError) return NextResponse.json({ error: '目标地址不被允许' }, { status: 403 })
    console.error('[favicon] 抓取失败:', error)
    return NextResponse.json({ error: '发生错误，请重试。' }, { status: 502 })
  } finally {
    releaseFaviconBudget()
  }
}
