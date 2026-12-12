import { getBrowserStorage, readRaw, writeRaw } from '../../lib/browser-storage'
/**
 * 场景收藏（本机）：localStorage 版，解决「收藏入口」缺失而暂不引入新后端表。
 *
 * 为什么先用本机：站点收藏已有账号同步，但场景是编辑清单、数量只有 24+，
 * 跨端同步的收益远小于建表 + BFF 身份链路的成本；先让收藏可用，等场景
 * 数量上来（AI 生成/UGC 上线后）再迁到账号域，键名带 v1 以便迁移时区分。
 *
 * 纪律：
 * - 只存场景 id 字符串数组，不存标题/站点（清单刷新后标题会变）；
 * - 任何 localStorage 异常（隐私模式、配额满、坏 JSON）都不抛给 UI，
 *   退化为空集合，页面照常渲染。
 */

export const SCENE_FAVORITES_KEY = 'navhub.scene-favorites.v1'

/**
 * storage 事件是否与场景收藏有关：
 *  - `null` 是整表清空（clear），要跟着刷新；
 *  - 其余只认收藏键，别的键（其他模块的本地状态）不该触发重读。
 * 抽成纯函数是因为历史上写成 `if (e.key) return`，把正常写入全挡了，
 * 跨标签页同步静默失效，只有 clear() 能生效。
 */
export function isSceneFavoritesStorageEventKey(key: string | null): boolean {
  return key === null || key === SCENE_FAVORITES_KEY
}

/**
 * 切换场景收藏 id：已收藏则移除，未收藏则追加；空 id 原样返回。
 * @param list 当前收藏 id 列表
 * @param sceneId 场景 id
 * @returns 更新后的收藏 id 列表
 */
export function toggleFavoriteId(list: readonly string[], sceneId: string): string[] {
  const id = sceneId.trim()
  if (!id) return [...list]
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id]
}

/**
 * 解析本地存储的收藏 id 列表：解析失败或空值返回空数组。
 * @param raw 存储原始字符串
 * @returns 收藏 id 列表
 */
export function parseFavoriteIds(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    return normalizeFavoriteIds(JSON.parse(raw))
  } catch {
    return []
  }
}

/** 把任意未知值收敛成去重后的非空场景 id 数组（服务端 items 与本地 JSON 共用） */
export function normalizeFavoriteIds(parsed: unknown): string[] {
  if (!Array.isArray(parsed)) return []
  const seen = new Set<string>()
  for (const item of parsed) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (id) seen.add(id)
  }
  return [...seen]
}

// 取本地存储：服务端渲染或存储不可用时返回 null
function storageOf(): Storage | null {
  try {
    if (typeof window === 'undefined') return null
    return getBrowserStorage()
  } catch {
    return null
  }
}

// 读场景收藏 id 列表：存储不可用或解析失败返回空数组
export function readFavoriteIds(): string[] {
  const storage = storageOf()
  if (!storage) return []
  try {
    return parseFavoriteIds(readRaw(SCENE_FAVORITES_KEY, storage))
  } catch {
    return []
  }
}

// 写场景收藏 id 列表：配额满 / 隐私模式时静默失败，会话内状态不受影响
export function writeFavoriteIds(ids: readonly string[]): void {
  const storage = storageOf()
  if (!storage) return
  try {
    writeRaw(SCENE_FAVORITES_KEY, JSON.stringify(ids), storage)
  } catch {
    // 配额满/隐私模式：收藏不落盘，但当前会话内的 UI 状态仍由组件自己维护
  }
}

// 判断场景 id 是否已收藏
export function isFavoriteId(ids: readonly string[], sceneId: string): boolean {
  return ids.includes(sceneId)
}

/**
 * 账号域同步（2026-12-04）：登录后收藏跨设备。
 *
 * 口径：本机 localStorage 仍是匿名用户的唯一存储；登录后以服务端为准，
 * 首次登录把本机已有的收藏合并上去（POST 幂等），之后每次切换只发一个
 * 请求。BFF /api/me/* 在无会话时回 401，前端据此退回本机模式，不报错。
 */
const SERVER_PATH = '/api/me/scene-favorites'

/**
 * 拉取账号侧场景收藏 id：失败或未登录返回 null，调用方保持本机模式。
 * @returns 服务端收藏 id 列表；失败 / 未登录返回 null
 */
