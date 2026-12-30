#!/usr/bin/env node
/**
 * 80 条真实用户任务词金标评测脚本（针对真实 SQLite 快照运行当前搜索引擎，只读拷贝不改原库）。
 *
 * 用法：
 *   node scripts/run-search-golden-eval.mts --db <path-to-navhub.db> \
 *     [--fixture scripts/fixtures/search-golden-80.json] [--k 10] [--out-json <file>]
 *
 * 输出指标：Hit@1 / Hit@3 / Hit@10 / MRR@10 / exactZeroResultRate / keywordZeroResultRate / 分组汇总与典型未命中样本。
 */
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../apps/api/src/config.ts';
import { createContext } from '../apps/api/src/context.ts';
import { mrrAtK } from '../packages/core/src/search-eval.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

interface GoldenCase {
  id: string;
  category: string;
  query: string;
  intent: string;
  expectedTop1: string[];
  expectedTop3: string[];
}

function parseArgs(argv: string[]) {
  const opts = {
    db: '',
    fixture: resolve(ROOT, 'scripts/fixtures/search-golden-80.json'),
    k: 10,
    outJson: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--db') opts.db = resolve(argv[++i] ?? '');
    else if (a === '--fixture') opts.fixture = resolve(argv[++i] ?? '');
    else if (a === '--k') opts.k = Number(argv[++i]);
    else if (a === '--out-json') opts.outJson = resolve(argv[++i] ?? '');
    else throw new Error(`未知参数：${a}`);
  }
  if (!opts.db) throw new Error('必须提供 --db <navhub.db 路径>（脚本会复制到临时目录，不写原库）');
  if (!existsSync(opts.db)) throw new Error(`找不到数据库文件：${opts.db}`);
  if (!Number.isInteger(opts.k) || opts.k < 3) throw new Error('--k 必须是 >=3 的整数');
  return opts;
}

