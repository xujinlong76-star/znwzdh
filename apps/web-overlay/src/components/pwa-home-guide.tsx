'use client'

/**
 * PWA 设为主页 / 新标签页诚实引导。
 *
 * 纪律：现代浏览器禁止网页静默修改用户首页或新标签页设置，
 * 因此本组件如实说明「不会自动改写浏览器设置」，仅提供一键复制网址与主流浏览器手动步骤，
 * 以及浏览器支持时的桌面安装入口（复用 window.__navhubInstallPrompt）。
 */
import { useEffect, useRef, useState } from 'react'
import { Check, Copy, Download, Home } from 'lucide-react'
import { copyText } from '@/lib/clipboard'

export interface HomeGuideBrowser {
  id: 'chrome' | 'edge' | 'firefox' | 'safari'
  name: string
  steps: string
}

export const HOME_GUIDE_BROWSERS: readonly HomeGuideBrowser[] = [
  {
    id: 'chrome',
    name: 'Chrome',
    steps: '设置 → 启动时 → 打开特定网页（粘贴网址）；或地址栏右侧点「安装 58q8」。',
  },
  {
    id: 'edge',
    name: 'Edge',
    steps: '设置 → 开始、主页和新建标签页 → 粘贴网址设为启动页/主页，或「应用 → 将此站点安装为应用」。',
  },
  {
    id: 'firefox',
    name: 'Firefox',
    steps: '设置 → 主页 → 主页和新窗口选「自定义网址」并粘贴本站地址。',
  },
  {
    id: 'safari',
    name: 'Safari',
    steps: '桌面：设置 → 通用 → 主页；移动/macOS：共享 → 添加到主屏幕 / 添加到程序坞。',
  },
] as const

interface InstallPromptHandle {
  prompt: () => Promise<void>
}

function readInstallPrompt(): InstallPromptHandle | null {
  if (typeof window === 'undefined') return null
  const handle = (window as Window & { __navhubInstallPrompt?: InstallPromptHandle }).__navhubInstallPrompt
  return handle && typeof handle.prompt === 'function' ? handle : null
}

export function PwaHomeGuide() {
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState<string | null>(null)
  const [canInstall, setCanInstall] = useState(false)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    const sync = () => setCanInstall(readInstallPrompt() !== null)
    sync()
    window.addEventListener('navhub:install-available', sync)
    return () => {
      window.removeEventListener('navhub:install-available', sync)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
    }
  }, [])

  const handleCopyUrl = async () => {
    const url = typeof window !== 'undefined' ? window.location.origin : ''
    if (!url) return
    const result = await copyText(url)
    if (!result.ok) {
      setCopyError('复制失败，请手动复制浏览器地址栏网址。')
      setCopied(false)
      return
    }
    setCopyError(null)
    setCopied(true)
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null
      setCopied(false)
    }, 2000)
  }

  const handleInstall = async () => {
    const prompt = readInstallPrompt()
    if (!prompt) return
    try {
      await prompt.prompt()
    } catch {
      // 用户取消或浏览器拒绝时静默保持引导可见
    }
  }

  return (
    <section
      id="home-guide"
      aria-labelledby="home-guide-heading"
      data-testid="pwa-home-guide"
      className="mt-8 rounded-2xl border border-border/80 bg-card p-4 sm:p-6 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 id="home-guide-heading" className="flex items-center gap-2 text-sm sm:text-base font-bold text-foreground">
            <Home className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span>设为主页 / 新标签页与安装应用</span>
          </h2>
          <p className="text-xs leading-relaxed text-muted-foreground">
            本站不会自动改写你的浏览器设置；复制网址后按下方步骤手动配置，或安装为桌面应用随时打开（断网时也可查看本机收藏与最近访问）。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="pwa-home-guide-copy"
            onClick={() => void handleCopyUrl()}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-border-strong bg-background px-3 text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary cursor-pointer"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-success-foreground" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
            <span>{copied ? '已复制网址' : '复制当前网址'}</span>
          </button>

          {canInstall ? (
            <button
              type="button"
              data-testid="pwa-home-guide-install"
              onClick={() => void handleInstall()}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-95 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>安装到桌面</span>
            </button>
          ) : null}
        </div>
      </div>

      {copyError ? (
        <p role="status" className="text-xs text-destructive-text">
          {copyError}
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {HOME_GUIDE_BROWSERS.map((browser) => (
          <div
            key={browser.id}
            className="min-w-0 rounded-xl border border-border/70 bg-background/70 p-3 space-y-1"
          >
            <p className="text-xs font-semibold text-foreground">{browser.name}</p>
            <p className="text-xs leading-relaxed text-muted-foreground">{browser.steps}</p>
          </div>
        ))}
      </div>
    </section>
  )
}
