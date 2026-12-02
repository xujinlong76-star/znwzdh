'use client'

/**
 * 收藏云端同步引擎（2026-12-02 19:22 轮 W7 从 `hooks/useFavorites.ts` 拆出，方案 A）。
 *
 * 为什么拆出来：`useFavorites.ts` 经 FavoriteButton 进首页首屏 chunk；同步引擎
 * （游标、批量同步、增量合并、回包守卫）只在登录后真正触发同步时才需要。
 * 11-24 定基线后功能增长 +74,098 B 吃光 headroom，PR #285 收藏迁移批 +4,696 B
 * 是压垮 1,486,848 B 预算的最后一根稻草——把引擎移出首屏是真优化（不动预算文件）。
 *
 * 加载方式：首屏模块 `hooks/useFavorites.ts` 只留一个 dynamic import 包装
 * `syncFavoritesToCloud()`；引擎 chunk 在首次调用同步时才下载。匿名用户永不下载。
 *
 * 边界（拆分后仍成立的约定）：
 * - 同步语义零改动：ops 生成、脏集合口径、LWW 的 at 口径、回包守卫、游标只在
 *   全成功后推进、匿名逐条首条失败即 break——本文件内容为原文搬移。
 * - 共享原语仍在 `useFavorites.ts`：`loadLocal`、脏标记（`readDirty` /
 *   `markDirty` / `clearDirty` / `dirtyKeyEverWritten`）、恢复时刻覆盖
 *   （`readRestoreAtOverrides` / `clearRestoreAt`）、同步状态写
 *   （`writeSyncStatus`）、游标键（`SYNC_CURSOR_PREFIX`）——引擎从那里导入，
 *   单例语义不变（同一 ES 模块实例）。
 * - `applyFavoriteDelta` 与 `syncFavoritesToCloud` 的调用方：`/favorites` 页与
 *   `data-safety-card` 仍从 `@/hooks/useFavorites` 导入（懒加载包装）；测试直接
 *   从本模块导入 `applyFavoriteDelta`。
 */

import {
  addFavorite,
  listFavorites,
  removeFavorite,
  syncFavoritesBatch,
  type FavoriteSyncOp,
  type HubFavorite,
  type HubFavoriteFolder,
  type HubFavoriteSyncItem,
  type HubFavoritesSyncPayload,
} from '@/lib/navhub-api'
import { describeDegrade } from '@/lib/degrade'
import {
  mergeCloudFavorites,
  mergeCloudRows,
  fillLocalGaps,
  type CloudFavoriteLike,
} from '@/lib/favorites-merge'
import { getIdentity } from '@/lib/identity'
import { resolveMovedSiteIdById } from '@/lib/favorites-live-resolve'
import {
  SYNC_CURSOR_PREFIX,
  clearDirty,
  clearRestoreAt,
  dirtyKeyEverWritten,
  loadLocal,
  markDirty,
  readDirty,
  readRestoreAtOverrides,
  writeSyncStatus,
  type LocalFavorite,
} from '@/hooks/useFavorites'

/** 批量同步有限重试：只对可重试错误退避（300ms / 900ms），404 之类不重试 */
async function syncBatchWithRetry(
  ops: FavoriteSyncOp[],
  since: number,
  onFail: (error: unknown) => void,
): Promise<HubFavoritesSyncPayload | null> {
  let retryable = false
  const mark = (error: unknown) => {
    onFail(error)
    retryable = describeDegrade(error, '云端收藏').retryable
  }
  const first = await syncFavoritesBatch(ops, since, mark)
  if (first) return first
  for (const delay of [300, 900]) {
    if (!retryable) return null
    await new Promise((resolve) => setTimeout(resolve, delay))
    const retried = await syncFavoritesBatch(ops, since, mark)
    if (retried) return retried
  }
  return null
}

function readSyncCursor(identity: string): number {
  try {
    const raw = window.localStorage.getItem(SYNC_CURSOR_PREFIX + identity)
    const n = Number(raw)
    return Number.isFinite(n) && n > 0 ? n : 0
  } catch {
    // 读不到游标就按 0（全量）处理：宁可多拉一次全集，也不能跳过增量
    return 0
  }
}

function writeSyncCursor(identity: string, version: number): void {
  if (!(version > 0)) return
  try {
    window.localStorage.setItem(SYNC_CURSOR_PREFIX + identity, String(version))
  } catch {
    // 写不进游标不影响本次结果，只是下次仍走全量（全量是幂等的）
  }
}

