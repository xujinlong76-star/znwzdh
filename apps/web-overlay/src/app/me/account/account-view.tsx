'use client'

/**
 * 「账号与身份」页：资料编辑、身份说明、匿名合并结果、账户数据自检。
 *
 * 身份与资料都走既有 BFF：`GET /api/me` 取概览，`PATCH /api/me/profile` 保存资料，
 * `POST /api/me/diagnostics` 做云端 + 本机联合自检。匿名合并由 SessionSync 自动
 * 幂等完成，这里只展示已合并数量与机制说明，不提供手动合并按钮。
 *
 * 落点（me-consistency-1130，清单 A1）：风险三段的段一（账号与登录态）落在本页——
 * 展示资料 → 身份与匿名数据 → 账户数据自检 → 登录设备 → API 令牌；段二
 * （数据导出与备份）与段三（危险操作区）实际在 /me/data，本页底部的「账号数据」
 * 卡只是指向 /me/data 的桥，不把导出/危险区搬进本页。
 */
import { useCallback, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Footer } from '@/components/footer'
import { useToast } from '@/components/ui/use-toast'
import { SectionState } from '@/components/user-center/section-state'
import { useMeOverview } from '@/hooks/use-me-overview'
import type { Overview } from '@/lib/me-types'
import { AnonymousHint } from '@/components/user-center/anonymous-hint'
import { SessionDevicesPanel } from '@/components/user-center/session-devices-panel'
import { ApiTokensPanel } from '@/components/user-center/api-tokens-panel'
import {
  buildLocalSnapshotCheck,
  runClientStorageDiagnostics,
  type DiagnosticCheckItem,
} from '@/lib/user-settings'
import { Activity, AlertTriangle, CheckCircle2, CircleDashed, Edit3, KeyRound, Loader2, ShieldCheck, XCircle } from 'lucide-react'

/**
 * U-261 自检 toast 结算（纯函数，便于单测三档分支）。
 *
 * 云端未核验的合成行（id 'cloud-unavailable'，status 'unknown'）只进明细
 * 展示，不计入「异常未修复」数——否则本机全过、仅云端未查时也会报
 * 「仍有 1 项异常未修复」，而「本机自检通过，云端未核验」这档永远不可达。
 */
export function summarizeDiagnostics(
  checks: DiagnosticCheckItem[],
  totalRepaired: number,
  cloudOk: boolean,
): { title: string; description: string } {
  const unresolved = checks.filter(
    (c) => c.id !== 'cloud-unavailable' && ['failed', 'critical', 'warning', 'unknown'].includes(c.status),
  ).length
  if (unresolved > 0) {
    return {
      title:
        totalRepaired > 0
          ? `自检完成：仍有 ${unresolved} 项异常未修复，已修复 ${totalRepaired} 项`
          : `自检完成：仍有 ${unresolved} 项异常未修复`,
      description: '详见下方检查明细',
    }
  }
  if (!cloudOk) {
    return { title: '本机自检通过，云端未核验', description: '云端检查未完成，本次只核验了本机部分。' }
  }
  return {
    title: totalRepaired > 0 ? `自检完成：已自动修复 ${totalRepaired} 项异常` : '健康自检通过：0 项异常',
    description: '本机存储结构、偏好设置与云端数据引用均已核验一致。',
  }
}

