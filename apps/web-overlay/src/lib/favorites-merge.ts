import { resolveMovedSiteIdById } from './favorites-live-resolve'

/**
 * 登录后的收藏合并：**以云端成员集合为准**。
 *
 * 背景（真实缺陷）：页面原先把云端列表并集导入本地，下一次进入又先把本地全量推回云端。
 * 于是「在另一台设备删掉的收藏」会在本机再次被推回，删除永远无法传播。
 * 这里把云端当事实源：只保留云端仍存在的条目；本地仅补齐图标等展示字段。
 *
 * 注意 folderId / note 严格采用云端值：同 id 行云端 null 表示用户主动移出文件夹/清空备注，
 * 用 `??` 回退到本地会把已清除的字段重新变回来（单测锁定）。
 * 例外只在下线迁移：本地旧 id 行、云端只有新 id 行时，新行 null 不是“清除过”
 * 而是“从未带过”（另一台设备 pin 新站时根本没机会带上旧行字段），此时用旧行值填空，
 * 见 mergeCloudRows 的 cached 填空分支。
 */
interface CloudFavoriteSiteLike {
  title: string
  url: string
  /** 中枢契约里 description 是可选的（可能整块缺席），合并时按「无描述」处理 */
  description?: string | null
}

export interface CloudFavoriteLike {
  siteId: string
  folderId: string | null
  note: string | null
  /** 标签（T22）：云端权威；null = 已清除（与 note 同语义） */
  tags?: string[] | null
  /** Quicklinks 对：云端权威、成对出现；双 null = 已清除；旧服务端整键缺席（undefined） */
  quickPrefix?: string | null
  templateUrl?: string | null
  createdAt: number
  /** 云端行最后更新时间（U-371：合并后它是本条的水位） */
  updatedAt?: number
  site: CloudFavoriteSiteLike | null
}

export interface LocalFavoriteLike {
  siteId: string
  title: string
  href: string
  icon?: string
  description?: string
  note?: string
  tags?: string[]
  folderId?: string | null
  createdAt: number
  /** 内容最后改动时间（U-371：云端合并时带回，见 mergeCloudFavorites） */
  updatedAt?: number
  /** 快捷链接：已进云端同步（quickPrefix/templateUrl 成对）；云端合并按对裁决，不再是本地 only */
  quickPrefix?: string
  templateUrl?: string
  /**
   * 待读分流（v1 本地 only，不进同步 ops、不进云端）：运行时 spread 已保留，
   * 云端合并只做展示字段补齐，不洗掉它；云端新条目没有这两个字段 → permanent。
   */
  triageStatus?: 'inbox' | 'read' | 'permanent'
  triageAt?: number
}

/** 水位：云端行最后更新时间（服务端时钟）；缺失回退 createdAt。比较只用云端行自带时间戳，绝不用 Date.now() 现造。
 * 例外（S3，2026-12-01 17:22 轮）：toCloudRow 转换的本地行不带 updatedAt——本地 updatedAt 是本机
 * Date.now() 写入的，不可当水位；此时回退 createdAt，云端行几乎总赢。 */
function waterlineOf(row: CloudFavoriteLike): number {
  return row.updatedAt ?? row.createdAt
}

/**
 * 同组云端行的胜者：水位最新者；平局取 canonical id 行；再平局取 siteId 字典序最大者。
 * 平局裁决与到达顺序无关（服务端分片拼接顺序不稳定，不能当依据）。
 */
function pickWinner(canonicalId: string, rows: readonly CloudFavoriteLike[]): CloudFavoriteLike {
  return rows.reduce((best, row) => {
    const bestLine = waterlineOf(best)
    const rowLine = waterlineOf(row)
    if (rowLine !== bestLine) return rowLine > bestLine ? row : best
    const bestCanonical = best.siteId === canonicalId
    const rowCanonical = row.siteId === canonicalId
    if (bestCanonical !== rowCanonical) return rowCanonical ? row : best
    return row.siteId > best.siteId ? row : best
  })
}

// 取第一个非空字符串（多来源字段合并时优先取有值的那个）
function firstNonEmptyString(values: readonly (string | null | undefined)[]): string | undefined {
  return values.find((v): v is string => typeof v === 'string' && v.length > 0)
}

