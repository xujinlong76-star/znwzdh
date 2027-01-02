import { NextResponse } from 'next/server';
import { hubBaseUrl } from '@/lib/hub-base-url'
import { forwardCorrelationHeaders, pickResponseHeaders, sanitizeForwardedFor, upstreamTimeoutMs } from '@/lib/hub-proxy';
import { buildPinnedHubUrl, guardedFetch, hubGuardOptions, SsrfBlockedError } from '@/lib/ssrf-guard';
import { searchResponseCache } from '@/lib/search-response-cache';

/**
 * GET /api/search：转发站内搜索到中枢。
 * host 钉死 + guardedFetch 防 SSRF。
 *
 * 性能（2026-12-11 线上实测，见 maintenance/site-perf-search-1211.md）：
 * 中枢本身不慢（tookMs 254–1019ms），慢的是每次现查 DNS + 新建 TCP 连接的
 * web→中枢链路，健康查询也要 5–10s，刚好顶着 10s 超时来回横跳 502/504。
 * 因此本路由对匿名 GET 加一层进程内短时缓存（TTL 20s，与中枢 max-age=20 对齐），
 * 重复查询不再碰中枢；且不跟随重定向（中枢 API 从不 302），把最坏情况从
 * 4 跳 × (DNS 10s + fetch 10s) = 80s 收敛到 20s，低于 nginx 60s 上限。
 * 缓存键就是完整查询串（含 userId/anonId 等个性化参数，天然分键）；只缓存 200，
 * 错误与非 200 一律不进缓存。本路由不向中枢转发 Cookie/身份头，中枢侧看到的
 * 永远是匿名请求，共享缓存不会串个性化结果。
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);

  const baseUrl =
    hubBaseUrl();

  // 超时口径与 /api/hub 代理一致（默认 30 秒）：此前写死 10 秒，中枢搜索
  // 冷启动/语义检索超过 10 秒即被掐断，2026-12-10 58q8.com 实测 13–18 秒
  // 的 502 正是这个 cap + DNS/重试开销，并非中枢宕机。
  const timeoutMs = upstreamTimeoutMs(undefined, ['search'], 'GET');

  const queryString = searchParams.toString();

  const cached = searchResponseCache.get(queryString);
  if (cached !== undefined) {
    return NextResponse.json(cached, { headers: { 'x-search-cache': 'HIT' } });
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  const xff = sanitizeForwardedFor(request.headers.get('x-forwarded-for'));
  if (xff) headers['x-forwarded-for'] = xff;
  // 请求关联头转发：中枢日志与响应 x-request-id 才能与客户端 trace 对账
  forwardCorrelationHeaders(request.headers, headers);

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
      { ...hubGuardOptions(baseUrl), timeoutMs, maxBytes: 16 * 1024 * 1024, maxRedirects: 0 },
      {
        headers,
        cache: 'no-store',
      },
    );
    // 退避/关联头透传（此前错误与成功响应都只回 body，429 的 retry-after
    // 与 x-request-id 在搜索入口被丢）；缓存策略维持本层口径，不透传中枢的
    const resHeaders = { ...pickResponseHeaders(res.headers), 'cache-control': 'no-store' };
    if (!res.ok) {
      void res.body?.cancel().catch(() => {
        /* 非 2xx 响应已经转成固定错误响应，释放响应体失败不改变返回结果 */
      });
      return NextResponse.json(
        { error: 'Search failed', status: res.status },
        { status: res.status, headers: resHeaders },
      );
    }
    const data = await res.json();
    searchResponseCache.set(queryString, data);
    return NextResponse.json(data, { headers: resHeaders });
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
