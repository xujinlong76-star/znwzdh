import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 版本探针（部署可验证性）：/api/health 的 commit 字段。
// 钉不变量：取值优先级 GIT_SHA → NAVHUB_BUILD_SHA → VERCEL_GIT_COMMIT_SHA → unknown；
// 匿名短 sha / detail 全长；三处 env 皆缺时不抛错且不污染既有字段。
const ROUTE_SOURCE = readFileSync(new URL('../src/app/api/health/route.ts', import.meta.url), 'utf8');

const COMMIT_ENV_KEYS = ['GIT_SHA', 'NAVHUB_BUILD_SHA', 'VERCEL_GIT_COMMIT_SHA'];
const FULL_SHA = 'abcdef1234567890abcdef1234567890abcdef12';

let originalFetch: typeof globalThis.fetch;

async function getHealth(query = '', headers?: Record<string, string>) {
  globalThis.fetch = (async () => new Response(JSON.stringify({ ok: true, mode: 'lite', db: { ok: true } }), { status: 200 })) as typeof globalThis.fetch;
  vi.resetModules();
  const route = await import('../src/app/api/health/route');
  const res = await route.GET(new Request(`http://localhost:3000/api/health${query}`, { headers }));
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

function clearCommitEnv() {
  for (const key of COMMIT_ENV_KEYS) delete process.env[key];
}

beforeEach(() => {
  originalFetch = globalThis.fetch;
  delete process.env.NAVHUB_INTERNAL_TOKEN;
  delete process.env.NAVHUB_STORAGE_BASE_URL;
  delete process.env.NEXT_PUBLIC_API_URL;
  clearCommitEnv();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete process.env.NAVHUB_INTERNAL_TOKEN;
  delete process.env.NAVHUB_STORAGE_BASE_URL;
  delete process.env.NEXT_PUBLIC_API_URL;
  clearCommitEnv();
});

describe('/api/health：版本探针 commit', () => {
  it('三处 env 皆无 → commit 为 unknown，端点照常 200 且既有字段不回归', async () => {
    const { status, body } = await getHealth();
    expect(status).toBe(200);
    expect(body.commit).toBe('unknown');
    expect(body.ok).toBe(true);
    expect(body.tier).toBe('web');
    expect(body.status).toBe('ok');
    expect(typeof body.timestamp).toBe('string');
    expect(typeof body.uptimeSeconds).toBe('number');
    expect(body.hub.ok).toBe(true);
  });

  it('默认（detail=false）返回前 8 位短 sha', async () => {
    process.env.GIT_SHA = FULL_SHA;
    const { body } = await getHealth();
    expect(body.commit).toBe(FULL_SHA.slice(0, 8));
    expect(body.commit).toHaveLength(8);
  });

  it('detail=true 返回全长 sha', async () => {
    process.env.GIT_SHA = FULL_SHA;
    process.env.NAVHUB_INTERNAL_TOKEN = 's3cret';
    const { body } = await getHealth('', { 'x-navhub-internal-token': 's3cret' });
    expect(body.commit).toBe(FULL_SHA);
    expect(body.detail).toBe(true);
  });

  it('取值优先级：GIT_SHA > NAVHUB_BUILD_SHA > VERCEL_GIT_COMMIT_SHA', async () => {
    process.env.VERCEL_GIT_COMMIT_SHA = 'vercel0001';
    expect((await getHealth()).body.commit).toBe('vercel0001'.slice(0, 8));

    process.env.NAVHUB_BUILD_SHA = 'build00002';
    expect((await getHealth()).body.commit).toBe('build00002'.slice(0, 8));

    process.env.GIT_SHA = 'gitsha003';
    expect((await getHealth()).body.commit).toBe('gitsha003'.slice(0, 8));
  });

  it('空白值视同未设置，不当成 sha 返回', async () => {
    process.env.GIT_SHA = '   ';
    process.env.NAVHUB_BUILD_SHA = 'build00002';
    expect((await getHealth()).body.commit).toBe('build00002'.slice(0, 8));
  });

  it('源码机制：commit 在响应体构造里，且 detail=false 短 sha / detail=true 全长', () => {
    // 不钉写法：从源码取出 commit 字段表达式，用真实的短 sha 变换求值，验证三种语义态。
    const expr = ROUTE_SOURCE.match(/\n\s*commit:\s*([^\n]*),/)?.[1];
    expect(expr, '响应体里必须有 commit 字段').toBeTruthy();
    const evaluate = (detail: boolean, commit: string) =>
      new Function('detail', 'commit', 'shortCommit', `return (${expr})`)(detail, commit, (c: string) => c.slice(0, 8)) as string;
    expect(evaluate(false, FULL_SHA)).toBe(FULL_SHA.slice(0, 8));
    expect(evaluate(true, FULL_SHA)).toBe(FULL_SHA);
    expect(evaluate(false, 'unknown')).toBe('unknown');
  });
});

afterAll(() => {
  clearCommitEnv();
});
