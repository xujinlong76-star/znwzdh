'use client'

/**
 * A3 场景包一键分享 URL 按钮（长尾页 /scenes/[id] 专用，零外部依赖，体积极小）。
 *
 * 行为：优先走 navigator.clipboard.writeText；受限环境退化为隐藏 textarea execCommand('copy')；
 * 两者均不可用时诚实提示「请手动复制地址栏链接」，绝不假装复制成功。
 */
import { useState } from 'react'
import { Check, Copy } from 'lucide-react'

export interface SceneShareButtonProps {
  sceneId: string
  title: string
  stepAnchor?: string
  label?: string
  className?: string
}

function buildShareUrl(sceneId: string, stepAnchor?: string): string {
  const path = `/scenes/${encodeURIComponent(sceneId)}${stepAnchor ? `#${stepAnchor}` : ''}`
  if (typeof window === 'undefined') return path
  return `${window.location.origin}${path}`
}

async function copyShareText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // 继续走降级分支
    }
  }
  if (typeof document === 'undefined') return false
  try {
    const el = document.createElement('textarea')
    el.value = text
    el.setAttribute('readonly', '')
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(el)
    return ok
  } catch {
    return false
  }
}

export function SceneShareButton({ sceneId, title, stepAnchor, label = '复制分享链接', className = '' }: SceneShareButtonProps) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle')

  const handleCopy = async () => {
    const url = buildShareUrl(sceneId, stepAnchor)
    const ok = await copyShareText(url)
    setStatus(ok ? 'copied' : 'failed')
    if (ok) {
      window.setTimeout(() => setStatus('idle'), 2200)
    }
  }

  return (
    <button
      type="button"
      data-testid="scene-share-button"
      aria-label={status === 'copied' ? `已复制「${title}」分享链接` : `复制「${title}」分享链接`}
      onClick={() => void handleCopy()}
      className={[
        'inline-flex min-h-11 sm:min-h-10 items-center gap-1.5 rounded-xl border px-3 text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        status === 'copied'
          ? 'border-success/40 bg-success/10 text-success-foreground'
          : status === 'failed'
            ? 'border-pinned/40 bg-pinned/10 text-pinned-foreground'
            : 'border-border bg-card text-foreground hover:border-primary/40 hover:text-primary',
        className,
      ].join(' ')}
    >
      {status === 'copied' ? (
        <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
      ) : (
        <Copy className="h-4 w-4 shrink-0" aria-hidden="true" />
      )}
      <span>
        {status === 'copied'
          ? '已复制分享链接'
          : status === 'failed'
            ? '复制受限，请复制地址栏'
            : label}
      </span>
    </button>
  )
}