export async function fetchServerFavoriteIds(): Promise<string[] | null> {
  try {
    const res = await fetch(SERVER_PATH, { headers: { accept: 'application/json' }, cache: 'no-store' })
    if (!res.ok) return null
    // 可吞理由：状态码已过 ok 闸，这里只剩「响应体不是 JSON」一种可能（网关错误页/代理注入的 HTML）。
    // 那不是收藏数据，按「本次没有服务端列表」处理：返回 null，调用方退回本机模式，不弹错也不重试。
    const data = (await res.json().catch(() => {
      return null
    })) as { items?: unknown } | null
    return normalizeFavoriteIds(data?.items)
  } catch {
    return null
  }
}

/**
 * 整页只拉一次：索引页每张卡都有一个收藏按钮，若各自请求会产生 24+ 并发 GET。
 * 共享同一个 Promise，失败也缓存 null（本机模式），刷新页面才重试。
 */
let serverFetchOnce: Promise<string[] | null> | undefined
// 账号侧收藏只拉一次：多次调用共享同一次请求
export function fetchServerFavoriteIdsOnce(): Promise<string[] | null> {
  if (!serverFetchOnce) serverFetchOnce = fetchServerFavoriteIds()
  return serverFetchOnce
}

/**
 * 把单条场景收藏变更推到账号侧：收藏用 POST，取消收藏用 DELETE。
 * @param sceneId 场景 id
 * @param favorite 是否收藏
 * @returns 服务端最新收藏列表；失败返回 null
 */
export async function pushServerFavorite(sceneId: string, favorite: boolean): Promise<string[] | null> {
  try {
    const res = await fetch(
      favorite ? SERVER_PATH : `${SERVER_PATH}/${encodeURIComponent(sceneId)}`,
      favorite
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sceneId }),
          }
        : { method: 'DELETE' },
    )
    if (!res.ok) return null
    // 可吞理由：同 GET，写请求已成功（ok），只是回包体解析不了——本地状态已是用户看到的结果，
    // 这份回包列表只用于校正，解析失败按「没有权威列表」返回 null，不覆盖本机，也不重放写请求。
    const data = (await res.json().catch(() => {
      return null
    })) as { items?: unknown } | null
    return normalizeFavoriteIds(data?.items)
  } catch {
    return null
  }
}

/** 首次登录合并：本机 ∪ 服务端，顺序以本机在前（用户刚点的排最前） */
export function mergeFavoriteIds(local: readonly string[], server: readonly string[]): string[] {
  return normalizeFavoriteIds([...local, ...server])
}

/**
 * 同一页面的收藏写请求串行化。
 * 收藏是「点一下立刻变」的本机操作，但服务端写是异步的；连点两次时两个请求
 * 并发返回，旧响应可能把新状态覆盖回去。排队后服务端最终状态与最后一次点击
 * 一致，调用方也不需要再用返回的整份列表回写本地（本地才是用户当下看到的）。
 */
let favoriteWriteChain: Promise<unknown> = Promise.resolve()

// 收藏变更串行推服务端：写操作排队，避免并发覆盖
export function queueServerFavorite(sceneId: string, favorite: boolean): Promise<string[] | null> {
  const run = favoriteWriteChain.then(() => pushServerFavorite(sceneId, favorite))
  // 可吞理由：这条 catch 只负责「让串行链不断」——链条的值从不被消费（调用方拿的是 run 的返回值）。
  // 吞掉失败不改变语义：run 自己的失败照样传给调用方，下一次点击也仍排在链条后面执行。
  favoriteWriteChain = run.catch(() => {
    return null
  })
  return run
}

/**
 * 登录后把本机收藏并入账号，并补推服务端还没有的本机条目。
 * 返回合并后的列表；匿名（401）时返回 null，调用方保持本机模式。
 * 合并时重新读一次 localStorage，避免请求飞行期间用户刚好点了收藏被旧值覆盖。
 */
export async function mergeLocalFavoritesIntoServer(): Promise<string[] | null> {
  const before = readFavoriteIds()
  const server = await fetchServerFavoriteIdsOnce()
  if (!server) return null
  const after = readFavoriteIds()
  // 请求飞行期间用户点了收藏/跨标签页写了 localStorage：以当下本机为准，
  // 不再合并服务端，否则可能把刚取消的条目又“合并”回来。缺失条目照常补推。
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    const missing = after.filter((id) => !server.includes(id))
    for (const id of missing) void queueServerFavorite(id, true)
    return after
  }
  const merged = mergeFavoriteIds(after, server)
  if (merged.length !== after.length || merged.some((id, i) => id !== after[i])) {
    writeFavoriteIds(merged)
  }
  const missing = after.filter((id) => !server.includes(id))
  for (const id of missing) void queueServerFavorite(id, true)
  return merged
}
