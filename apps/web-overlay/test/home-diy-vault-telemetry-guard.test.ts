/**
 * 云端金库埋点：一次把「有没有人在用」问出来（2026-10-25 run44）。
 *
 * 真实缺口（本轮 §3 实测）：events 791 行里 kind LIKE '%vault%'|'%diy%'|'%backup%' 命中 0 行、
 * user_vault_sync 0 行 —— 推送、拉取、永久删除跑没跑通过、有多少人撞到 VAULT_CLEARED，
 * 全都答不上来。要补的不是日志而是漏斗，而漏斗的前提是每条分支各落一次、
 * 且词表两侧一致。
 *
 * 本文件锁四层：
 *   1. 词表：客户端联合类型与服务端白名单逐字一致（服务端不在名单里直接 400，
 *      两侧各自扩自己的就等于埋点静默失效）；
 *   2. 分支码：「云端没有备份」与「这次没查到」在数据上必须是两个值 ——
 *      旧实现两者共用 hasCloudVault:false，中枢一挂就被读成「没人同步过」；
 *   3. 上报点：弹窗每条业务分支各一次，且成功后的复查不重复计入分母；
 *   4. 隐私：埋点正文只有 kind/outcome/code/anonId，密文、条数、主密码一律不上。
 * 镜像到 apps/web/test 后由根 vitest 执行。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// ADR-0010 阶段 A：事件字典单源在 core 契约，守卫直接 import 契约跑 schema 断言，
// 不再正则刮服务端源码（字符串匹配发现不了改名/注释，注释里写个 kind 名还会假绿）。
import { EVENT_KINDS, EVENT_OUTCOMES, TelemetryEventBody } from '@navhub/core';
// 客户端镜像词表（vendored 底座不能 import workspace 包）：与 core 契约逐字相等由下方 parity 断言钉死
import {
  EVENT_KINDS as CLIENT_EVENT_KINDS,
  EVENT_OUTCOMES as CLIENT_EVENT_OUTCOMES,
} from '../src/lib/telemetry-contract';

const mockedGetIdentity = vi.hoisted(() => vi.fn((): string => 'anon-vaulttrack01234567'));
vi.mock('../src/lib/identity', () => ({ getIdentity: mockedGetIdentity }));

// U-155：trackDiyEvent 用 readLocalUserSettings().telemetryEnabled 做客户端剥离。
// 真函数在 node 环境下安全（无 window 时返回默认值，见 user-settings.ts resolveStore），
// 这里 mock 只是为了能确定性地拨动开关、断言「关时不带身份」；其余导出原样透传，
// 避免改动 navhub-api 其它导入链的行为。
const mockedReadLocalUserSettings = vi.hoisted(() =>
  vi.fn((): { telemetryEnabled: boolean } => ({ telemetryEnabled: true })),
);
vi.mock('../src/lib/user-settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/user-settings')>();
  return {
    ...actual,
    readLocalUserSettings: mockedReadLocalUserSettings as unknown as typeof actual.readLocalUserSettings,
  };
});

const { trackVaultEvent, vaultTelemetryVocabulary, trackDiyEvent, diyTelemetryVocabulary } = await import('../src/lib/navhub-api');
const {
  checkCloudVaultStatus,
  clearCloudVault,
  importEncryptedDIYConfig,
  resolveVaultPushPrecondition,
  syncToCloudVault,
  syncFromCloudVault,
  vaultPullOutcome,
  vaultPushRefusalCode,
  vaultStatusOutcome,
} = await import('../src/lib/modular/home-diy-io');

const HERE = dirname(fileURLToPath(import.meta.url));

/** 定位 overlay 里的源文件；镜像副本（apps/web/**）不会被误当成源 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p));
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel + '（候选：' + candidates.join(' | ') + '）');
  return hit;
}

const originalFetch = globalThis.fetch;
let vaultCalls: { url: string; method: string; body: string; headers: Record<string, string> }[] = [];

/**
 * 按 URL 前缀分派的 fetch 桩：金库读写走 /api/hub/vault/sync，埋点走 /api/hub/events。
 * 记录每一次调用，这样「有没有上报」「上报了什么」是断言出来的，不是读源码猜出来的。
 */
