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
  effectiveToolDiscoveries: number
  stepDonePerStart: number | null
  etdPerStart: number | null
  byScene: Array<{
    sceneId: string
    starts: number
    stepDone: number
    outbound: number
    favorites: number
    effectiveToolDiscoveries: number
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
        <CardDescription>启动 → 步骤完成 → 出站/收藏；ETD 按身份×场景×站点去重（近 7 天）</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {scenes ? (
          <>
            <div className="grid grid-cols-2 gap-3 text-center sm:grid-cols-5">
              {[
                { label: '场景启动', value: scenes.starts },
                { label: '步骤完成', value: scenes.stepDone },
                { label: '出站到工具', value: scenes.outbound },
                { label: '场景收藏', value: scenes.favorites },
                { label: '有效发现 ETD', value: scenes.effectiveToolDiscoveries },
              ].map((m) => (
                <div key={m.label} className="rounded-lg border border-border/40 bg-muted/30 px-2 py-3">
                  <div className="text-lg font-bold">{m.value}</div>
                  <div className="text-[11px] text-muted-foreground">{m.label}</div>
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              每启动完成步数 {scenes.stepDonePerStart ?? '—'} · 每启动有效发现 {scenes.etdPerStart ?? '—'}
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
                      启动 {sc.starts} · 完成 {sc.stepDone} · ETD {sc.effectiveToolDiscoveries}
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