/**
 * 把本地行转成云端行形态，供同批重复 delta 合并时复用 mergeCloudRows。
 * 本地 only 字段（quickPrefix/templateUrl/分流/lastOpenedAt）不在云端行里，
 * 合并时由 mergeCloudRows 的 cached spread 保留。
 * site 故意写 null：本地快照只是展示回退（已由 cached 参数兜底），不能冒充
 * 云端站点快照去抢展示字段——否则上一个 delta 的旧站快照会压住本行的新站快照。
 * updatedAt 故意不带（S3，2026-12-01 17:22 轮）：本地行的 updatedAt 是本机
 * Date.now() 写入的，本机时钟偏快时会比云端新值还“新”，在 pickWinner 水位
 * 比较里压住云端新值、静默丢改动。去掉后 waterlineOf 回退到 createdAt，
 * 云端行几乎总赢；输出行的 updatedAt 仍由 mergeCloudRows 的
 * winner.updatedAt ?? cached.updatedAt 回退链保留，不洗水位。
 * ops 的 at 不动（U-371 既定语义，服务端 LWW 靠它）。
 */
function toCloudRow(item: LocalFavorite): CloudFavoriteLike {
  return {
    siteId: item.siteId,
    folderId: item.folderId ?? null,
    note: item.note ?? null,
    tags: item.tags ?? null,
    createdAt: item.createdAt,
    site: null,
  }
}

/**
 * 增量应用（M1）：服务端返回「自 since 以来变化的行，含墓碑」。
 *
 * 与 mergeCloudFavorites 的关键差别：后者是「云端全集覆盖本地」，用在增量上
 * 会把本地尚未推送的条目误删。这里只按 siteId upsert / delete，绝不整体替换。
 * 落本地走白名单字段：墓碑行残留的 note/folderId 是删除前的旧值，不能写回。
 *
 * 下线迁移去重（2026-11-30 19:22 轮）：增量行与本地行一律按 canonical siteId
 * 归一（resolveMovedSiteIdById）再 upsert / delete，否则多设备同步后同一站
 * 在本地出现新旧两行。同一批次里同一 canonical id 出现两次 add（多分片拼接
 * 会把同一行的两个版本拼进来）时按 mergeCloudRows 合并，不产第二行。
 * 墓碑按 canonical id 删，但已迁移旧 id 的墓碑有保护（P0，见下）：
 * 只有同批里同时有该 canonical id 的墓碑时才删本地行，否则忽略——
 * 迁移清理只推 remove(旧 id)，真删除一定同时带 canonical 墓碑。
 */
