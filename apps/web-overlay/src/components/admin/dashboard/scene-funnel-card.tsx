'use client'

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Workflow } from 'lucide-react'

/**
 * 场景工作流漏斗看板卡（战略落地线4）：数据来自 search-ai 接口的 scenes 字段
 * （store sceneEventSummary 聚合）。从 AdminDashboardClient 拆出——该文件是
 * 行数棘轮巨石，只降不升，新卡片逻辑住这里。
 */
export interface SceneFunnelData {
  windowDays: number
  starts: number
  stepDone: number
  outbound: number
  favorites: number
  toolSelects?: number
  compareViews?: number
  completionFunnel?: Array<{
    stage: 'enter' | 'select_tool' | 'compare' | 'complete'
    count: number
    rateOfStart: number | null
    dropFromPrev: number | null
  }>
  effectiveToolDiscoveries: number
  stepDonePerStart: number | null
  etdPerStart: number | null
  byScene: Array<{
    sceneId: string
    starts: number
    stepDone: number
    outbound: number
    favorites: number
    toolSelects?: number
    compareViews?: number
    effectiveToolDiscoveries: number
    completionRate?: number | null
  }>
  stepFunnel: Array<{ stepIndex: number; count: number }>
}

export function SceneFunnelCard({ scenes }: { scenes?: SceneFunnelData }) {
  return (
    <Card className="border-border/70 shadow-xs hover:border-primary/40 transition-colors">
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <Workflow className="h-4 w-4 text-primary" />
          场景工作流漏斗 · 有效工具发现
        </CardTitle>
        <CardDescription>完成漏斗：进入 → 选工具 → 看对比/平替 → 完成发现（出站/收藏，ETD 按身份×场景×站点去重，近 7 天）</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {scenes ? (
          <>
            <div className="grid grid-cols-2 gap-3 text-center sm:grid-cols-5">
              {[
                { label: '进入场景', value: scenes.starts },
                { label: '选工具', value: scenes.toolSelects ?? 0 },
                { label: '看对比/平替', value: scenes.compareViews ?? 0 },
                { label: '完成发现 ETD', value: scenes.effectiveToolDiscoveries },
                { label: '步骤完成', value: scenes.stepDone },
              ].map((m) => (
                <div key={m.label} className="rounded-lg border border-border/40 bg-muted/30 px-2 py-3">
                  <div className="text-lg font-bold">{m.value}</div>
                  <div className="text-[11px] text-muted-foreground">{m.label}</div>
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              完成率 {scenes.etdPerStart ?? '—'}（完成发现/进入）
              {scenes.completionFunnel && scenes.completionFunnel.length > 0
                ? ` · 四步占进入比 ${scenes.completionFunnel.map((x) => `${x.count}(${x.rateOfStart ?? '—'})`).join(' → ')}`
                : ''}
              {' · '}每启动完成步数 {scenes.stepDonePerStart ?? '—'}
              {scenes.stepFunnel.length > 0
                ? ` · 步骤完成分布 ${scenes.stepFunnel.map((x) => `第${x.stepIndex + 1}步:${x.count}`).join(' / ')}`
                : ''}
            </p>
            {scenes.byScene.length > 0 ? (
              <div className="space-y-1.5">
                {scenes.byScene.slice(0, 5).map((sc) => (
                  <div
                    key={sc.sceneId}
                    className="flex items-center justify-between rounded-lg border border-border/40 bg-muted/30 px-2.5 py-1.5 text-xs"
                  >
                    <span className="font-medium">{sc.sceneId}</span>
                    <span className="text-muted-foreground">
                      进入 {sc.starts} · 选工具 {sc.toolSelects ?? 0} · 看平替 {sc.compareViews ?? 0} · 完成率 {sc.completionRate ?? '—'} · ETD {sc.effectiveToolDiscoveries}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </>
        ) : (
          <p className="text-xs text-muted-foreground">暂无场景漏斗数据（旧版中枢或近 7 天无场景事件）。</p>
        )}
      </CardContent>
    </Card>
  )
}
