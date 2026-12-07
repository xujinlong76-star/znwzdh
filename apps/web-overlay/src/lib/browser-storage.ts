/**
 * 浏览器本地存储的**类型安全**访问入口。
 *
 * ## 为什么需要
 *
 * 有 7 个文件各自复制了一份完全相同的 getStorage()：
 *
 *   function getStorage(): Storage | null {
 *     if (typeof window !== 'undefined' && window.localStorage) return window.localStorage
 *     if (typeof globalThis !== 'undefined' && (globalThis as any).localStorage) {
 *       return (globalThis as any).localStorage
 *     }
 *     return null
 *   }
 *
 * 两个问题：
 *   1. **重复**：11 处 (globalThis as any).localStorage，改一处要改 7 个文件；
 *   2. **as any 是显式类型债务**（本仓库有 no-explicit-any 棘轮盯着）。
 *
 * 实际上这一点都不需要 any：Storage 是标准 DOM 类型，
 * globalThis 上是否存在它可以用 in 运算符安全判定。
 *
 * ## 为什么不直接写 window.localStorage
 *
 * 因为这段代码会跑在三种环境里：
 *   - 浏览器：window.localStorage 可用；
 *   - Node / SSR：没有 window，退化到 globalThis.localStorage（某些宿主会注入）；
 *   - 隐私模式 / 配额禁用：访问 localStorage 会**抛异常**，必须 catch。
 *
 * 第三种是最容易被漏掉的：Safari 无痕模式下读 window.localStorage 可能直接抛，
 * 所以这里用 try/catch 包住，失败返回 null 而不是让整页崩掉。
 */

/**
 * 取当前环境的 Storage 实现；不可用（SSR / 访问被拒）时返回 null。
 *
 * §4.2 收敛时去掉写探测：旧版每次调用都 setItem/removeItem 一个探测键，
 * 配额已满时探测先失败、把「能读不能写」误判成「存储不可用」，且探测
 * 写入会污染调用方的写盘计数。现在只做访问性探测（读探测键，不写）：
 * Safari 无痕这类「能读不能写」的环境返回存储本身，写失败由
 * writeRaw/tryWriteRaw 在写入点如实上报（配额分类不丢）。
 */
export function getBrowserStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      // 读探测：访问被拒（抛 SecurityError）时退 globalThis，最终 null；
      // 读探测不写盘，配额满不影响判定
      window.localStorage.getItem('__navhub_storage_probe__')
      return window.localStorage
    }
  } catch {
    // 隐私模式 / 配额禁用：继续尝试 globalThis，最终返回 null
  }

  try {
    // 某些宿主（Worker、测试环境）只在 globalThis 上注入
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      const candidate = (globalThis as { localStorage?: Storage }).localStorage
      if (candidate) return candidate
    }
  } catch {
    // 同上：访问受限时静默退化
  }

  return null
}

/** 是否存在可用的本地存储（给 UI 决定要不要显示「本机保存」类提示） */
export function hasBrowserStorage(): boolean {
  return getBrowserStorage() !== null
}

/* ------------------------------------------------------------------ *
 * 统一持久化层（§4.2 收敛）
 *
 * 背景：全站 localStorage 直调散布 93 个文件（window.localStorage.* /
 * localStorage.* / 本地别名三种形态），配额超限与解析失败的降级各写各的，
 * 有的裸调会在配额满时把异常抛进渲染/事件处理。本层是唯一访问入口：
 *
 *   - 键名与数据形态与收敛前逐字一致（存量用户数据零迁移）；
 *   - 读：存储不可用返回 null（与 getItem 的缺省一致），绝不抛；
 *   - 写：配额超限/不可用返回 false（比改前裸调抛异常更稳；改前依赖
 *     抛错做控制流的调用点经盘点为零）；
 *   - JSON：解析失败回退调用方给的 fallback，绝不抛；
 *   - 依赖注入：各函数尾参可传 Storage 替身（单测/SSR 注入），
 *     不传走 getBrowserStorage() 探测；
 *   - 预绘内联脚本（水合前执行、无法 import）用 prepaintRead 生成
 *     读取片段，键名仍单源于各域常量，`localStorage` 字面量只出现
 *     在本文件。
 *
 * 键名空间（盘点自全仓，域常量仍在各域模块单源定义）：
 *   navhub_* / navhub:* / navhub.* —— 本站业务与偏好键；
 *   theme —— 主题（与 next-themes 同键）；
 *   nav_pruned_ids、pwa-reloaded 等历史键原样保留。
 * ------------------------------------------------------------------ */

