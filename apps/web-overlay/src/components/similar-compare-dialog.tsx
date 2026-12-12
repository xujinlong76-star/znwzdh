'use client'

import { Check, Copy, ExternalLink, Link2, Scale } from 'lucide-react'
import type { HubSimilarSiteMatch, HubSimilarTargetProfile } from '@/lib/navhub-api/similar';
import { SiteFavicon } from '@/components/site-favicon'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { safeHref } from '@/lib/safe-url'
import {
  buildObjectiveFitHint,
  deriveClientDecisionFallback,
  formatDisplayTarget,
  pricingTierLabel,
} from '@/lib/similar-helpers'

interface SimilarCompareDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  target: HubSimilarTargetProfile | null
  vsItems: HubSimilarSiteMatch[]
  externalRel: string | undefined
  copiedAction: 'link' | 'markdown' | 'vs' | 'vs-link' | null
  onCopyVsShareLink: () => void
  onCopyVsMarkdown: () => void
}

/**
 * 相似站点对比弹窗：目标站点与候选站并排对比，支持复制对比链接与 Markdown。
 * @param open 是否打开弹窗
 * @param onOpenChange 开关变化回调
 * @param target 目标站点画像
 * @param vsItems 对比候选站
 * @param externalRel 外链 rel 属性
 * @param copiedAction 已复制的操作
 * @param onCopyVsShareLink 复制对比链接的回调
 * @param onCopyVsMarkdown 复制对比 Markdown 的回调
 * @returns 相似对比弹窗
 */
