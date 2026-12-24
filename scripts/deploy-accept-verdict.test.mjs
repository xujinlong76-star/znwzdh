import { describe, expect, it } from 'vitest';
import { extractHomeMarkers, judgeDeployAccept } from './deploy-accept-verdict.mjs';

// 2026-12-24 三次部署验收被首页涓流截断自动回滚（run 51489486730 /
// 51506693992 / 51521618249）：原子部署成功、health build.sha 已是新版，
// 首页 curl 60s 只收到 63,716B / 30,986B / 80,082B（<500,000B 判据）即回滚。
// 本守卫钉死分层判据：传输慢/截断本身绝不判 VERSION_BAD（不误回滚好版本），
// 只有版本/内容确凿坏才回滚，证据不足只重试。
const NEW_SHA = '19256840a24a3777cf4a9515f817dacc5941a606';
const OLD_SHA = 'aa2e258700000000000000000000000000000000';

const truncatedPrefixMarkers = {
  title: true, // <title>58q8…</title> 在头部，截断前缀内可见
  categoryBadge: true, // 180 分类徽标
  siteCount: true, // 1294（或 1293）站点计数徽标
  beian: false, // 页脚备案号在尾部，截断时收不到——不得因此判坏
  degradedBanner: false,
};

describe('deploy accept verdict 分层判据', () => {
  it.each([63716, 30986, 80082])(
    '回归夹具：sha 已验证新版 + 首页截断 %iB → VERIFIED_VERSION，绝不回滚',
    (bytesReceived) => {
      const r = judgeDeployAccept({
        expectedSha: NEW_SHA,
        healthSha: NEW_SHA,
        httpCode: 200,
        bytesReceived,
        elapsedMs: 60000,
        timeoutMs: 60000,
        transferComplete: false,
        markers: truncatedPrefixMarkers,
      });
      expect(r.verdict).toBe('VERIFIED_VERSION');
      expect(r.rollback).toBe(false);
      expect(r.warnings.join(' ')).toMatch(/截断|涓流|慢/);
    },
  );

  it('完整页：sha 对 + 200 + 标记齐 + >500KB → VERIFIED_VERSION 无警告', () => {
    const r = judgeDeployAccept({
      expectedSha: NEW_SHA,
      healthSha: NEW_SHA,
      httpCode: 200,
      bytesReceived: 1086569,
      elapsedMs: 8000,
      timeoutMs: 60000,
      transferComplete: true,
      markers: { ...truncatedPrefixMarkers, beian: true },
    });
    expect(r.verdict).toBe('VERIFIED_VERSION');
    expect(r.rollback).toBe(false);
    expect(r.warnings).toEqual([]);
  });

  it('sha 不对（仍旧版）→ VERSION_BAD 回滚，哪怕首页完整', () => {
    const r = judgeDeployAccept({
      expectedSha: NEW_SHA,
      healthSha: OLD_SHA,
      httpCode: 200,
      bytesReceived: 1086569,
      elapsedMs: 8000,
      timeoutMs: 60000,
      transferComplete: true,
      markers: { ...truncatedPrefixMarkers, beian: true },
    });
    expect(r.verdict).toBe('VERSION_BAD');
    expect(r.rollback).toBe(true);
  });

  it('降级横幅出现 → VERSION_BAD 回滚，哪怕 sha 对', () => {
    const r = judgeDeployAccept({
      expectedSha: NEW_SHA,
      healthSha: NEW_SHA,
      httpCode: 200,
      bytesReceived: 200000,
      elapsedMs: 20000,
      timeoutMs: 60000,
      transferComplete: false,
      markers: { ...truncatedPrefixMarkers, degradedBanner: true },
    });
    expect(r.verdict).toBe('VERSION_BAD');
    expect(r.rollback).toBe(true);
  });

  it('传输完整但内容缺失（小页/无标记）→ VERSION_BAD 回滚', () => {
    const r = judgeDeployAccept({
      expectedSha: NEW_SHA,
      healthSha: NEW_SHA,
      httpCode: 200,
      bytesReceived: 4200,
      elapsedMs: 900,
      timeoutMs: 60000,
      transferComplete: true,
      markers: { title: false, categoryBadge: false, siteCount: false, beian: false, degradedBanner: false },
    });
    expect(r.verdict).toBe('VERSION_BAD');
    expect(r.rollback).toBe(true);
  });

  it('HTTP 500（应用确凿报错）→ VERSION_BAD 回滚', () => {
    const r = judgeDeployAccept({
      expectedSha: NEW_SHA,
      healthSha: NEW_SHA,
      httpCode: 500,
      bytesReceived: 3000,
      elapsedMs: 2000,
      timeoutMs: 60000,
      transferComplete: true,
      markers: { title: false, categoryBadge: false, siteCount: false, beian: false, degradedBanner: false },
    });
    expect(r.verdict).toBe('VERSION_BAD');
    expect(r.rollback).toBe(true);
  });

  it('health 无 sha（超时未取到）→ INCONCLUSIVE 重试不回滚', () => {
    const r = judgeDeployAccept({
      expectedSha: NEW_SHA,
      healthSha: '',
      httpCode: 0,
      bytesReceived: 0,
      elapsedMs: 60000,
      timeoutMs: 60000,
      transferComplete: false,
      markers: { title: false, categoryBadge: false, siteCount: false, beian: false, degradedBanner: false },
    });
    expect(r.verdict).toBe('INCONCLUSIVE');
    expect(r.rollback).toBe(false);
    expect(r.retry).toBe(true);
  });

  it.each([429, 502, 503, 504])('HTTP %i（过载/网关瞬时）→ INCONCLUSIVE 不回滚', (httpCode) => {
    const r = judgeDeployAccept({
      expectedSha: NEW_SHA,
      healthSha: NEW_SHA,
      httpCode,
      bytesReceived: 1000,
      elapsedMs: 60000,
      timeoutMs: 60000,
      transferComplete: false,
      markers: { title: false, categoryBadge: false, siteCount: false, beian: false, degradedBanner: false },
    });
    expect(r.verdict).toBe('INCONCLUSIVE');
    expect(r.rollback).toBe(false);
  });

  it('sha 对 + 200 + 截断但标记尚未收到（只有头部脚本）→ INCONCLUSIVE 不回滚', () => {
    const r = judgeDeployAccept({
      expectedSha: NEW_SHA,
      healthSha: NEW_SHA,
      httpCode: 200,
      bytesReceived: 14009,
      elapsedMs: 60000,
      timeoutMs: 60000,
      transferComplete: false,
      markers: { title: true, categoryBadge: false, siteCount: false, beian: false, degradedBanner: false },
    });
    expect(r.verdict).toBe('INCONCLUSIVE');
    expect(r.rollback).toBe(false);
    expect(r.retry).toBe(true);
  });

  it('extractHomeMarkers：标题/180/1294/备案/横幅识别', () => {
    const html =
      '<title>58q8导航</title><span>180</span><span>1294</span>' +
      '<footer>京ICP备13037175号</footer>';
    expect(extractHomeMarkers(html)).toEqual({
      title: true,
      categoryBadge: true,
      siteCount: true,
      beian: true,
      degradedBanner: false,
    });
    expect(extractHomeMarkers('<p>下方内容可能不完整</p>').degradedBanner).toBe(true);
    expect(extractHomeMarkers('').title).toBe(false);
  });

  it('CLI：--transfer-incomplete 显式声明未收完时即使耗时<超时也不误判完整', async () => {
    const { spawnSync } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    const cli = fileURLToPath(new URL('./deploy-accept-verdict.mjs', import.meta.url));
    const res = spawnSync(
      process.execPath,
      [
        cli,
        '--expected-sha', NEW_SHA,
        '--health-sha', NEW_SHA,
        '--http-code', '200',
        '--bytes', '14009',
        '--elapsed-ms', '8000',
        '--timeout-ms', '60000',
        '--transfer-incomplete',
      ],
      { encoding: 'utf8' },
    );
    expect(res.status).toBe(3);
    const parsed = JSON.parse(res.stdout.trim());
    expect(parsed.verdict).toBe('INCONCLUSIVE');
    expect(parsed.rollback).toBe(false);
  });
});