export function applyFavoriteDelta(
  local: LocalFavorite[],
  delta: HubFavoriteSyncItem[],
): LocalFavorite[] {
  // 本地索引按 canonical id 建键（与 mergeCloudFavorites 同口径）：本地仍存
  // 旧 id 的行也能被云端新 id 的增量/墓碑命中。本地自身新旧两行并存时以旧 id
  // 行为底（它的字段最需要迁移保护），新行只填空。
  const map = new Map<string, LocalFavorite>()
  for (const item of local) {
    const key = resolveMovedSiteIdById(item.siteId)
    const prev = map.get(key)
    if (!prev) {
      map.set(key, item)
      continue
    }
    const prevMigrated = resolveMovedSiteIdById(prev.siteId) !== prev.siteId
    const itemMigrated = resolveMovedSiteIdById(item.siteId) !== item.siteId
    map.set(
      key,
      itemMigrated && !prevMigrated ? fillLocalGaps(item, prev) : fillLocalGaps(prev, item),
    )
  }
  // 本批次内由 delta 行新建/改写过的 canonical id；同批再次出现时走合并而非覆盖。
  const fresh = new Map<string, LocalFavorite>()
  const touchedByDelta = new Set<string>()
  // P0 迁移保护（2026-12-01 16:22 轮）：先算出本批里哪些 canonical id 收到
  // 了「直接落在 canonical id 上」的墓碑。已迁移旧 id 的墓碑只有在同批
  // 也有该 canonical id 的墓碑时才代表真删除——真删除的写路径一定同时推
  // remove(旧 id)+remove(canonical)（本地无 canonical 行时）或只推
  // remove(canonical)（本地只有新行时）；迁移清理永远只推 remove(旧 id)。
  // 否则（只有旧 id 墓碑）必须忽略：发起设备推 add(NEW)+remove(OLD) 后，
  // 另一台设备的增量游标常常只拉到 OLD 墓碑（add 的 updated_at 太旧被
  // 游标滤掉），按 canonical 删本地行会让收藏在该设备上永久消失。
  // 「只删旧 id 行本身」在本函数里没有可删对象：本地 map 按 canonical id
  // 建键，旧 id 行与新 id 行是同一条目，删条目就是删收藏——所以直接忽略。
  const canonicalTombstoned = new Set<string>()
  for (const remote of delta) {
    if (remote.deletedAt != null && resolveMovedSiteIdById(remote.siteId) === remote.siteId) {
      canonicalTombstoned.add(remote.siteId)
    }
  }
  for (const remote of delta) {
    const canonicalId = resolveMovedSiteIdById(remote.siteId)
    if (remote.deletedAt != null) {
      // P0：已迁移旧 id 的墓碑、同批又没有 canonical 墓碑 → 迁移清理，
      // 不是删除，忽略（依据见上面 canonicalTombstoned 的注释）。
      if (canonicalId !== remote.siteId && !canonicalTombstoned.has(canonicalId)) continue
      map.delete(canonicalId)
      fresh.delete(canonicalId)
      touchedByDelta.delete(canonicalId)
      continue
    }
    const cached = map.get(canonicalId) ?? fresh.get(canonicalId)
    if (cached && touchedByDelta.has(canonicalId)) {
      const merged = mergeCloudRows(canonicalId, [toCloudRow(cached), remote], cached)
      if (merged) {
        if (map.has(canonicalId)) map.set(canonicalId, merged)
        else fresh.set(canonicalId, merged)
      }
      continue
    }
    const href = remote.site?.url ?? cached?.href ?? ''
    // 站点已被硬删除且本地也没有展示信息：无法渲染，跳过
    if (!href) continue
    const next: LocalFavorite = {
      ...(cached ?? { siteId: canonicalId }),
      siteId: canonicalId,
      title: remote.site?.title ?? cached?.title ?? canonicalId,
      href,
      icon: cached?.icon,
      description: remote.site?.description ?? cached?.description,
      note: remote.note ?? undefined,
      tags: remote.tags ?? undefined,
      folderId: remote.folderId,
      createdAt: remote.createdAt || cached?.createdAt || Date.now(),
      // U-371：云端行的更新时刻带回本地（增量覆盖后它就是本条的水位）；
      // 云端没给时保留本地值，别回退到 createdAt 把水位洗旧。
      updatedAt: remote.updatedAt ?? cached?.updatedAt ?? cached?.createdAt,
    }
    if (cached) map.set(canonicalId, next)
    else fresh.set(canonicalId, next)
    touchedByDelta.add(canonicalId)
  }
  return fresh.size > 0 ? [...fresh.values(), ...map.values()] : [...map.values()]
}

/**
 * 登录后调用一次：把本地**变更过、云端还没确认**的收藏推到云端（M1 三期起只推
 * 脏条目，不再重发全量），再拉回云端增量/全集。成员集合最终以云端为准——否则
 * 其它设备删掉的收藏会被本机缓存复活。
 *
 * 返回值刻意不是「数组或 null」——那让调用方无法区分两件事：
 *   - 云端**确实**没有收藏（空数组，正常）
 *   - 根本没同步成功（浏览器里的收藏还没上去，用户以为已经在云端了）
 * 旧实现两者都返回 `[]`/`null` 且**完全静默**，于是：
 *   1. 中枢不可达时仍会为**每一条**本地收藏各发一次请求，每次都要等满超时
 *      （收藏 30 个站 + 中枢已停 = 页面卡在「同步」状态十几分钟，毫无提示）；
 *   2. 用户换设备登录发现收藏全没了 —— 才意识到从没同步成功过。
 *
 * 因此这里：首条推送失败即中止（同一时刻的中枢故障是共因，继续推只是重复等待），
 * 并把「同步了几条 / 失败原因 / 值不值得重试」如实交回调用方。
 */
export interface CloudSyncResult {
  /** 整条链路没有出错 */
  ok: boolean
  /** 本机收藏条数 */
  localCount: number
  /** 本次实际提交到云端的 ops 数（M1 三期起只推脏条目：0 = 纯拉取） */
  pushed: number
  /** U-371：服务端确认应用的 ops 数（applied + skipped = pushed） */
  applied: number
  /** U-371：被另一台设备的更新版本覆盖、LWW 跳过的 ops 数 */
  skipped: number
  /** U-371：服务端截断超长备注的条数（客户端类型此前未声明该字段） */
  truncatedNotes: number
  /** 合并后的云端收藏；**失败时为 null**（空数组表示云端确实没有收藏） */
  cloud: HubFavorite[] | null
  /** 云端收藏夹；失败时为 null（与 cloud 同生命周期，页面无需再发一次请求） */
  cloudFolders: HubFavoriteFolder[] | null
  /** 失败原因（可直接渲染）；ok 时为 undefined */
  error?: string
  /** 是否值得给用户一个「重试」 */
  retryable: boolean
  /**
   * 已算好的「本地应变成什么」。页面必须用它 replaceAll，而不是自己再跑一次
   * mergeCloudFavorites——增量场景下全量合并会把本地未推送的条目误删。
   * 失败时为 null（不许落库）。
   */
  nextItems: LocalFavorite[] | null
  /** 本次同步中被「另一台设备」删除的条数（墓碑），用于给用户可见提示 */
  remoteRemoved: number
}