function stubFetch(handler: (url: string, init: any) => { status: number; body: unknown }) {
  vaultCalls = [];
  globalThis.fetch = (async (input: unknown, init?: any) => {
    const url = String(input);
    vaultCalls.push({
      url,
      method: String(init?.method ?? 'GET'),
      body: typeof init?.body === 'string' ? init.body : '',
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    const res = handler(url, init);
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      text: async () => JSON.stringify(res.body),
      json: async () => res.body,
    } as unknown as Response;
  }) as typeof fetch;
}

const events = () => vaultCalls.filter((c) => c.url.includes('/events'));
const lastEventBody = () => JSON.parse(events().at(-1)!.body) as Record<string, unknown>;

beforeEach(() => {
  mockedGetIdentity.mockReturnValue('anon-vaulttrack01234567');
  mockedReadLocalUserSettings.mockReturnValue({ telemetryEnabled: true });
  // trackVaultEvent 的 `typeof window === 'undefined'` 是 SSR 护栏，不是业务分支。
  // 根 vitest 跑在 node 环境里，不点亮这个开关就只能读源码猜「有没有上报」。
  ;(globalThis as { window?: unknown }).window = {};
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete (globalThis as { window?: unknown }).window;
});

describe('词表两侧一致（core 契约 EVENT_KINDS/EVENT_OUTCOMES 是唯一真相源）', () => {
  it('parity：客户端镜像词表与 core 契约逐字相等（顺序与内容都钉，改一侧漏改另一侧即红）', () => {
    expect([...CLIENT_EVENT_KINDS]).toEqual([...EVENT_KINDS]);
    expect([...CLIENT_EVENT_OUTCOMES]).toEqual([...EVENT_OUTCOMES]);
  });

  it('kind：客户端四个 vault_* 全部在 core 契约 EVENT_KINDS 内', () => {
    for (const kind of vaultTelemetryVocabulary.kinds) {
      expect(EVENT_KINDS, `契约未登记 kind：${kind}`).toContain(kind);
    }
    expect([...vaultTelemetryVocabulary.kinds]).toEqual(['vault_status', 'vault_sync', 'vault_pull', 'vault_delete']);
  });

  it('outcome：客户端词表与 core 契约 EVENT_OUTCOMES 集合完全相等（谁多谁少都算漂移）', () => {
    expect([...vaultTelemetryVocabulary.outcomes].sort()).toEqual([...EVENT_OUTCOMES].sort());
  });

  it('schema 行为：每个 vault kind × 每个 outcome 都被契约接受，未知 kind/outcome 被拒', () => {
    for (const kind of vaultTelemetryVocabulary.kinds) {
      for (const outcome of vaultTelemetryVocabulary.outcomes) {
        expect(TelemetryEventBody.safeParse({ kind, outcome }).success, `${kind}/${outcome} 应被接受`).toBe(true);
      }
    }
    expect(TelemetryEventBody.safeParse({ kind: 'vault_unknown' }).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ kind: 'vault_sync', outcome: 'bogus' }).success).toBe(false);
  });

  it('原因码全部 ≤32 字符 —— 服务端 code 的长度上限就是这条约束', () => {
    for (const code of vaultTelemetryVocabulary.codes) {
      expect(code.length, `原因码超出 32 字符：${code}`).toBeLessThanOrEqual(32);
    }
  });
});

describe('DIY 入口漏斗词表两侧一致（U-155）', () => {
  it('kind：客户端三个 diy_* 全部在 core 契约 EVENT_KINDS 内，且数组精确等于三项', () => {
    for (const kind of diyTelemetryVocabulary.kinds) {
      expect(EVENT_KINDS, `契约未登记 kind：${kind}`).toContain(kind);
    }
    expect([...diyTelemetryVocabulary.kinds]).toEqual(['diy_appearance_click', 'diy_open_click', 'diy_shortcut_e']);
  });

  it('schema 行为：三个 diy kind 都被契约接受（纯计数事件，无 outcome 也合法）', () => {
    for (const kind of diyTelemetryVocabulary.kinds) {
      expect(TelemetryEventBody.safeParse({ kind }).success, `${kind} 应被接受`).toBe(true);
    }
  });
});

