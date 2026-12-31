import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fixtureFetch } from './fixtures/isr-sitemap-transport.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { probePage } from './lib/rate-limit-check.mjs';

const paths = [
  ...Array.from({ length: 20 }, (_, i) => `/site/${i + 1}`),
  ...Array.from({ length: 10 }, (_, i) => `/marketplace/p${i}`),
  '/', '/category/c', '/tags/t', '/collections/a', '/collections/b', '/sites',
];
const parts = Array.from({ length: 18 }, (_, i) => `/sitemap/${i}.xml`);
const base = 'http://localhost:31703';
let flat = false;
const special = new Map<string, string | number>();
const ns = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"';
const index = (urls: string[]) => `<sitemapindex ${ns}>${urls.map((url) =>
  `<sitemap><loc>${url}</loc><lastmod>2026-11-30</lastmod></sitemap>`).join('')}</sitemapindex>`;
const set = (urls: string[]) => `<urlset ${ns}>${urls.map((url) =>
  `<url><loc>${url}</loc>${url.endsWith('/sites') ? '' : '<lastmod>2026-10-23</lastmod>'}</url>`).join('\n')}</urlset>`;
const out = mkdtempSync(join(tmpdir(), 'isr-consumers-'));
const trace = join(out, 'hits.txt');
const transport = './scripts/fixtures/isr-sitemap-transport.mjs';
const hits = () => readFileSync(trace, 'utf8').trim().split('\n');
function fixture() {
  const docs = Object.fromEntries(parts.map((path, i) => [path, set(paths.slice(i * 2, i * 2 + 2).map((p) => base + p))]));
  docs['/sitemap.xml'] = flat ? set(paths.map((p) => base + p)) : index(parts.map((p) => base + p));
  return { base, trace, docs: { ...docs, ...Object.fromEntries(special) } };
}
function fixtureEnv() {
  const file = join(out, 'responses.json');
  writeFileSync(file, JSON.stringify(fixture()));
  return { ...process.env, ISR_TEST_FIXTURE: file };
}
beforeEach(() => { writeFileSync(trace, ''); special.clear(); flat = false; });
afterEach(() => { vi.unstubAllGlobals(); });
afterAll(() => rmSync(out, { recursive: true, force: true }));

const workflow = readFileSync('.github/workflows/ci.yml', 'utf8').replaceAll('\r', '');
function block(from: string, to: string) {
  const start = workflow.indexOf(from);
  const end = workflow.indexOf(to, start + from.length);
  if (start < 0 || end < 0) throw new Error(`missing CI block ${from} .. ${to}`);
  return workflow.slice(start, end).replace(/^          /gm, '').trim();
}
const liveStep = block('id: isr-live', '          rc=$?');
const live = liveStep.split('run: |').at(-1)!;
const warm = block('warm=0', '          # 抽干公开额度');
const shell = block('is_shell() {', '\n');
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
async function ci(script: string) {
  // 测试失败立即中断旧循环；仅替换 HTTP，Bash 与 Node 消费逻辑均用原入口。
  const { stdout } = await promisify(execFile)(bash, ['-eo', 'pipefail', '-c',
    `node() { command node --import ${transport} "$@"; }
     curl() { command node ${transport} "$@"; }
     sleep() { exit 42; }\npurge_caches() { :; }\n${shell}\n${script}`], {
    env: { ...fixtureEnv(), NAVHUB_ISR_WEB_PORT: new URL(base).port, RUNNER_TEMP: out.replaceAll('\\', '/'), GITHUB_SHA: 'case-103' },
    timeout: 20000,
  });
  return stdout.trim();
}
const capture = (...args: string[]) => promisify(execFile)(process.execPath, [
  '--import', transport, 'scripts/capture-isr-corpus.mjs', `--base=${base}`, `--out=${out}`, '--only=site-detail', ...args,
], { env: fixtureEnv(), timeout: 15000 });
function probe() {
  vi.stubGlobal('fetch', fixtureFetch(fixture()));
  return probePage({ webBase: base, pages: 2, timeoutMs: 10000 });
}

