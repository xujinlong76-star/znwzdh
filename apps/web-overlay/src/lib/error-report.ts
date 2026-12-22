/**
 * 崩溃页面的「翻译层」：把异常翻译成用户能据此行动的一句话。
 *
 * 背景（真实用户痛点）：之前的 `app/error.tsx` 把 `error.message` 直接当成
 * 正文展示——生产环境里那通常是 `Minified React error #418`、`ChunkLoadError`
 * 这类英文内部信息。用户看到的是「页面渲染遇到错误」+ 一行看不懂的字，
 * 既不知道是不是自己操作错了，也不知道该做什么；反馈时也只会说「坏了」，
 * 因为页面上没有任何可用于定位的编号。
 *
 * 这里把「异常 → 该怎么办」的判定抽成纯函数（可单测），组件只负责渲染：
 *   - 分类：资源分块（发版瞬间最常见）/ 网络 / 水合不一致 / 本机存储满 / 真运行时异常；
 *   - 说明：每类都给出「这是什么 + 现在该做什么」；
 *   - 定位：透出 Next 的 digest（服务端错误的唯一可对应编号），
 *     并过滤掉对用户毫无意义的 detail（如压缩后的 React 错误），
 *     让「可复制的反馈信息」真的有信息量。
 */

/** 崩溃分类。命名即结论，组件据此选文案。 */
export type CrashKind = 'chunk' | 'network' | 'hydration' | 'storage' | 'runtime'

export interface CrashInfo {
  kind: CrashKind
  /** 顶部小标签 */
  badge: string
  title: string
  /** 「发生了什么 + 现在该做什么」 */
  hint: string
  /** 原始异常信息；对用户无意义时为 undefined（不要拿压缩错误当正文） */
  detail?: string
  /** 可与服务端日志对应的编号；没有则 undefined */
  digest?: string
  /** 错误名（Error/TypeError/ChunkLoadError…）；恒存在，无 digest 时靠它+指纹定位 */
  errorName: string
  /** 稳定指纹：同名同消息同指纹；恒存在（2026-12-12 截断事故：无编号卡也要能反馈） */
  fingerprint: string
  /** 「重新加载」是否有可能解决（存储满之类重试没用） */
  retryable: boolean
}

// 从任意错误值里取原始消息：Error、字符串、带 message 的对象依次尝试，其余返回空串
function rawMessage(error: unknown): string {
  if (error instanceof Error && typeof error.message === 'string') return error.message.trim()
  if (typeof error === 'string') return error.trim()
  if (typeof error === 'object' && error !== null) {
    const m = (error as { message?: unknown }).message
    if (typeof m === 'string') return m.trim()
  }
  return ''
}

/** 压缩后的 React 错误对用户零信息量（要的是「刷新一下」，不是这行字） */
function isUselessDetail(message: string): boolean {
  if (!message) return true
  return /^Minified React error/i.test(message) || /^error #\d+/i.test(message)
}

function errorNameOf(error: unknown): string {
  if (error instanceof Error && error.name) return error.name
  if (typeof error === 'object' && error !== null) {
    const n = (error as { name?: unknown }).name
    if (typeof n === 'string' && n.trim()) return n.trim()
  }
  return typeof error === 'string' && error.trim() ? 'Error' : 'UnknownError'
}

/** FNV-1a 指纹（与 client-error-report 同算法族）：只为同错可对照，不含原文。 */
function crashFingerprint(errorName: string, message: string): string {
  const text = (errorName + ':' + message).replace(/\s+/g, ' ').trim()
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/**
 * 按报错文案把崩溃归类：chunk 加载失败、网络错误、水合失败、存储配额超限，其余归为 runtime。
 * @param message 报错文案
 * @returns 崩溃类别
 */
export function classifyCrash(message: string): CrashKind {
  if (/ChunkLoadError|Loading chunk|Loading CSS chunk|Failed to load chunk/i.test(message)) return 'chunk'
  if (/Failed to fetch|NetworkError|Load failed|Network request failed|net::ERR|ERR_NETWORK/i.test(message)) {
    return 'network'
  }
  if (/hydrat|Text content does not match|server-rendered HTML/i.test(message)) return 'hydration'
  if (/QuotaExceededError|exceeded the quota/i.test(message)) return 'storage'
  return 'runtime'
}

/**
 * 异常 → 崩溃页文案。
 *
 * `digest` 由 Next 注入（服务端渲染失败时才有），是用户唯一能拿去对应的编号，
 * 有就一定要露出来；`retryable=false` 的分类（如本机存储满）不给重试按钮，
 * 免得用户按一个按了也没用的按钮。
 */
export function describeCrash(error: unknown, digest?: string): CrashInfo {
  const message = rawMessage(error)
  const kind = classifyCrash(message)
  const id = typeof digest === 'string' && digest.trim() ? digest.trim() : undefined

  const errorName = errorNameOf(error)
  const base = { kind, digest: id, errorName, fingerprint: crashFingerprint(errorName, message) }

  switch (kind) {
    case 'chunk':
      return {
        ...base,
        badge: '资源加载失败',
        title: '页面资源已更新',
        hint: '站点刚发布过新版本，当前页面还在用旧资源。点「重新加载」即可拿到新版页面。',
        detail: message || undefined,
        retryable: true,
      }
    case 'network':
      return {
        ...base,
        badge: '网络请求失败',
        title: '网络请求没有成功',
        hint: '请先确认网络连接正常；若网络没问题，可能是数据中枢暂时不可达，稍后重试通常即可恢复。',
        detail: message || undefined,
        retryable: true,
      }
    case 'hydration':
      return {
        ...base,
        badge: '页面状态不一致',
        title: '页面与数据不一致',
        hint: '页面刚更新过，或数据在渲染途中发生了变化。重新加载即可恢复，你的收藏等本地数据不受影响。',
        detail: undefined,
        retryable: true,
      }
    case 'storage':
      return {
        ...base,
        badge: '本机存储已满',
        title: '浏览器本地存储空间不足',
        hint: '收藏、偏好等本地数据可能无法保存。可清理该站点的浏览器数据后重试；云端收藏不受影响。',
        detail: message || undefined,
        retryable: false,
      }
    default: {
      const detail = isUselessDetail(message) ? undefined : message
      return {
        ...base,
        badge: '运行时异常',
        title: '页面渲染遇到错误',
        // 诊断块恒渲染（指纹/错误名/时间/路径），文案与实际一致（2026-12-12）。
        hint: id
          ? '重新加载通常可以恢复。若反复出现，请把下面的编号与诊断信息一并反馈，便于定位。'
          : '重新加载通常可以恢复。若反复出现，请复制下方诊断信息一并反馈，便于定位。',
        detail,
        retryable: true,
      }
    }
  }
}

/** 拼出一段可直接粘贴到反馈里的诊断文本（不含任何隐私数据） */
export function crashReportText(info: CrashInfo): string {
  const lines = ['[58q8崩溃反馈]', '类型：' + info.badge, '说明：' + info.title]
  lines.push('指纹：' + info.fingerprint)
  lines.push('错误名：' + info.errorName)
  if (info.digest) lines.push('编号：' + info.digest)
  if (info.detail) lines.push('详情：' + info.detail)
  // SSR / 测试环境下没有 window，就不写空行
  if (typeof window !== 'undefined' && window.location?.pathname) lines.push('页面：' + window.location.pathname)
  lines.push('时间：' + new Date().toISOString())
  return lines.join('\n')
}
