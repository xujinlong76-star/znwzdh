'use client'

/**
 * 远程插件市场订阅源管理中心 (Remote Hub Taps Modal)
 * 类似 Homebrew Taps 或 Obsidian Community Plugins，支持用户添加、订阅并同步第三方插件源。
 */

import { useState, useEffect } from 'react'
import Link from 'next/link'
import {
  Dialog,
} from '@/components/ui/dialog'
import { AccessibleDialogContent } from '@/components/ui/accessible-dialog'
import { Input } from '@/registry/new-york/ui/input'
import { Button } from '@/registry/new-york/ui/button'
import { Badge } from '@/components/ui/badge'
import { toast } from 'sonner'
import { fetchPluginTaps, addPluginTap, deletePluginTap, syncPluginTap, fetchPublicPluginTaps, type HubPluginTap, type HubPublicPluginTap, type HubFeaturedTapItem } from '@/lib/navhub-api/ecosystem';
import {
  Radio,
  Plus,
  Trash2,
  RefreshCw,
  Globe,
  CheckCircle2,
  ExternalLink,
  ShieldCheck,
  Loader2,
  Sparkles,
} from 'lucide-react'

interface PluginTapsModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSynced?: () => void
}

function tapExceptionMessage(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') {
    return err.message
  }
}

// Phase 2 批 C：从 200 + ok:false 的响应体里取服务端原因（若有）；无则给通用文案。
function tapErrorText(res: unknown): string {
  if (res && typeof res === 'object') {
    const record = res as Record<string, unknown>
    const reason = record.error ?? record.message
    if (typeof reason === 'string' && reason.trim()) return reason.trim()
  }
  return '服务端未返回可用结果，请重试'
}

/**
 * 插件订阅源（taps）管理弹窗：订阅源列表、添加、删除、手动同步与精选源一键订阅。
 * @param open 是否打开弹窗
 * @param onOpenChange 开关变化回调
 * @param onSynced 同步完成后的回调
 * @returns 订阅源管理弹窗
 */
