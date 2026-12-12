import { NextResponse } from 'next/server';
import { sanitizeForwardedFor, upstreamTimeoutMs } from '@/lib/hub-proxy';
import { buildPinnedHubUrl, guardedFetch, hubGuardOptions, SsrfBlockedError } from '@/lib/ssrf-guard';

/**
 * GET /api/search：转发站内搜索到中枢。
 * host 钉死 + guardedFetch 防 SSRF。
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);

  const baseUrl =
    process.env.NAVHUB_STORAGE_BASE_URL ??
    process.env.NEXT_PUBLIC_API_URL ??
    'http://127.0.0.1:8787';

  const queryString = searchParams.toString();

  const headers: Record<string, string> = { Accept: 'application/json' };
  const xff = sanitizeForwardedFor(request.headers.get('x-forwarded-for'));
  if (xff) headers['x-forwarded-for'] = xff;

  // 超时口径与 /api/hub 代理一致（默认 30 秒）：此前写死 10 秒，中枢搜索
  // 冷启动/语义检索超过 10 秒即被掐断，2026-12-10 58q8.com 实测 13–18 秒
  // 的 502 正是这个 cap + DNS/重试开销，并非中枢宕机。
  const timeoutMs = upstreamTimeoutMs(undefined, ['search'], 'GET');

  try {
    // SSRF 2026-11-25：查询串（用户可控）只进 URL 的 search 部分，host 钉死到
    // baseUrl 的 hostname；出站走 guardedFetch，重定向逐跳复验 host+端口，
    // 不再字符串拼接 + 默认跟随重定向的裸 fetch。
    const targetUrl = buildPinnedHubUrl(
      baseUrl,
      ['search'],
      queryString ? `?${queryString}` : '',
    ).toString();
    const { response: res } = await guardedFetch(
      targetUrl,
      { ...hubGuardOptions(baseUrl), timeoutMs, maxBytes: 16 * 1024 * 1024 },
      {
        headers,
        cache: 'no-store',
      },
    );
    if (!res.ok) {
      return NextResponse.json({ error: 'Search failed', status: res.status }, { status: res.status });
    }
    const data = await res.json();
    return NextResponse.json(data);
  } catch (error) {
    // SSRF 2026-11-25：重定向逃离钉死的 host，403 明说，不写成 502 上游故障。
    if (error instanceof SsrfBlockedError) {
      return NextResponse.json({ error: '上游重定向目标不在允许范围内' }, { status: 403 });
    }
    // 超时与"中枢没起来"要能分辨：前者 504（外部依赖慢），后者 502（连不上）。
    // 此前一律 502 "Backend unreachable"，把一次超时写成了"中枢不可达"，
    // 与 /api/hub 代理的三态口径不一致。TimeoutError 是 guardedFetch 超时
    // 的原样错误（name 跨 realm 也稳定，不用 instanceof 判定）。
    if ((error as { name?: unknown } | null)?.name === 'TimeoutError') {
      return NextResponse.json(
        { error: `搜索超时（中枢响应超过 ${Math.round(timeoutMs / 1000)} 秒），请重试`, code: 'search_upstream_timeout', retryable: true },
        { status: 504 },
      );
    }
    // 安全：不把后端错误细节（堆栈/内网地址/ECONNREFUSED）回显给客户端，仅服务端日志留存
    console.error('[api/search] backend unreachable:', error);
    return NextResponse.json({ error: 'Backend unreachable' }, { status: 502 });
  }
}