/**
 * 注入替身的结构型（各域既有的子集接口——ByteStore / HomeDiyStorage /
 * CompareNotesStore / StorageWriter 等——都满足对应结构，无需改签名）。
 * 显式传 null 表示「无存储」，与不传（走浏览器探测）严格区分。
 */
export interface StorageReader {
  getItem(key: string): string | null
}
export interface StorageWriterLike {
  setItem(key: string, value: string): void
}
export interface StorageRemover {
  removeItem?(key: string): void
}
export interface StorageLister {
  readonly length: number
  key(index: number): string | null
}

/**
 * 无探活直达：getBrowserStorage 的探活在 Safari 无痕下判不可用，
 * 但无痕下 getItem 实际可读（数据随标签页关闭消失）。读路径退到直达
 * 保持改前直调的读语义；写路径直达时 setItem 照样抛、被 writeRaw 吞成
 * false，结果与探活判不可用一致。
 */
function directLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage
  } catch {
    return null
  }
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      return (globalThis as { localStorage?: Storage }).localStorage ?? null
    }
  } catch {
    return null
  }
  return null
}

function directSessionStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) return window.sessionStorage
  } catch {
    return null
  }
  try {
    if (typeof globalThis !== 'undefined' && 'sessionStorage' in globalThis) {
      return (globalThis as { sessionStorage?: Storage }).sessionStorage ?? null
    }
  } catch {
    return null
  }
  return null
}

/** 解析实际要用的存储：注入优先（显式 null = 无存储），否则探活优先、直达兜底 */
function resolveStorage<T>(
  injected: T | null | undefined,
  probe: () => Storage | null,
  direct: () => Storage | null,
): T | Storage | null {
  if (injected !== undefined) return injected
  return probe() ?? direct()
}

/** 读原始字符串；键不存在或存储不可用返回 null（与 getItem 语义一致） */
export function readRaw(key: string, injected?: StorageReader | null): string | null {
  const storage = resolveStorage(injected, getBrowserStorage, directLocalStorage)
  if (!storage) return null
  try {
    return storage.getItem(key)
  } catch {
    return null
  }
}

/**
 * 写原始字符串。
 * @returns 是否写入成功；配额超限或存储不可用返回 false，不抛异常
 */
export function writeRaw(key: string, value: string, injected?: StorageWriterLike | null): boolean {
  return tryWriteRaw(key, value, injected).ok
}

/**
 * 写原始字符串并保留失败原因：需要区分「配额满 / 不可用 / 未知」做
 * 用户提示的调用方（首页 DIY 落盘警告）用这个，error 为捕获到的原始
 * 异常；存储不可用时 error 为 null。
 */
export function tryWriteRaw(
  key: string,
  value: string,
  injected?: StorageWriterLike | null,
): { ok: true } | { ok: false; error: unknown } {
  const storage = resolveStorage(injected, getBrowserStorage, directLocalStorage)
  if (!storage) return { ok: false, error: null }
  try {
    storage.setItem(key, value)
    return { ok: true }
  } catch (error) {
    return { ok: false, error }
  }
}

/**
 * 读原始字符串，读失败时抛原始异常：给「try/catch 区分读不到与
 * 键不存在」的既有控制流用（如存储巡检的不可用判定），语义与改前
 * 直调 getItem 一致。新代码优先用 tryReadRaw 的结果对象。
 */
export function readRawOrThrow(key: string, injected?: StorageReader | null): string | null {
  const result = tryReadRaw(key, injected)
  if (!result.ok) throw result.error ?? new Error('本地存储不可用')
  return result.value
}

