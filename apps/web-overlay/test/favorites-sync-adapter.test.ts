/**
 * favorites-sync-adapter 行为守卫（簇B 工单②）。
 *
 * 锁两件事：
 *   1. classifySyncError 的五分支错误分型——引擎据此决定「自动重试还是逼用户重新登录/导出」，
 *      分错一支就是错误的产品动作（401 当网络抖动会无限重试，413 当服务端故障会永远退避）。
 *      其中 e2ee_locked 的判定先于 ≥500 判定：500 + 密钥相关消息必须归 e2ee_locked。
 *   2. createFavoritesPush 的两条关键路径——空 ops 不触网（离线/空 outbox 不该发请求）、
 *      失败按 classifySyncError 分型回写 errorKind；成功路径回写 since、应用远端、
 *      并从返回 items 里识别「编辑 vs 删除」冲突（本地刚推的条目云端却是墓碑）。
 *
 * 通道 mock 走相对路径 vi.mock（mock-hygiene 守卫不拦相对 mock），
 * since/applyRemote 走 deps 注入，不依赖 fetch 与 IndexedDB。
 * 镜像到 apps/web/test 后由根 vitest 执行（overlay 无 node_modules）。
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { OutboxMutation, SyncConflictItem } from '../src/lib/favorites-sync';

const mocks = vi.hoisted(() => ({
  syncFavoritesBatch: vi.fn(),
}));

vi.mock('../src/lib/navhub-api/favorites', () => ({
  syncFavoritesBatch: mocks.syncFavoritesBatch,
}));

const { classifySyncError, createFavoritesPush } = await import(
  '../src/lib/favorites-sync-adapter'
);

/** 构造一条 outbox 变更（全量 upsert 为默认形态） */
function mutation(over: Partial<OutboxMutation> = {}): OutboxMutation {
  return {
    mutationId: 'm-1',
    itemId: 'site-1',
    op: 'upsert',
    baseRevision: 0,
    changedFields: ['title', 'url'],
    payload: { title: '示例站点', url: 'https://example.com' },
    updatedAtMs: 1000,
    retryCount: 0,
    ...over,
  };
}

/** 成功路径：通道直接回 payload */
function batchReturns(payload: unknown): void {
  mocks.syncFavoritesBatch.mockImplementation(async () => payload);
}

/** 失败路径：真实通道 degrade() 的行为——先回调 errCb 再吞成 null */
function batchFails(err: { status?: number; message?: string }): void {
  mocks.syncFavoritesBatch.mockImplementation(async (_ops, _since, onDegraded) => {
    onDegraded?.(err);
    return null;
  });
}

function makeDeps() {
  return {
    getSince: vi.fn(() => 7),
    setSince: vi.fn(),
    applyRemote: vi.fn(async () => {}),
  };
}

afterEach(() => {
  mocks.syncFavoritesBatch.mockReset();
});

afterAll(() => {
  vi.resetModules();
});

describe('classifySyncError：HTTP 状态 / 错误信息 → SyncErrorKind', () => {
  it('401/403 → auth_expired（重新登录，不自动重试）', () => {
    expect(classifySyncError(401, 'unauthorized')).toBe('auth_expired');
    expect(classifySyncError(403, 'forbidden')).toBe('auth_expired');
  });

  it('413/507 → quota_exceeded（提示导出快照）', () => {
    expect(classifySyncError(413, 'payload too large')).toBe('quota_exceeded');
    expect(classifySyncError(507, 'out of space')).toBe('quota_exceeded');
  });

  it('消息含 key/vault/decrypt → e2ee_locked（密钥问题优先于网络分型）', () => {
    expect(classifySyncError(null, 'decryption failed')).toBe('e2ee_locked');
    expect(classifySyncError(null, 'vault locked')).toBe('e2ee_locked');
    expect(classifySyncError(null, 'unwrapping key failed')).toBe('e2ee_locked');
  });

  it('500 及以上 → server_5xx（退避重试）', () => {
    expect(classifySyncError(500, 'internal error')).toBe('server_5xx');
    expect(classifySyncError(503, 'unavailable')).toBe('server_5xx');
  });

  it('其余（无状态码且消息无密钥词）→ network_timeout', () => {
    expect(classifySyncError(null, 'network down')).toBe('network_timeout');
    expect(classifySyncError(null, 'fetch failed')).toBe('network_timeout');
  });

  it('500 + 密钥相关消息 → e2ee_locked（密钥判定先于 ≥500 判定）', () => {
    expect(classifySyncError(500, 'cannot decrypt response')).toBe('e2ee_locked');
  });
});

describe('createFavoritesPush：空 ops 不触网', () => {
  it('mutations 为空 → { ok: true } 且 syncFavoritesBatch 零调用', async () => {
    const push = createFavoritesPush(makeDeps());
    const result = await push([]);
    expect(result).toEqual({ ok: true });
    expect(mocks.syncFavoritesBatch).not.toHaveBeenCalled();
  });
});

