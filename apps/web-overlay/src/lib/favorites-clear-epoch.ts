/**
 * 收藏 clear_epoch 客户端代际状态（198 契约 5，客户端②）。
 *
 * 服务端①：清除云端收藏（DELETE /api/favorites、prune favorites 域、
 * 注销）时 epoch+1；sync 请求带旧 epoch 的 ops 整批拒绝，响应恒带
 * 当前 clearEpoch / epochRejected。本模块管客户端一侧：
 *
 * - 按 identity 持久化「已见 epoch」，与 sync cursor 同存储域
 *   （navhub.favorites.sync.v1.<identity> 是游标，
 *    navhub.favorites.sync.v1.<identity>.clearEpoch 是已见代际）；
 * - 已见 epoch 只增不减（服务端回退/旧响应不得把代际写小，
 *   否则下次 sync 又会拿旧代际推脏）；
 * - 响应 epoch > 已见 = 收藏已在其它设备被清除：调用方必须丢弃
 *   outbox/脏集合/冲突队列、清本地收藏与文件夹、cursor 归零全量拉，
 *   绝不把本地旧条目自动重推（重推即清除回灌复活）。
 */
import { readRaw, writeRaw } from './browser-storage'

/** 已见 epoch 存储键（与 sync cursor 同域、按 identity 隔离） */
export function clearEpochStorageKey(identity: string): string {
  return 'navhub.favorites.sync.v1.' + identity + '.clearEpoch'
}

/** 读已见 epoch：从未见过/读不到/坏值一律 0（= 从未清除的代际，服务端按此校验） */
export function readSeenClearEpoch(identity: string): number {
  if (!identity) return 0
  try {
    const n = Number(readRaw(clearEpochStorageKey(identity)))
    return Number.isInteger(n) && n > 0 ? n : 0
  } catch {
    return 0
  }
}

/**
 * 写已见 epoch（只增不减）：返回实际落盘的代际。
 * 写不进存储不抛错——下次 sync 响应 epoch 仍大于已见，会再走一遍
 * 重置收敛（幂等），不会把旧条目推上去（服务端整批拒绝兜底）。
 */
export function writeSeenClearEpoch(identity: string, epoch: number): number {
  if (!identity || !Number.isInteger(epoch) || epoch <= 0) return readSeenClearEpoch(identity)
  const next = Math.max(readSeenClearEpoch(identity), epoch)
  try {
    writeRaw(clearEpochStorageKey(identity), String(next))
  } catch {
    /* 见上：重置收敛幂等，写失败不阻断 */
  }
  return next
}

/** 响应 epoch 是否意味着「其它设备已清除、本机必须重置收敛」 */
export function epochResetNeeded(seenEpoch: number, responseEpoch: unknown): responseEpoch is number {
  return typeof responseEpoch === 'number' && Number.isInteger(responseEpoch) && responseEpoch > seenEpoch
}

/**
 * 清除云端收藏的确认文案（198 §3 四档之「清云端收藏」）。
 * 必须含两要点：「其它设备」（下次联网自动变空、离线改动不会再传上来，
 * 旧版本设备只读收敛）与「不可恢复/先导出」。
 */
export const FAVORITES_CLEAR_CLOUD_COPY =
  '清空云端全部收藏与收藏夹：其它设备下次联网会自动变空，离线期间的改动不会再传上来；' +
  '旧版本设备清除后只能只读收敛、不能再推送收藏，直到升级。此操作不可恢复，' +
  '建议先导出备份（JSON / 书签 HTML）再清除。本机缓存会一并清除。'

/** prune 收藏域文案（/me/data 按域清理，与上同口径） */
export const FAVORITES_PRUNE_COPY =
  '清除云端全部收藏与收藏夹：其它设备下次联网会自动变空，离线期间的改动不会再传上来；' +
  '旧版本设备清除后只能只读收敛。此操作不可恢复，建议先导出备份再清理。'

/**
 * 本机察觉代际变化时的明示通知（198 §3 旧设备被拒文案）：
 * 说明收藏已在其它设备清除、本机离线改动未上传，不静默消失。
 */
export function describeClearEpochResetNotice(epochRejected?: number): string {
  const rejected =
    typeof epochRejected === 'number' && epochRejected > 0
      ? `本机 ${epochRejected} 条离线改动未上传，已丢弃；`
      : '本机离线改动未上传；'
  return (
    `收藏已在其它设备清除，${rejected}` +
    '本地收藏已与云端保持一致。如需保留旧收藏，请先导出备份后再重新收藏。'
  )
}
