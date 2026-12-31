// 只替换本地测试的 HTTP 传输。每次请求都记地址，绝不访问真站，也不替消费方展开 XML。
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function fixtureFetch({ base, docs, trace }) {
  return async (raw, opts = {}) => {
    const url = new URL(raw);
    const path = url.pathname + url.search;
    appendFileSync(trace, (url.origin === base ? path : url.href) + '\n');
    if (url.origin !== base) throw new Error('unexpected origin');
    opts.signal?.throwIfAborted();
    const alt = docs[path];
    if (typeof alt === 'number') return new Response(null, { status: alt });
    if (alt?.startsWith('redirect:')) {
      if (opts.redirect !== 'manual') throw new Error('expected manual redirect');
      return new Response(null, { status: 302, headers: { location: alt.slice(9) } });
    }
    if (alt !== undefined) return new Response(alt, { headers: { 'content-type': 'application/xml' } });
    if (path === '/sites/p/1') return new Response(null, { status: 308, headers: { location: '/sites' } });
    if (url.searchParams.has('page')) {
      return new Response(null, { status: 308, headers: { location: url.pathname + '/p/' + url.searchParams.get('page') + url.search } });
    }
    const canonical = base + url.pathname;
    return new Response(`<html lang="zh-CN"><head><title>门禁夹具页</title>
      <meta name="description" content="用于门禁用例的夹具页面。"><link rel="canonical" href="${canonical}">
      <meta property="og:type" content="website"><meta property="og:site_name" content="NavHub">
      <meta property="og:locale" content="zh_CN"><meta property="og:url" content="${canonical}">
      <meta property="og:image" content="${base}/image.png">
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"WebPage","name":"门禁夹具页","url":"${canonical}"}</script>
      </head><body><h1>门禁夹具</h1></body></html>`, {
      headers: { 'content-type': 'text/html', 'cache-control': 's-maxage=60' },
    });
  };
}

if (process.env.ISR_TEST_FIXTURE) {
  globalThis.fetch = fixtureFetch(JSON.parse(readFileSync(process.env.ISR_TEST_FIXTURE, 'utf8')));
  if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    // 对应工作流中的 curl 请求。
    process.stdout.write(await (await fetch(process.argv.at(-1))).text());
  }
}
