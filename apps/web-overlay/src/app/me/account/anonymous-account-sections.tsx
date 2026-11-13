'use client'

/**
 * 匿名态的账号页补充区（P1-⑫）。
 *
 * 登录态的三项承诺（资料修改 / 联合自检 / 合并结果）在匿名态下本来一个都
 * 落不了地——页面只剩一张登录提示卡，却顶着承诺三件套的副标题。本文件给
 * 匿名态补两块真实内容，不造假：
 *
 * 1. 「本机数据一览」：只读本机 localStorage 的真实计数（收藏、追剧清单）
 *    与掩码匿名 id，合并状态如实写「尚未合并」；资料修改明确写需登录。
 * 2. 「本机自检」：只跑 `runClientStorageDiagnostics()`（纯本机，无需登录），
 *    结果如实标注「本机」；云端联合自检需登录，绝不假装已做。
 *
 * 守卫（me-account.test.ts）要求匿名态不渲染资料表单——这里没有表单，
 * 只有只读计数与本机自检按钮，不调任何云端接口。
 */
import { useCallback, useEffect, useState } from 'react'
import { Activity, CheckCircle2, Database, Loader2, XCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { maskAnonId } from '@/lib/identity'
import { runClientStorageDiagnostics, type DiagnosticCheckItem } from '@/lib/user-settings'
import { readAnonymousSnapshot, type AnonymousSnapshot } from '@/lib/anonymous-account-snapshot'

/** 自检结果列表（登录态的联合自检与匿名态的本机自检共用同一份渲染）。 */
export function DiagnosticCheckList({ checks, repaired }: { checks: DiagnosticCheckItem[]; repaired: number }) {
  return (
    <div className="mt-3 space-y-2">
      <p className="text-[11px] text-muted-foreground">
        {checks.length} 项检查 · 自动修复 {repaired} 项
      </p>
      <ul className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/60">
        {checks.map((check) => (
          <li key={check.id} className="flex items-start justify-between gap-3 px-3 py-2 text-xs">
            <span className="flex min-w-0 items-start gap-2">
              {check.status === 'failed' ? (
                <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive-text" aria-hidden />
              ) : (
                <CheckCircle2
                  className={
                    check.status === 'repaired'
                      ? 'mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500'
                      : 'mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500'
                  }
                  aria-hidden
                />
              )}
              <span className="min-w-0">
                <span className="block break-words font-medium">{check.label}</span>
                <span className="block break-words text-[11px] text-muted-foreground">{check.detail}</span>
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function countText(count: number | null, corrupt: boolean, unit: string): string {
  if (corrupt) return '存储损坏，读不出来'
  if (count === null) return '暂不可读'
  return `${count} ${unit}`
}

/** 匿名态：本机数据一览（只读计数 + 合并状态，不含表单）。 */
export function AnonymousLocalSnapshot({ anonId }: { anonId: string }) {
  const [snapshot, setSnapshot] = useState<AnonymousSnapshot | null>(null)
  useEffect(() => {
    try {
      setSnapshot(readAnonymousSnapshot(window.localStorage))
    } catch {
      setSnapshot({
        favoritesCount: null,
        favoritesCorrupt: false,
        watchlistCount: null,
        watchlistCorrupt: false,
        readable: false,
      })
    }
  }, [])
  const masked = anonId ? maskAnonId(anonId) : ''
  return (
    <section className="rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold">
        <Database className="h-4 w-4 shrink-0 text-primary" aria-hidden />
        本机数据一览
      </h2>
      <p className="mt-1 text-[11px] text-muted-foreground">只读本机浏览器里的数据，未登录、无云端内容。</p>
      <dl className="mt-3 space-y-2 text-xs">
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground">匿名身份</dt>
          <dd className="min-w-0 truncate font-mono text-[11px]" title={masked || undefined}>
            {masked || '—'}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground">本机收藏</dt>
          <dd className="font-medium">
            {snapshot ? countText(snapshot.favoritesCount, snapshot.favoritesCorrupt, '条') : '读取中…'}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground">追剧清单</dt>
          <dd className="font-medium">
            {snapshot ? countText(snapshot.watchlistCount, snapshot.watchlistCorrupt, '部') : '读取中…'}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground">合并状态</dt>
          <dd className="font-medium">尚未合并</dd>
        </div>
      </dl>
      <p className="mt-3 border-t border-border/60 pt-3 text-[11px] leading-relaxed text-muted-foreground">
        登录后，本机收藏、追剧清单等数据会自动合并到账号（幂等，只执行一次），并支持跨设备同步。展示资料（昵称、头像、邮箱）需登录后修改。
      </p>
    </section>
  )
}

/** 匿名态：本机自检（纯本机，不调云端接口）。 */
export function AnonymousLocalDiagnostics() {
  const [running, setRunning] = useState(false)
  const [checks, setChecks] = useState<DiagnosticCheckItem[] | null>(null)
  const [repaired, setRepaired] = useState(0)
  const run = useCallback(() => {
    if (running) return
    setRunning(true)
    try {
      const report = runClientStorageDiagnostics()
      setChecks(report.checks)
      setRepaired(report.repairedCount)
    } finally {
      setRunning(false)
    }
  }, [running])
  return (
    <section className="rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Activity className="h-4 w-4 shrink-0 text-primary" aria-hidden />
            本机自检
          </h2>
          <p className="mt-1 text-[11px] text-muted-foreground">仅核验本机存储与偏好；云端联合自检需登录后进行</p>
        </div>
        <Button size="sm" variant="outline" className="text-xs" disabled={running} onClick={run}>
          {running ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : null}
          {running ? '自检中…' : '开始本机自检'}
        </Button>
      </div>
      {checks && <DiagnosticCheckList checks={checks} repaired={repaired} />}
    </section>
  )
}
