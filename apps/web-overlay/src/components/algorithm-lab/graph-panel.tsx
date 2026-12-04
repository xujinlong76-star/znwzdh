'use client'

/**
 * 算法 6：知识拓扑星图与多跳寻路。
 * 从 algorithm-lab.tsx 拆出（第五批 A1）：状态与逻辑原样搬运，行为由
 * algorithm-lab-structure.test.ts 与 e2e/algorithms.spec.ts 双守卫锁定。
 */
import { useState, useMemo } from 'react'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/registry/new-york/ui/card'
import { Button } from '@/registry/new-york/ui/button'
import { Badge } from '@/components/ui/badge'
import { ArrowRight, Sparkles, Network, Crown, Award } from 'lucide-react'
import { findShortestTechPath, analyzeStackCompatibility, computeGraphCentrality, PRESET_TECH_GRAPH } from '@/lib/knowledge-graph'


/**
 * 知识拓扑星图沙箱：技术栈多跳寻路、兼容度分析与 HITS 枢纽 / 权威榜。
 * @returns 知识星图面板
 */
export function GraphPanel() {
  /* --- 模块 6：知识拓扑星图与多跳寻路状态 --- */
  const [graphStart, setGraphStart] = useState('react')
  const [graphTarget, setGraphTarget] = useState('postgres')
  const techPathResult = useMemo(
    () => findShortestTechPath(graphStart, graphTarget),
    [graphStart, graphTarget]
  )
  const [selectedStackTechs, setSelectedStackTechs] = useState<string[]>([
    'react',
    'nextjs',
    'drizzle',
  ])
  const stackReport = useMemo(
    () => analyzeStackCompatibility(selectedStackTechs),
    [selectedStackTechs]
  )

  /**
   * 生态枢纽 / 权威排名（HITS 算法）。
   *
   * 这两组数字一直是算好的：`lib/knowledge-graph.ts` 的 computeGraphCentrality 做了
   * 15 轮 hubs/authorities 迭代 + L2 归一化，但**全仓没有任何调用方** ——
   * 算法实验室把图谱画出来了、能寻路、能算兼容度，却从没告诉用户
   * 「哪几个技术是这张图的枢纽、哪些是被依赖的权威」。
   *
   * 现在把它接上：数据是既有的，只加一层展示，不改任何算法。
   */
  const centrality = useMemo(() => computeGraphCentrality(PRESET_TECH_GRAPH), [])

  /** id → 展示名，避免榜上出现裸 id */
  const nodeNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const n of PRESET_TECH_GRAPH.nodes) map.set(n.id.toLowerCase(), n.name)
    return map
  }, [])

  const topHubs = useMemo(
    () =>
      Object.entries(centrality.hubs)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([id, score]) => ({ id, name: nodeNameById.get(id) ?? id, score })),
    [centrality, nodeNameById],
  )

  const topAuthorities = useMemo(
    () =>
      Object.entries(centrality.authorities)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([id, score]) => ({ id, name: nodeNameById.get(id) ?? id, score })),
    [centrality, nodeNameById],
  )

  return (
    <div className="space-y-4">
          <Card className="nav-card-glow border-border/70 shadow-xs overflow-hidden">
            <CardHeader className="bg-muted/15 border-b border-border/50 pb-5">
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <div>
                  <CardTitle className="text-lg font-bold flex items-center gap-2">
                    <div className="p-1.5 rounded-lg bg-indigo-500/10 text-indigo-500">
                      <Network className="w-4 h-4" />
                    </div>
                    <span>技术栈知识拓扑图谱与双向 Dijkstra 寻路</span>
                  </CardTitle>
                  <CardDescription className="mt-1 text-xs sm:text-sm">
                    终结孤立陈列。基于有向加权图谱构建全栈协同拓扑，秒级解算任意两项技术之间的协同演进路径与补齐缺失基础设施。
                  </CardDescription>
                </div>
                <Badge variant="outline" className="text-indigo-500 border-indigo-500/30 bg-indigo-500/5 text-xs">
                  Bi-directional Dijkstra
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-6 pt-6">
              {/* 寻路选择器 */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
                    <span>起始技术 (From)：</span>
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {PRESET_TECH_GRAPH.nodes.slice(0, 9).map((n) => (
                      <Button
                        key={n.id}
                        size="sm"
                        variant={graphStart === n.id ? 'default' : 'outline'}
                        onClick={() => setGraphStart(n.id)}
                        className={`text-xs h-7 px-2.5 rounded-lg transition-all ${
                          graphStart === n.id ? 'bg-indigo-600 hover:bg-indigo-700 text-white' : 'border-border/60'
                        }`}
                      >
                        {n.name}
                      </Button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
                    <span>目标技术 (To)：</span>
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {PRESET_TECH_GRAPH.nodes.slice(9).map((n) => (
                      <Button
                        key={n.id}
                        size="sm"
                        variant={graphTarget === n.id ? 'default' : 'outline'}
                        onClick={() => setGraphTarget(n.id)}
                        className={`text-xs h-7 px-2.5 rounded-lg transition-all ${
                          graphTarget === n.id ? 'bg-indigo-600 hover:bg-indigo-700 text-white' : 'border-border/60'
                        }`}
                      >
                        {n.name}
                      </Button>
                    ))}
                  </div>
                </div>
              </div>

              {/* 寻路解算结果看板 */}
              <div className="p-4 rounded-xl border border-border/60 bg-muted/20 space-y-3">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span className="flex items-center gap-1.5 text-indigo-500">
                    <Sparkles className="w-3.5 h-3.5" />
                    协同演进链路推演结果：
                  </span>
                  <span className="font-mono tabular-nums text-muted-foreground">
                    拓扑代价距离：<span className="text-foreground font-bold">{techPathResult.distance}</span> | 跃点数：{techPathResult.steps.length}
                  </span>
                </div>

                {techPathResult.found ? (
                  <div className="flex flex-wrap items-center gap-2 pt-2">
                    {techPathResult.nodeChain.map((node, idx) => (
                      <div key={node.id} className="flex items-center gap-2">
                        <div className="px-3 py-1.5 rounded-lg bg-background border border-indigo-500/40 shadow-xs flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-indigo-500" />
                          <span className="text-xs font-bold text-foreground">{node.name}</span>
                          <span className="text-[10px] text-muted-foreground font-mono tabular-nums">({node.layer})</span>
                        </div>
                        {idx < techPathResult.nodeChain.length - 1 && (
                          <div className="flex items-center text-xs font-mono tabular-nums text-indigo-500 px-1">
                            <span className="text-[11px] bg-indigo-500/10 px-1.5 py-0.5 rounded border border-indigo-500/20 mr-1">
                              {techPathResult.steps[idx]?.relation}
                            </span>
                            <ArrowRight className="w-3.5 h-3.5 text-indigo-400" />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-xs text-muted-foreground py-2 font-mono tabular-nums">未找到连通链路</div>
                )}
              </div>

              {/* 技术栈兼容性自测 */}
              <div className="p-4 rounded-xl border border-border/60 bg-card space-y-3">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span>技术栈方案兼容度与补齐诊断：</span>
                  <Badge variant="outline" className="text-xs font-mono tabular-nums text-indigo-500">
                    契合度: {stackReport.coherenceScore} / 100
                  </Badge>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {PRESET_TECH_GRAPH.nodes.map((node) => {
                    const isSelected = selectedStackTechs.includes(node.id)
                    return (
                      <Button
                        key={node.id}
                        size="sm"
                        variant={isSelected ? 'default' : 'outline'}
                        onClick={() => {
                          if (isSelected) {
                            if (selectedStackTechs.length > 1) {
                              setSelectedStackTechs(selectedStackTechs.filter((id) => id !== node.id))
                            }
                          } else {
                            setSelectedStackTechs([...selectedStackTechs, node.id])
                          }
                        }}
                        className={`text-xs h-6.5 px-2.5 rounded-md ${
                          isSelected ? 'bg-primary text-primary-foreground' : 'border-border/50'
                        }`}
                      >
                        {isSelected ? '✓ ' : '+ '}
                        {node.name}
                      </Button>
                    )
                  })}
                </div>

                {stackReport.synergies.length > 0 && (
                  <div className="space-y-1 text-xs pt-1">
                    <span className="text-muted-foreground font-medium">协同优势：</span>
                    <div className="flex flex-wrap gap-1.5">
                      {stackReport.synergies.map((syn, idx) => (
                        <span key={idx} className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20 text-[11px]">
                          ✓ {syn}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {stackReport.missingLayers.length > 0 && (
                  <div className="space-y-1 text-xs pt-1">
                    <span className="text-amber-500 font-medium">缺失分层建议补齐：</span>
                    <div className="flex flex-wrap gap-1.5">
                      {stackReport.suggestedAdditions.map((item) => (
                        <span key={item.id} className="px-2 py-0.5 rounded bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 text-[11px]">
                          + 推荐引入 {item.name} ({item.reason})
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              {/* 生态枢纽与权威榜：HITS 双榜（此前 computeGraphCentrality 零调用） */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {[
                  { key: 'hub', title: '生态枢纽 (Hubs)', hint: '向外连接最多、带动面最广', rows: topHubs, Icon: Crown, iconCls: 'text-indigo-500', barCls: 'bg-indigo-500' },
                  { key: 'auth', title: '被依赖权威 (Authorities)', hint: '被最多技术指向、底座性质最强', rows: topAuthorities, Icon: Award, iconCls: 'text-emerald-500', barCls: 'bg-emerald-500' },
                ].map(({ key, title, hint, rows, Icon, iconCls, barCls }) => (
                  <div key={key} className="p-4 rounded-xl border border-border/60 bg-muted/20 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-xs font-semibold">
                        <Icon className={`w-3.5 h-3.5 ${iconCls}`} />
                        {title}
                      </span>
                      <span className="text-[10px] text-muted-foreground">{hint}</span>
                    </div>
                    <ol className="space-y-1.5">
                      {rows.map((row, i) => (
                        <li key={row.id} className="flex items-center gap-2 text-xs">
                          <span className="w-4 text-[10px] font-mono tabular-nums text-muted-foreground shrink-0">{i + 1}.</span>
                          <span className="font-medium text-foreground truncate flex-1">{row.name}</span>
                          {/* 归一化后的分值（0~1 量级），用条形直观表达相对强弱 */}
                          <span className="w-16 h-1.5 rounded-full bg-muted overflow-hidden shrink-0">
                            <span
                              className={`block h-full ${barCls}`}
                              style={{ width: `${Math.min(100, Math.max(4, row.score * 100))}%` }}
                            />
                          </span>
                          <span className="font-mono tabular-nums text-[10px] text-muted-foreground w-10 text-right shrink-0">
                            {row.score.toFixed(3)}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
    </div>
  )
}
