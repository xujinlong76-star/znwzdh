/** 只供 ISR 消费端：整份校验完才返回，不能拿部分成功的子片算覆盖率。 */
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const NS = 'http://www.sitemaps.org/schemas/sitemap/0.9';
let parser;

function sameOrigin(raw, origin, relativeTo) {
  let url;
  try {
    url = new URL(raw, relativeTo);
  } catch {
    throw new Error('sitemap URL 无效');
  }
  if (!/^https?:$/.test(url.protocol) || url.origin !== origin || url.username || url.password) {
    throw new Error('sitemap URL 必须同源且不含用户信息');
  }
  return url;
}

async function readXml(url, signal, userAgent) {
  for (let hop = 0; hop <= 5; hop++) {
    const response = await fetch(url, { redirect: 'manual', signal, headers: { 'user-agent': userAgent } });
    if (response.status === 200) return response.text();
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) {
      throw new Error(`sitemap HTTP ${response.status}`);
    }
    url = sameOrigin(location, url.origin, url);
  }
  throw new Error('sitemap 重定向过多');
}

function parse(xml, origin, allowIndex) {
  if (/<!DOCTYPE/i.test(xml)) throw new Error('sitemap 不允许 DTD');
  const root = parser.parseFromString(xml, 'application/xml').documentElement;
  const index = root.localName === 'sitemapindex';
  if ((index ? !allowIndex : root.localName !== 'urlset') || (root.namespaceURI && root.namespaceURI !== NS)) {
    throw new Error('sitemap XML 无效或嵌套索引');
  }
  if (!root.childElementCount) throw new Error('sitemap 为空');
  const rows = Array.from(root.children, (item) => {
    if (item.localName !== (index ? 'sitemap' : 'url') || item.namespaceURI !== root.namespaceURI) {
      throw new Error('sitemap 条目无效');
    }
    const field = (name) => {
      const nodes = Array.from(item.children).filter((n) => n.localName === name && n.namespaceURI === root.namespaceURI);
      if (nodes.length > 1 || nodes[0]?.childElementCount) throw new Error(`sitemap ${name} 无效`);
      return nodes[0]?.textContent.trim() || null;
    };
    const url = sameOrigin(field('loc'), origin);
    return index ? url : { path: url.pathname, search: url.search, lastmod: field('lastmod') };
  });
  return { index, rows };
}

export async function fetchSitemapEntries(base, { timeoutMs = 30000, userAgent = 'NavHub-ISR-Check/1.0' } = {}) {
  // 单个截止时间覆盖解析器加载、根、每个子片和每跳重定向；不逐片重置超时。
  const deadline = Date.now() + timeoutMs;
  const signal = AbortSignal.timeout(timeoutMs);
  if (!parser) {
    // 复用根包已有依赖，--build、纯函数及其它非 XML 路径不加载 DOM。
    const { JSDOM } = await import('jsdom');
    const { DOMParser } = new JSDOM('').window;
    parser = new DOMParser();
  }
  const origin = new URL(base).origin;
  async function read(url, allowIndex) {
    signal.throwIfAborted();
    const result = parse(await readXml(url, signal, userAgent), origin, allowIndex);
    if (Date.now() >= deadline) throw new Error('sitemap 读取超时');
    return result;
  }
  const root = await read(sameOrigin('/sitemap.xml', origin, base), true);
  if (!root.index) return root.rows;
  const entries = [];
  for (const shard of root.rows) {
    const { rows } = await read(shard, false);
    for (const row of rows) entries.push(row);
  }
  return entries;
}

// 就绪与预热都只认 /site/ 详情；前者给注解提供全量分母，后者按原顺序返回首尾。
async function main(mode, base) {
  if (mode !== '--ready' && mode !== '--warm') throw new Error('expected --ready or --warm');
  const ready = mode === '--ready';
  const deadline = Date.now() + (ready ? 120000 : 30000);
  let count = 0;
  let reason = '';
  do {
    try {
      const entries = await fetchSitemapEntries(base, { timeoutMs: Math.max(1, deadline - Date.now()) });
      count = entries.length;
      const sites = entries.filter((e) => e.path.startsWith('/site/'));
      if (sites.length) {
        const address = (e) => new URL(base).origin + e.path + e.search;
        console.log(ready ? count : `${sites.length} ${address(sites[0])} ${address(sites.at(-1))}`);
        return;
      }
      reason = '没有 /site/ 条目';
    } catch (err) {
      count = 0;
      reason = err.message;
    }
    if (!ready) break;
    await sleep(Math.min(2000, Math.max(0, deadline - Date.now())));
  } while (Date.now() < deadline);
  console.error(`sitemap: ${reason}`);
  console.log(ready ? count : 0);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv[2], process.argv[3]);
}