describe('trackDiyEvent：纯计数事件，只上报 kind 与身份', () => {
  it('POST 到 /api/events，带匿名身份 header，body 只有 kind/anonId（无 outcome/code）', () => {
    stubFetch(() => ({ status: 204, body: {} }));
    trackDiyEvent('diy_appearance_click');
    expect(events()).toHaveLength(1);
    const call = events()[0]!;
    expect(call.method).toBe('POST');
    expect(call.url).toContain('/events');
    expect(call.headers['X-Navhub-Anon-Id']).toBe('anon-vaulttrack01234567');
    expect(Object.keys(lastEventBody()).sort()).toEqual(['anonId', 'kind']);
  });

  it('埋点请求抛错绝不冒泡 —— 入口点击的结果不由观测层决定', () => {
    globalThis.fetch = (() => {
      throw new Error('浏览器拒绝发起请求');
    }) as typeof fetch;
    expect(() => trackDiyEvent('diy_open_click')).not.toThrow();
  });

  it('遥测开关关时事件仍发、但不带身份（匿名计数；header 与 body 均剥离）', () => {
    mockedReadLocalUserSettings.mockReturnValue({ telemetryEnabled: false });
    stubFetch(() => ({ status: 204, body: {} }));
    trackDiyEvent('diy_shortcut_e');
    expect(events()).toHaveLength(1);
    const call = events()[0]!;
    expect(call.headers['X-Navhub-Anon-Id']).toBeUndefined();
    expect(Object.keys(lastEventBody()).sort()).toEqual(['kind']);
  });
});

describe('trackVaultEvent：只上报词表，不上报内容', () => {
  it('POST 到 /api/events，带匿名身份 header，body 只有 kind/outcome/code/anonId', () => {
    stubFetch(() => ({ status: 204, body: {} }));
    trackVaultEvent('vault_sync', 'conflict', 'vault_cleared');
    expect(events()).toHaveLength(1);
    const call = events()[0]!;
    expect(call.method).toBe('POST');
    expect(call.url).toContain('/events');
    expect(call.headers['X-Navhub-Anon-Id']).toBe('anon-vaulttrack01234567');
    expect(Object.keys(lastEventBody()).sort()).toEqual(['anonId', 'code', 'kind', 'outcome']);
  });

  it('不带 code 时 body 里不出现空字段', () => {
    stubFetch(() => ({ status: 204, body: {} }));
    trackVaultEvent('vault_delete', 'deleted');
    expect(Object.keys(lastEventBody()).sort()).toEqual(['anonId', 'kind', 'outcome']);
  });

  it('埋点请求抛错绝不冒泡 —— 金库操作的结果不由观测层决定', () => {
    globalThis.fetch = (() => {
      throw new Error('浏览器拒绝发起请求');
    }) as typeof fetch;
    expect(() => trackVaultEvent('vault_sync', 'failed', 'hub_error')).not.toThrow();
  });
});

describe('对表结果分成三种事实（旧实现只有一种）', () => {
  it('云端返回 vault:null → no_vault（真的没有备份）', async () => {
    stubFetch(() => ({ status: 200, body: { ok: true, vault: null } }));
    expect(await checkCloudVaultStatus()).toEqual({ hasCloudVault: false, code: 'no_vault' });
  });

  it('中枢挂了 → check_failed，不得冒充「云端没有备份」', async () => {
    stubFetch(() => ({ status: 503, body: { error: '存储层写入失败' } }));
    // fetch 成功但 !res.ok 时 getJson 会抛 hubError → 走降级回调
    const res = await checkCloudVaultStatus();
    expect(res.hasCloudVault).toBe(false);
    expect(res.code).toBe('check_failed');
  });

  it('取不到本机身份 → no_identity，且一个请求都不发', async () => {
    stubFetch(() => ({ status: 200, body: { ok: true, vault: null } }));
    mockedGetIdentity.mockReturnValue('');
    expect(await checkCloudVaultStatus()).toEqual({ hasCloudVault: false, code: 'no_identity' });
    expect(vaultCalls.filter((c) => c.url.includes('/vault/'))).toHaveLength(0);
  });

  it('有金库 → has_vault 并带上版本号', async () => {
    stubFetch(() => ({ status: 200, body: { ok: true, vault: { userId: 'x', payload: 'cipher', version: 4, updatedAt: 9 } } }));
    const res = await checkCloudVaultStatus();
    expect(res).toEqual({ hasCloudVault: true, updatedAt: 9, version: 4, code: 'has_vault' });
  });

  it('分母事件把三种事实映射成三种 outcome', () => {
    expect(vaultStatusOutcome('has_vault')).toBe('success');
    expect(vaultStatusOutcome('no_vault')).toBe('empty');
    expect(vaultStatusOutcome('check_failed')).toBe('failed');
    expect(vaultStatusOutcome('no_identity')).toBe('no_identity');
  });

  it('拉取回空记成 empty 而不是 failed', () => {
    expect(vaultPullOutcome(true, 'has_vault')).toBe('success');
    expect(vaultPullOutcome(false, 'no_vault')).toBe('empty');
    expect(vaultPullOutcome(false, 'decrypt_failed')).toBe('failed');
  });
});