/**
 * 写原始字符串，失败时抛原始异常：给「try/catch 判写失败」的既有
 * 控制流用（catch 里返回错误结果/提示），语义与改前直调 setItem 一致。
 * 新代码优先用 writeRaw 的布尔返回值。
 */
export function writeRawOrThrow(key: string, value: string, injected?: StorageWriterLike | null): void {
  const result = tryWriteRaw(key, value, injected)
  if (!result.ok) throw result.error ?? new Error('本地存储不可用')
}

/** 写 JSON，失败时抛原始异常（序列化失败同样抛）；语义同 writeRawOrThrow */
export function writeJsonOrThrow(key: string, value: unknown, injected?: StorageWriterLike | null): void {
  writeRawOrThrow(key, JSON.stringify(value), injected)
}

/**
 * 读原始字符串并保留失败原因：需要区分「读不到（存储拒绝）」与
 * 「键不存在」的调用方（首页 DIY 加载警告）用这个。
 */
export function tryReadRaw(
  key: string,
  injected?: StorageReader | null,
): { ok: true; value: string | null } | { ok: false; error: unknown } {
  const storage = resolveStorage(injected, getBrowserStorage, directLocalStorage)
  if (!storage) return { ok: true, value: null }
  try {
    return { ok: true, value: storage.getItem(key) }
  } catch (error) {
    return { ok: false, error }
  }
}

/**
 * 删除键。
 * @returns 是否删除动作未抛错（替身没有 removeItem 时视为无操作成功，
 * 与改前 `storage.removeItem?.(key)` 的可选调用计数语义一致）
 */
export function removeRaw(key: string, injected?: StorageRemover | null): boolean {
  const storage = resolveStorage(injected, getBrowserStorage, directLocalStorage)
  if (!storage?.removeItem) return true
  try {
    storage.removeItem(key)
    return true
  } catch {
    return false
  }
}

/**
 * 读 JSON：键不存在、存储不可用或解析失败时返回 fallback。
 * 只做解析不做形状校验——形状守卫仍由各域自己的 parse/validate 负责。
 */
export function readJson<T>(key: string, fallback: T, injected?: StorageReader | null): T {
  const raw = readRaw(key, injected)
  if (raw === null) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

/**
 * 写 JSON（JSON.stringify 后落盘，形态与改前手写 stringify 逐字一致）。
 * @returns 是否写入成功；序列化失败（循环引用等）或配额超限返回 false
 */
export function writeJson(key: string, value: unknown, injected?: StorageWriterLike | null): boolean {
  let text: string
  try {
    text = JSON.stringify(value)
  } catch {
    return false
  }
  return writeRaw(key, text, injected)
}

/** 列出全部键（可选按前缀过滤）；存储不可用返回空数组 */
export function listKeys(prefix?: string, injected?: StorageLister | null): string[] {
  const storage = resolveStorage(injected, getBrowserStorage, directLocalStorage)
  if (!storage) return []
  try {
    const keys: string[] = []
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (key !== null && (prefix === undefined || key.startsWith(prefix))) keys.push(key)
    }
    return keys
  } catch {
    return []
  }
}

/** 批量删除键（逐个 removeRaw，单个失败不中断其余） */
export function removeKeys(keys: readonly string[], injected?: StorageRemover | null): void {
  for (const key of keys) removeRaw(key, injected)
}

/**
 * 订阅跨标签页 storage 事件（本标签页写入不触发，与原生语义一致）。
 * @returns 取消订阅函数；无 window 时返回空操作
 */
export function onStorageChange(listener: (event: StorageEvent) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener('storage', listener)
  return () => window.removeEventListener('storage', listener)
}

/**
 * 生成预绘内联脚本的读取片段：`localStorage.getItem("键名")`。
 * 预绘脚本在水合前以字符串形式注入页面、无法 import 本层，
 * 只能把片段拼进脚本；片段由本层生成保证键名引用单源、
 * `localStorage` 字面量不散落到各域脚本模板里。
 */
