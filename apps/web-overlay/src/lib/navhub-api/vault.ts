/**
 * NavHub 中枢 API 客户端子模块：E2EE 零知识云端金库。
 *
 * 由 navhub-api.ts 按域拆分（巨型模块瘦身批二）；公开导出面由
 * ../navhub-api.ts（barrel）统一再导出，调用方 import 路径不变。
 */

import type { DegradedHandler } from '../degrade'
import { READ_TIMEOUT_MS, anonHeaders, authHeaders, degrade, getJson, hubError, hubUrl, notifyDegraded, sendJson } from './core'

/* ------------------------ E2EE 零知识云端金库 ------------------------ */

export interface CloudVaultData {
  userId: string
  payload: string
  version: number
  updatedAt: number
}

/**
 * 拉取云端金库数据：失败返回 null 并触发降级回调。
 * @param identity 匿名身份
 * @param onDegraded 降级回调
 * @returns 金库数据或 null
 */
export async function fetchCloudVault(identity: string, onDegraded?: DegradedHandler): Promise<CloudVaultData | null> {
  return degrade<CloudVaultData | null>(null, async () => {
    const data = await getJson<{ ok: boolean; vault: CloudVaultData | null }>(
      '/api/vault/sync',
      undefined,
      anonHeaders(identity),
    )
    return data.vault ?? null
  }, onDegraded)
}

/**
 * 服务端 PUT /api/vault/sync 在 409 里给的机读码。
 *
 * 两种成因的纠正动作相反，不能合并成一句「被其它设备更新」：
 *  - VAULT_CLEARED：云端那份已被清除（或在别处注销），本机版本号指向不存在的备份 → 拉取是空循环，正确动作是以 version=0 重建；
 *  - VERSION_CONFLICT：云端仍有内容且版本被推进 → 正确动作是先拉取再合并推送。
 */
type VaultConflictCode = 'VAULT_CLEARED' | 'VERSION_CONFLICT'

interface VaultSaveOutcome {
  ok: boolean
  version?: number
  updatedAt?: number
  /** 云端版本与 expectedVersion 不一致（409） */
  conflict?: boolean
  /** 409 的成因；旧中枢不给 code 时缺省，由调用方按 current 回退判别 */
  code?: VaultConflictCode
  current?: { version: number; updatedAt: number } | null
  /** 服务端原文的纠正建议（WCAG 3.3.3：知道怎么纠正就必须给出做法） */
  hint?: string
  error?: string
}

/**
 * 推送金库密文。
 *
 * expectedVersion 为空时保持旧行为（无条件覆盖）；带上时只有云端仍是该版本才写入，
 * 否则返回 conflict —— 多端同时编辑时，覆盖别人的密文等于静默丢数据。
 */
export async function saveCloudVault(
  identity: string,
  payload: string,
  expectedVersion?: number,
  onDegraded?: DegradedHandler,
): Promise<VaultSaveOutcome> {
  try {
    const body: Record<string, unknown> = { payload }
    if (typeof expectedVersion === 'number') body.version = expectedVersion
    const res = await fetch(hubUrl('/api/vault/sync'), {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...authHeaders(), ...anonHeaders(identity) },
      body: JSON.stringify(body),
      signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(READ_TIMEOUT_MS)
        : undefined,
    })
    const text = await res.text()
    const parsed = (text ? JSON.parse(text) : {}) as Record<string, unknown>
    if (res.status === 409) {
      const rawCode = typeof parsed.code === 'string' ? parsed.code : undefined
      return {
        ok: false,
        conflict: true,
        // 只认这两个字面量：中枢将来新增码时宁可退回「按 current 判别」，
        // 也不能把未知原因硬塞进已知话术分支。
        code: rawCode === 'VAULT_CLEARED' || rawCode === 'VERSION_CONFLICT' ? rawCode : undefined,
        current: (parsed.current as { version: number; updatedAt: number } | null | undefined) ?? null,
        hint: typeof parsed.hint === 'string' ? parsed.hint : undefined,
        // B1 后 error 为机器码（VAULT_CLEARED / VERSION_CONFLICT），人话在 message 里。
        error:
          typeof parsed.message === 'string' && parsed.message.trim()
            ? parsed.message
            : typeof parsed.error === 'string' && parsed.error.trim()
              ? parsed.error
              : '云端金库版本冲突',
      }
    }
    if (!res.ok) throw hubError(res.status, typeof parsed.error === 'string' ? parsed.error : undefined)
    return {
      ok: true,
      version: typeof parsed.version === 'number' ? parsed.version : undefined,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : undefined,
    }
  } catch (error) {
    notifyDegraded(onDegraded, error)
    return { ok: false, error: error instanceof Error ? error.message : '云端金库同步失败' }
  }
}

/**
 * 删除云端金库的回执。
 *
 * 服务端（DELETE /api/vault/sync）已经区分「真删掉一份」与「云端本来就没有」，
 * 旧实现把任何 2xx 一律折成 true，于是 UI 能对从未存在过的备份宣称「已删除」——
 * 用户会以为自己拥有一份其实没有的备份。这里把事实原样穿上来。
 */
type CloudVaultDeleteOutcome =
  | { ok: true; deleted: boolean }
  | { ok: false; status?: number; error: string }

/**
 * 删除云端金库：成功返回是否真的删掉；失败返回错误信息与状态码。
 * @param identity 匿名身份
 * @param onDegraded 降级回调
 * @returns 删除结果
 */
export async function deleteCloudVault(
  identity: string,
  onDegraded?: DegradedHandler,
): Promise<CloudVaultDeleteOutcome> {
  try {
    const body = await sendJson<{ ok?: boolean; deleted?: boolean }>(
      '/api/vault/sync',
      'DELETE',
      undefined,
      undefined,
      anonHeaders(identity),
    )
    return { ok: true, deleted: body.deleted === true }
  } catch (error) {
    notifyDegraded(onDegraded, error)
    const status = (error as { status?: number })?.status
    return {
      ok: false,
      status,
      error: error instanceof Error ? error.message : '删除云端金库失败',
    }
  }
}