describe('推送/拉取/删除的分支码', () => {
  const config = { version: 3, customCategories: [] } as any;
  const persist = vi.fn(() => config);

  it('409 VAULT_CLEARED → code=vault_cleared（引导是重建，不是拉取）', async () => {
    stubFetch((url, init) =>
      url.includes('/vault/') && init?.method === 'PUT'
        ? { status: 409, body: { code: 'VAULT_CLEARED', current: null, error: '云端金库已被清除' } }
        : { status: 200, body: { ok: true, vault: null } },
    );
    const res = await syncToCloudVault(config, 'sup3rsecret', 2);
    expect(res.success).toBe(false);
    expect(res.conflictKind).toBe('vault-cleared');
    expect(res.code).toBe('vault_cleared');
  });

  it('409 VERSION_CONFLICT → code=version_conflict', async () => {
    stubFetch((url, init) =>
      url.includes('/vault/') && init?.method === 'PUT'
        ? { status: 409, body: { code: 'VERSION_CONFLICT', current: { version: 7, updatedAt: 1 }, error: '版本冲突' } }
        : { status: 200, body: { ok: true, vault: null } },
    );
    const res = await syncToCloudVault(config, 'sup3rsecret', 2);
    expect(res.code).toBe('version_conflict');
  });

  it('非 2xx 写入 → hub_error（旧实现只有一个中文 error，聚合读不出成因）', async () => {
    stubFetch((url, init) =>
      url.includes('/vault/') && init?.method === 'PUT'
        ? { status: 500, body: { error: '存储层写入失败' } }
        : { status: 200, body: { ok: true, vault: null } },
    );
    const res = await syncToCloudVault(config, 'sup3rsecret', 0);
    expect(res.success).toBe(false);
    expect(res.code).toBe('hub_error');
  });

  it('云端没有备份时拉取 → no_vault，与解密失败分开', async () => {
    stubFetch(() => ({ status: 200, body: { ok: true, vault: null } }));
    const res = await syncFromCloudVault('sup3rsecret', persist);
    expect(res.success).toBe(false);
    expect(res.code).toBe('no_vault');
  });

  it('密文包字段缺失 → invalid_cipher_package（不是「密码错」）', async () => {
    const res = await importEncryptedDIYConfig(JSON.stringify({ cipherTextBase64: 'AAA' }), 'sup3rsecret', persist);
    expect(res.ok).toBe(false);
    expect(res.code).toBe('invalid_cipher_package');
  });

  it('密文包不是 JSON → invalid_json', async () => {
    const res = await importEncryptedDIYConfig('{不是json', 'sup3rsecret', persist);
    expect(res.ok).toBe(false);
    expect(res.code).toBe('invalid_json');
  });

  it('主密码不匹配 → decrypt_failed', async () => {
    stubFetch(() => ({
      status: 200,
      body: {
        ok: true,
        vault: {
          userId: 'anon-vaulttrack01234567',
          payload: JSON.stringify({
            cipherTextBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
            ivHex: '00112233445566778899aabb',
            saltHex: 'ff'.repeat(16),
          }),
          version: 1,
          updatedAt: 1,
        },
      },
    }));
    const res = await syncFromCloudVault('wrongpassphrase', persist);
    expect(res.success).toBe(false);
    expect(res.code).toBe('decrypt_failed');
  });

  it('删除的四种事实各有一个 code 可用：no-identity 与 hub_error 不混', async () => {
    stubFetch(() => ({ status: 200, body: { ok: true, deleted: true } }));
    mockedGetIdentity.mockReturnValue('');
    expect(await clearCloudVault()).toEqual({ kind: 'no-identity' });

    stubFetch(() => ({ status: 502, body: { error: '网关不可用' } }));
    mockedGetIdentity.mockReturnValue('anon-vaulttrack01234567');
    const res = await clearCloudVault();
    expect(res.kind).toBe('failed');
  });
});