export function PluginTapsModal({ open, onOpenChange, onSynced }: PluginTapsModalProps) {
  // 管理面与公开面的条目形状不同（公开面刻意不带 url）：状态用联合类型，
  // 渲染时按字段存在性取值，而不是假装两条路由同形。
  const [taps, setTaps] = useState<Array<HubPluginTap | HubPublicPluginTap>>([])
  const [loading, setLoading] = useState(false)
  const [syncingId, setSyncingId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  // Phase 2 批 C：添加失败的持久行内错误（toast 约 4 秒就消失，弹窗内必须留痕）
  const [addError, setAddError] = useState<string | null>(null)
  // 同步失败同样留痕：此前只发瞬态 toast，4 秒后管理员无从知道哪条源同步失败、
  // 失败原因是什么（2026-12-09 CI 实证 toast 窗口错过即整链路假红）。
  const [syncError, setSyncError] = useState<{ tapId: string; message: string } | null>(null)
  // Phase 2 批 C：移除两步确认 + 删除中禁用（防误删、防重复点）
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [unauthorized, setUnauthorized] = useState(false)
  const [featuredTaps, setFeaturedTaps] = useState<HubFeaturedTapItem[]>([])
  const [subscribingUrl, setSubscribingUrl] = useState<string | null>(null)

  // 新增表单状态
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [description, setDescription] = useState('')

  // 拉取订阅源列表：成功后刷新列表与精选源
  const loadTaps = async () => {
    setLoading(true)
    setUnauthorized(false)
    try {
      const res = await fetchPluginTaps()
      if (res.ok) {
        setTaps(res.items || [])
        if (res.featuredTaps) setFeaturedTaps(res.featuredTaps)
      }
    } catch (err: unknown) {
      // 降级：尝试拉取公开可读源及精选推荐列表
      try {
        const publicRes = await fetchPublicPluginTaps()
        if (publicRes.ok) {
          setTaps(publicRes.items || [])
          if (publicRes.featuredTaps) setFeaturedTaps(publicRes.featuredTaps)
        }
      } catch {
        // ignore
      }
      const msg = String(tapExceptionMessage(err) || err || '')
      if (
        msg.includes('401') ||
        msg.includes('403') ||
        msg.includes('Unauthorized') ||
        msg.includes('Forbidden') ||
        msg.includes('未登录') ||
        msg.includes('权限')
      ) {
        setUnauthorized(true)
      } else {
        toast.error('加载 Taps 订阅源列表失败')
      }
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (open) {
      // Phase 2 批 C：每次打开清掉上一次的添加错误与删除确认态
      setAddError(null)
      setSyncError(null)
      setConfirmDeleteId(null)
      loadTaps()
    }
  }, [open])

  // 添加订阅源：名称与 URL 为空先提示，否则提交并刷新列表
  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim() || !url.trim()) {
      toast.warning('请填写订阅源名称与有效 URL')
      return
    }

    setAdding(true)
    setAddError(null)
    try {
      const res = await addPluginTap({
        name: name.trim(),
        url: url.trim(),
        description: description.trim() || undefined,
      })
      if (res.ok) {
        toast.success(`成功添加订阅源：“${res.tap.name}”`)
        setName('')
        setUrl('')
        setDescription('')
        loadTaps()
      } else {
        // Phase 2 批 C：200 + ok:false（现行服务端不产生，防御性处理）——
        // 原因同时进 toast 与弹窗内行内错误，toast 消失后仍有迹可寻。
        const reason = tapErrorText(res)
        setAddError(reason)
        toast.error(`添加订阅源失败：${reason}`)
      }
    } catch (err) {
      const reason = tapExceptionMessage(err) || '添加订阅源失败'
      // Phase 2 批 C：400 等服务端拒因同样进弹窗内行内错误，不再只靠瞬态 toast。
      setAddError(reason)
      toast.error(reason)
    } finally {
      setAdding(false)
    }
  }

  // 删除订阅源：删除中重复点击忽略，成功后从列表移除
  const handleDelete = async (id: string, tapName: string) => {
    if (deletingId === id) return
    setDeletingId(id)
    try {
      const res = await deletePluginTap(id)
      if (res.ok) {
        toast.success(`已移除订阅源：“${tapName}”`)
        setTaps((prev) => prev.filter((t) => t.id !== id))
        setConfirmDeleteId(null)
      } else {
        // Phase 2 批 C：200 + ok:false（现行服务端不产生，防御性处理）——失败不删行。
        toast.error('移除订阅源失败：服务端未返回可用结果，请重试')
      }
    } catch {
      toast.error('移除订阅源失败')
    } finally {
      setDeletingId(null)
    }
  }


  // 一键订阅精选源：添加后立即同步一次远端清单
  const handleQuickSubscribe = async (feat: HubFeaturedTapItem) => {
    setSubscribingUrl(feat.url)
    try {
      const res = await addPluginTap({ name: feat.name, url: feat.url, description: feat.description })
      toast.success(`已添加「${feat.name}」，正在拉取远端清单...`)
      if (res?.tap?.id) {
        await syncPluginTap(res.tap.id)
        toast.success(`「${feat.name}」同步完成！`)
      }
      await loadTaps()
      onSynced?.()
    } catch (err: unknown) {
      toast.error('订阅推荐源失败: ' + (tapExceptionMessage(err) || String(err)))
    } finally {
      setSubscribingUrl(null)
    }
  }

  // 同步指定订阅源：逐项报新增 / 更新 / 不合规 / 重名等数量，不藏进总数差里
  const handleSync = async (id: string) => {
    setSyncingId(id)
    setSyncError(null)
    try {
      const res = await syncPluginTap(id)
      if (res.ok) {
        // 逐因报数：原来只说「发现 N 个、导入/更新 M 个」，既没有更新这条路径，
        // 也把「不合规 / 重名 / 写库失败 / 被上限截断」全藏进了 N-M 的差里。
        const breakdown = [`新增 ${res.importedCount} 个`]
        if (res.updatedCount && res.updatedCount > 0) breakdown.push(`更新升级 ${res.updatedCount} 个`)
        if (res.skippedDuplicate > 0) breakdown.push(`市场已有同名 ${res.skippedDuplicate} 个`)
        if (res.rejectedInvalid > 0) breakdown.push(`清单不合规 ${res.rejectedInvalid} 个`)
        if (res.failedWrite > 0) breakdown.push(`写入失败 ${res.failedWrite} 个`)
        if (res.truncated) {
          breakdown.push(`超出单次 ${res.importCap} 条上限，还有 ${res.fetchedCount - res.processedCount} 条没处理，请再次同步`)
        }
        const message = `同步完成：订阅源共 ${res.fetchedCount} 条 → ${breakdown.join('、')}`
        if (res.rejectedInvalid > 0 || res.failedWrite > 0 || res.truncated) {
          toast.warning(message)
        } else {
          toast.success(message)
        }
        loadTaps()
        onSynced?.()
      } else {
        // 200 + ok:false（现行服务端不产生，防御性处理）——此前静默无反馈，
        // 管理员只看到转圈结束、不知道同步成没成。
        const reason = tapErrorText(res)
        setSyncError({ tapId: id, message: reason })
        toast.error(`同步订阅源失败：${reason}`)
      }
    } catch (err) {
      const reason = tapExceptionMessage(err) || '同步订阅源失败'
      setSyncError({ tapId: id, message: reason })
      toast.error(reason)
    } finally {
      setSyncingId(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AccessibleDialogContent
        className="w-[calc(100%-2rem)] max-w-2xl max-h-[85vh] overflow-y-auto p-4 sm:p-6 glass-surface border-border/80 shadow-2xl rounded-2xl"
        headerClassName="space-y-1.5 pb-3 border-b border-border/50 pr-8"
        title={
          <span className="flex items-center gap-2">
            <span className="p-2 rounded-xl bg-primary/10 text-primary">
              <Radio className="w-5 h-5 text-indigo-500" />
            </span>
            远程插件市场订阅源 (Remote Taps)
          </span>
        }
        description="支持连接第三方团队或社区 GitHub 仓库作为插件源，实现跨源插件生态无缝同步与自动更新。"
      >

        {unauthorized && (
          <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-xs space-y-2 text-amber-900 dark:text-amber-200">
            <div className="flex items-center gap-2 font-semibold">
              <ShieldCheck className="w-4 h-4 text-amber-700 dark:text-amber-400" />
              <span>需要管理员权限</span>
            </div>
            <p className="leading-relaxed text-muted-foreground text-[11px]">
              第三方插件市场订阅源 (Taps) 是全站级别的插件源配置，同步后插件将直接进入全站插件目录。
              为保证系统与生态安全，仅系统管理员可配置或执行源同步。
            </p>
            <div className="pt-1">
              <Link
                href="/admin/plugins"
                onClick={() => onOpenChange(false)}
                className="inline-flex items-center gap-1.5 text-xs text-primary hover:underline font-medium"
              >
                <span>前往系统管理后台</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </Link>
            </div>
          </div>
        )}

        {/* 添加新源表单 */}
        <form onSubmit={handleAdd} className="mt-4 p-4 rounded-xl border border-border/60 bg-muted/20 space-y-3">
          <div className="text-xs font-semibold flex items-center gap-1.5 text-foreground">
            <Plus className="w-3.5 h-3.5 text-primary" />
            <span>添加新订阅源</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <Input
                aria-label="订阅源名称"
                placeholder="订阅源名称（例如：社区极客扩展库）"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="h-8.5 text-xs bg-background"
                required
              />
            </div>
            <div>
              <Input
                aria-label="订阅源 JSON 链接"
                placeholder="订阅清单 URL (HTTPS JSON)"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                className="h-8.5 text-xs bg-background font-mono"
                required
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Input
              aria-label="订阅源简介（选填）"
              placeholder="订阅源简短描述（选填）"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="h-8.5 text-xs bg-background flex-1"
            />
            <Button
              type="submit"
              size="sm"
              disabled={adding}
              className="h-8.5 text-xs px-4 shrink-0 gap-1.5"
            >
              {adding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              <span>添加源</span>
            </Button>
          </div>

          {addError && (
            <div
              role="alert"
              className="text-xs text-destructive-text bg-destructive/15 border border-destructive/20 rounded-lg px-3 py-2"
            >
              添加失败：{addError}
            </div>
          )}
        </form>

        {/* 现有源列表 */}
        <div className="mt-4 space-y-2">
          <div className="text-xs font-semibold text-muted-foreground flex items-center justify-between px-1">
            <span>已配置的 Taps 源 ({taps.length})</span>
            {loading && <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />}
          </div>

          {taps.length === 0 ? (
            <div className="py-8 text-center rounded-xl border border-dashed border-border/70 p-6 space-y-2">
              <Globe className="w-8 h-8 text-muted-foreground mx-auto" />
              <div className="text-xs text-muted-foreground">暂未配置第三方 Taps 订阅源</div>
              <div className="text-[11px] text-muted-foreground">
                您可通过上方输入框添加自定义 GitHub Raw JSON 或团队内网 Hub 源。
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {taps.map((tap) => (
                <div
                  key={tap.id}
                  className="p-3.5 rounded-xl border border-border/60 bg-card hover:bg-muted/30 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-foreground truncate">{tap.name}</span>
                      <Badge
                        variant="outline"
                        title="上次同步后，本源清单里在市场可见的条数（新增 + 已存在同名）；不含清单不合规与写入失败的条目"
                        className="text-[10px] bg-indigo-500/10 text-indigo-700 border-indigo-500/20"
                      >
                        市场内 {tap.pluginCount ?? 0} 个插件
                      </Badge>
                      {tap.lastSyncedAt && (
                        <span className="text-[10px] text-muted-foreground">
                          上次同步: {new Date(tap.lastSyncedAt).toLocaleDateString(undefined, { timeZone: 'Asia/Shanghai' })}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-muted-foreground font-mono truncate max-w-md">
                      {'url' in tap ? tap.url : ''}
                    </div>
                    {tap.description && (
                      <div className="text-[11px] text-muted-foreground leading-relaxed">
                        {tap.description}
                      </div>
                    )}
                    {syncError?.tapId === tap.id && (
                      <div
                        role="alert"
                        data-testid="tap-sync-error"
                        className="text-[11px] text-destructive-text bg-destructive/15 border border-destructive/20 rounded-lg px-2.5 py-1.5"
                      >
                        同步失败：{syncError.message}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={syncingId === tap.id}
                      onClick={() => handleSync(tap.id)}
                      className="h-8 text-xs gap-1.5 px-3 border-border/70"
                      title="立即从远程获取最新插件并同步至市场"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${syncingId === tap.id ? 'animate-spin text-primary' : ''}`} />
                      <span>同步</span>
                    </Button>

                    {confirmDeleteId === tap.id ? (
                      <>
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={deletingId === tap.id}
                          onClick={() => handleDelete(tap.id, tap.name)}
                          className="h-8 text-xs px-3 gap-1"
                          title="再次点击确认移除此订阅源"
                        >
                          {deletingId === tap.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                          <span>{deletingId === tap.id ? '移除中...' : '确认移除'}</span>
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={deletingId === tap.id}
                          onClick={() => setConfirmDeleteId(null)}
                          className="h-8 text-xs px-2"
                        >
                          取消
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setConfirmDeleteId(tap.id)}
                        className="h-8 text-xs text-destructive-text hover:bg-destructive/15 px-2"
                        title="移除此订阅源"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 官方精选推荐源 Featured Taps */}
        {featuredTaps.length > 0 && (
          <div className="mt-5 space-y-3 pt-4 border-t border-border/50">
            <div className="flex items-center justify-between px-1">
              <div className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                <span>官方精选推荐源 (Featured Taps)</span>
              </div>
              <span className="text-[11px] text-muted-foreground">精选高质量社区生态扩展</span>
            </div>

            <div className="grid grid-cols-1 gap-2.5">
              {featuredTaps.map((feat) => {
                const isSubscribed = taps.some((t) => 'url' in t && t.url.toLowerCase() === feat.url.toLowerCase())
                const isSubscribing = subscribingUrl === feat.url
                return (
                  <div
                    key={feat.id}
                    className="p-3 rounded-xl border border-border/70 bg-muted/20 hover:bg-muted/40 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-foreground truncate">{feat.name}</span>
                        <Badge variant="secondary" className="text-[10px] bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20">
                          精选
                        </Badge>
                        {feat.author && (
                          <span className="text-[10px] text-muted-foreground">by {feat.author}</span>
                        )}
                      </div>
                      <p className="text-[11px] text-muted-foreground leading-relaxed">
                        {feat.description}
                      </p>
                    </div>

                    <div className="shrink-0 self-end sm:self-auto">
                      {isSubscribed ? (
                        <Badge variant="outline" className="text-[11px] py-1 px-2.5 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20 flex items-center gap-1">
                          <CheckCircle2 className="w-3 h-3" />
                          <span>已订阅</span>
                        </Badge>
                      ) : (
                        <Button
                          size="sm"
                          disabled={isSubscribing || unauthorized}
                          onClick={() => handleQuickSubscribe(feat)}
                          className="h-7.5 text-xs px-3 gap-1.5"
                        >
                          {isSubscribing ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Plus className="w-3 h-3" />
                          )}
                          <span>一键订阅</span>
                        </Button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        <div className="mt-4 p-3 rounded-xl bg-muted/30 border border-border/40 text-[11px] text-muted-foreground flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
          <span>58q8远程 Taps 全量导入流程由 SSRF 防护守护，并经过全自动安全沙盒扫描。</span>
        </div>
      </AccessibleDialogContent>
    </Dialog>
  )
}