it.each([true, false])('CI 就绪、实际 live 六族与轮换（flat=%s）', async (mode) => {
  flat = mode;
  const status = await ci(`${live}\necho "$? $smcount"`);
  const log = readFileSync(join(out, 'isr-live.log'), 'utf8');
  expect(status, log).toBe('0 36');
  expect(log).toContain('轮换取样 key=case-103');
  expect(log).toContain('lastmod 覆盖 35/36');
  expect(new Set(hits().filter((p) => p.startsWith('/site/'))).size).toBe(2);
  expect(hits().filter((p) => p === '/sitemap.xml')).toHaveLength(2);
  expect(hits().filter((p) => parts.includes(p))).toEqual(mode ? [] : [...parts, ...parts]);
}, 30000);
it('live 直接读取 18 片且对 query 报红，不得拿零覆盖误判', async () => {
  special.set(parts[0], set([base + '/site/1?a=1&amp;b=2', base + '/site/2']));
  const start = live.indexOf('node scripts/check-isr-routes.mjs');
  expect(start).toBeGreaterThan(0);
  const status = await ci('set +e\n' + live.slice(start) + '\necho "$?"');
  const log = readFileSync(join(out, 'isr-live.log'), 'utf8');
  expect(status).toBe('1');
  expect(log).toContain('共 36 条');
  expect(log).toContain('不可收录形态 1 条');
  expect(hits().filter((p) => parts.includes(p))).toEqual(parts);
});
it('实际预热步骤在跨片后仍取详情首尾', async () => {
  expect(await ci(`${warm}\necho "$head_url $tail_url"`)).toBe(`${base}/site/1 ${base}/site/20`);
  expect(hits().at(-1)).toBe('/site/1');
}, 30000);
it('语料先抓取再 --check，首条 query 解码且保留', async () => {
  special.set(parts[0], set([`${base}/site/1?a=1&amp;b=2`]));
  await capture();
  expect((await capture('--check')).stdout).toContain('语料基线未过期');
  expect(hits().filter((p) => p === '/site/1?a=1&b=2')).toHaveLength(2);
}, 35000);
it.each([true, false])('限流抽尾部两条（flat=%s）', async (mode) => {
  flat = mode;
  expect(await probe()).toMatchObject({ sitemapPaths: 20, sample: ['/site/19', '/site/20'], total: 2, ok200: 2, shells: 0 });
  expect(hits().slice(-2)).toEqual(['/site/19', '/site/20']);
});
it.each(['空', '坏 XML', '缺 loc', '异源 loc', '嵌套', 'HTTP 失败', '转向异源'])('尾片%s，不能先消费成功片', async (kind) => {
  const foreign = base.replace('localhost', '127.0.0.1') + '/forbidden';
  special.set(parts[17], ({
    空: '<urlset/>', '坏 XML': set([base + '/site/x']) + '<', '缺 loc': '<urlset><url/></urlset>',
    '异源 loc': set([foreign]), 嵌套: index([base + '/nested']), 'HTTP 失败': 503, 转向异源: 'redirect:' + foreign,
  } as Record<string, string | number>)[kind]);
  expect(await probe()).toMatchObject({ total: 0, error: expect.stringMatching(/sitemap/i) });
  expect(hits()).toEqual(['/sitemap.xml', ...parts]);
});
it('根先同源转向，再转异源时不能请求后者', async () => {
  special.set('/sitemap.xml', 'redirect:/same');
  special.set('/same', 'redirect:' + base.replace('localhost', '127.0.0.1') + '/forbidden');
  expect(await probe()).toMatchObject({ total: 0, error: expect.any(String) });
  expect(hits()).toEqual(['/sitemap.xml', '/same']);
});
it('异源片地址拒绝而不改写；语料失败 exit 1', async () => {
  special.set('/sitemap.xml', index([base.replace('localhost', '127.0.0.1') + parts[0]]));
  await expect(capture()).rejects.toMatchObject({ code: 1, stderr: expect.stringMatching(/同源|异源/) });
  expect(hits()).toEqual(['/sitemap.xml']);
}, 20000);

it('平铺与 18 片逐条相等，保留真实 lastmod；片级时间不填补缺失值', async () => {
  const { fetchSitemapEntries } = await import('./lib/read-isr-sitemap.mjs');
  vi.stubGlobal('fetch', fixtureFetch(fixture()));
  const fromParts = await fetchSitemapEntries(base);
  flat = true;
  vi.stubGlobal('fetch', fixtureFetch(fixture()));
  expect(await fetchSitemapEntries(base)).toEqual(fromParts);
  expect(fromParts.map((row) => row.path)).toEqual(paths);
  expect(fromParts[0].lastmod).toBe('2026-10-23');
  expect(fromParts.at(-1)?.lastmod).toBeNull();
});
it('根与所有子片共用一个 deadline，不按片重置', async () => {
  const { fetchSitemapEntries } = await import('./lib/read-isr-sitemap.mjs');
  const respond = fixtureFetch(fixture());
  const clock = vi.spyOn(Date, 'now');
  let now = Date.now();
  clock.mockImplementation(() => now);
  try {
    vi.stubGlobal('fetch', (raw: URL, opts: RequestInit) => {
      now += 41000;
      return respond(raw, opts);
    });
    await expect(fetchSitemapEntries(base, { timeoutMs: 120000 })).rejects.toThrow(/超时/);
    expect(hits()).toEqual(['/sitemap.xml', parts[0], parts[1]]);
  } finally {
    clock.mockRestore();
  }
});
it.each(['<sitemapindex/>', '<wrong/>', '<!DOCTYPE urlset><urlset/>', index(['//elsewhere.invalid/x']),
  set(['http://user@localhost:31703/site/1']), set(['//localhost:31703/site/1']),
])('坏根或异常 loc 不得继续访问：%s', async (xml) => {
  special.set('/sitemap.xml', xml);
  expect(await probe()).toMatchObject({ total: 0, error: expect.any(String) });
  expect(hits()).toEqual(['/sitemap.xml']);
});