describe('推送前置条件：三种不可信事实一律拒绝发起写入（run46）', () => {
  it('查到有备份 → 用云端版本号做前置条件（等价 If-Match）', () => {
    expect(resolveVaultPushPrecondition({ hasCloudVault: true, version: 4, code: 'has_vault' })).toEqual({
      kind: 'ready',
      expectedVersion: 4,
    });
  });

  it('确认云端没有备份 → expectedVersion=0 照写不误（否则第一份备份永远建不起来）', () => {
    expect(resolveVaultPushPrecondition({ hasCloudVault: false, code: 'no_vault' })).toEqual({
      kind: 'ready',
      expectedVersion: 0,
    });
  });

  it('对表失败（check_failed）⇒ 拒绝：旧实现折成 0，换来的是假的「已被其它设备更新」冲突', () => {
    expect(resolveVaultPushPrecondition({ hasCloudVault: false, code: 'check_failed' })).toEqual({
      kind: 'refused',
      reason: 'status_check_failed',
    });
  });

  it('取不到身份 ⇒ 拒绝，且与对表失败分成两个原因（纠正动作不同）', () => {
    expect(resolveVaultPushPrecondition({ hasCloudVault: false, code: 'no_identity' })).toEqual({
      kind: 'refused',
      reason: 'identity_missing',
    });
  });

  it('有备份但版本号缺失/非整数 ⇒ 拒绝：这是唯一能真正毁数据的路径', () => {
    // hasCloudVault:true + version:undefined 会让 expected 塌成 undefined，
    // 请求体因此不带 version，而中枢对「不带前置条件」的契约就是无条件覆盖。
    expect(resolveVaultPushPrecondition({ hasCloudVault: true, code: 'has_vault' })).toEqual({
      kind: 'refused',
      reason: 'cloud_version_unknown',
    });
    expect(resolveVaultPushPrecondition({ hasCloudVault: true, version: NaN, code: 'has_vault' }).kind).toBe('refused');
    expect(resolveVaultPushPrecondition({ hasCloudVault: true, version: 2.5, code: 'has_vault' }).kind).toBe('refused');
  });

  it('拒绝原因各自映射到一个有界埋点码（可发现性：故障不进冲突分母）', () => {
    expect(vaultPushRefusalCode('status_check_failed')).toBe('check_failed');
    expect(vaultPushRefusalCode('identity_missing')).toBe('no_identity');
    expect(vaultPushRefusalCode('cloud_version_unknown')).toBe('version_unknown');
  });

  it('前置条件不是有限数字时，syncToCloudVault 一个 PUT 都不发', async () => {
    stubFetch(() => ({ status: 200, body: { ok: true, version: 9 } }));
    const res = await syncToCloudVault({ version: 3, customCategories: [] } as any, 'sup3rsecret', undefined as never);
    expect(res.success).toBe(false);
    expect(res.code).toBe('version_unknown');
    expect(vaultCalls.filter((c) => c.method === 'PUT')).toHaveLength(0);
  });
});