const KEYWORD_CHANNELS = new Set(['exact', 'fts', 'pinyin']);

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const fixture = JSON.parse(readFileSync(opts.fixture, 'utf8')) as { cases: GoldenCase[] };
  if (!Array.isArray(fixture.cases) || fixture.cases.length === 0) {
    throw new Error('金标集 cases 为空');
  }

  // 在临时目录操作副本，严禁写原快照
  const tempDir = mkdtempSync(join(tmpdir(), 'navhub-golden-eval-'));
  const dbCopy = join(tempDir, 'eval.db');
  copyFileSync(opts.db, dbCopy);
  const walSrc = `${opts.db}-wal`;
  if (existsSync(walSrc)) copyFileSync(walSrc, `${dbCopy}-wal`);

  const config = loadConfig({
    mode: 'lite',
    sqlitePath: dbCopy,
    embedding: { model: 'none', endpoint: '', dtype: 'q8', dim: 512, cacheDir: join(tempDir, 'models'), enabled: false },
    llm: { baseUrl: 'https://api.deepseek.com', apiKey: null, model: 'deepseek-chat', timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: 'NavHubGoldenEval/1.0' },
    corsOrigins: ['*'],
  });
  const ctx = await createContext(config);

  try {
    // 校验金标 ID 在快照中全部实存且 active（零编造 ID）
    const allIds = [...new Set(fixture.cases.flatMap((c) => [...c.expectedTop1, ...c.expectedTop3]))];
    const siteMap = await ctx.repo.getSitesByIds(allIds);
    const missingIds = allIds.filter((id) => !siteMap.has(id));
    if (missingIds.length > 0) {
      throw new Error(`金标集中有 ${missingIds.length} 个 ID 在数据库快照中不存在：${missingIds.join(', ')}`);
    }

    const rows = [];
    let hit1 = 0;
    let hit3 = 0;
    let hitK = 0;
    let exactZero = 0;
    let keywordZero = 0;
    let mrrSum = 0;
    const byCat = new Map<string, { total: number; hit1: number; hit3: number; hitK: number; exactZero: number; keywordZero: number }>();

    for (const c of fixture.cases) {
      const res = await ctx.search.search({ q: c.query, limit: opts.k, offset: 0, mode: 'keyword' });
      const topIds = res.hits.map((h) => h.siteId);
      const isExactZero = res.hits.length === 0;
      const hasKwHit = res.hits.some((h) =>
        Object.keys(h.contributions ?? {}).some((ch) => KEYWORD_CHANNELS.has(ch)),
      );
      const isKwZero = !hasKwHit;
      const ok1 = topIds.length > 0 && c.expectedTop1.includes(topIds[0]!);
      const ok3 = topIds.slice(0, 3).some((id) => c.expectedTop3.includes(id));
      const okK = topIds.slice(0, opts.k).some((id) => c.expectedTop3.includes(id));
      const relevance: Record<string, number> = {};
      for (const id of c.expectedTop3) relevance[id] = 2;
      for (const id of c.expectedTop1) relevance[id] = 3;
      const mrr = mrrAtK({ query: c.query, hits: topIds, relevance }, opts.k);

      if (ok1) hit1 += 1;
      if (ok3) hit3 += 1;
      if (okK) hitK += 1;
      if (isExactZero) exactZero += 1;
      if (isKwZero) keywordZero += 1;
      mrrSum += mrr;

      const cat = byCat.get(c.category) ?? { total: 0, hit1: 0, hit3: 0, hitK: 0, exactZero: 0, keywordZero: 0 };
      cat.total += 1;
      if (ok1) cat.hit1 += 1;
      if (ok3) cat.hit3 += 1;
      if (okK) cat.hitK += 1;
      if (isExactZero) cat.exactZero += 1;
      if (isKwZero) cat.keywordZero += 1;
      byCat.set(c.category, cat);

      const top3Titles = await ctx.repo.getSitesByIds(topIds.slice(0, 3));
      rows.push({
        id: c.id,
        category: c.category,
        query: c.query,
        hit1: ok1,
        hit3: ok3,
        hitK: okK,
        exactZero: isExactZero,
        keywordZero: isKwZero,
        mrrAtK: Number(mrr.toFixed(4)),
        actualTop3: topIds.slice(0, 3).map((id) => ({
          id,
          title: top3Titles.get(id)?.title ?? '(unknown)',
        })),
      });
    }

    const total = fixture.cases.length;
    const summary = {
      evaluatedAt: new Date().toISOString(),
      mode: 'keyword (embedding disabled; deterministic local snapshot)',
      totalCases: total,
      k: opts.k,
      hitAt1: hit1,
      hitAt1Rate: Number((hit1 / total).toFixed(4)),
      hitAt3: hit3,
      hitAt3Rate: Number((hit3 / total).toFixed(4)),
      hitAtK: hitK,
      hitAtKRate: Number((hitK / total).toFixed(4)),
      mrrAtK: Number((mrrSum / total).toFixed(4)),
      exactZeroCount: exactZero,
      exactZeroRate: Number((exactZero / total).toFixed(4)),
      keywordZeroCount: keywordZero,
      keywordZeroRate: Number((keywordZero / total).toFixed(4)),
      byCategory: Object.fromEntries(byCat.entries()),
      missesTop3: rows.filter((r) => !r.hit3),
      exactZeros: rows.filter((r) => r.exactZero),
      rows,
    };

    if (opts.outJson) {
      writeFileSync(opts.outJson, JSON.stringify(summary, null, 2), 'utf8');
    }

    console.log(`=== 80 条搜索金标实跑结果（keyword 模式，k=${opts.k}，样本=${total}）===`);
    console.log(`Hit@1: ${hit1}/${total} (${(summary.hitAt1Rate * 100).toFixed(1)}%)`);
    console.log(`Hit@3: ${hit3}/${total} (${(summary.hitAt3Rate * 100).toFixed(1)}%)`);
    console.log(`Hit@${opts.k}: ${hitK}/${total} (${(summary.hitAtKRate * 100).toFixed(1)}%)`);
    console.log(`MRR@${opts.k}: ${summary.mrrAtK}`);
    console.log(`精确零结果率: ${exactZero}/${total} (${(summary.exactZeroRate * 100).toFixed(1)}%)`);
    console.log(`无关键词命中率: ${keywordZero}/${total} (${(summary.keywordZeroRate * 100).toFixed(1)}%)`);
    console.log('\n分组明细：');
    for (const [cat, v] of byCat.entries()) {
      console.log(`  ${cat.padEnd(22)} total=${v.total} Hit@1=${v.hit1}/${v.total} Hit@3=${v.hit3}/${v.total} zero=${v.exactZero}`);
    }
    console.log(`\nTop-3 未命中（${summary.missesTop3.length} 条）：`);
    for (const r of summary.missesTop3) {
      console.log(`  [${r.id}] "${r.query}" exactZero=${r.exactZero} actualTop3=${r.actualTop3.map((t) => t.title).join(' / ') || '<EMPTY>'}`);
    }
  } finally {
    await ctx.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

main();
