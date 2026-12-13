'use client'

/**
 * 路由级错误边界的共享实现。
 *
 * 全局 `app/error.tsx` 已经做得很完整（分类、诊断编号、复制、重试），
 * 但它是**整页级**的：`/hot`、`/site/[id]` 这类页面一旦抛错，用户会被
 * 踢出整个外壳（导航消失），只能回首页重来。
 *
 * 这里给每条路由一个**局部**兜底：保留站内外壳，只把出错的内容区替换成
 * 「发生了什么 + 重试 + 返回」，文案复用 `lib/error-report` 的同一套判定，
 * 因此不会出现两套口径。
 */
import { useEffect } from 'react'
import Link from 'next/link'
import { AlertTriangle, RotateCcw, Home, Copy, Check } from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'
import { crashReportText, describeCrash } from '@/lib/error-report'
import { copyText } from '@/lib/clipboard'
import { useCopyFeedback } from '@/hooks/use-copy-feedback'
import { reportClientError } from '@/lib/client-error-report'

/**
 * 路由错误页：展示崩溃信息并提供重试；上报客户端错误，生产环境靠 digest 对服务端日志。
 * @param error 崩溃错误（含 digest）
 * @param reset 重试回调
 * @param scope 出错区域的名字，用于文案
 * @returns 路由错误页
 */
export function RouteError({
  error,
  reset,
  scope,
}: {
  error: Error & { digest?: string }
  reset: () => void
  /** 出错区域的名字，用于文案（如「热度榜」） */
  scope?: string
}) {
  const crash = describeCrash(error, error?.digest)
  const { copyFeedback, reportCopy } = useCopyFeedback()

  useEffect(() => {
    // 保留控制台现场：生产环境没有 source map 时，digest 是唯一能对上服务端日志的线索
    console.error('[route-error]', scope ?? '', error)
    // 上报到中枢（脱敏：只发分类 + 指纹 + pathname + digest；开关默认关闭）。
    // 必须留在 effect 内：与 app/error.tsx 的 F-5 同类——放在 render 期会在错误边界
    // 每次重渲染时重复发上报，且 render 期副作用在并发渲染下会被丢弃/重放。
    reportClientError({ message: error?.message ?? String(error), digest: error?.digest })
  }, [error, scope])

  return (
    // 页面自己的 <main id="main-content"> 会被这段兜底整体替换：
    // 不在这儿把地标补回来，「跳到主内容」的跳过链接就指向一个不存在的锚点。
    // tabIndex={-1} 让它可被程序聚焦，跳过链接点下去焦点真的会落进来。
    <main id="main-content" tabIndex={-1} className="container mx-auto px-4 py-16 max-w-xl outline-none">
      <div role="alert" aria-labelledby="route-error-title" className="rounded-2xl border border-destructive/25 bg-destructive/5 p-6 space-y-4 text-center">
        <div className="mx-auto w-12 h-12 rounded-xl bg-destructive/15 border border-destructive/20 text-destructive-text flex items-center justify-center">
          <AlertTriangle className="w-6 h-6" />
        </div>
        <div className="space-y-1">
          <h1 id="route-error-title" className="text-base font-semibold">
            {scope ? scope + '加载失败' : '这部分内容加载失败'}
          </h1>
          <p className="text-sm font-medium">{crash.title}</p>
          <p className="text-sm text-muted-foreground">{crash.hint}</p>
        </div>
        <p className="text-[11px] font-mono text-muted-foreground">
          {crash.digest ? <>诊断编号：{crash.digest} · </> : null}
          诊断指纹：<span className="select-all">{crash.fingerprint}</span>
        </p>
        <details className="text-left rounded-xl border border-border/50 bg-background/60 overflow-hidden">
          <summary className="cursor-pointer select-none px-3 py-2 text-xs text-muted-foreground hover:text-foreground transition-colors">
            错误详情（反馈时复制给站长）
          </summary>
          <pre className="px-3 pb-3 text-[11px] leading-relaxed font-mono text-muted-foreground whitespace-pre-wrap break-all max-h-32 overflow-y-auto">
            {crashReportText(crash)}
          </pre>
        </details>
        <div className="flex items-center justify-center gap-2 pt-1">
          {crash.retryable && (
            <Button size="sm" onClick={reset} className="gap-1.5">
              <RotateCcw className="w-3.5 h-3.5" />
              重试
            </Button>
          )}
          <Button size="sm" variant="outline" asChild className="gap-1.5">
            <Link href="/">
              <Home className="w-3.5 h-3.5" />
              返回首页
            </Link>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="gap-1.5"
            title={copyFeedback.state === 'failed' ? `复制失败：${copyFeedback.reason}` : '复制诊断信息'}
            onClick={() => void copyText(crashReportText(crash)).then(reportCopy)}
          >
            {copyFeedback.state === 'copied' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copyFeedback.state === 'copied' ? '已复制' : copyFeedback.state === 'failed' ? '复制失败' : '复制诊断信息'}
            <span role="status" className="sr-only">{copyFeedback.reason ?? ''}</span>
          </Button>
        </div>
      </div>
    </main>
  )
}