describe('弹窗上报点（源码级钉子）', () => {
  const dialog = readFileSync(overlayFile('src/components/home-diy-backup-dialog.tsx'), 'utf8');

  it('四个 kind 各有上报，且成功/冲突/失败分支都在', () => {
    for (const kind of ['vault_status', 'vault_sync', 'vault_pull', 'vault_delete']) {
      expect(dialog, `弹窗未上报 ${kind}`).toContain(`trackVaultEvent('${kind}'`);
    }
    expect(dialog).toContain(`trackVaultEvent('vault_sync', 'success')`);
    expect(dialog).toContain(`trackVaultEvent('vault_sync', 'conflict'`);
    expect(dialog).toContain(`trackVaultEvent('vault_sync', 'failed'`);
    expect(dialog).toContain(`trackVaultEvent('vault_pull', 'success')`);
    expect(dialog).toContain(`trackVaultEvent('vault_delete', 'deleted')`);
    expect(dialog).toContain(`trackVaultEvent('vault_delete', 'absent')`);
    expect(dialog).toContain(`trackVaultEvent('vault_delete', 'no_identity'`);
  });

  /** 剥离注释（保留字符串字面量）并按花括号配平提取代码块 */
  function stripSourceComments(src: string): string {
    let out = '';
    let i = 0;
    let quote = '';
    while (i < src.length) {
      const c = src[i];
      const n = src[i + 1];
      if (quote) {
        out += c;
        if (c === '\\') {
          out += n ?? '';
          i += 2;
          continue;
        }
        if (c === quote) quote = '';
        i++;
        continue;
      }
      if (c === '/' && n === '*') {
        const end = src.indexOf('*/', i + 2);
        if (end === -1) break;
        out += src.slice(i, end + 2).replace(/[^\n]/g, ' ');
        i = end + 2;
        continue;
      }
      if (c === '/' && n === '/') {
        const end = src.indexOf('\n', i + 2);
        if (end === -1) break;
        out += ' '.repeat(end - i);
        i = end;
        continue;
      }
      if (c === "'" || c === '"' || c === '`') quote = c;
      out += c;
      i++;
    }
    return out;
  }

  function extractBraceBlock(src: string, openBraceIndex: number): { body: string; endIndex: number } {
    if (src[openBraceIndex] !== '{') throw new Error('预期左花括号');
    let depth = 0;
    let quote = '';
    for (let i = openBraceIndex; i < src.length; i++) {
      const c = src[i];
      if (quote) {
        if (c === '\\') i++;
        else if (c === quote) quote = '';
        continue;
      }
      if (c === "'" || c === '"' || c === '`') quote = c;
      else if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) return { body: src.slice(openBraceIndex + 1, i), endIndex: i };
      }
    }
    throw new Error('花括号未闭合');
  }

  function findFunctionBodyOpen(src: string, anchorAt: number): number {
    let searchFrom = anchorAt;
    const nextBrace = src.indexOf('{', searchFrom);
    const parenOpen = src.indexOf('(', searchFrom);
    if (parenOpen >= 0 && (nextBrace < 0 || parenOpen < nextBrace)) {
      let pDepth = 0;
      let pQuote = '';
      for (let i = parenOpen; i < src.length; i++) {
        const c = src[i];
        if (pQuote) {
          if (c === '\\') i++;
          else if (c === pQuote) pQuote = '';
          continue;
        }
        if (c === "'" || c === '"' || c === '`') pQuote = c;
        else if (c === '(') pDepth++;
        else if (c === ')') {
          pDepth--;
          if (pDepth === 0) {
            searchFrom = i + 1;
            break;
          }
        }
      }
    }
    const open = src.indexOf('{', searchFrom);
    if (open < 0) throw new Error('函数签名后缺少左花括号');
    return open;
  }

  /** 将字符串字面量替换为等长空格，防止文案里的标识符伪装成函数调用 */
  function maskStringLiterals(src: string): string {
    let out = '';
    let i = 0;
    let quote = '';
    while (i < src.length) {
      const c = src[i];
      if (quote) {
        if (c === '\\') {
          out += '  ';
          i += 2;
          continue;
        }
        out += c === '\n' ? '\n' : ' ';
        if (c === quote) quote = '';
        i++;
        continue;
      }
      if (c === "'" || c === '"' || c === '`') {
        quote = c;
        out += ' ';
        i++;
        continue;
      }
      out += c;
      i++;
    }
    return out;
  }

  it('上报顺序：先落事件再弹 toast —— 界面崩了也不该丢掉这次观测', () => {
    const clean = stripSourceComments(dialog);
    const uploadAt = clean.indexOf('const handleCloudUpload = async');
    expect(uploadAt).toBeGreaterThan(-1);
    const uploadBody = extractBraceBlock(clean, findFunctionBodyOpen(clean, uploadAt)).body;
    const syncAt = uploadBody.indexOf('const res = await syncToCloudVault');
    expect(syncAt).toBeGreaterThan(-1);
    // 逐分支配平提取 success / conflict / failed 三支，确认每一支都严格先 trackVaultEvent 再 toast
    const successIf = uploadBody.indexOf('if (res.success)', syncAt);
    expect(successIf).toBeGreaterThan(syncAt);
    const successBlk = extractBraceBlock(uploadBody, uploadBody.indexOf('{', successIf));

    const conflictTail = uploadBody.slice(successBlk.endIndex + 1);
    const conflictMatch = conflictTail.match(/^\s*else\s+if\s*\(\s*res\.conflict\s*\)\s*\{/);
    expect(conflictMatch, 'handleCloudUpload 缺少 else if (res.conflict) 分支').toBeTruthy();
    const conflictOpen = successBlk.endIndex + 1 + conflictMatch![0].lastIndexOf('{');
    const conflictBlk = extractBraceBlock(uploadBody, conflictOpen);

    const failedTail = uploadBody.slice(conflictBlk.endIndex + 1);
    const failedMatch = failedTail.match(/^\s*else\s*\{/);
    expect(failedMatch, 'handleCloudUpload 缺少 failed else 分支').toBeTruthy();
    const failedOpen = conflictBlk.endIndex + 1 + failedMatch![0].lastIndexOf('{');
    const failedBlk = extractBraceBlock(uploadBody, failedOpen);

    const callOrder = (branchBody: string) =>
      [...maskStringLiterals(branchBody).matchAll(/\b(trackVaultEvent|toast)\s*\(/g)].map((m) => m[1]);
    expect(callOrder(successBlk.body)).toEqual(['trackVaultEvent', 'toast']);
    expect(successBlk.body).toContain("trackVaultEvent('vault_sync', 'success')");
    expect(callOrder(conflictBlk.body)).toEqual(['trackVaultEvent', 'toast']);
    expect(conflictBlk.body).toContain("trackVaultEvent('vault_sync', 'conflict'");
    expect(callOrder(failedBlk.body)).toEqual(['trackVaultEvent', 'toast']);
    expect(failedBlk.body).toContain("trackVaultEvent('vault_sync', 'failed'");
  });

  it('推送成功后的复查不得再报一次 vault_status（分母会被同一个人重复计数）', () => {
    expect(dialog).toContain('trackVaultEvent(\'vault_status\'');
    expect(dialog.match(/trackVaultEvent\('vault_status'/g)).toHaveLength(1);
  });

  it('表单校验（主密码太短）不冒充业务分支：早退处没有上报', () => {
    const uploadGuard = dialog.slice(dialog.indexOf('const handleCloudUpload'), dialog.indexOf('setIsSyncingCloud(true)'));
    expect(uploadGuard).not.toContain('trackVaultEvent');
  });

  it('埋点绝不把密文或主密码放进上报参数', () => {
    for (const call of dialog.matchAll(/trackVaultEvent\(([^)]*)\)/g)) {
      expect(call[1]).not.toMatch(/payload|passphrase|encrypted|cipher/i);
    }
  });

  it('推送的 expected 只能来自唯一口径，旧的「hasCloudVault ? version : 0」不得回来', () => {
    const uploadBlock = dialog.slice(dialog.indexOf('const handleCloudUpload'), dialog.indexOf('const handleRetryStatusCheck'));
    expect(uploadBlock).toContain('resolveVaultPushPrecondition(before)');
    expect(uploadBlock).not.toContain('before.hasCloudVault ? before.version : 0');
  });

  it('被拒绝时不发写入：拒绝分支在 syncToCloudVault 之前 return', () => {
    const uploadBlock = dialog.slice(dialog.indexOf('const handleCloudUpload'), dialog.indexOf('const handleRetryStatusCheck'));
    const refusalAt = uploadBlock.indexOf("precondition.kind === 'refused'");
    const writeAt = uploadBlock.indexOf('await syncToCloudVault');
    expect(refusalAt).toBeGreaterThanOrEqual(0);
    expect(writeAt).toBeGreaterThan(refusalAt);
    expect(uploadBlock.slice(refusalAt, writeAt)).toContain('return');
  });

  it('对表结果不可信时给出具体纠正动作，并如实说明「本轮未写入云端」', () => {
    const io = readFileSync(overlayFile('src/lib/modular/home-diy-io.ts'), 'utf8');
    // 钉整段 JSX 而不是裸串：文件里的注释也写着 role="alert"，只查串会被注释顶掉
    expect(dialog).toContain('<div role="alert" className="rounded-lg border border-amber-500/35');
    expect(dialog).toContain('<span>重试对表</span>');
    // 冲突引导块保持静态 role="status"：同一个节点不得在 status/alert 之间切换（SC 4.1.3）
    expect(dialog).toContain('role="status"');
    // 三条拒绝文案都必须先说清「没写」，否则用户以为已经上云（run43/45 同一条铁律）
    for (const notice of io.matchAll(/title:\s*'([^']*本轮未写入云端)'/g)) {
      expect(notice[1]).toContain('本轮未写入云端');
    }
    expect([...io.matchAll(/title:\s*'([^']*本轮未写入云端)'/g)].length).toBe(3);
  });

  it('徽章文案来自唯一纯函数，check_failed 那一支不得断言「没有备份」', async () => {
    const { cloudVaultBadgeLabel } = await import('../src/lib/modular/vault-copy');
    expect(dialog).toContain('cloudVaultBadgeLabel(cloudVaultMeta, isCheckingCloud)');
    // 先成功得到 v3、再对表失败：徽章只能说「状态未知（上次对表 vN）」
    expect(cloudVaultBadgeLabel({ hasCloudVault: true, version: 3, code: 'check_failed' })).toBe('云端状态未知（上次对表 v3）');
    expect(cloudVaultBadgeLabel({ hasCloudVault: false, code: 'check_failed' })).not.toContain('暂无备份');
  });

  it('删除成功/本来没有 都要落 code=no_vault，否则删完反倒报「状态未知」', () => {
    const writes = dialog.match(/setCloudVaultMeta\(\{ hasCloudVault: false[^)]*\}\)/g) ?? [];
    expect(writes.length, '删除后的状态回填处数不符').toBe(2);
    for (const w of writes) {
      expect(w, `未对表就断言云端没有备份：${w}`).toContain("code: 'no_vault'");
    }
  });

  it('「云端暂无备份」这类肯定句必须排在 code=no_vault 判定之后（否则就是无条件谎报）', async () => {
    const { cloudVaultBadgeLabel } = await import('../src/lib/modular/vault-copy');
    // 用最后一个 `  return (` 定位组件根 JSX：effect 的 cleanup 里也有 `return () =>`
    const derived = dialog.slice(dialog.indexOf('const cloudVaultPresent'), dialog.lastIndexOf('  return ('));
    const gate = derived.indexOf("cloudVaultMeta.code === 'no_vault'");
    expect(gate, '未先确认「云端真的没有」就不得断言没有备份').toBeGreaterThanOrEqual(0);
    for (const m of [...derived.matchAll(/云端暂无备份/g)]) {
      expect(m.index, '「云端暂无备份」出现在 no_vault 判定之前').toBeGreaterThan(gate);
    }
    expect(cloudVaultBadgeLabel(null)).toBe('尚未与云端对表');
    expect(cloudVaultBadgeLabel({ hasCloudVault: false, code: 'check_failed' })).toContain('云端状态未知');
  });
});

