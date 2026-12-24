import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const yml = readFileSync(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf8');
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const verify = yml.slice(yml.indexOf('生产验收'), yml.indexOf('验收失败自动回滚'));

describe('deploy acceptance gate', () => {
  it('验收 curl 超时全部 >=60s 且失败重试', () => {
    const times = [...verify.matchAll(/--max-time (\d+)/g)].map((m) => Number(m[1]));
    expect(times.length).toBeGreaterThan(0);
    expect(Math.min(...times)).toBeGreaterThanOrEqual(60);
    expect(verify).toContain('retry_check');
  });
  it('live_sha 解析嵌套 build.sha', () => {
    expect(yml).toContain('j.build?.sha');
  });
  it('验收校验 health build.sha 等于目标 sha', () => {
    expect(verify).toContain('BUILD_SHA');
    expect(verify).toContain('build?.sha');
  });
  it('版本号 1.6.0 不倒退', () => {
    expect(pkg.version).toBe('1.6.0');
    const manifest = readFileSync(new URL('../apps/web-overlay/src/lib/plugins/plugin-manifest.ts', import.meta.url), 'utf8');
    expect(manifest).toContain('NAVHUB_APP_VERSION = "1.6.0"');
  });
});