/** 集合型字段取并集（胜者在前，去重保序）；全组都没有标签时返回 undefined，不造空数组。 */
function unionTags(rows: readonly CloudFavoriteLike[]): string[] | undefined {
  let out: string[] | null = null
  for (const row of rows) {
    if (row.tags == null) continue
    out ??= []
    for (const tag of row.tags) if (!out.includes(tag)) out.push(tag)
  }
  return out ?? undefined
}

/** 行上的 quicklink 是否成对合法（两字段同有非空）；半对按无对处理，不产半截 quicklink。 */
function quicklinkPairOf(row: CloudFavoriteLike): { quickPrefix: string; templateUrl: string } | undefined {
  return row.quickPrefix && row.templateUrl
    ? { quickPrefix: row.quickPrefix, templateUrl: row.templateUrl }
    : undefined
}

/**
 * 本地同站两行并存时（导入造成；toggle/add 已按 canonical 去重不会产生），
 * 以 base 为底、extra 只填 base 缺失的字段，避免静默丢字段。
 * siteId/createdAt/updatedAt 不参与填空：它们是行的身份与水位，不是可合并字段。
 */
export function fillLocalGaps<T extends LocalFavoriteLike>(base: T, extra: T): T {
  const out = { ...base }
  for (const key of Object.keys(extra) as (keyof T)[]) {
    if (key === 'siteId' || key === 'createdAt' || key === 'updatedAt') continue
    if (out[key] === undefined && extra[key] !== undefined) {
      ;(out as Record<string, unknown>)[key as string] = extra[key]
    }
  }
  return out
}

/**
 * 把同一 canonical siteId 的多行云端行合并成一行（下线迁移双行去重）。
 *
 * 场景：A 设备持有旧 remove.bg 收藏（未迁移），B 设备 pin Pixlr；服务端按 siteId
 * upsert，云端同时持有旧 id 行与新 id 行；不归一，收藏页会出现两行 Pixlr。
 * 单行组与旧行为完全一致（siteId 写 canonical id 除外）。
 *
 * 合并规则（按字段分，不整行一刀切）：
 * - 展示字段（title/href/description）：canonical id 行优先——它是 live 站点的快照；
 *   胜者行是旧站快照时不再用它（否则一行 Pixlr 挂着已死的 remove.bg 链接）。
 * - 标量用户字段（note）：胜者（水位最新）非空优先；胜者为空时败者填空（空不胜非空）。
 * - 集合字段（tags）：并集，只加不减；删标签须走显式 delta，不靠“新行没这个 tag”推断。
 * - Quicklinks 对（quickPrefix/templateUrl）：按对裁决不拆开——胜者有合法对取胜者对，
 *   胜者无对时败者填空（空不胜非空，与 note 同口径）；全组无对则同 id 行 = 已清除
 *   （不回退本地），迁移旧行才允许本地对填空。半对（只有一侧）按无对处理。
 * - folderId：胜者优先，胜者为 null 时败者填空。
 * - createdAt/updatedAt：取胜者行（沿用既有回退链）。
 * - 本地 only 字段（分流/icon/lastOpenedAt）：沿用 spread 保留。
 * - cached 填空只在“本地行是迁移前旧 id 行”时生效：同 id 行云端 null 就是已清除，
 *   不得回退本地（单测锁定）；旧 id 行的云端新行从未带过这些字段，null 不代表清除。
 *
 * 已知边缘（明示，不静默）：若用户在新 id 行上主动清空过备注，gap-fill 会把旧行备注
 * 复活。取舍：静默丢数据比复活一条备注更坏；彻底区分需服务端“清除”标记，不在本轮。
 * 云端旧行本轮不清（留下一轮推 remove op 墓碑清理）；合并是幂等的，每次同步自愈。
 */
