import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { createContext, type AppContext } from '../src/context.ts';
import { buildServer } from '../src/server.ts';
import {
  createSearchMeasurement,
  resetSearchMeasurementForTests,
} from '../src/search-measurement.ts';

describe('search-measurement 纯逻辑（每日盐哈希 UV / 聚合 / 零 IP 明细）', () => {
  it('空状态 zeroResultRate 为 null（不编造 0），且声明不存 IP 明细', () => {
    const m = createSearchMeasurement({ secret: 'unit-test-secret-0123456789abcdef' });
    const s = m.summary(1, Date.parse('2026-12-30T08:00:00Z'));
    expect(s.totals).toEqual({
      searchCount: 0,
      exactZeroResultCount: 0,
      keywordZeroResultCount: 0,
      zeroResultRate: null,
      keywordZeroResultRate: null,
      uvSumByDay: 0,
    });
    expect(s.privacy).toEqual({
      storesRawIp: false,
      uvMethod: 'daily-salted-hmac-sha256-16hex',
    });
    expect(s.topQueries).toEqual([]);
    expect(s.zeroResultQueries).toEqual([]);
  });

  it('同日同 IP 合并 UV，跨日盐值轮换重新计 UV，输出绝不含明文 IP', () => {
    const ip1 = '203.0.113.42';
    const ip2 = '198.51.100.7';
    const day1 = Date.parse('2026-12-30T01:00:00Z');
    const day1Later = Date.parse('2026-12-30T23:50:00Z');
    const day2 = Date.parse('2026-12-31T00:05:00Z');

    const m = createSearchMeasurement({ secret: 'daily-salt-test-secret-9876543210' });
    m.record({ query: 'ChatGPT', exactZero: false, keywordZero: false, visitorKey: ip1, now: day1 });
    m.record({ query: 'chatgpt', exactZero: false, keywordZero: false, visitorKey: ip1, now: day1Later });
    m.record({ query: '未收录冷门导航alpha', exactZero: true, keywordZero: true, visitorKey: ip2, now: day1Later });
    m.record({ query: 'Figma', exactZero: false, keywordZero: false, visitorKey: ip1, now: day2 });

    const s1 = m.summary(1, day1Later);
    expect(s1.totals.searchCount).toBe(3);
    expect(s1.totals.exactZeroResultCount).toBe(1);
    expect(s1.totals.keywordZeroResultCount).toBe(1);
    expect(s1.totals.uvSumByDay).toBe(2);
    expect(s1.totals.zeroResultRate).toBeCloseTo(1 / 3, 4);
    expect(s1.zeroResultQueries[0]?.query).toBe('未收录冷门导航alpha');
    expect(s1.zeroResultQueries[0]?.count).toBe(1);

    const s2 = m.summary(2, day2);
    expect(s2.totals.searchCount).toBe(4);
    expect(s2.totals.uvSumByDay).toBe(3);

    const hashD1 = m.hashVisitorForDay(ip1, '2026-12-30');
    const hashD2 = m.hashVisitorForDay(ip1, '2026-12-31');
    expect(hashD1).toMatch(/^[0-9a-f]{16}$/);
    expect(hashD2).toMatch(/^[0-9a-f]{16}$/);
    expect(hashD1).not.toBe(hashD2);

    const raw = JSON.stringify(s2);
    expect(raw).not.toContain(ip1);
    expect(raw).not.toContain(ip2);
    expect(raw).not.toContain(hashD1);
    expect(raw).not.toContain(hashD2);
  });

  it('区分精确零命中与仅语义兜底命中，并过滤 URL/探针词不进词榜', () => {
    const now = Date.parse('2026-12-30T10:00:00Z');
    const m = createSearchMeasurement({ secret: 'shape-filter-secret-0123456789' });
    m.record({ query: '语义兜底词', exactZero: false, keywordZero: true, visitorKey: '10.0.0.1', now });
    m.record({ query: 'https://evil.example/leak?token=abc', exactZero: true, keywordZero: true, visitorKey: '10.0.0.2', now });
    m.record({ query: '不存在的探针词', exactZero: true, keywordZero: true, visitorKey: '10.0.0.4', now });
    m.record({ query: 'a', exactZero: true, keywordZero: true, visitorKey: '10.0.0.3', now });

    const s = m.summary(1, now);
    expect(s.totals.searchCount).toBe(4);
    expect(s.totals.exactZeroResultCount).toBe(3);
    expect(s.totals.keywordZeroResultCount).toBe(4);
    expect(s.topQueries.map((x) => x.query)).toEqual(['语义兜底词']);
    expect(s.zeroResultQueries.map((x) => x.query)).toEqual(['语义兜底词']);
  });

  it('telemetryEnabled=false 时不记 UV 与查询词；超保留窗口自动淘汰；受容量上限保护', () => {
    const m = createSearchMeasurement({
      secret: 'cap-test-secret-0123456789abcdef',
      retentionDays: 3,
      maxUvPerDay: 2,
      maxQueriesPerDay: 2,
    });
    const d0 = Date.parse('2026-12-25T10:00:00Z');
    const d3 = Date.parse('2026-12-28T10:00:00Z');

    m.record({ query: '过期词', exactZero: false, keywordZero: false, visitorKey: '1.1.1.1', now: d0 });
    m.record({ query: '退出词', exactZero: true, keywordZero: true, visitorKey: '2.2.2.2', telemetryEnabled: false, now: d3 });
    m.record({ query: '词一', exactZero: false, keywordZero: false, visitorKey: '3.3.3.3', now: d3 });
    m.record({ query: '词二', exactZero: false, keywordZero: false, visitorKey: '4.4.4.4', now: d3 });
    m.record({ query: '词三', exactZero: false, keywordZero: false, visitorKey: '5.5.5.5', now: d3 });

    const s = m.summary(7, d3);
    expect(s.totals.searchCount).toBe(3);
    expect(s.totals.uvSumByDay).toBe(2);
    expect(s.topQueries.map((x) => x.query)).not.toContain('过期词');
    expect(s.topQueries.map((x) => x.query)).not.toContain('退出词');
    expect(s.topQueries).toHaveLength(2);
    expect(s.daily[0]?.uvCapped).toBe(true);
  });
});

