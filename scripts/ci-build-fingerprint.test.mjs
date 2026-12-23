import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// 指纹清单必须与现行源码对应：每个 token 须在 web 源码中真实存在，
// 否则隔离构建的 verifyWebFingerprints 必然失败、部署被误拦（Deploy#272）。
const src = readFileSync(new URL('./ci-build-release.mjs', import.meta.url), 'utf8');
const block = src.slice(src.indexOf('requiredTokens'), src.indexOf('];', src.indexOf('requiredTokens')));
const tokens = [...block.matchAll(/'([^']+)'/g)].map((m) => m[1]);

describe('ci-build web fingerprints', () => {
  it('指纹清单非空', () => {
    expect(tokens.length).toBeGreaterThan(0);
  });
  it.each(tokens)('token %s 在 web 源码中存在', (token) => {
    const out = execFileSync(
      'git',
      ['grep', '-l', '-F', token, '--', 'apps/web-overlay/src', 'apps/web/src'],
      { encoding: 'utf8' },
    ).trim();
    expect(out.length).toBeGreaterThan(0);
  });
});
