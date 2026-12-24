'use client'

/** 单站点深度取证结果面板（六层证据链）。由 plugin-url-health-panel.tsx 拆分。 */

import {
  ExternalLink,
  Microscope,
  X,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DeepDiagnoseResult,
  DEEP_VERDICT_LABELS,
  DEEP_LAYER_LABELS,
  DEEP_STATUS_CLASS,
} from './types'
import { safeHref } from '@/lib/safe-url'

export function PackDeepPanel({
  packSlug,
  deepResult,
  onCloseDeep,
}: {
  packSlug: string
  deepResult: DeepDiagnoseResult
  onCloseDeep: (slug: string) => void
}) {
  return (
          <div
            className="rounded-md border border-primary/30 bg-primary/5 p-3 space-y-2"
            data-testid="deep-diagnose-panel"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5 font-semibold text-primary">
                  <Microscope className="h-4 w-4" />
                  深度取证：{(Object.hasOwn(DEEP_VERDICT_LABELS, deepResult.diagnosis.verdict) ? DEEP_VERDICT_LABELS[deepResult.diagnosis.verdict] : undefined) ?? deepResult.diagnosis.verdict}
                  <Badge variant="outline" className="text-[10px] font-normal">
                    置信度 {Math.round(deepResult.diagnosis.confidence * 100)}%
                  </Badge>
                </div>
                <p className="text-[11px] text-muted-foreground mt-1 break-all">{deepResult.diagnosis.url}</p>
                <p className="text-xs mt-1">{deepResult.diagnosis.headline}</p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 w-6 p-0 shrink-0"
                onClick={() => onCloseDeep(packSlug)}
                aria-label="关闭深度取证"
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>

            <ul className="space-y-1">
              {deepResult.diagnosis.evidence.map((ev, index) => (
                <li key={`${ev.layer}-${index}`} className="flex items-start gap-2 text-[11px]">
                  <span
                    className={`mt-0.5 inline-flex h-4 shrink-0 items-center rounded px-1 font-mono text-[10px] ${
                      (Object.hasOwn(DEEP_STATUS_CLASS, ev.status) ? DEEP_STATUS_CLASS[ev.status] : undefined) ?? 'bg-muted text-muted-foreground'
                    }`}
                  >
                    {(Object.hasOwn(DEEP_LAYER_LABELS, ev.layer) ? DEEP_LAYER_LABELS[ev.layer] : undefined) ?? ev.layer}
                  </span>
                  <span className={ev.status === 'skip' ? 'text-muted-foreground' : ''}>{ev.detail}</span>
                </li>
              ))}
            </ul>

            <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground border-t pt-1.5">
              <span>HTTP {deepResult.observed.status ?? '—'}</span>
              {/* null 时不能写「延迟 0ms」：那是「没连过」，不是「秒回」 */}
              <span>
                {deepResult.observed.latencyMs === null
                  ? '未发起连接'
                  : `延迟 ${deepResult.observed.latencyMs}ms`}
              </span>
              <span>重定向 {deepResult.observed.redirects.length} 跳</span>
              {deepResult.observed.bodyBytes > 0 && (
                <span>采样 {deepResult.observed.bodyBytes} 字节</span>
              )}
              <a
                href={safeHref(deepResult.waybackUrl)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 hover:underline"
              >
                查看历史快照 <ExternalLink className="h-3 w-3" />
              </a>
            </div>

            {deepResult.diagnosis.actions.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {/*
                  archive 建议必须可点：它给的是「去查历史快照」这个动作，
                  渲染成不可点的徽标等于给了一个按不动的按钮，用户只能自己往上找链接。
                  其余 kind（replace/remove/manual）是待确认的处置建议，不能一键执行，保持徽标。
                */}
                {deepResult.diagnosis.actions.map((action) =>
                  action.kind === 'archive' ? (
                    <a
                      key={action.id}
                      href={safeHref(deepResult.waybackUrl)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded border border-border/70 bg-background px-1.5 py-0.5 text-[10px] font-normal hover:bg-muted/40"
                    >
                      {action.label}
                      <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  ) : (
                    <Badge key={action.id} variant="secondary" className="text-[10px] font-normal">
                      {action.label}
                    </Badge>
                  )
                )}
              </div>
            )}
          </div>
  )
}
