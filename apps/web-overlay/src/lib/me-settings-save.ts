'use client'

/**
 * 设置保存的「Save-then-Verify」内核（T1 抽取）。
 *
 * 此前同一套「PATCH 云端 → 本地回写 → verifySettingsConsistency → 修复回写」
 * 在 use-me-settings.patch 与 me-view.togglePersonalization 各维护一份；
 * 抽到这里后两条路径共用同一实现，notice 文案也只留一份。
 */
import {
  normalizeUserSettings,
  verifySettingsConsistency,
  writeLocalUserSettings,
  type UserSettingsModel,
  type UserSettingsPatch,
} from '@/lib/user-settings'
import { readUserPreferences } from '@/lib/user-preferences'
import { trackSettingsHandoffEvent } from '@/lib/navhub-api/governance';

interface SettingsSaveResult {
  finalSettings: UserSettingsModel
  /** 保存后的自检结论（成功路径必有） */
  notice: string
  /**
   * 本次 PATCH 的云端回包是否因「飞行途中本机已有更新的写盘」而跳过写回。
   * 只在传了 baseUpdatedAt 且守卫触发时为 true；调用方（水合）据此决定
   * 是否把最新本机值再交一次修回云端。不用回包后重读 updatedAt 来判断——
   * 本次上传自己的写回也会打上新 updatedAt，会误判成「用户切换过」。
   */
  staleWriteBackSkipped?: boolean
}

/**
 * 登录后首次读取时，是否先把本机这一份交上去。
 *
 * `updatedAt === 0` 是服务端既有契约（user_settings 无行时 getUserSettings 返回 0，
 * 见 packages/store/src/repository/settings.ts:149-156），代表「云端还没有你的设置」；
 * 此时若本机在匿名期存过设置，就必须先上云，
 * 否则云端默认值会把本机设置静默冲掉，界面上「登录后同步到云端」的承诺也落空。
 */

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export function shouldUploadLocalSettingsFirst(
  cloud: Pick<UserSettingsModel, 'updatedAt'>,
  local: Pick<UserSettingsModel, 'updatedAt'>,
): boolean {
  return cloud.updatedAt === 0 && local.updatedAt > 0
}

/**
 * 会话探活失败时设置页的降级提示（桌面深测 2026-12-12）。
 *
 * 探活失败 ≠ 设置不可用：本机设置始终可读可写，钩子降级为本机匿名态并
 * 常驻这条提示，而不是整页 error 把设置锁死。网络类失败点名「网络不可用」，
 * 其余（HTTP / 解析）只说登录状态暂时无法确认；两条都必须说清「改动先保
 * 存在本机、登录恢复后自动同步」，否则用户不敢改。文案只留这一份，钩子
 * 只负责把探活结果翻译成 networkFailure 布尔。
 * @param networkFailure 探活是否因网络不通失败（isNetworkSessionFailure）
 * @returns 降级态常驻提示文案
 */
export function settingsProbeFailureNotice(networkFailure: boolean): string {
  return networkFailure
    ? '网络不可用，登录状态暂时无法确认：当前改动先保存在本机，恢复后登录会自动同步到云端。'
    : '登录状态暂时无法确认：当前改动先保存在本机，确认登录后会自动同步到云端。'
}

export const SETTINGS_HANDOFF_NOTICE = '已把你在本机保存的偏好同步到云端，换设备登录后会跟随。'
export const SETTINGS_HANDOFF_ERROR = '云端还没有你的设置，本机这一份没能同步上去，暂时只在这台设备生效。'

type SettingsHandoff = 'none' | 'uploaded' | 'upload_failed'

interface SettingsHydration {
  /** 交接成功＝云端回读值；失败＝本机快照（原样保留）；无交接＝云端值（已落本机） */
  settings: UserSettingsModel
  handoff: SettingsHandoff
  notice: string | null
  error: string | null
}

/**
 * 比较两份设置的“内容”（除 updatedAt 外）是否一致。
 *
 * 修补自身的回包写回也会打上新 updatedAt，所以循环修补的“是否又被改过”
 * 不能按时间戳比（会误判成用户又切换了而空转），只能按内容比。
 */
function settingsContentEquals(a: UserSettingsModel, b: UserSettingsModel): boolean {
  const strip = (s: UserSettingsModel): Record<string, unknown> => {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(s)) if (k !== 'updatedAt') setOwnRecordValue(out, k, v)
    return out
  }
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b))
}

/**
 * 把「云端读回来的设置」落到本机之前的唯一口径。
 *
 * 之前这段判定只在 /me/settings 的 load 里，而 /me、/me/account、/me/plugins
 * 共用的概览钩子无条件 `writeLocalUserSettings(云端值)`：`user_settings` 无行时
 * 云端返回的是默认值，于是「登录后第一次打开概览页」就把匿名期攒下的偏好冲掉，
 * 并且 writeLocalUserSettings 顺手打上 updatedAt=now（user-settings.ts:271），
 * 连「本机存过真实偏好」这个判断依据一起抹掉 —— 设置页那句修复也就跟着失效了。
 * 判定、文案与埋点只留这一份，任何消费云端设置的入口都走它。
 */