export function AccountView() {
  const { toast } = useToast()
  const { state, overview, error, reload } = useMeOverview()
  const [editing, setEditing] = useState(false)
  const [username, setUsername] = useState('')
  const [avatar, setAvatar] = useState('')
  const [email, setEmail] = useState('')
  const [saving, setSaving] = useState(false)
  const [diagRunning, setDiagRunning] = useState(false)
  const [diagChecks, setDiagChecks] = useState<DiagnosticCheckItem[] | null>(null)
  const [diagRepaired, setDiagRepaired] = useState(0)

  const startEdit = useCallback((data: Overview) => {
    setUsername(data.user?.username ?? '')
    setAvatar(data.user?.avatar ?? '')
    setEmail(data.user?.email ?? '')
    setEditing(true)
  }, [])

  const saveProfile = useCallback(async () => {
    if (!overview || saving) return
    const trimmedName = username.trim()
    if (!trimmedName || trimmedName.length > 40) {
      toast({ title: '昵称长度需在 1 ~ 40 个字符之间', variant: 'destructive' })
      return
    }
    setSaving(true)
    try {
      const res = await fetch('/api/me/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: trimmedName,
          avatar: avatar.trim() || null,
          // 邮箱留空 = 解绑；格式校验交给服务端 zod（409 冲突会带可读原因）
          email: email.trim() || null,
        }),
        cache: 'no-store',
      })
      let data: { ok?: boolean; user?: Overview['user']; error?: string } = {}
      try {
        data = (await res.json()) as typeof data
      } catch {
        // 非 JSON 错误响应：交给下方 !res.ok 分支提示
      }
      if (!res.ok || !data.user) throw new Error(data.error || '更新个人资料失败')
      setEditing(false)
      // G8 保存口径：本页资料编辑是手动保存（草稿态），不是自动保存；保存成功
      // 给轻提示「已保存 ✓」，编辑态的草稿说明见表单内的提示文案。
      toast({ title: '已保存 ✓', description: '个人资料已更新' })
      await reload()
    } catch (err) {
      toast({
        title: '更新个人资料失败',
        description: err instanceof Error ? err.message : '请稍后重试',
        variant: 'destructive',
      })
    } finally {
      setSaving(false)
    }
  }, [avatar, email, overview, reload, saving, toast, username])

  const runDiagnostics = useCallback(async () => {
    if (diagRunning || !overview) return
    setDiagRunning(true)
    try {
      const clientReport = runClientStorageDiagnostics()
      // 第 15 项 local_snapshot：本机快照 JSON.parse 探针（不读内容），与云端
      // 检查并列展示，服务端不管这一项。
      const combined: DiagnosticCheckItem[] = [...clientReport.checks, buildLocalSnapshotCheck()]
      let totalRepaired = clientReport.repairedCount

      const res = await fetch('/api/me/diagnostics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        cache: 'no-store',
      })
      const cloudOk = res.ok
      if (cloudOk) {
        const cloud = (await res.json()) as { repairedCount?: number; checks?: DiagnosticCheckItem[] }
        if (Array.isArray(cloud.checks)) combined.push(...cloud.checks)
        totalRepaired += Number(cloud.repairedCount ?? 0)
      } else {
        // U-261：云端非 2xx 不再静默跳过——明细里补一行 unknown，toast 结算也不再谎报全过。
        combined.push({
          id: 'cloud-unavailable',
          label: '云端数据引用核验',
          status: 'unknown',
          detail: '云端检查未完成（服务端返回非 2xx），本次只核验了本机部分。',
        })
      }

      setDiagChecks(combined)
      setDiagRepaired(totalRepaired)
      toast(summarizeDiagnostics(combined, totalRepaired, cloudOk))
    } catch {
      toast({ title: '自检执行失败', description: '请稍后重试', variant: 'destructive' })
    } finally {
      setDiagRunning(false)
    }
  }, [diagRunning, overview, toast])

  return (
    // G6 容器口径：壳层 <main> 已是 max-w-6xl px-4 py-4，本岛不再套一层
    // Container（旧写法会嵌套 <main> 并叠加 2xl 宽容器与大内边距）；只留
    // 一个 div 作间距容器，地标 id="main-content" 仍在本岛上。
    <div id="main-content" className="space-y-4 sm:space-y-5">
      {state === 'loading' && (
        <SectionState variant="loading" rows={2} rowClassName="h-40" loadingLabel="正在加载账号信息" />
      )}

      {state === 'error' && (
        <SectionState
          variant="error"
          title="账号信息暂时取不到"
          description={error ?? '这不代表账号异常，稍后重试即可。'}
          onRetry={() => void reload()}
        />
      )}

      {state === 'anonymous' && (
        <AnonymousHint
          description="匿名数据只保存在本机浏览器；登录后会自动合并到账号，并支持跨设备同步。"
          callbackUrl="/me/account"
          secondaryHref="/favorites"
          secondaryLabel="查看本机收藏"
        />
      )}

      {state === 'ready' && overview && (
        <div className="space-y-4 sm:space-y-5">
          <section className="rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <h2 className="flex items-center gap-2 text-sm font-semibold">
                  <Edit3 className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                  展示资料
                </h2>
                <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                  昵称用于账号展示；头像支持 https:// 或站内 / 路径。
                </p>
              </div>
              {!editing && (
                <Button
                  size="sm"
                  variant="outline"
                  className="text-xs"
                  onClick={() => startEdit(overview)}
                >
                  编辑资料
                </Button>
              )}
            </div>

            {!editing ? (
              <dl className="mt-4 grid gap-2 sm:grid-cols-2">
                <div className="rounded-xl border border-border/60 bg-background/50 px-3 py-2">
                  <dt className="text-[11px] text-muted-foreground">昵称</dt>
                  <dd className="mt-0.5 truncate text-xs font-medium">{overview.user?.username ?? '—'}</dd>
                </div>
                <div className="rounded-xl border border-border/60 bg-background/50 px-3 py-2">
                  <dt className="text-[11px] text-muted-foreground">邮箱</dt>
                  <dd className="mt-0.5 truncate text-xs font-medium">{overview.user?.email ?? '未绑定'}</dd>
                </div>
                <div className="min-w-0 rounded-xl border border-border/60 bg-background/50 px-3 py-2 sm:col-span-2">
                  <dt className="text-[11px] text-muted-foreground">头像</dt>
                  <dd className="mt-0.5 truncate text-xs font-medium" title={overview.user?.avatar ?? undefined}>
                    {overview.user?.avatar ?? '未设置'}
                  </dd>
                </div>
              </dl>
            ) : (
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="account-username" className="block text-xs font-medium text-muted-foreground">
                    昵称
                  </label>
                  <Input
                    id="account-username"
                    value={username}
                    maxLength={40}
                    onChange={(e) => setUsername(e.target.value)}
                    className="h-9 text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="account-avatar" className="block text-xs font-medium text-muted-foreground">
                    头像 URL
                  </label>
                  <Input
                    id="account-avatar"
                    value={avatar}
                    onChange={(e) => setAvatar(e.target.value)}
                    placeholder="https://example.com/avatar.png"
                    className="h-9 text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="account-email" className="block text-xs font-medium text-muted-foreground">
                    邮箱（留空即解绑）
                  </label>
                  <Input
                    id="account-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="h-9 text-xs"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    邮箱只用于账号识别与找回参考；当前部署未配置邮件服务，不做验证回执。
                  </p>
                </div>
                {/* G8 保存口径：手动保存（草稿态）——修改只保存在本页，点「保存资料」
                    才写入账号；点「取消」会丢弃未保存的修改，不自动保存。 */}
                <p className="text-[11px] leading-relaxed text-muted-foreground sm:col-span-2">
                  草稿未保存：修改只保存在本页，点「保存资料」才写入账号；点「取消」会丢弃未保存的修改。
                </p>
                <div className="flex gap-2 sm:col-span-2">
                  <Button size="sm" className="text-xs" disabled={saving} onClick={() => void saveProfile()}>
                    {saving ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : null}
                    保存资料
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-xs"
                    disabled={saving}
                    onClick={() => setEditing(false)}
                  >
                    取消
                  </Button>
                </div>
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <KeyRound className="h-4 w-4 shrink-0 text-primary" aria-hidden />
              身份与匿名数据
            </h2>
            <dl className="mt-3 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted-foreground">当前身份</dt>
                <dd className="min-w-0 truncate font-mono text-[11px]" title={overview.identity}>
                  {overview.identity}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted-foreground">身份来源</dt>
                <dd className="font-medium">{overview.user?.source ?? 'local'}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted-foreground">已合并匿名身份</dt>
                <dd className="font-medium">{(overview.aliases ?? []).length} 个</dd>
              </div>
            </dl>
            <p className="mt-3 border-t border-border/60 pt-3 text-[11px] leading-relaxed text-muted-foreground">
              登录后本机匿名收藏、历史与画像会自动合并到账号（幂等，只执行一次）。合并结果会体现在上方数量与最近操作里。
            </p>
          </section>

          <section className="rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="flex items-center gap-2 text-sm font-semibold">
                  <Activity className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                  账户数据自检
                </h2>
                <p className="mt-1 text-[11px] text-muted-foreground">本机存储结构 + 云端数据引用联合校验</p>
              </div>
              <Button
                size="sm"
                variant="outline"
                className="text-xs"
                disabled={diagRunning}
                onClick={() => void runDiagnostics()}
              >
                {diagRunning ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : null}
                {diagRunning ? '自检中…' : '开始自检'}
              </Button>
            </div>

            {diagChecks && (
              <div className="mt-3 space-y-2">
                <p className="text-[11px] text-muted-foreground">
                  {diagChecks.length} 项检查 · 自动修复 {diagRepaired} 项
                </p>
                <ul className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/60">
                  {diagChecks.map((check) => (
                    <li key={check.id} className="flex items-start justify-between gap-3 px-3 py-2 text-xs">
                      <span className="flex min-w-0 items-start gap-2">
                        {check.status === 'failed' || check.status === 'critical' ? (
                          <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive-text" aria-hidden />
                        ) : check.status === 'warning' ? (
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden />
                        ) : check.status === 'unknown' ? (
                          <CircleDashed className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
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
            )}
          </section>

          {/* 登录设备管理（T8 会话治理） */}
          <SessionDevicesPanel />

          {/* 个人 API 令牌（T20） */}
          <ApiTokensPanel />

          {/* 指向 /me/data 的桥（段二/段三的落点在数据页）：这张卡本身不是危险区，
              用中性卡片样式，不套危险区的红底红框，免得把一条跳转链接误认成删除操作。 */}
          <section className="rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <ShieldCheck className="h-4 w-4 shrink-0 text-primary" aria-hidden />
              账号数据
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              导出全部个人数据、或永久删除云端数据都在「数据与隐私」页，删除前需要输入 DELETE 二次确认。
            </p>
            <Button asChild variant="outline" size="sm" className="mt-3 text-xs">
              <Link href="/me/data">前往数据与隐私</Link>
            </Button>
          </section>
        </div>
      )}

      <Footer />
    </div>
  )
}