export function SimilarCompareDialog({
  open,
  onOpenChange,
  target,
  vsItems,
  externalRel,
  copiedAction,
  onCopyVsShareLink,
  onCopyVsMarkdown,
}: SimilarCompareDialogProps) {
  const targetDecision = target
    ? (target.decision ?? deriveClientDecisionFallback(target.site, target.isOpenSource))
    : null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="min-w-0 max-w-[calc(100vw-1.5rem)] sm:max-w-3xl max-h-[85vh] flex flex-col gap-3 p-4 sm:p-6 overflow-hidden">
        <DialogHeader className="shrink-0 text-left pr-6">
          <DialogTitle className="flex items-center gap-2 text-base font-bold">
            <Scale className="h-4 w-4 text-primary" />
            <span>竞品即时横评对比（{vsItems.length + (target ? 1 : 0)} 站）</span>
          </DialogTitle>
          <DialogDescription className="text-xs">
            基于本库真实排名、健康延迟、5 维相似度与标签差异的透明对照表，免登录即可导出或分享链接。
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-border/70">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border/70 bg-muted/50">
                <th className="w-24 p-2.5 font-semibold text-muted-foreground">对比维度</th>
                {target && (
                  <th className="min-w-[150px] p-2.5 font-bold text-foreground bg-primary/[0.06]">
                    <div className="flex items-center gap-2">
                      <div className="h-6 w-6 shrink-0 rounded border border-border/60 bg-background p-0.5">
                        <SiteFavicon
                          title={target.site.title}
                          url={target.site.url}
                          icon={target.site.iconKey ?? undefined}
                          className="h-full w-full"
                        />
                      </div>
                      <span className="truncate">{target.site.title}</span>
                    </div>
                    <span className="mt-0.5 inline-block text-[10px] font-medium text-primary">基准目标站</span>
                  </th>
                )}
                {vsItems.map((item) => (
                  <th key={item.site.id} className="min-w-[150px] p-2.5 font-bold text-foreground">
                    <div className="flex items-center gap-2">
                      <div className="h-6 w-6 shrink-0 rounded border border-border/60 bg-background p-0.5">
                        <SiteFavicon
                          title={item.site.title}
                          url={item.site.url}
                          icon={item.site.iconKey ?? undefined}
                          className="h-full w-full"
                        />
                      </div>
                      <span className="truncate">{item.site.title}</span>
                    </div>
                    <span className="mt-0.5 inline-block font-mono text-[10px] text-muted-foreground">
                      {item.displayTarget || formatDisplayTarget(item.site.url)}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              <tr>
                <td className="p-2.5 font-medium text-muted-foreground">综合相似度</td>
                {target && <td className="p-2.5 font-mono font-semibold text-primary bg-primary/[0.03]">基准 100%</td>}
                {vsItems.map((item) => (
                  <td key={item.site.id} className="p-2.5 font-mono font-extrabold text-foreground">
                    {item.similarityPercent}%
                  </td>
                ))}
              </tr>
              <tr>
                <td className="p-2.5 font-medium text-muted-foreground">核心定位</td>
                {target && (
                  <td className="p-2.5 bg-primary/[0.03] text-muted-foreground leading-relaxed">
                    {target.site.description || '-'}
                  </td>
                )}
                {vsItems.map((item) => (
                  <td key={item.site.id} className="p-2.5 text-muted-foreground leading-relaxed">
                    {item.site.description || '-'}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="p-2.5 font-medium text-muted-foreground">全库 / 类目排名</td>
                {target && (
                  <td className="p-2.5 font-mono bg-primary/[0.03]">
                    #{target.siteRank} / 类目 #{target.categoryRank}
                  </td>
                )}
                {vsItems.map((item) => (
                  <td key={item.site.id} className="p-2.5 font-mono">
                    #{item.siteRank} / 类目 #{item.categoryRank}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="p-2.5 font-medium text-muted-foreground">所属分类</td>
                {target && <td className="p-2.5 bg-primary/[0.03]">{target.categoryName ?? '-'}</td>}
                {vsItems.map((item) => (
                  <td key={item.site.id} className="p-2.5">
                    {item.categoryName ?? '-'}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="p-2.5 font-medium text-muted-foreground">网络与语言</td>
                {target && targetDecision && (
                  <td className="p-2.5 bg-primary/[0.03]">
                    {targetDecision.cnDirect ? '国内直连' : '需海外网络'} · {targetDecision.zhNative ? '原生中文' : '英文为主'}
                  </td>
                )}
                {vsItems.map((item) => {
                  const d = item.decision ?? deriveClientDecisionFallback(item.site, item.isOpenSource)
                  return (
                    <td key={item.site.id} className="p-2.5">
                      {d.cnDirect ? '国内直连' : '需海外网络'} · {d.zhNative ? '原生中文' : '英文为主'}
                    </td>
                  )
                })}
              </tr>
              <tr>
                <td className="p-2.5 font-medium text-muted-foreground">收费与门槛</td>
                {target && targetDecision && (
                  <td className="p-2.5 bg-primary/[0.03]">
                    {pricingTierLabel(targetDecision.pricing) ?? '见官网'} · {targetDecision.noLogin ? '免登录即用' : '常需登录'}
                  </td>
                )}
                {vsItems.map((item) => {
                  const d = item.decision ?? deriveClientDecisionFallback(item.site, item.isOpenSource)
                  return (
                    <td key={item.site.id} className="p-2.5">
                      {pricingTierLabel(d.pricing) ?? '见官网'} · {d.noLogin ? '免登录即用' : '常需登录'}
                    </td>
                  )
                })}
              </tr>
              <tr>
                <td className="p-2.5 font-medium text-muted-foreground">开源与可达性</td>
                {target && (
                  <td className="p-2.5 bg-primary/[0.03]">
                    {target.isOpenSource ? '开源' : '商业/闭源'}
                    {target.site.health?.ok && typeof target.site.health.latencyMs === 'number'
                      ? ` · ${target.site.health.latencyMs}ms`
                      : ''}
                  </td>
                )}
                {vsItems.map((item) => (
                  <td key={item.site.id} className="p-2.5">
                    {item.isOpenSource ? '开源' : '商业/闭源'}
                    {item.site.health?.ok && typeof item.site.health.latencyMs === 'number'
                      ? ` · ${item.site.health.latencyMs}ms`
                      : item.isHealthy
                        ? ' · 可达'
                        : ' · 待复检'}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="p-2.5 font-medium text-muted-foreground">共有标签</td>
                {target && (
                  <td className="p-2.5 bg-primary/[0.03] text-muted-foreground">
                    {(target.site.tags ?? []).slice(0, 4).map((t) => `#${t}`).join(' ') || '无'}
                  </td>
                )}
                {vsItems.map((item) => (
                  <td key={item.site.id} className="p-2.5 text-primary">
                    {(item.sharedTags ?? []).slice(0, 4).map((t) => `#${t}`).join(' ') || '跨领域语义匹配'}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="p-2.5 font-medium text-muted-foreground">差异特色</td>
                {target && <td className="p-2.5 bg-primary/[0.03] text-muted-foreground">参考基准</td>}
                {vsItems.map((item) => (
                  <td key={item.site.id} className="p-2.5 text-success-foreground">
                    {(item.uniqueTags ?? []).slice(0, 4).map((t) => `+${t}`).join(' ') || '定位高度一致'}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="p-2.5 font-medium text-muted-foreground">最适合谁</td>
                {target && <td className="p-2.5 bg-primary/[0.03] text-muted-foreground">当前参考基准</td>}
                {vsItems.map((item) => (
                  <td key={item.site.id} className="p-2.5 text-foreground">
                    {buildObjectiveFitHint(item).bestFor}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="p-2.5 font-medium text-muted-foreground">避坑/注意点</td>
                {target && <td className="p-2.5 bg-primary/[0.03] text-muted-foreground">见各维度对比</td>}
                {vsItems.map((item) => (
                  <td key={item.site.id} className="p-2.5 text-muted-foreground">
                    {buildObjectiveFitHint(item).caveat}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="p-2.5 font-medium text-muted-foreground">直达入口</td>
                {target && (
                  <td className="p-2.5 bg-primary/[0.03]">
                    <a
                      href={safeHref(target.site.url)}
                      target="_blank"
                      rel={externalRel}
                      className="inline-flex items-center gap-1 text-primary hover:underline"
                    >
                      <span>官网</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </td>
                )}
                {vsItems.map((item) => (
                  <td key={item.site.id} className="p-2.5">
                    <a
                      href={safeHref(item.site.url)}
                      target="_blank"
                      rel={externalRel}
                      className="inline-flex items-center gap-1 text-primary hover:underline"
                    >
                      <span>官网</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 shrink-0">
          <span className="text-[11px] text-muted-foreground">数据源自全站实时收录档案，零虚构指标</span>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onCopyVsShareLink}
              className="h-8 text-xs gap-1.5 cursor-pointer"
            >
              {copiedAction === 'vs-link' ? <Check className="h-3.5 w-3.5 text-primary" /> : <Link2 className="h-3.5 w-3.5" />}
              <span>{copiedAction === 'vs-link' ? '已复制对比链接' : '复制对比链接'}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onCopyVsMarkdown}
              className="h-8 text-xs gap-1.5 cursor-pointer"
            >
              {copiedAction === 'vs' ? <Check className="h-3.5 w-3.5 text-primary" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copiedAction === 'vs' ? '已复制对比表' : '复制 Markdown 对比表'}</span>
            </Button>
            <Button type="button" size="sm" onClick={() => onOpenChange(false)} className="h-8 text-xs cursor-pointer">
              完成
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
