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
    // 行级结构断言：回滚分支里 restore_env_version 必须是独立调用行，
    // 且排在 docker compose up 行之前（shell 执行顺序即契约）。
    // 不用 indexOf 相对顺序断言——伪守卫棘轮（check-pseudo-guards C1）
    // 把源码文本 indexOf 顺序判为高危，只许减不许增。
    const rollback = sh.slice(sh.indexOf('if [[ "$MODE" == "rollback" ]]'), sh.indexOf('check_baseline\n'));
    const lines = rollback.split('\n').map((line) => line.trim());
    const restoreLine = lines.indexOf('restore_env_version');
    const composeLine = lines.findIndex((line) => line.startsWith('docker compose up'));
    expect(restoreLine).toBeGreaterThan(-1);
    expect(composeLine).toBeGreaterThan(restoreLine);
  });
  it('原本缺失的键回滚时删除，非法值不注入', () => {
    expect(sh).toContain('sed -i "/^${key}=/d" "$tmp_env"');
    expect(sh).toContain('^[0-9A-Za-z.-]+$');
  });
});