describe('GET /api/admin/search/measurement 与 /api/search 接线集成', () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    resetSearchMeasurementForTests();
    dir = mkdtempSync(join(tmpdir(), 'navhub-search-measure-'));
    const config = loadConfig({
      mode: 'lite',
      sqlitePath: join(dir, 'measure.db'),
      authRequired: true,
      adminToken: 'measure-test-admin-token-0123456789abcdef',
      embedding: { model: 'none', endpoint: '', dtype: 'q8', dim: 512, cacheDir: join(dir, 'models'), enabled: false },
      llm: { baseUrl: 'https://api.deepseek.com', apiKey: null, model: 'deepseek-chat', timeoutMs: 5000 },
      fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: 'NavHubMeasureTest/0.1' },
      corsOrigins: ['*'],
    });
    ctx = await createContext(config);
    app = await buildServer(ctx);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
    resetSearchMeasurementForTests();
  });

  it('鉴权门禁生效：匿名请求 401；授权读取返回聚合且不含明文 IP', async () => {
    const anon = await app.inject({ method: 'GET', url: '/api/admin/search/measurement' });
    expect(anon.statusCode).toBe(401);

    const searchRes = await app.inject({
      method: 'GET',
      url: '/api/search?q=冷门导航工具omega9',
      remoteAddress: '198.51.100.88',
    });
    expect(searchRes.statusCode).toBe(200);

    // HEAD 探测与翻页（offset>0）不得重复计入
    await app.inject({
      method: 'HEAD',
      url: '/api/search?q=冷门导航工具omega9',
      remoteAddress: '198.51.100.88',
    });
    await app.inject({
      method: 'GET',
      url: '/api/search?q=冷门导航工具omega9&offset=20',
      remoteAddress: '198.51.100.88',
    });

    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/search/measurement?days=1',
      headers: { authorization: 'Bearer measure-test-admin-token-0123456789abcdef' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.storage).toBe('memory-rolling-utc');
    expect(body.privacy.storesRawIp).toBe(false);
    expect(body.totals.searchCount).toBe(1);
    expect(body.totals.exactZeroResultCount).toBe(1);
    expect(body.totals.uvSumByDay).toBe(1);
    expect(body.zeroResultQueries[0]?.query).toBe('冷门导航工具omega9');
    expect(res.body).not.toContain('198.51.100.88');
  });
});
