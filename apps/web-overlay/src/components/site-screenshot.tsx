'use client'

/**
 * 详情页站点截图槽（U-5 + 本机自动截图升级）。
 *
 * 优先级：
 *   1. 若站点已有服务端 screenshotKey（/api/... 或 http(s) URL）→ 直接渲染；
 *   2. 若无服务端截图 → 打开详情页时自动在用户浏览器端获取预览截图，
 *      压缩为 WebP 后仅保存在用户本机 IndexedDB（navhub_local_screenshots_v1），
 *      绝不上传到服务器；再次访问 0ms 从本机秒出；
 *   3. 自动获取失败或目标为私网/非法地址时，诚实回落「站点图标 + 暂无截图」占位，
 *      并支持悬停手动刷新、清除本机缓存或 Ctrl+V 粘贴自定义截图（同样仅存本机）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ImageOff, Loader2, RefreshCw, Trash2 } from 'lucide-react'
import { SiteFavicon } from '@/components/site-favicon'
import {
  buildClientScreenshotCandidates,
  deleteLocalScreenshot,
  encodeImageToLocalDataUrl,
  getLocalScreenshot,
  saveLocalScreenshot,
} from '@/lib/local-screenshot-cache'

/** screenshotKey → 可渲染的 img src；不合规（空/相对路径/非 http）回 null 走占位 */
export function screenshotSrc(key: string | null | undefined): string | null {
  if (!key) return null
  const v = key.trim()
  if (/^https?:\/\//i.test(v) || v.startsWith('/')) return v
  return null
}

type AutoPhase = 'idle' | 'checking-local' | 'cached-local' | 'capturing' | 'rendered-live' | 'failed'

export function SiteScreenshot({
  title,
  url,
  iconKey,
  screenshotKey,
}: {
  title: string
  url: string
  iconKey?: string | null
  screenshotKey?: string | null
}) {
  const serverShot = screenshotSrc(screenshotKey)
  const candidates = useMemo(() => buildClientScreenshotCandidates(url), [url])

  const [phase, setPhase] = useState<AutoPhase>('idle')
  const [localDataUrl, setLocalDataUrl] = useState<string | null>(null)
  const [candidateIdx, setCandidateIdx] = useState(0)
  const [captureNonce, setCaptureNonce] = useState(0)
  const imgRef = useRef<HTMLImageElement | null>(null)

  // 打开详情页且无服务端截图时：先查本机 IndexedDB，未命中再自动在客户端拉取预览图
  useEffect(() => {
    if (serverShot) {
      setPhase('idle')
      setLocalDataUrl(null)
      return
    }
    if (candidates.length === 0) {
      setPhase('failed')
      setLocalDataUrl(null)
      return
    }

    let cancelled = false
    setPhase('checking-local')
    void getLocalScreenshot(url).then((cached) => {
      if (cancelled) return
      if (cached?.dataUrl) {
        setLocalDataUrl(cached.dataUrl)
        setPhase('cached-local')
      } else {
        setLocalDataUrl(null)
        setCandidateIdx(0)
        setPhase('capturing')
      }
    })
    return () => {
      cancelled = true
    }
  }, [serverShot, url, candidates.length, captureNonce])

  // 单源抓取 14 秒超时兜底：防慢源一直转圈，自动切备用源或诚实回落占位
  useEffect(() => {
    if (phase !== 'capturing') return
    const timer = window.setTimeout(() => {
      if (candidateIdx + 1 < candidates.length) {
        setCandidateIdx((i) => i + 1)
      } else {
        setPhase('failed')
      }
    }, 14_000)
    return () => window.clearTimeout(timer)
  }, [phase, candidateIdx, candidates.length])

  const handleAutoImageLoad = useCallback(() => {
    const img = imgRef.current
    if (!img || img.naturalWidth < 100 || img.naturalHeight < 60) {
      if (candidateIdx + 1 < candidates.length) {
        setCandidateIdx((i) => i + 1)
      } else {
        setPhase('failed')
      }
      return
    }
    // 尝试经 canvas 压缩并仅存入用户本机 IndexedDB（绝不上传服务器）
    const encoded = encodeImageToLocalDataUrl(img)
    if (encoded) {
      setLocalDataUrl(encoded)
      setPhase('cached-local')
      void saveLocalScreenshot(url, encoded, 'auto')
    } else {
      setPhase('rendered-live')
    }
  }, [candidateIdx, candidates.length, url])

  const handleAutoImageError = useCallback(() => {
    if (candidateIdx + 1 < candidates.length) {
      setCandidateIdx((i) => i + 1)
    } else {
      setPhase('failed')
    }
  }, [candidateIdx, candidates.length])

  const handleRefreshCapture = useCallback(async () => {
    await deleteLocalScreenshot(url)
    setLocalDataUrl(null)
    setCandidateIdx(0)
    setCaptureNonce((n) => n + 1)
  }, [url])

  const handleClearLocal = useCallback(async () => {
    await deleteLocalScreenshot(url)
    setLocalDataUrl(null)
    setPhase('failed')
  }, [url])

  // 支持用户在聚焦截图槽时直接 Ctrl+V 粘贴本机截图（仅存本机 IndexedDB）
  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLElement>) => {
      if (serverShot) return
      const items = e.clipboardData?.items
      if (!items) return
      for (const item of Array.from(items)) {
        if (!item.type.startsWith('image/')) continue
        const file = item.getAsFile()
        if (!file) continue
        e.preventDefault()
        const reader = new FileReader()
        reader.onload = () => {
          const result = typeof reader.result === 'string' ? reader.result : null
          if (!result || !result.startsWith('data:image/')) return
          const tmpImg = new Image()
          tmpImg.onload = () => {
            const compressed = encodeImageToLocalDataUrl(tmpImg) || result
            setLocalDataUrl(compressed)
            setPhase('cached-local')
            void saveLocalScreenshot(url, compressed, 'paste')
          }
          tmpImg.src = result
        }
        reader.readAsDataURL(file)
        break
      }
    },
    [serverShot, url],
  )

  const liveCandidateUrl = phase === 'capturing' || phase === 'rendered-live' ? candidates[candidateIdx] ?? null : null
  const displayShot = serverShot ?? localDataUrl ?? (phase === 'rendered-live' ? liveCandidateUrl : null)
  const isLocalOrigin = !serverShot && Boolean(displayShot)

  return (
    <figure
      tabIndex={serverShot ? undefined : 0}
      onPaste={handlePaste}
      aria-label={displayShot ? `${title} 界面截图` : `${title} 暂无截图`}
      data-testid="site-screenshot-slot"
      data-local-screenshot={isLocalOrigin ? 'true' : undefined}
      className="group relative overflow-hidden rounded-xl border border-border/60 bg-background/60 aspect-[16/10] max-h-[320px] w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {displayShot ? (
        // 站点截图资产或本机 IndexedDB 缓存图，不经 Next 图片优化器以免二次代理
        // 移动端 390×844 实测这张图就是 LCP 元素（3.0–3.7s，取决于 hydration +
        // IndexedDB 读取完成时刻）；它位于首屏，lazy 只会把解码再往后推，
        // 故 eager + 异步解码；服务端真图再加高优先级与其抢带宽。
        // 试过改成背景图：Chrome 仍把带背景的块算作 LCP 候选，且出现
        // 0.1 的插入位移，已回退（2026-12-14 实测）。
        <img
          src={displayShot}
          alt={`${title} 界面截图`}
          className="absolute inset-0 w-full h-full object-cover object-top"
          loading="eager"
          decoding="async"
          fetchPriority={serverShot ? 'high' : undefined}
        />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-muted-foreground">
          <span className="w-10 h-10 rounded-lg bg-muted/60 border border-border/50 p-1.5 flex items-center justify-center overflow-hidden">
            <SiteFavicon title={title} url={url} icon={iconKey ?? undefined} />
          </span>
          {phase === 'capturing' || phase === 'checking-local' ? (
            <span className="inline-flex items-center gap-1.5 text-[11px]" data-testid="screenshot-capturing-hint">
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden />
              正在本机自动获取截图…
            </span>
          ) : (
            <div className="flex flex-col items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-[11px]">
                <ImageOff className="w-3.5 h-3.5" aria-hidden />
                暂无截图
              </span>
              {candidates.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleRefreshCapture()}
                  className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-background px-2.5 py-0.5 text-[11px] text-muted-foreground hover:border-primary/40 hover:text-foreground transition-colors cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" aria-hidden />
                  重新本机截图
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* 隐藏离屏加载器：仅在客户端自动抓取阶段挂载，加载完成后立即压缩写入本机 IndexedDB 并卸载 */}
      {!serverShot && phase === 'capturing' && liveCandidateUrl ? (
        <img
          ref={imgRef}
          key={`${candidateIdx}-${captureNonce}`}
          src={liveCandidateUrl}
          alt=""
          aria-hidden="true"
          crossOrigin="anonymous"
          onLoad={handleAutoImageLoad}
          onError={handleAutoImageError}
          className="sr-only"
        />
      ) : null}

      {/* 本机截图角标与管理操作（悬停显现，不干扰正常浏览） */}
      {isLocalOrigin && (
        <div className="absolute bottom-2 right-2 z-10 flex items-center gap-1 opacity-85 group-hover:opacity-100 transition-opacity">
          <span
            data-testid="local-screenshot-badge"
            title="该截图由浏览器自动获取并仅缓存在你本机电脑（IndexedDB），不会上传至服务器"
            className="rounded-full border border-border/70 bg-background/90 px-2 py-0.5 text-[10px] font-medium text-muted-foreground backdrop-blur-xs"
          >
            仅存本机
          </span>
          <button
            type="button"
            onClick={() => void handleRefreshCapture()}
            title="重新在本机获取最新截图"
            aria-label="重新在本机获取截图"
            className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-border/70 bg-background/90 text-muted-foreground hover:text-foreground backdrop-blur-xs transition-colors cursor-pointer"
          >
            <RefreshCw className="h-3 w-3" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => void handleClearLocal()}
            title="清除本机缓存的这张截图"
            aria-label="清除本机缓存截图"
            className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-border/70 bg-background/90 text-muted-foreground hover:text-destructive-text backdrop-blur-xs transition-colors cursor-pointer"
          >
            <Trash2 className="h-3 w-3" aria-hidden />
          </button>
        </div>
      )}
    </figure>
  )
}