export function mergeCloudRows<T extends LocalFavoriteLike>(
  canonicalId: string,
  rows: readonly CloudFavoriteLike[],
  cached?: T,
): T | null {
  if (rows.length === 0) return null
  const winner = pickWinner(canonicalId, rows)
  const canonicalRow = rows.find((row) => row.siteId === canonicalId)
  // 展示字段按 canonical 行 → 胜者行 → 其余行的顺序取第一个非空快照。
  const siteOrder =
    canonicalRow && canonicalRow !== winner
      ? [canonicalRow, winner, ...rows.filter((row) => row !== canonicalRow && row !== winner)]
      : [winner, ...rows.filter((row) => row !== winner)]
  const site = siteOrder.map((row) => row.site).find((s) => s != null) ?? null
  const href = site?.url ?? cached?.href ?? ''
  // 站点已被硬删除且本地也没有展示信息：无法渲染，直接跳过
  if (!href) return null
  const cachedIsMigrated =
    cached !== undefined && resolveMovedSiteIdById(cached.siteId) !== cached.siteId
  const note =
    firstNonEmptyString([winner.note, ...rows.filter((row) => row !== winner).map((row) => row.note)]) ??
    (cachedIsMigrated ? firstNonEmptyString([cached?.note]) : undefined)
  const tags =
    unionTags([winner, ...rows.filter((row) => row !== winner)]) ??
    (cachedIsMigrated ? cached?.tags : undefined)
  const folderId =
    winner.folderId ??
    rows
      .filter((row) => row !== winner)
      .map((row) => row.folderId)
      .find((v) => v != null) ??
    (cachedIsMigrated ? cached?.folderId : undefined) ??
    null
  // Quicklinks 按对裁决：胜者对 → 败者首个合法对 → 迁移旧行本地对 → 无对（已清除）。
  // 全组行都整键缺席（旧服务端不带 quicklink 键）时不算清除：保留本地对，
  // 否则连旧服务端同步一次就把模板洗掉（与 applyFavoriteDelta 同口径）。
  const pairAbsentEverywhere = rows.every((row) => row.quickPrefix === undefined && row.templateUrl === undefined)
  const cachedPair =
    cached?.quickPrefix && cached?.templateUrl
      ? { quickPrefix: cached.quickPrefix, templateUrl: cached.templateUrl }
      : undefined
  const quicklink =
    quicklinkPairOf(winner) ??
    rows
      .filter((row) => row !== winner)
      .map(quicklinkPairOf)
      .find((p) => p !== undefined) ??
    (pairAbsentEverywhere || cachedIsMigrated ? cachedPair : undefined)
  return {
    ...(cached ?? {}),
    siteId: canonicalId,
    title: site?.title ?? cached?.title ?? canonicalId,
    href,
    // 云端不返回图标：本地缓存有就保留
    icon: cached?.icon,
    description: site?.description ?? cached?.description,
    note,
    tags,
    folderId,
    // 显式写对（undefined = 无对）：覆盖 spread 带入的本地旧对，同 id 清除不复活
    quickPrefix: quicklink?.quickPrefix,
    templateUrl: quicklink?.templateUrl,
    createdAt: winner.createdAt || cached?.createdAt || Date.now(),
    // U-371：云端行的更新时刻带回本地（全量合并后它就是本条的水位）；
    // 云端没给时保留本地值，别回退到 createdAt 把水位洗旧。
    updatedAt: winner.updatedAt ?? cached?.updatedAt ?? cached?.createdAt,
  } as T
}

export function mergeCloudFavorites<T extends LocalFavoriteLike>(
  local: T[],
  cloud: CloudFavoriteLike[],
): T[] {
  // 本地索引按 canonical id 建键：本地仍存旧 id 的行也能命中云端新 id 行，
  // 旧行的备注/快捷链接等本地字段不再丢失。本地自身新旧两行并存时以旧 id 行为底
  // （它的字段最需要迁移保护），新行只填空。
  const localById = new Map<string, T>()
  for (const item of local) {
    const key = resolveMovedSiteIdById(item.siteId)
    const prev = localById.get(key)
    if (!prev) {
      localById.set(key, item)
      continue
    }
    const prevMigrated = resolveMovedSiteIdById(prev.siteId) !== prev.siteId
    const itemMigrated = resolveMovedSiteIdById(item.siteId) !== item.siteId
    localById.set(
      key,
      itemMigrated && !prevMigrated ? fillLocalGaps(item, prev) : fillLocalGaps(prev, item),
    )
  }
  // 云端行按 canonical id 分组：下线迁移后云端可能同时持有旧 id 行与新 id 行，
  // 同组只产一行；输出顺序按各组首次出现，单行组与旧行为完全一致。
  const groups = new Map<string, CloudFavoriteLike[]>()
  for (const remote of cloud) {
    const key = resolveMovedSiteIdById(remote.siteId)
    const group = groups.get(key)
    if (group) group.push(remote)
    else groups.set(key, [remote])
  }
  const merged: T[] = []
  for (const [canonicalId, rows] of groups) {
    const row = mergeCloudRows(canonicalId, rows, localById.get(canonicalId))
    if (row) merged.push(row)
  }
  return merged
}
