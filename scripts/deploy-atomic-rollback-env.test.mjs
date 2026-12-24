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
  it('回滚在重建容器前恢复指纹', () => {
    const rollback = sh.slice(sh.indexOf('if [[ "$MODE" == "rollback" ]]'), sh.indexOf('check_baseline\n'));
    // 先落变量再断言存在+顺序（与上条同写法）：内联 indexOf 比较在
    // restore_env_version 缺失时 -1 < docker 位置恒真、假绿（伪守卫 C1）。
    const restoreCall = rollback.indexOf('restore_env_version');
    const composeUp = rollback.indexOf('docker compose up');
    expect(restoreCall).toBeGreaterThan(-1);
    expect(composeUp).toBeGreaterThan(restoreCall);
  });
  it('原本缺失的键回滚时删除，非法值不注入', () => {
    expect(sh).toContain('sed -i "/^${key}=/d" "$tmp_env"');
    expect(sh).toContain('^[0-9A-Za-z.-]+$');
  });
});