export async function syncFavoritesToCloud(): Promise<CloudSyncResult> {
  const { items: local, blocked } = loadLocal()
  const identity = getIdentity()
  if (blocked) {
    // 读不出来时**不要**上报「本地 0 条」：那会让用户以为收藏本来就没有
    return {
      ok: false,
      localCount: 0,
      pushed: 0,
      applied: 0,
      skipped: 0,
      truncatedNotes: 0,
      cloud: null,
      cloudFolders: null,
      error: blocked,
      retryable: false,
      nextItems: null,
      remoteRemoved: 0,
    }
  }
  if (!identity) {
    return {
      ok: false,
      localCount: local.length,
      pushed: 0,
      applied: 0,
      skipped: 0,
      truncatedNotes: 0,
      cloud: null,
      cloudFolders: null,
      error: '未登录：收藏只保存在本机浏览器',
      retryable: false,
      nextItems: null,
      remoteRemoved: 0,
    }
  }

  const failure: { message?: string; retryable: boolean } = { retryable: true }
  const onFail = (error: unknown) => {
    const notice = describeDegrade(error, '云端收藏')
    failure.message = notice.message
    failure.retryable = notice.retryable
    // 批量端点走 BFF 会话：401 是「登录过期」，不是 API Token 问题
    if ((error as { status?: number } | null)?.status === 401) {
      failure.message = '登录已过期，请重新登录后同步收藏'
      failure.retryable = true
    }
  }

  // 登录用户走批量同步：一次请求提交 ops 并取回增量（含墓碑）。
  // 匿名用户保持旧的逐条端点——新端点只接受会话派生身份，匿名调它必然 401。
  if (!identity.startsWith('anon-')) {
    const since = local.length === 0 ? 0 : readSyncCursor(identity)
    /**
     * 一次性迁移：脏键从未写过且本地非空 → 本次按全量推一次。
     * 否则 since=0 的全量合并会把「云端没有的本地条目」从本地删掉、
     * 且它们永远推不上去——匿名收藏转登录的主路径会静默丢数据。
     * 写过空数组（用户确实清过脏）不触发，避免每次同步都全量重发。
     */
    if (local.length > 0 && !dirtyKeyEverWritten()) {
      markDirty(local.map((f) => f.siteId))
    }
    /**
     * M1 三期：只推「本地变更过、云端还没确认」的条目（脏集合），
     * 不再把本地全量当 ops 重发（LWW 会跳过绝大多数——正确但不经济）。
     * ops 两类来源：
     *   1. 脏集合 ∩ 当前本地列表 → add。服务端 add 是 upsert（缺失则插入、
     *      存量则整行覆盖），不能用 update 替代——服务端对「缺失行上的 update」
     *      直接跳过，新增永远上不去；
     *   2. 脏集合里已不在本地列表的 siteId → remove（本地删掉的条目要推删除）。
     */
    const dirty = readDirty()
    // 撤销恢复的条目：add op 的 at 必须用撤销时刻而不是 createdAt，
    // 否则 LWW 会被云端墓碑的 updated_at 挡掉，撤销在云端活不过来。
    const restoreAt = readRestoreAtOverrides()
    const ops: FavoriteSyncOp[] = []
    /**
     * S0 写路径归一：ops 一律写 canonical id（resolveMovedSiteIdById）。
     * 脏键是原始 id（toggle/markDirty 全用原始 id），op 的 siteId 是
     * canonical——两者不再一一对应，用 opCover 记「脏键 → 覆盖它的 op
     * siteId 列表」，清脏时按脏键结算（见下文 T1）。
     * 同一 canonical id 的多行本地行（导入造成的新旧双行）只推一个合并后
     * 的 add：两个 add 同写一个 siteId 时 LWW 会跳过 at 较旧的那个，
     * 脏键永久清不掉、下次同步又重推。
     */
    const opCover = new Map<string, string[]>()
    const cover = (rawKey: string, opSiteId: string): void => {
      const list = opCover.get(rawKey)
      if (list) list.push(opSiteId)
      else opCover.set(rawKey, [opSiteId])
    }
    /** 本轮推出的旧 id 清理 remove（供回包守卫与 remoteRemoved 修正用） */
    const cleanupRemoves: Array<{ oldId: string; canonicalId: string; at: number }> = []
    // 脏的本地行按 canonical id 分组：迁移行（旧 id）为底、新行只填空
    // （与 mergeCloudFavorites 的本地去重同口径）。
    const dirtyLocalByCanonical = new Map<string, LocalFavorite[]>()
    for (const f of local) {
      if (!dirty.has(f.siteId)) continue
      const key = resolveMovedSiteIdById(f.siteId)
      const group = dirtyLocalByCanonical.get(key)
      if (group) group.push(f)
      else dirtyLocalByCanonical.set(key, [f])
    }
    for (const [canonicalId, rows] of dirtyLocalByCanonical) {
      // 合并行：迁移行（旧 id）为底、新行只填空；at 取组内最新
      // （撤销覆盖优先，其次 updatedAt，最后 createdAt）。
      const merged = rows.reduce((base, f) => {
        if (base === f) return base
        const prevMigrated = resolveMovedSiteIdById(base.siteId) !== base.siteId
        const itemMigrated = resolveMovedSiteIdById(f.siteId) !== f.siteId
        return itemMigrated && !prevMigrated ? fillLocalGaps(f, base) : fillLocalGaps(base, f)
      })
      // 时钟行：取组内有效 at 最大的那行——合并 add 的 at 必须反映组内最新
      // 的一次改动，否则 LWW 会把它当旧事件跳过（U-371 口径，源码守卫锁定）。
      // f 只作本 push 的字段载体（siteId/updatedAt 取时钟行，其余字段取合并行）。
      let f = merged
      let maxAt = restoreAt[f.siteId] ?? f.updatedAt ?? f.createdAt
      for (const row of rows) {
        const rowAt = restoreAt[row.siteId] ?? row.updatedAt ?? row.createdAt
        if (rowAt > maxAt) {
          maxAt = rowAt
          f = { ...merged, siteId: row.siteId, updatedAt: row.updatedAt }
        }
      }
      ops.push({
        op: 'add',
        siteId: canonicalId,
        folderId: f.folderId ?? null,
        note: f.note && f.note.length > 200 ? f.note.slice(0, 200) : f.note ?? null,
        tags: f.tags ?? null,
        // U-371：at 取真正的 updatedAt（最后改动时间），不再拿 createdAt 当 at——
        // 离线改备注后 createdAt 仍是收藏当天，LWW 会把这次改动当旧事件跳过。
        // 撤销覆盖仍优先（见上）；老数据没有 updatedAt 时回退 createdAt。
        at: restoreAt[f.siteId] ?? f.updatedAt ?? f.createdAt,
      })
      // 该 add 覆盖组内每一行的脏键（旧 id 行与新 id 行共用这一个 add）。
      for (const f of rows) cover(f.siteId, canonicalId)
      // 迁移行：另推一次旧 id 的 remove op，清理云端旧行（墓碑）。
      // 只推一次：脏键清掉后下次同步不再推；add 被跳过时脏键保留，
      // 下次重推时 remove 也重推（回包守卫见下文）。
      const cleanedOldIds = new Set<string>()
      for (const f of rows) {
        if (f.siteId === canonicalId || cleanedOldIds.has(f.siteId)) continue
        cleanedOldIds.add(f.siteId)
        const removeAt = Date.now()
        ops.push({ op: 'remove', siteId: f.siteId, at: removeAt })
        cover(f.siteId, f.siteId)
        cleanupRemoves.push({ oldId: f.siteId, canonicalId, at: removeAt })
      }
    }
    for (const siteId of dirty) {
      if (local.some((f) => f.siteId === siteId)) continue
      const canonicalId = resolveMovedSiteIdById(siteId)
      const removeAt = Date.now()
      ops.push({ op: 'remove', siteId, at: removeAt })
      cover(siteId, siteId)
      if (canonicalId === siteId) continue
      // 已删的迁移行：云端可能同时持有旧 id 行与新 id 行，只删旧 id 会让
      // 新设备首次全量同步时把新 id 行拉回来复活——两个都删。本地若还持有
      // canonical 行（删后又重 pin），绝不能推 canonical 的 remove。
      cleanupRemoves.push({ oldId: siteId, canonicalId, at: removeAt })
      if (local.some((f) => resolveMovedSiteIdById(f.siteId) === canonicalId)) continue
      ops.push({ op: 'remove', siteId: canonicalId, at: removeAt })
      cover(siteId, canonicalId)
    }
    /** 服务端单批 ops 上限 500；超出必须分片，否则 400 会让 >500 条收藏的账号永久同步失败 */
    const OP_BATCH = 500
    const chunks: FavoriteSyncOp[][] = []
    for (let i = 0; i < ops.length; i += OP_BATCH) chunks.push(ops.slice(i, i + OP_BATCH))

    let version = since
    let aggregated: HubFavoriteSyncItem[] = []
    let folders: HubFavoriteFolder[] = []
    // U-371：分片汇总服务端回执的 applied / skipped / truncatedNotes。
    // skippedSiteIds 是「只清已确认应用的 op」的依据——新服务端恒回它
    // （可为空数组）；旧协议回执没有它时按旧行为整批确认（见下）。
    let appliedCount = 0
    let truncatedCount = 0
    const skippedIds: string[] = []

    // 所有分片都用同一个 since：这样每片的响应都覆盖「自游标以来的全部变化」，
    // 不会因为逐片推进游标而漏掉「at 早于新游标」的条目（拼接后按 siteId 去重）。
    for (const chunk of chunks) {
      const result = await syncBatchWithRetry(chunk, since, onFail)
      if (!result) {
        writeSyncStatus({ at: Date.now(), ok: false, pushed: 0, remoteRemoved: 0, error: failure.message })
        return {
          ok: false,
          localCount: local.length,
          pushed: 0,
          applied: 0,
          skipped: 0,
          truncatedNotes: 0,
          cloud: null,
          cloudFolders: null,
          error: failure.message,
          retryable: failure.retryable,
          nextItems: null,
          remoteRemoved: 0,
        }
      }
      version = Math.max(version, result.version)
      aggregated.push(...result.items)
      folders = result.folders
      const chunkApplied = typeof result.applied === 'number' ? result.applied : chunk.length
      appliedCount += chunkApplied
      truncatedCount += typeof result.truncatedNotes === 'number' ? result.truncatedNotes : 0
      if (Array.isArray(result.skippedSiteIds)) skippedIds.push(...result.skippedSiteIds)
      // 旧协议回执（无 skippedSiteIds、无 skipped）：服务端没给跳过信息，
      // 按旧行为整批确认——绝不能拿 applied < 提交数就反推「整批被跳过」
      // （老桩 applied 只是增量条数，remove 批的 applied=0 是常态）。
      // 新服务端恒回 skippedSiteIds（可为空数组），该分支只兜底旧服务端。
      else if (typeof result.skipped === 'number' && result.skipped > 0) skippedIds.push(...chunk.map((o) => o.siteId))
    }

    // 本机没有可推条目时仍需拉取：首拉（since=0）要全集，已有游标时要知道云端新增与墓碑
    if (chunks.length === 0) {
      const pulled = await syncBatchWithRetry([], since, onFail)
      if (!pulled) {
        writeSyncStatus({ at: Date.now(), ok: false, pushed: 0, remoteRemoved: 0, error: failure.message })
        return {
          ok: false,
          localCount: local.length,
          pushed: 0,
          applied: 0,
          skipped: 0,
          truncatedNotes: 0,
          cloud: null,
          cloudFolders: null,
          error: failure.message,
          retryable: failure.retryable,
          nextItems: null,
          remoteRemoved: 0,
        }
      }
      aggregated = pulled.items
      version = pulled.version
      folders = pulled.folders
      truncatedCount += typeof pulled.truncatedNotes === 'number' ? pulled.truncatedNotes : 0
    }

    // 游标只在全部请求成功后推进一次（失败时保持原值，重试仍覆盖这段区间，幂等）
    writeSyncCursor(identity, version)

    const alive = aggregated.filter((item) => item.deletedAt == null)
    // S0：本轮自己推的旧 id 清理 remove 落的墓碑不是「另一台设备删除」，
    // 不计入 remoteRemoved（否则每次清理都谎报一条删除）。只认本站清理的
    // 墓碑（siteId=旧 id 且 updatedAt=本次 remove 的 at）；另一台设备删
    // 的墓碑 updatedAt 不同，照常计数。
    const ownCleanupRemoved = cleanupRemoves.filter((cleanup) =>
      aggregated.some(
        (item) => item.siteId === cleanup.oldId && item.deletedAt != null && item.updatedAt === cleanup.at,
      ),
    ).length
    const remoteRemoved = Math.max(0, aggregated.length - alive.length - ownCleanupRemoved)
    // since=0 是全集，可以走「云端覆盖本地」；since>0 是增量，必须按行 upsert，
    // 否则本地尚未推送的条目会被整体替换误删。
    let nextItems =
      since === 0 ? mergeCloudFavorites(local, alive) : applyFavoriteDelta(local, aggregated)
    // U-371：被跳过的 op 对应的本地改动不能被云端增量覆盖掉——
    // 覆盖掉就等于「败方改动静默丢失」，脏标记留着也没东西可重试。
    // 把跳过条目的同步前本地值原样放回（仍脏着，下次同步会重推；用户再改
    // 一次会刷新 updatedAt，之后就能赢下 LWW）。
    // skipped-restore 同样按 canonical id 建键：nextItems 里的行已是 canonical id，
    // 本地被跳过的改动若还挂在旧 id 上，不归一就查不到，U-371 保护失效。
    // present 也按 canonical id 算，否则同一行会被 map 恢复一次、循环又推一次。
    const skippedLocal = new Map<string, LocalFavorite>()
    for (const f of local) {
      // T1：回执里的 skippedSiteIds 跟 ops 走——add 的 siteId 已是 canonical，
      // 本地旧 id 行必须按 canonical id 查，否则跳过的本机改动认不出来，
      // U-371 保护失效（云端版覆盖本机版、脏标记还被误清）。
      if (!skippedIds.includes(resolveMovedSiteIdById(f.siteId))) continue
      const key = resolveMovedSiteIdById(f.siteId)
      const prev = skippedLocal.get(key)
      if (!prev) {
        skippedLocal.set(key, f)
        continue
      }
      const prevMigrated = resolveMovedSiteIdById(prev.siteId) !== prev.siteId
      const itemMigrated = resolveMovedSiteIdById(f.siteId) !== f.siteId
      skippedLocal.set(
        key,
        itemMigrated && !prevMigrated ? fillLocalGaps(f, prev) : fillLocalGaps(prev, f),
      )
    }
    if (skippedLocal.size > 0) {
      nextItems = nextItems.map((item) => skippedLocal.get(item.siteId) ?? item)
      // 云端墓碑（另一台设备删的、且比本机改动新）会把条目从 nextItems 里
      // 拿掉：同样放回，否则本机改动从界面上消失、脏标记却还在——用户连
      // 「被覆盖的是哪条」都看不到，更谈不上再改一次重试。
      const present = new Set(nextItems.map((i) => resolveMovedSiteIdById(i.siteId)))
      for (const f of local) {
        const key = resolveMovedSiteIdById(f.siteId)
        if (skippedLocal.has(key) && !present.has(key)) nextItems.push(f)
      }
    }
    // S0 回包守卫：本轮推出的旧 id 清理 remove 会在服务端落一条旧 id 墓碑，
    // 增量回包里它按 canonical id 删本地行——而同一批的 add 刚把这行写成
    // canonical：服务端按 updated_at 升序回包，墓碑（at=now）恒排在 add
    // （at=本地 updatedAt）之后，applyFavoriteDelta 会把它删掉，replaceAll
    // 后本地收藏静默丢失、游标已越过该行、脏标记已清，再也拉不回来。
    // 全量路径（since=0）不过墓碑，守卫是 no-op。只认「本站清理的墓碑」
    // （siteId=旧 id 且 updatedAt=本次 remove 的 at）：它不是另一台设备的
    // 删除意图，本机仍持有该收藏就按本地行（改写为 canonical id）放回原位。
    // 另一台设备删的墓碑 updatedAt 与本次 at 不同，不触发。
    if (cleanupRemoves.length > 0) {
      const present = new Set(nextItems.map((i) => resolveMovedSiteIdById(i.siteId)))
      const localByCanonical = new Map<string, LocalFavorite>()
      for (const f of local) {
        const key = resolveMovedSiteIdById(f.siteId)
        const prev = localByCanonical.get(key)
        if (!prev) {
          localByCanonical.set(key, f)
          continue
        }
        const prevMigrated = resolveMovedSiteIdById(prev.siteId) !== prev.siteId
        const itemMigrated = resolveMovedSiteIdById(f.siteId) !== f.siteId
        localByCanonical.set(
          key,
          itemMigrated && !prevMigrated ? fillLocalGaps(f, prev) : fillLocalGaps(prev, f),
        )
      }
      for (const cleanup of cleanupRemoves) {
        const ownTombstone = aggregated.some(
          (item) => item.siteId === cleanup.oldId && item.deletedAt != null && item.updatedAt === cleanup.at,
        )
        if (!ownTombstone) continue
        // S-G1：同批里若有该 canonical id 的墓碑，说明另一台设备真的删了
        // 它（真删除一定带 canonical 墓碑）——不放回，收窄并发删竞态。
        const canonicalTombstone = aggregated.some(
          (item) => item.siteId === cleanup.canonicalId && item.deletedAt != null,
        )
        if (canonicalTombstone) continue
        if (present.has(cleanup.canonicalId)) continue
        const kept = localByCanonical.get(cleanup.canonicalId)
        if (!kept) continue
        // 放回本地原位（按本地行在 local 里的顺序），不要甩到队尾。
        const atIndex = local.findIndex((f) => resolveMovedSiteIdById(f.siteId) === cleanup.canonicalId)
        const insertAt = atIndex < 0 ? nextItems.length : Math.min(atIndex, nextItems.length)
        nextItems.splice(insertAt, 0, { ...kept, siteId: cleanup.canonicalId })
        present.add(cleanup.canonicalId)
      }
    }
    // U-371：只清已确认应用的 op。被跳过的 op 保留脏标记，下次同步仍会
    // 推（可重试）；全部请求失败的路径（上面几处 return）故意一个不清。
    // 撤销时刻覆盖同样只清已确认的——跳过条目的恢复仍待确认。
    // S0：op 的 siteId 已是 canonical，脏键是原始 id——按 op siteId 清脏
    // 会清不到旧 id 键（永久重推）或误清（T1①：同批 remove 已应用、
    // add 被跳过时旧 id 键必须保留）。按脏键结算：覆盖它的 op 全部确认才清。
    // appliedIds 在此是「已确认的脏键」（非迁移行与旧口径的 op siteId 完全一致）。
    const skippedSet = new Set(skippedIds)
    const appliedIds: string[] = []
    for (const [rawKey, opSiteIds] of opCover) {
      if (opSiteIds.every((id) => !skippedSet.has(id))) appliedIds.push(rawKey)
    }
    clearDirty(appliedIds)
    clearRestoreAt(appliedIds)
    writeSyncStatus({
      at: Date.now(),
      ok: true,
      pushed: ops.length,
      remoteRemoved,
      skipped: skippedIds.length,
    })
    return {
      ok: true,
      localCount: local.length,
      // pushed = 本次实际提交的 ops 数（0 = 纯拉取，什么都没有推）；
      // localCount 仍是本机条数，两者语义不同，别混
      pushed: ops.length,
      // applied/skipped 是服务端确认的口径：banner 必须按 applied 说成功数，
      // 再不许拿 pushed 冒充「已合并」。
      applied: appliedCount,
      skipped: skippedIds.length,
      truncatedNotes: truncatedCount,
      cloud: alive,
      cloudFolders: folders,
      retryable: false,
      nextItems,
      remoteRemoved,
    }
  }

  let pushed = 0
  for (const f of local) {
    // S0：匿名逐条同样写 canonical id；迁移行在 add 成功后另发一次
    // DELETE 清理云端旧行。REST 列表只回活行，墓碑不会回流误删本地行，
    // 无需登录批量那样的回包守卫。清理是尽力而为：不传 onFail、不计入
    // pushed，失败也不让整轮同步报失败——下次同步会重推重清。
    // add 失败即 break，不再清理。
    const canonicalId = resolveMovedSiteIdById(f.siteId)
    const ok = await addFavorite(identity, canonicalId, onFail)
    // 首条就失败时继续推没有意义：同一次中枢故障会让每条都等满超时
    if (!ok) break
    pushed++
    if (canonicalId !== f.siteId) await removeFavorite(identity, f.siteId)
  }

  if (failure.message) {
    return {
      ok: false,
      localCount: local.length,
      pushed,
      applied: 0,
      skipped: 0,
      truncatedNotes: 0,
      cloud: null,
      cloudFolders: null,
      error: failure.message,
      retryable: failure.retryable,
      nextItems: null,
      remoteRemoved: 0,
    }
  }

  let cloudFailed = false
  const list = await listFavorites(identity, (error) => {
    cloudFailed = true
    onFail(error)
  })

  return {
    ok: !cloudFailed,
    localCount: local.length,
    pushed,
    // 匿名通道走逐条端点、无 applied/skipped 回执：推上去的都算已应用。
    applied: cloudFailed ? 0 : pushed,
    skipped: 0,
    truncatedNotes: 0,
    cloud: cloudFailed ? null : list.items,
    cloudFolders: cloudFailed ? null : list.folders,
    error: failure.message,
    retryable: failure.retryable,
    nextItems: cloudFailed ? null : mergeCloudFavorites(local, list.items ?? []),
    // 匿名通道没有墓碑概念：云端不返回删除记录，本地合并也不会删任何条目
    remoteRemoved: 0,
  }
}