export function prepaintRead(key: string): string {
  return `localStorage.getItem(${JSON.stringify(key)})`
}

/* ------------------------------------------------------------------ *
 * sessionStorage：同一纪律的会话级存储（标签页关闭即清）。
 * 探测方式与 getBrowserStorage 对称（读探测，不写盘）。
 * ------------------------------------------------------------------ */

/** 取当前环境的 sessionStorage；不可用时返回 null（探测逻辑同 getBrowserStorage） */
export function getSessionStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      // 读探测（不写盘），与 getBrowserStorage 对称
      window.sessionStorage.getItem('__navhub_storage_probe__')
      return window.sessionStorage
    }
  } catch {
    // 隐私模式 / 配额禁用：继续尝试 globalThis，最终返回 null
  }
  try {
    if (typeof globalThis !== 'undefined' && 'sessionStorage' in globalThis) {
      const candidate = (globalThis as { sessionStorage?: Storage }).sessionStorage
      if (candidate) return candidate
    }
  } catch {
    // 同上：访问受限时静默退化
  }
  return null
}

/** 会话级读原始字符串；语义同 readRaw */
export function readSessionRaw(key: string, injected?: StorageReader | null): string | null {
  const storage = resolveStorage(injected, getSessionStorage, directSessionStorage)
  if (!storage) return null
  try {
    return storage.getItem(key)
  } catch {
    return null
  }
}

/** 会话级写原始字符串；语义同 writeRaw */
export function writeSessionRaw(key: string, value: string, injected?: StorageWriterLike | null): boolean {
  return tryWriteSessionRaw(key, value, injected).ok
}

/** 会话级写原始字符串并保留失败原因；语义同 tryWriteRaw */
export function tryWriteSessionRaw(
  key: string,
  value: string,
  injected?: StorageWriterLike | null,
): { ok: true } | { ok: false; error: unknown } {
  const storage = resolveStorage(injected, getSessionStorage, directSessionStorage)
  if (!storage) return { ok: false, error: null }
  try {
    storage.setItem(key, value)
    return { ok: true }
  } catch (error) {
    return { ok: false, error }
  }
}

/** 会话级读原始字符串并保留失败原因；语义同 tryReadRaw */
export function tryReadSessionRaw(
  key: string,
  injected?: StorageReader | null,
): { ok: true; value: string | null } | { ok: false; error: unknown } {
  const storage = resolveStorage(injected, getSessionStorage, directSessionStorage)
  if (!storage) return { ok: true, value: null }
  try {
    return { ok: true, value: storage.getItem(key) }
  } catch (error) {
    return { ok: false, error }
  }
}

/** 会话级写原始字符串，失败时抛原始异常；语义同 writeRawOrThrow */
export function writeSessionRawOrThrow(key: string, value: string, injected?: StorageWriterLike | null): void {
  const result = tryWriteSessionRaw(key, value, injected)
  if (!result.ok) throw result.error ?? new Error('会话存储不可用')
}

/** 会话级写 JSON，失败时抛原始异常；语义同 writeJsonOrThrow */
export function writeSessionJsonOrThrow(key: string, value: unknown, injected?: StorageWriterLike | null): void {
  writeSessionRawOrThrow(key, JSON.stringify(value), injected)
}

/** 会话级删键；语义同 removeRaw */
export function removeSessionRaw(key: string, injected?: StorageRemover | null): boolean {
  const storage = resolveStorage(injected, getSessionStorage, directSessionStorage)
  if (!storage?.removeItem) return true
  try {
    storage.removeItem(key)
    return true
  } catch {
    return false
  }
}

/** 会话级读 JSON；语义同 readJson */
export function readSessionJson<T>(key: string, fallback: T, injected?: StorageReader | null): T {
  const raw = readSessionRaw(key, injected)
  if (raw === null) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

/** 会话级写 JSON；语义同 writeJson */
export function writeSessionJson(key: string, value: unknown, injected?: StorageWriterLike | null): boolean {
  let text: string
  try {
    text = JSON.stringify(value)
  } catch {
    return false
  }
  return writeSessionRaw(key, text, injected)
}
