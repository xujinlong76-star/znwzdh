// 自 useFavorites.ts 抽出（file-line-ratchet 止增殖）：撤销恢复时刻覆盖的存储读写，行为不变。
import { readRaw, removeRaw, writeRaw } from '@/lib/browser-storage'

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

/**
 * 恢复时刻覆盖（撤销的 at 专用）。
 *
 * 为什么需要：同步 add op 的 at 默认取 f.createdAt；撤销恢复的条目在云端
 * 是一块 updated_at=删除时刻的墓碑，createdAt 一定比它旧，LWW 会把这次
 * add 直接跳过——撤销在云端活不过来，下次拉取又把本地恢复删掉。
 * 所以撤销恢复时把 at 记成撤销时刻（Date.now()），同步时优先用它；
 * 一次成功同步后清掉（已获云端确认，不再需要覆盖）。
 * 落 localStorage：刷新后同步仍要靠它，内存态不够。
 */
const RESTORE_AT_KEY = 'navhub.favorites.restore-at.v1'

/**
 * 读撤销恢复时间戳覆盖表（siteId → 恢复时刻），用于同步时的 LWW 胜负判定。
 * 读不到或格式不对返回空对象，不抛错。
 * @returns siteId 到恢复时间戳的映射
 */
export function readRestoreAtOverrides(): Record<string, number> {
  try {
    if (typeof window === 'undefined') return {}
    const raw = readRaw(RESTORE_AT_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) setOwnRecordValue(out, k, v)
    }
    return out
  } catch {
    return {}
  }
}

// 写恢复时间戳覆盖表；空表时删键
function writeRestoreAtOverrides(next: Record<string, number>): void {
  try {
    if (typeof window === 'undefined') return
    if (Object.keys(next).length === 0) removeRaw(RESTORE_AT_KEY)
    else writeRaw(RESTORE_AT_KEY, JSON.stringify(next))
  } catch {
    // 写不进去只影响「撤销后同步的 LWW 胜负」，本次会话内存态仍可用——
    // 内存态没有第二份，所以这里不留内存后备：失败即按无覆盖处理，
    // 调用方（同步）不会因此谎报成功。
  }
}

// 给一批 siteId 打上恢复时间戳覆盖
export function setRestoreAt(siteIds: string[], at: number): void {
  if (siteIds.length === 0) return
  const next = readRestoreAtOverrides()
  for (const id of siteIds) setOwnRecordValue(next, id, at)
  writeRestoreAtOverrides(next)
}

// 清掉一批 siteId 的恢复时间戳覆盖（有变化才写盘）
export function clearRestoreAt(siteIds: string[]): void {
  if (siteIds.length === 0) return
  const next = readRestoreAtOverrides()
  let changed = false
  for (const id of siteIds) {
    if (Object.hasOwn(next, id)) {
      delete next[id]
      changed = true
    }
  }
  if (changed) writeRestoreAtOverrides(next)
}

/** 仅供测试隔离（生产代码不要调用） */
export function __resetRestoreAtForTests(): void {
  try {
    if (typeof window !== 'undefined') removeRaw(RESTORE_AT_KEY)
  } catch {
    // 忽略
  }
}


