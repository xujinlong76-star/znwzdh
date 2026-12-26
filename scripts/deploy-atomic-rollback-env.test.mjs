import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// 2026-12-24 CD 回滚 #1433 实测：回滚后 /api/health 仍报新版 SHA，
// 因 deploy-atomic.sh 更新 prod.env 指纹后 --rollback 不恢复。
const sh = readFileSync(new URL('./ops/deploy-atomic.sh', import.meta.url), 'utf8');

describe('deploy-atomic rollback env fingerprint', () => {
  it('快照三指纹键到 rollback/env-version.prev', () => {
    expect(sh).toContain('ENV_VERSION_KEYS=(NAVHUB_BUILD_SHA NAVHUB_APP_VERSION NAVHUB_VERSION)');
    expect(sh).toContain('ENV_VERSION_SNAPSHOT="$ROOT/rollback/env-version.prev"');
    expect(sh).toContain('snapshot_env_version()');
    expect(sh).toContain('restore_env_version()');
  });
  it('部署开始快照、更新指纹之前已留恢复点', () => {
    const snapshotCall = sh.indexOf('\nsnapshot_env_version\n');
    const updateCall = sh.indexOf('\nupdate_env_version\n');
    expect(snapshotCall).toBeGreaterThan(-1);
    expect(updateCall).toBeGreaterThan(snapshotCall);
  });
  it('回滚三分支均在重建容器前恢复指纹（PARTIAL_RB 时故意跳过恢复）', () => {
    const rollback = sh.slice(sh.indexOf('if [[ "$MODE" == "rollback" ]]'), sh.indexOf('check_baseline\n'));
    const bothStart = rollback.indexOf('if [[ "$RB_WEB" == "1" && "$RB_API" == "1" ]]');
    const apiStart = rollback.indexOf('elif [[ "$RB_API" == "1" ]]');
    const webStart = rollback.indexOf('elif [[ "$RB_WEB" == "1" ]]');
    expect(bothStart).toBeGreaterThan(-1);
    expect(apiStart).toBeGreaterThan(bothStart);
    expect(webStart).toBeGreaterThan(apiStart);
    const bothSeg = rollback.slice(bothStart, apiStart);
    const apiSeg = rollback.slice(apiStart, webStart);
    const webSeg = rollback.slice(webStart, rollback.indexOf('purge_nginx_cache', webStart));
    // both 分支无条件恢复；api/web-only 在 PARTIAL_RB（另一服务仍在新版）时故意不恢复
    expect(bothSeg).not.toContain('PARTIAL_RB');
    expect(apiSeg).toContain('PARTIAL_ROLLBACK_ENV_KEPT: web remains on new SHA; prod.env not reverted');
    expect(webSeg).toContain('PARTIAL_ROLLBACK_ENV_KEPT: api remains on new SHA; prod.env not reverted');
    const branchSegs = [bothSeg, apiSeg, webSeg];
    for (const seg of branchSegs) {
      expect(seg).toContain('restore_env_version');
      expect(seg).toContain('docker compose up');
      expect(seg.indexOf('restore_env_version')).toBeLessThan(seg.indexOf('docker compose up'));
    }
  });
  it('原本缺失的键回滚时删除，非法值不注入', () => {
    expect(sh).toContain('sed -i "/^${key}=/d" "$tmp_env"');
    expect(sh).toContain('^[0-9A-Za-z.-]+$');
  });
});
