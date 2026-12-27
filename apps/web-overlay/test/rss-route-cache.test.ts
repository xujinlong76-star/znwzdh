/**
 * /api/rss 缓存与读体失败的行为守卫：
 *  - 缓存键含 limit：小 limit 截断版入缓存后，大 limit 请求不能只拿到截断条数；
 *  - readTextLimited 读体失败走 fail/stale 结构化返回，不直穿 500。
 * guardedFetch 在测试边界打桩，SSRF 校验与解析照跑（同 weather-search 口径）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { guardedFetch, readTextLimited } from '@/lib/ssrf-guard';

vi.mock('@/lib/ssrf-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ssrf-guard')>();
  return { ...actual, guardedFetch: vi.fn(), readTextLimited: vi.fn(actual.readTextLimited) };
});

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async () => [{ address: '93.184.216.34' }]),
}));

const FEED = `<rss version="2.0"><channel><title>测试源</title><link>https://example.com</link>${[1, 2, 3, 4, 5]
  .map((n) => `<item><title>条目${n}</title><link>https://example.com/${n}</link></item>`)
  .join('')}</channel></rss>`;

let calls = 0;

async function getRss(qs: string) {
  const { GET } = await import('../src/app/api/rss/route');
  const res = await GET(
    new Request(`https://www.58q8.com/api/rss${qs}`, {
      headers: { 'x-forwarded-for': `10.0.0.${Math.floor(Math.random() * 200) + 1}` },
    }),
  );
  return { status: res.status, body: await res.json() };
}

beforeEach(() => {
  calls = 0;
  vi.mocked(guardedFetch).mockImplementation(async (url) => {
    calls++;
    return {
      response: new Response(FEED, { status: 200, headers: { 'content-type': 'application/rss+xml' } }),
      finalUrl: url,
    };
  });
});

describe('/api/rss：缓存键含 limit', () => {
  it('小 limit 入缓存后大 limit 重新取数拿全量，同 limit 命中缓存', async () => {
    const feed = encodeURIComponent('https://example.com/feed.xml');
    const small = await getRss(`?url=${feed}&limit=2`);
    expect(small.status).toBe(200);
    expect(small.body.items).toHaveLength(2);
    expect(small.body.cached).toBe(false);

    const large = await getRss(`?url=${feed}&limit=5`);
    expect(large.status).toBe(200);
    expect(large.body.items).toHaveLength(5);
    expect(large.body.cached).toBe(false);
    expect(calls).toBe(2);

    const again = await getRss(`?url=${feed}&limit=5`);
    expect(again.body.cached).toBe(true);
    expect(again.body.items).toHaveLength(5);
    expect(calls).toBe(2);
  });

  it('读体失败返回结构化 fail 而非抛错直穿', async () => {
    vi.mocked(readTextLimited).mockRejectedValueOnce(new Error('stream reset'));
    const feed = encodeURIComponent('https://example.org/feed.xml');
    const out = await getRss(`?url=${feed}&limit=3`);
    expect(out.status).toBe(502);
    expect(out.body.ok).toBe(false);
    expect(out.body.reason).toBe('network');
  });
});
