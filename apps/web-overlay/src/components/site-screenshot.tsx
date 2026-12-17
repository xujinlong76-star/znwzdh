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
import { ImageOff, Loader2, RefreshCw, Trash2, X, ZoomIn } from 'lucide-react'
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

  /**
   * 初始阶段直接进 `capturing`（只要没服务端截图且有候选源）：
   * 这样 SSR 的 HTML 里就带上了候选预览 <img>，浏览器在解析 HTML 时就开始
   * 下载，而不是等 hydration 之后才发请求。实测 390×844 下这能把详情页
   * LCP 从 3.0–4.1s 拉回到 1s 量级（原先要等 React 挂载才起请求）。
   * 本机缓存命中时随后再用缓存图替换（更清晰、零网络）。
   */
  const [phase, setPhase] = useState<AutoPhase>(serverShot ? 'idle' : candidates.length > 0 ? 'capturing' : 'failed')
  const [localDataUrl, setLocalDataUrl] = useState<string | null>(null)
  const [candidateIdx, setCandidateIdx] = useState(0)
  const [captureNonce, setCaptureNonce] = useState(0)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const imgRef = useRef<HTMLImageElement | null>(null)

  useEffect(() => {
    if (!lightboxOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [lightboxOpen])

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
    // 注意：这里**不**把 phase 切到 checking-local —— 那会把 SSR 里已经开始
    // 下载的候选图卸载掉、重新起一次请求，等于把提前加载的收益又还回去。
    // 查缓存期间保持 capturing，命中后再无缝换成缓存图。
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
  // 还在抓取阶段时，直接把候选图渲染成可见预览：SSR 输出即可触发下载与首屏绘制
  const pendingCandidate = !displayShot && phase === 'capturing' ? candidates[candidateIdx] ?? null : null
  const isLocalOrigin = !serverShot && Boolean(displayShot)

  return (
    <>
      <figure
        tabIndex={serverShot ? undefined : 0}
        onPaste={handlePaste}
        aria-label={displayShot ? `${title} 界面截图` : `${title} 暂无截图`}
        data-testid="site-screenshot-slot"
        data-local-screenshot={isLocalOrigin ? 'true' : undefined}
        className="group relative overflow-hidden rounded-xl border border-border/70 bg-background/70 aspect-[16/10] max-h-[240px] w-full shadow-2xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {displayShot ? (
          <>
            <img
              src={displayShot}
              alt={`${title} 界面截图`}
              onClick={() => setLightboxOpen(true)}
              className="absolute inset-0 w-full h-full object-cover object-top cursor-zoom-in transition-transform duration-300 group-hover:scale-[1.02]"
              loading="eager"
              decoding="async"
              fetchPriority={serverShot ? 'high' : undefined}
            />
            <button
              type="button"
              onClick={() => setLightboxOpen(true)}
              aria-label={`放大查看 ${title} 界面截图`}
              className="absolute top-2 right-2 z-10 inline-flex h-7 items-center gap-1 rounded-full border border-border/70 bg-background/90 px-2 text-[10px] font-medium text-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 backdrop-blur-xs transition-opacity cursor-pointer"
            >
              <ZoomIn className="h-3 w-3" aria-hidden />
              <span>查看大图</span>
            </button>
          </>
        ) : pendingCandidate ? (
          <>
            <img
              ref={imgRef}
              key={`${candidateIdx}-${captureNonce}`}
              src={pendingCandidate}
              alt={`${title} 界面截图`}
              crossOrigin="anonymous"
              referrerPolicy="no-referrer"
              onLoad={handleAutoImageLoad}
              onError={handleAutoImageError}
              loading="eager"
              decoding="async"
              fetchPriority="high"
              className="absolute inset-0 w-full h-full object-cover object-top"
            />
            <span
              className="pointer-events-none absolute top-2 left-2 z-10 inline-flex items-center gap-1 rounded-full border border-border/70 bg-background/85 px-2 py-0.5 text-[10px] text-muted-foreground backdrop-blur-xs"
              data-testid="screenshot-loading-pill"
            >
              <Loader2 className="w-3 h-3 animate-spin" aria-hidden />
              加载预览
            </span>
          </>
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

      {/* 隐藏离屏加载器已移除：候选图直接作为可见预览渲染，onLoad 后压缩写入本机 IndexedDB */}

      {/* 本机截图角标与管理操作（常态隐藏，悬停时浮现，避免干扰首屏预览） */}
      {isLocalOrigin && (
        <div className="absolute bottom-2 right-2 z-10 flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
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

      {/* 点击全屏 Lightbox 预览大图 */}
      {lightboxOpen && displayShot && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${title} 大图预览`}
          onClick={() => setLightboxOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-background/85 p-4 sm:p-8 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-h-[88vh] max-w-5xl overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
          >
            <button
              type="button"
              onClick={() => setLightboxOpen(false)}
              aria-label="关闭大图预览"
              className="absolute top-3 right-3 z-10 inline-flex h-9 w-9 items-center justify-center rounded-full border border-border bg-background/90 text-foreground hover:bg-muted cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
            <img
              src={displayShot}
              alt={`${title} 界面大图`}
              className="max-h-[86vh] w-auto object-contain"
            />
          </div>
        </div>
      )}
    </>
  )
}
