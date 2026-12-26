import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// 2026-12-26 生产慢根因守卫：2核2GiB 主机 web+api 常驻约970MB、
// available 仅253MB、Swap 用733MB、iowait 29%。内存预算必须显式封顶，
// 给 OS 页缓存留空间，否则 SQLite 页被挤出、api 块读 177GB/6h。
const ROOT = resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const COMPOSE = readFileSync(resolve(ROOT, 'docker/docker-compose.yml'), 'utf8');
const DRIVER = readFileSync(resolve(ROOT, 'packages/store/src/driver.ts'), 'utf8');
const NEXT_CONFIG = readFileSync(resolve(ROOT, 'apps/web-overlay/next.config.js'), 'utf8');

function serviceBlock(name) {
  const start = COMPOSE.indexOf(`\n  ${name}:`);
  expect(start, `compose 服务 ${name} 存在`).toBeGreaterThan(-1);
  const rest = COMPOSE.slice(start + 1);
  const next = rest.slice(1).search(/\n  [a-z][a-z0-9-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

describe('生产内存预算（2GiB 主机）', () => {
  it('api 有 mem_limit 与 heap 封顶（此前无上限）', () => {
    const api = serviceBlock('api');
    expect(api).toMatch(/mem_limit:\s*640m/);
    expect(api).toContain('NAVHUB_API_NODE_OPTIONS:---max-old-space-size=320');
  });

  it('web heap 默认收紧到 384（mem_limit 保持 1024m：2026-12-12 RSS 761MB 撞 768m OOM 教训）', () => {
    const web = serviceBlock('web');
    expect(web).toMatch(/mem_limit:\s*1024m/);
    expect(web).toContain('NAVHUB_WEB_NODE_OPTIONS:---max-old-space-size=384');
  });

  it('SQLite 页缓存/mmap 可经 env 调小，compose 小主机档传 16MB/64MB', () => {
    expect(DRIVER).toContain('NAVHUB_SQLITE_CACHE_KB');
    expect(DRIVER).toContain('NAVHUB_SQLITE_MMAP_MB');
    const api = serviceBlock('api');
    expect(api).toContain('NAVHUB_SQLITE_CACHE_KB: ${NAVHUB_SQLITE_CACHE_KB:-16384}');
    expect(api).toContain('NAVHUB_SQLITE_MMAP_MB: ${NAVHUB_SQLITE_MMAP_MB:-64}');
  });

  it('Next 内存缓存封顶 32MB，不与页缓存抢内存', () => {
    expect(NEXT_CONFIG).toMatch(/cacheMaxMemorySize:\s*32 \* 1024 \* 1024/);
  });
});