describe('DIY 三处落点（源码级钉子，U-155）', () => {
  const toolbar = readFileSync(overlayFile('src/components/navigation-toolbar.tsx'), 'utf8');
  const guide = readFileSync(overlayFile('src/components/home-windows/appearance-guide-dialog.tsx'), 'utf8');
  const shortcuts = readFileSync(overlayFile('src/components/keyboard-shortcuts-dialog.tsx'), 'utf8');

  it('三处落点各有且仅有一次上报', () => {
    expect(toolbar.match(/trackDiyEvent\('diy_appearance_click'\)/g)).toHaveLength(1);
    expect(guide.match(/trackDiyEvent\('diy_open_click'\)/g)).toHaveLength(1);
    expect(shortcuts.match(/trackDiyEvent\('diy_shortcut_e'\)/g)).toHaveLength(1);
  });

  it('外观按钮先报后开：上报在 onOpenAppearanceGuide() 调用之前', () => {
    const reportAt = toolbar.indexOf("trackDiyEvent('diy_appearance_click')");
    const openAt = toolbar.indexOf('onOpenAppearanceGuide()', reportAt);
    expect(openAt).toBeGreaterThan(reportAt);
    expect(openAt - reportAt).toBeLessThan(120);
  });

  it('「开启 DIY」只在 !isEditingLayout 时计：调用写在条件内，退出不计入分子', () => {
    expect(guide).toContain("if (!isEditingLayout) trackDiyEvent('diy_open_click')");
  });

  it('Ctrl+E 分支内上报：调用落在 Ctrl+E 判定之后、toggle 之前', () => {
    const branchAt = shortcuts.indexOf("e.key.toLowerCase() === 'e'");
    const reportAt = shortcuts.indexOf("trackDiyEvent('diy_shortcut_e')", branchAt);
    const toggleAt = shortcuts.indexOf('toggleEditingLayout()', branchAt);
    expect(reportAt).toBeGreaterThan(branchAt);
    expect(reportAt).toBeLessThan(toggleAt);
  });
});

// mock 卫生（D2）：清除本文件的模块 mock 缓存，避免驻留同 worker 的后续文件
afterAll(() => {
  vi.resetModules();
});