export async function hydrateSettingsFromCloud(
  cloud: UserSettingsModel,
  localSnapshot: UserSettingsModel,
): Promise<SettingsHydration> {
  if (!shouldUploadLocalSettingsFirst(cloud, localSnapshot)) {
    return { settings: writeLocalUserSettings(cloud), handoff: 'none', notice: null, error: null }
  }
  try {
    // 上交前重读一次 updatedAt（密度竞态收紧，2026-12-01 探针复现）：
    // 调用方检查通过后、PATCH 发出前这段窗口里用户若已切换，本机
    // updatedAt 已前进——旧快照不再上交（切换的 setDensity 自己会把
    // 新值 PATCH 上云），避免迟到的旧快照覆盖新值。
    const freshBeforeUpload = readUserPreferences()
    if (freshBeforeUpload.updatedAt !== localSnapshot.updatedAt) {
      return { settings: freshBeforeUpload, handoff: 'none', notice: null, error: null }
    }
    const migrated = await saveSettingsPatchToCloud(localSnapshot, {
      baseUpdatedAt: localSnapshot.updatedAt,
    })
    // PATCH 飞行途中用户若切换，本机 updatedAt 已前进，回包写回已被
    // baseUpdatedAt 守卫拦住（本机仍是新值），但迟到的旧快照已落云端
    // （盖掉了切换的新值）——把最新本机值再交一次修回云端，否则下次
    // 挂载云端旧值还会把本机打回去。以守卫信号为准，不重读 updatedAt
    // 判断（本次上传自己的写回也会打新时间戳，会误判）。
    if (migrated.staleWriteBackSkipped) {
      // 循环修补（残余窗口收尾，2026-12-01 repair-race 探针复现）：
      // 修补 PATCH 飞行途中用户若又切换，修补体已是切换前的值；若它比切换
      // 的 PATCH 更晚落盘，云端会被打回切换前的值（本机仍是新值，下次挂载
      // 云端旧值还会把本机打回去）。修补返回后重读本机：内容与刚发出的修
      // 补体不一致，就按最新本机值再修一次，直到一致或达到上限（3 次）。
      // 上限是防御性的：正常一次修补即收敛；上限到仍以最后一次修补为准，
      // 不抛错（切换本身已生效，云端由下次水合继续补齐）。
      let sent = readUserPreferences()
      let repaired = await saveSettingsPatchToCloud(sent, {
        baseUpdatedAt: sent.updatedAt,
      })
      for (let attempt = 0; attempt < 3; attempt++) {
        const fresh = readUserPreferences()
        if (settingsContentEquals(fresh, sent)) break
        sent = fresh
        repaired = await saveSettingsPatchToCloud(sent, {
          baseUpdatedAt: sent.updatedAt,
        })
      }
      trackSettingsHandoffEvent('success')
      return { settings: repaired.finalSettings, handoff: 'uploaded', notice: SETTINGS_HANDOFF_NOTICE, error: null }
    }
    trackSettingsHandoffEvent('success')
    return { settings: migrated.finalSettings, handoff: 'uploaded', notice: SETTINGS_HANDOFF_NOTICE, error: null }
  } catch (err) {
    // 失败绝不用云端默认值覆盖本机：这一份还是用户唯一的副本
    trackSettingsHandoffEvent('failed', err instanceof TypeError ? 'network_unavailable' : 'hub_error')
    return { settings: localSnapshot, handoff: 'upload_failed', notice: null, error: SETTINGS_HANDOFF_ERROR }
  }
}

/**
 * 云端路径：PATCH /api/me/settings → 回读校验。失败抛错（网络 / 非 2xx）。
 *
 * `opts.baseUpdatedAt`（仅水合上交传）：本次 PATCH 所基于的本机快照版本。
 * 回包写回前重读本机 updatedAt——PATCH 飞行途中本机若被改过（updatedAt
 * 已前进到 base 之后），这份回包就是旧快照，不拿它覆盖本机新值；
 * 调用方（水合）随后会把最新本机值再交一次修回云端。不传 base 的调用
 * （设置页 / 天气等用户主动保存，patch 本身就是最新意图）保持原行为。
 */
export async function saveSettingsPatchToCloud(
  patch: UserSettingsPatch,
  opts?: { baseUpdatedAt?: number },
): Promise<SettingsSaveResult> {
  const res = await fetch('/api/me/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
    cache: 'no-store',
  })
  if (!res.ok) { /* 响应体无需读取：释放 keep-alive 连接，避免 networkidle 卡死；取消失败说明连接已断开，可忽略 */
          void res.body?.cancel().catch(() => { /* 连接已断开，无需处理 */ }); throw new Error('设置保存失败') }
  const data = (await res.json()) as { settings?: unknown }
  const cloudSettings = (data.settings ?? {}) as Partial<UserSettingsModel>
  if (opts?.baseUpdatedAt !== undefined) {
    const localNow = readUserPreferences()
    if (localNow.updatedAt > opts.baseUpdatedAt) {
      return { finalSettings: localNow, notice: '本机已有更新的偏好，云端回包未覆盖本机', staleWriteBackSkipped: true }
    }
  }
  const localWritten = writeLocalUserSettings(normalizeUserSettings(cloudSettings))
  const check = verifySettingsConsistency(patch, cloudSettings, localWritten)
  const finalSettings = check.verified ? localWritten : writeLocalUserSettings(check.repairedSettings)
  return {
    finalSettings,
    staleWriteBackSkipped: false,
    notice: check.verified
      ? '已保存并通过云端与本机一致性自检'
      : `已自动修复 ${check.mismatchedKeys.length} 项缓存偏差并完成同步`,
  }
}

/** 本机路径（匿名身份）：写入 + 完整性自检，不发请求。 */
export function saveSettingsPatchLocal(patch: UserSettingsPatch): SettingsSaveResult {
  const localWritten = writeLocalUserSettings(patch)
  const check = verifySettingsConsistency(patch, localWritten, localWritten)
  const finalSettings = check.verified ? localWritten : writeLocalUserSettings(check.repairedSettings)
  return { finalSettings, notice: '已保存至本机并通过完整性自检' }
}
