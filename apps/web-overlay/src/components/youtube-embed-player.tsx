'use client'

import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, ExternalLink, RefreshCw } from 'lucide-react'
import {
  classifyYoutubeEmbedError,
  type YoutubeEmbedErrorKind,
} from '@/lib/youtube-embeddable'

/**
 * YouTube 内嵌播放器（M7）：走 IFrame API 而不是裸 iframe，
 * 这样禁嵌（101/150）/不存在（100）能被 onError 捕获并给出
 * 如实兜底（去原站看），而不是让用户对着 YT 的内嵌错误屏猜。
 */

interface YtPlayer {
  destroy: () => void
}

interface YtApi {
  Player: new (
    el: HTMLElement,
    opts: {
      videoId: string
      playerVars?: Record<string, number | string>
      events?: {
        onError?: (e: { data: number }) => void
        onReady?: () => void
      }
    },
  ) => YtPlayer
}

declare global {
  interface Window {
    YT?: YtApi
    onYouTubeIframeAPIReady?: () => void
  }
}

let apiPromise: Promise<YtApi> | null = null

/** API 脚本加载超时：不可达网络下脚本会挂起不报错（2026-12-18
 *  播放器 unavailable），超时后落明确错误态（去原站/重试），
 *  不让用户对着黑框无限等。 */
const API_LOAD_TIMEOUT_MS = 10_000

function loadYoutubeApi(): Promise<YtApi> {
  if (window.YT?.Player) return Promise.resolve(window.YT)
  if (apiPromise) return apiPromise
  apiPromise = new Promise<YtApi>((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady
    const timer = setTimeout(() => {
      apiPromise = null
      reject(new Error('YouTube IFrame API 加载超时'))
    }, API_LOAD_TIMEOUT_MS)
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timer)
      prev?.()
      if (window.YT?.Player) resolve(window.YT)
      else {
        apiPromise = null
        reject(new Error('YouTube IFrame API 未就绪'))
      }
    }
    const script = document.createElement('script')
    script.src = 'https://www.youtube.com/iframe_api'
    script.async = true
    script.onerror = () => {
      clearTimeout(timer)
      apiPromise = null
      reject(new Error('YouTube IFrame API 加载失败'))
    }
    document.head.appendChild(script)
  })
  return apiPromise
}

const ERROR_COPY: Record<YoutubeEmbedErrorKind, { title: string; body: string }> = {
  embed_blocked: {
    title: '该视频禁止站外嵌入',
    body: '视频所有者关闭了嵌入播放，本站内嵌播放器无法播放。可以去 YouTube 原站观看。',
  },
  not_found: {
    title: '该视频已不存在',
    body: '视频可能已被删除或设为私密。可以去 YouTube 原站确认，或换一条推荐视频。',
  },
  invalid: {
    title: '播放参数无效',
    body: '嵌入参数有误，无法开始播放。可以去 YouTube 原站观看。',
  },
  player_error: {
    title: '播放器出错',
    body: 'YouTube 播放器返回了错误。可以重试，或去 YouTube 原站观看。',
  },
}

export function YoutubeEmbedPlayer({
  videoId,
  title,
  startSec,
  watchUrl,
}: {
  videoId: string
  title: string
  startSec?: number | null
  watchUrl: string
}) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [errorKind, setErrorKind] = useState<YoutubeEmbedErrorKind | null>(null)
  const [retryNonce, setRetryNonce] = useState(0)

  useEffect(() => {
    let cancelled = false
    let player: YtPlayer | null = null
    setErrorKind(null)
    loadYoutubeApi()
      .then((YT) => {
        if (cancelled || !hostRef.current) return
        hostRef.current.replaceChildren()
        const mount = document.createElement('div')
        mount.className = 'h-full w-full'
        hostRef.current.appendChild(mount)
        player = new YT.Player(mount, {
          videoId,
          playerVars: {
            autoplay: 1,
            rel: 0,
            ...(startSec && startSec > 0 ? { start: Math.floor(startSec) } : {}),
          },
          events: {
            onError: (e) => {
              if (!cancelled) setErrorKind(classifyYoutubeEmbedError(e.data))
            },
          },
        })
      })
      .catch(() => {
        if (!cancelled) setErrorKind('player_error')
      })
    return () => {
      cancelled = true
      try {
        player?.destroy()
      } catch {
        // 播放器已销毁时忽略
      }
    }
  }, [videoId, startSec, retryNonce])

  if (errorKind) {
    const copy = ERROR_COPY[errorKind]
    return (
      <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black shadow-2xl">
        <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
          <AlertTriangle className="h-8 w-8 text-pinned-foreground" aria-hidden />
          <p className="text-base font-semibold text-white">{copy.title}</p>
          <p className="max-w-md text-sm text-white/70">{copy.body}</p>
          <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
            <a
              href={watchUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-white px-4 text-sm font-medium text-black transition-colors hover:bg-white/85"
            >
              <ExternalLink className="h-4 w-4" aria-hidden />
              在 YouTube 打开
            </a>
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-white/30 px-4 text-sm font-medium text-white transition-colors hover:bg-white/10"
            >
              <RefreshCw className="h-4 w-4" aria-hidden />
              重试
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black shadow-2xl">
      <div ref={hostRef} className="h-full w-full" role="region" aria-label={title} />
    </div>
  )
}
