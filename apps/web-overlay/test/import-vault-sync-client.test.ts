import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fetchImportVaultEnvelope,
  saveImportVaultEnvelope,
  type ImportVaultEnvelope,
} from '../src/lib/navhub-api'

/**
 * import-sync 前端 client：fetch 桩，不碰真网。
 * 锁：POST/GET 的方法与路径、身份头、409 两码分流、413 超限分流、404 已清除分流。
 */

const ENVELOPE = {
  version: 2,
  cipherTextBase64: 'QUJD',
  ivHex: '00112233445566778899aabb',
  itemCount: 3,
  updatedAt: 1700000000000,
  dekAlg: 'AES-256-GCM',
  kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000 },
  wrappedDek: {
    password: { saltHex: '00112233445566778899aabbccddeeff', ivHex: '00112233445566778899aabb', cipherTextBase64: 'QUJD' },
    recovery: { saltHex: 'ffeeddccbbaa99887766554433221100', ivHex: '00112233445566778899aabb', cipherTextBase64: 'REVG' },
  },
} as unknown as ImportVaultEnvelope

function stubFetch(status: number, body: unknown) {
  const calls: Array<{ url: unknown; init: unknown }> = []
  const fetchMock = vi.fn(async (url: unknown, init: unknown) => {
    calls.push({ url, init })
    return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) }
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls, fetchMock }
}

describe('saveImportVaultEnvelope', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('POST 成功：方法/路径/身份头/expectedRevision 正确，回 revision', async () => {
    const { calls } = stubFetch(200, { ok: true, revision: 5, updatedAt: 1700000000001, envelopeVersion: 2 })
    const out = await saveImportVaultEnvelope('anon-x', ENVELOPE, 4)
    expect(out).toMatchObject({ ok: true, revision: 5, envelopeVersion: 2 })
    expect(calls).toHaveLength(1)
    const init = calls[0]!.init as { method: string; headers: Record<string, string>; body: string }
    expect(init.method).toBe('POST')
    expect(String(calls[0]!.url)).toContain('/api/hub/vault/import-sync')
    expect(init.headers['X-Navhub-Anon-Id']).toBe('anon-x')
    expect(JSON.parse(init.body)).toMatchObject({ expectedRevision: 4, envelope: { itemCount: 3 } })
  })

  it('409 IMPORT_VERSION_CONFLICT：conflict + current + conflictSnapshotId 原样穿上来', async () => {
    stubFetch(409, {
      error: '版本冲突：云端导入信封已被其它设备更新',
      code: 'IMPORT_VERSION_CONFLICT',
      current: { revision: 3, envelopeVersion: 2, envelope: ENVELOPE, updatedAt: 1, deletedAt: null },
      conflictSnapshotId: 'snap-1',
      hint: '请先用返回的 current.envelope 与本机合并',
    })
    const out = await saveImportVaultEnvelope('anon-x', ENVELOPE, 1)
    expect(out).toMatchObject({ ok: false, conflict: true, code: 'IMPORT_VERSION_CONFLICT', conflictSnapshotId: 'snap-1' })
    expect(out.current?.revision).toBe(3)
    expect(out.current?.envelope.itemCount).toBe(3)
  })

  it('409 IMPORT_VAULT_CLEARED：conflict + current null，不编快照 id', async () => {
    stubFetch(409, {
      error: '云端导入信封已被清除',
      code: 'IMPORT_VAULT_CLEARED',
      current: null,
      hint: '请以 expectedRevision=0 重建',
    })
    const out = await saveImportVaultEnvelope('anon-x', ENVELOPE, 3)
    expect(out).toMatchObject({ ok: false, conflict: true, code: 'IMPORT_VAULT_CLEARED', current: null })
    expect(out.conflictSnapshotId).toBeUndefined()
  })

  it('413 超限：tooLarge + limitBytes/sizeBytes，不说成通用失败', async () => {
    stubFetch(413, {
      error: '导入信封超过 512KB 上限',
      code: 'PAYLOAD_TOO_LARGE',
      limitBytes: 524288,
      sizeBytes: 600000,
      hint: '请分片同步',
    })
    const out = await saveImportVaultEnvelope('anon-x', ENVELOPE)
    expect(out).toMatchObject({ ok: false, tooLarge: true, limitBytes: 524288, sizeBytes: 600000 })
  })
})

describe('fetchImportVaultEnvelope', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('GET 成功：回信封 + revision', async () => {
    const { calls } = stubFetch(200, { ok: true, envelope: ENVELOPE, revision: 2, envelopeVersion: 2, updatedAt: 5 })
    const out = await fetchImportVaultEnvelope('anon-x')
    expect(out).toMatchObject({ ok: true, revision: 2, envelopeVersion: 2 })
    if (out.ok) expect(out.envelope.itemCount).toBe(3)
    const init = calls[0]!.init as { method?: string }
    expect(init.method).toBeUndefined()
    expect(String(calls[0]!.url)).toContain('/api/hub/vault/import-sync')
  })

  it('GET 404：cleared=true + 墓碑 revision，不是网络失败', async () => {
    stubFetch(404, { error: '云端导入信封已被清除', code: 'IMPORT_VAULT_CLEARED', current: null, revision: 2 })
    const out = await fetchImportVaultEnvelope('anon-x')
    expect(out).toMatchObject({ ok: false, cleared: true, revision: 2 })
  })

  it('网络抛错：cleared=false，降级回调被通知', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('net down') }))
    const seen: unknown[] = []
    const out = await fetchImportVaultEnvelope('anon-x', (e) => { seen.push(e) })
    expect(out).toMatchObject({ ok: false, cleared: false })
    expect(seen).toHaveLength(1)
  })
})