describe('createFavoritesPush：失败按 classifySyncError 分型', () => {
  it.each([
    ['network_timeout', { message: 'network down' }],
    ['server_5xx', { status: 503, message: 'unavailable' }],
    ['auth_expired', { status: 401, message: 'unauthorized' }],
    ['quota_exceeded', { status: 413, message: 'payload too large' }],
    ['e2ee_locked', { status: 500, message: 'cannot decrypt response' }],
  ] as const)('%s → { ok:false, errorKind }，且不应用远端、不回写 since', async (kind, err) => {
    const deps = makeDeps();
    const push = createFavoritesPush(deps);
    batchFails(err);
    const result = await push([mutation()]);
    expect(result).toEqual({ ok: false, errorKind: kind });
    expect(deps.applyRemote).not.toHaveBeenCalled();
    expect(deps.setSince).not.toHaveBeenCalled();
  });

  it('失败时通道收到 (ops, since, errCb)：since 取自 getSince()', async () => {
    const deps = makeDeps();
    const push = createFavoritesPush(deps);
    batchFails({ message: 'network down' });
    await push([mutation()]);
    expect(mocks.syncFavoritesBatch).toHaveBeenCalledTimes(1);
    const [ops, since, errCb] = mocks.syncFavoritesBatch.mock.calls[0];
    expect(since).toBe(7);
    expect(Array.isArray(ops)).toBe(true);
    expect(typeof errCb).toBe('function');
    // errCb 内部分型与 classifySyncError 同源：喂一个 401 应回 auth_expired
    expect(errCb({ status: 401, message: 'unauthorized' })).toBeUndefined();
  });
});

describe('createFavoritesPush：成功路径', () => {
  it('applyRemote(payload)、setSince(payload.version)、无冲突时不带 conflicts 键', async () => {
    const deps = makeDeps();
    const push = createFavoritesPush(deps);
    const payload = { version: 42, items: [], folders: [] };
    batchReturns(payload);
    const result = await push([mutation()]);
    expect(result).toEqual({ ok: true });
    expect(deps.applyRemote).toHaveBeenCalledWith(payload);
    expect(deps.setSince).toHaveBeenCalledWith(42);
    expect(deps.setSince).toHaveBeenCalledTimes(1);
    // 全量 upsert 翻译成 add op，siteId/at 透传
    const [ops] = mocks.syncFavoritesBatch.mock.calls[0];
    expect(ops[0]).toMatchObject({ op: 'add', siteId: 'site-1', at: 1000 });
  });

  it('版本号非数字时不回写 since（version 缺位不污染同步位点）', async () => {
    const deps = makeDeps();
    const push = createFavoritesPush(deps);
    batchReturns({ version: '42', items: [], folders: [] });
    const result = await push([mutation()]);
    expect(result).toEqual({ ok: true });
    expect(deps.setSince).not.toHaveBeenCalled();
  });
});

describe('createFavoritesPush：编辑 vs 删除冲突', () => {
  it('本地 upsert 的条目云端返回墓碑 → 冲突项全字段锁住', async () => {
    const deps = makeDeps();
    const push = createFavoritesPush(deps);
    const m = mutation({ payload: { title: '示例站点', url: 'https://example.com' }, updatedAtMs: 1234 });
    batchReturns({
      version: 42,
      items: [{ siteId: 'site-1', updatedAt: 5678, deletedAt: 5678 }],
      folders: [],
    });
    const result = (await push([m])) as { ok: boolean; conflicts?: SyncConflictItem[] };
    expect(result.ok).toBe(true);
    const conflicts = result.conflicts ?? [];
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toEqual({
      conflictId: 'ec-site-1',
      itemId: 'site-1',
      itemTitle: '示例站点',
      conflictType: 'edit_vs_delete',
      divergedFields: ['deleted'],
      baseSnapshot: null,
      localSnapshot: { title: '示例站点', url: 'https://example.com' },
      remoteSnapshot: null,
      localUpdatedAtMs: 1234,
      remoteUpdatedAtMs: 5678,
      remoteRevision: 42,
    });
  });

  it('delete 变更遇云端墓碑不产冲突（删除与删除同义）', async () => {
    const deps = makeDeps();
    const push = createFavoritesPush(deps);
    const m = mutation({ op: 'delete' });
    batchReturns({
      version: 42,
      items: [{ siteId: 'site-1', updatedAt: 5678, deletedAt: 5678 }],
      folders: [],
    });
    const result = await push([m]);
    expect(result).toEqual({ ok: true });
  });

  it('云端无墓碑（条目仍在）→ 不产冲突', async () => {
    const deps = makeDeps();
    const push = createFavoritesPush(deps);
    batchReturns({
      version: 42,
      items: [{ siteId: 'site-1', updatedAt: 5678, deletedAt: null }],
      folders: [],
    });
    const result = await push([mutation()]);
    expect(result).toEqual({ ok: true });
  });
});
