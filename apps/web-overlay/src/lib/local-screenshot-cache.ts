/**
 * 纯客户端本机站点截图缓存（IndexedDB，零服务器存储、零上传）。
 *
 * 隐私与安全约束：
 *   - 截图数据 100% 存储在用户当前浏览器的 IndexedDB（`navhub_local_screenshots_v1`），绝不发往本站服务器；
 *   - 仅对公网 http(s) 地址生成截图候选，严格拦截 localhost / 内网 IP（10.x / 172.16-31.x / 192.168.x / 127.x），
 *     绝不将用户内网地址外泄给第三方截图渲染源；
 *   - 自动 LRU 限额（最多 120 张、30 天 TTL），避免无限占用用户本机磁盘空间。
 */

export interface LocalScreenshotEntry {
  urlKey: string
  dataUrl: string
  capturedAt: number
  updatedAt: number
  source: 'auto' | 'paste'
}

const DB_NAME = 'navhub_local_screenshots_v1'
const STORE_NAME = 'shots'
const DB_VERSION = 1
const MAX_LOCAL_ENTRIES = 120
const TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 天

function isPrivateOrLocalHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!h || h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.internal')) {
    return true
  }
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) {
    return true
  }
  const m172 = h.match(/^172\.(\d{1,3})\./)
  if (m172) {
    const second = Number(m172[1])
    if (second >= 16 && second <= 31) return true
  }
  return false
}

/** 将站点 URL 归一化为稳定缓存键（仅放行公网 http/https，私网/非法协议返回 null） */
export function normalizeScreenshotUrlKey(rawUrl: string): string | null {
  try {
    const u = new URL(String(rawUrl || '').trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    if (u.username || u.password) return null
    if (isPrivateOrLocalHost(u.hostname)) return null
    const host = u.hostname.replace(/^www\./i, '').toLowerCase()
    const path = u.pathname.replace(/\/+$/, '') || ''
    return `${u.protocol}//${host}${path}`
  } catch {
    return null
  }
}

/** 构造客户端直出截图候选地址（通过 <img> 加载，不经本站服务器，符合 img-src https:） */
export function buildClientScreenshotCandidates(rawUrl: string): string[] {
  const key = normalizeScreenshotUrlKey(rawUrl)
  if (!key) return []
  let targetUrl: string
  try {
    const u = new URL(rawUrl.trim())
    targetUrl = `${u.protocol}//${u.hostname}${u.pathname}${u.search}`
  } catch {
    return []
  }
  return [
    // 主源：支持 Access-Control-Allow-Origin: *，加载后可经 canvas 压缩转存本机 IndexedDB
    `https://image.thum.io/get/width/1200/crop/750/noanimate/${targetUrl}`,
    // 备用源：WordPress mShots（浏览器环境直接出图）
    `https://s0.wp.com/mshots/v1/${encodeURIComponent(targetUrl)}?w=1200&h=750`,
  ]
}

/** 将已加载的跨域 <img> 压缩编码为轻量 WebP/JPEG dataURL 供本机缓存 */
export function encodeImageToLocalDataUrl(img: HTMLImageElement, maxWidth = 1200): string | null {
  if (typeof document === 'undefined') return null
  const nw = img.naturalWidth
  const nh = img.naturalHeight
  if (!nw || !nh || nw < 100 || nh < 60) return null
  const scale = nw > maxWidth ? maxWidth / nw : 1
  const w = Math.max(1, Math.round(nw * scale))
  const h = Math.max(1, Math.round(nh * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  try {
    ctx.drawImage(img, 0, 0, w, h)
    const webp = canvas.toDataURL('image/webp', 0.82)
    if (webp.startsWith('data:image/webp')) return webp
    const jpeg = canvas.toDataURL('image/jpeg', 0.82)
    return jpeg.startsWith('data:image/jpeg') ? jpeg : null
  } catch {
    // 若远端图片未返回 CORS 允许头导致 canvas 污染，静默返回 null（仍可展示原图）
    return null
  }
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || typeof window.indexedDB === 'undefined') {
    return Promise.resolve(null)
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'urlKey' })
          store.createIndex('updatedAt', 'updatedAt', { unique: false })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

export async function getLocalScreenshot(rawUrl: string, nowMs = Date.now()): Promise<LocalScreenshotEntry | null> {
  const urlKey = normalizeScreenshotUrlKey(rawUrl)
  if (!urlKey) return null
  const db = await openDb()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).get(urlKey)
      req.onsuccess = () => {
        const entry = req.result as LocalScreenshotEntry | undefined
        if (!entry || typeof entry.dataUrl !== 'string' || !entry.dataUrl.startsWith('data:image/')) {
          resolve(null)
          return
        }
        if (nowMs - entry.capturedAt > TTL_MS) {
          resolve(null)
          return
        }
        resolve(entry)
      }
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    } finally {
      setTimeout(() => db.close(), 0)
    }
  })
}

export async function saveLocalScreenshot(
  rawUrl: string,
  dataUrl: string,
  source: 'auto' | 'paste' = 'auto',
  nowMs = Date.now(),
): Promise<boolean> {
  const urlKey = normalizeScreenshotUrlKey(rawUrl)
  if (!urlKey || !dataUrl.startsWith('data:image/')) return false
  const db = await openDb()
  if (!db) return false
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      const entry: LocalScreenshotEntry = {
        urlKey,
        dataUrl,
        capturedAt: nowMs,
        updatedAt: nowMs,
        source,
      }
      store.put(entry)

      // 超过 120 条时按 updatedAt 淘汰最旧条目，控制本机磁盘占用
      const countReq = store.count()
      countReq.onsuccess = () => {
        const excess = countReq.result - MAX_LOCAL_ENTRIES
        if (excess > 0) {
          const idx = store.index('updatedAt')
          let deleted = 0
          const cursorReq = idx.openCursor()
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result
            if (cursor && deleted < excess) {
              cursor.delete()
              deleted++
              cursor.continue()
            }
          }
        }
      }

      tx.oncomplete = () => resolve(true)
      tx.onerror = () => resolve(false)
    } catch {
      resolve(false)
    } finally {
      setTimeout(() => db.close(), 100)
    }
  })
}

export async function deleteLocalScreenshot(rawUrl: string): Promise<void> {
  const urlKey = normalizeScreenshotUrlKey(rawUrl)
  if (!urlKey) return
  const db = await openDb()
  if (!db) return
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).delete(urlKey)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    } finally {
      setTimeout(() => db.close(), 50)
    }
  })
}
