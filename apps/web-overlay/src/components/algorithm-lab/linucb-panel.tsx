'use client'

/**
 * 算法 1：LinUCB 上下文多臂老虎机。
 * 从 algorithm-lab.tsx 拆出（第五批 A1）：状态与逻辑原样搬运，行为由
 * algorithm-lab-structure.test.ts 与 e2e/algorithms.spec.ts 双守卫锁定。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/registry/new-york/ui/card'
import { Button } from '@/registry/new-york/ui/button'
import { Input } from '@/registry/new-york/ui/input'
import { Sparkles, RefreshCw, Layers, Sigma, Info, ChevronDown } from 'lucide-react'
/**
 * 一键对比剧本（2026-11-21 要求 2）。
 *
 * 四个剧本刻意选了「四种查询形态 × 四种通道胜负」的组合，
 * 让访客点一圈就能看懂：静态 RRF 是固定权重，动态 LinUCB 会随查询上下文提权。
 *   vsc            英文缩写 → Exact/FTS 主导
 *   duanju         全拼     → Pinyin 提权
 *   免费做视频的AI  中文意图 → Semantic 反超
 *   githbu         长尾错拼 → 模糊容错
 */
export const LAB_SCENARIOS = [
  { label: '英文缩写', query: 'vsc', hint: '英文缩写：看 Exact / FTS 通道主导' },
  { label: '全拼检索', query: 'duanju', hint: '全拼：看 Pinyin 通道被提权' },
  { label: '中文意图', query: '免费做视频的AI', hint: '中文长句：看 Semantic 通道反超静态 RRF' },
  { label: '长尾错拼', query: 'githbu', hint: '错拼：看模糊容错后何者仍能命中' },
] as const

/* ------------------ 算法 1：LinUCB（真引擎，来自 @navhub/core） ------------------
 *
 * 2026-11-10 修正：此前这个面板是**手工线性加权**冒充 LinUCB ——
 * `weight + 0.3 * (1 - lenNorm)` 这种固定系数既没有上下文特征向量 x、
 * 也没有 A 矩阵求逆与置信上界探索项（sqrt(x^T A^{-1} x)）。
 * 而页面标题写的是「LinUCB 情境自适应多臂融合…动态求解最优置信上界权重」，
 * 描述与实现对不上；真正的引擎 packages/core/src/linucb.ts（含单位阵、求逆、
 * 逐臂 UCB 计算）一直存在但零调用。
 *
 * 现在改为直接调用引擎：模型只在本地 useState 里持有（已接 serializeLinUCB 持久化到 localStorage（navhub.linucb.model.v1）），
 * 每次预测与更新都走真算法，页面展示的权重就是引擎算出来的。
 */
import {
  CHANNELS,
  createLinUCBModel,
  deserializeLinUCB,
  predictArmWeights,
  predictArmBreakdown,
  serializeLinUCB,
  updateArmReward,
  extractContextFeatures,
  type LinUCBModel,
  type RetrievalChannel,
} from '@/lib/linucb'
import { searchSites } from '@/lib/navhub-api/search'
import { LAB_STATIC_WEIGHTS, labTop3, type LabScoredHit } from "@/lib/lab-ab"
import { ResultRow } from "@/app/search/search-results"
import { readRaw, writeRaw } from '@/lib/browser-storage'



const LINUCB_STORAGE_KEY = 'navhub.linucb.model.v1'

// 从 localStorage 恢复 LinUCB 模型；无存档或解析失败时新建（探索系数 0.25）
function loadStoredLinUCBModel(): LinUCBModel {
  try {
    const raw = readRaw(LINUCB_STORAGE_KEY)
    return raw ? deserializeLinUCB(raw) : createLinUCBModel(0.25)
  } catch {
    return createLinUCBModel(0.25)
  }
}


/**
 * LinUCB 沙箱：用上下文 bandit 模型给查询打分排序，支持奖励反馈、持久化与 A/B 对比。
 * 模型只在本地持有，每次更新后用自增 tick 触发重算。
 * @returns LinUCB 沙箱面板
 */
export function LinucbPanel() {
  /* --- 模块 1：LinUCB 状态 --- */
  const [banditQuery, setBanditQuery] = useState('vsc')
  /**
   * LinUCB 模型：只在本地持有，每次查询/反馈都走真引擎。
   *
   * 用 useState 持有对象引用（引擎是原地更新 A/b 与 theta 的），
   * 因此每次更新后用一个自增 tick 触发重算 —— 不能依赖对象引用变化。
   */
  const [model, setModel] = useState<LinUCBModel>(() => createLinUCBModel(0.25))
  const [tick, setTick] = useState(0)
  const restoredRef = useRef(false)
  useEffect(() => {
    if (!restoredRef.current) {
      restoredRef.current = true
      setModel(loadStoredLinUCBModel())
      return
    }
    try {
      writeRaw(LINUCB_STORAGE_KEY, serializeLinUCB(model))
    } catch {
      // 本地存储不可用时静默跳过
    }
  }, [tick])

  /** 上下文特征向量（5 维原始值，供界面展示） */
  const contextFeatures = useMemo(() => {
    const x = extractContextFeatures(banditQuery)
    return {
      lenNorm: Number(x[0].toFixed(2)),
      cjkRatio: Number(x[1].toFixed(2)),
      alphaRatio: Number(x[2].toFixed(2)),
      pinyinProb: Number(x[3].toFixed(2)),
    digitRatio: Number(x[4].toFixed(2)),
    }
  }, [banditQuery])

  /** 引擎算出的每臂 UCB 权重（含探索项，不是手工线性加权） */
  const predictedWeights = useMemo(() => {
    const w = predictArmWeights(model, banditQuery)
    const out: Record<string, number> = {}
    for (const ch of CHANNELS) out[ch] = Number((w[ch] ?? 0).toFixed(2))
    return out
    // tick 是刻意的重算触发器：引擎原地改模型，引用不变
  }, [model, banditQuery, tick])

  /**
   * 逐通道 UCB 拆分（2026-11-21）：prior / 利用项 / 探索项。
   * 界面用它画双段条——实心段=利用（已知收益），浅色段=探索（不确定度上界）。
   * 与 predictedWeights 共用同一模型与特征，只是把标量拆开。
   */
  const armBreakdown = useMemo(
    () => predictArmBreakdown(model, banditQuery),
    [model, banditQuery, tick],
  )

  /**
   * 强化后的增量高亮（"+0.12" 浮动）。
   * 每次 rewardArm 时记录各通道 ucb 的前后差值，2 秒后清空。
   */
  const [recentDelta, setRecentDelta] = useState<Record<string, number>>({})
  /** 公式卡折叠态（2026-11-21 结构化降噪）：默认收起，让对比结果当主角。 */
  const [formulaOpen, setFormulaOpen] = useState(false)
  const deltaTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
/** A/B 对比：一次检索的 contributions 在本地复算两套 Top 3 */;const [abLoading, setAbLoading] = useState(false);const [abError, setAbError] = useState<string | null>(null);const [abResult, setAbResult] = useState<{ staticTop: LabScoredHit[];
dynamicTop: LabScoredHit[] } | null>(null);const [abChannels, setAbChannels] = useState<string[] | null>(null);const [abQuery, setAbQuery] = useState("");const abRowRefs = useRef(new Map<string, HTMLDivElement | null>());const abPrevTops = useRef(new Map<string, number>());/** 手写 FLIP：重排后把行从旧位置平移到新位置（无动画库依赖） */;useLayoutEffect(() => { if (!abResult) return;
abRowRefs.current.forEach((el, key) => { if (!el) return;
const top = el.getBoundingClientRect().top;
const prev = abPrevTops.current.get(key);
if (prev !== undefined && prev !== top) { const dy = prev - top;
el.style.transition = "none";
el.style.transform = "translateY(" + dy + "px)";
void el.offsetHeight;
el.style.transition = "transform 300ms ease";
el.style.transform = "";
} abPrevTops.current.set(key, top);
});
// 跑一次 A/B 对比：同一检索结果分别按静态权重与 LinUCB 动态权重算 Top 3
}, [abResult]);const runAbCompare = async () => { const q = banditQuery.trim();
if (!q || abLoading) return;
setAbLoading(true);
setAbError(null);
try { const res = await searchSites({ q, limit: 20 });
setAbResult({ staticTop: labTop3(res.hits, LAB_STATIC_WEIGHTS), dynamicTop: labTop3(res.hits, predictedWeights) });
setAbChannels(res.channelsUsed ?? []);
setAbQuery(q);
} catch { setAbError("检索失败，请稍后重试。");
} finally { setAbLoading(false);
} };
// effect 里引用「最新一版」runAbCompare：函数体每次渲染重建，
// 用 ref 转发可避免把它塞进依赖导致无限触发。
const runAbCompareRef = useRef<(() => Promise<void>) | null>(null)
runAbCompareRef.current = runAbCompare


  /** 臂的点击次数（纯展示统计，与引擎状态分开维护） */
  const [armClicks, setArmClicks] = useState<Record<string, number>>({})

  /**
   * 给某通道一次正反馈（2026-11-21 增强）。
   *
   * 除了更新 A/b 与点击计数，还记录**强化前后 ucb 的差值**，供界面在数值
   * 右上角短暂浮现 "+0.12"——让用户亲眼看到「收益上升、探索区间收窄」。
   * 差值 2 秒后自动清除，不长期驻留干扰读数。
   */
  const rewardArm = (channel: string) => {
    const before = predictArmBreakdown(model, banditQuery)[channel as RetrievalChannel]
    updateArmReward(model, channel as RetrievalChannel, banditQuery, 1)
    const after = predictArmBreakdown(model, banditQuery)[channel as RetrievalChannel]
    if (before && after) {
      const d = Number((after.ucb - before.ucb).toFixed(2))
      setRecentDelta((prev) => ({ ...prev, [channel]: d }))
      if (deltaTimerRef.current) clearTimeout(deltaTimerRef.current)
      deltaTimerRef.current = setTimeout(() => setRecentDelta({}), 2000)
    }
    setArmClicks((prev) => ({ ...prev, [channel]: (prev[channel] ?? 0) + 1 }))
    setTick((t) => t + 1)
  }

  /** 重置：换一个全新模型（等价于清空收益矩阵） */
  const resetArms = () => {
    setModel(createLinUCBModel(0.25))
    setArmClicks({})
    setRecentDelta({})
    setTick((t) => t + 1)
    // A/B 结果随模型重置失效：清空让下面的自动推演重新跑一次
    setAbResult(null)
  }


  /**
   * A/B 自动推演（2026-11-21 要求 3）。
   *
   * 改造前：页面已有默认词 'vsc'，但下方 A/B 区是空占位，必须手点一次按钮；
   * 点「+ 点击强化」后对比结果也不刷新——强化了却看不到排位变化，闭环断在半路。
   *
   * 现在：
   *  - 挂载后（以及查询词变化时）防抖 400ms 自动跑一次对比；
   *  - tick 变化（点强化/重置）也触发重算，从而实时反映模型更新；
   *  - 保留 [用当前查询运行对比] 按钮供手动刷新。
   *
   * 防抖与并发守卫：abLoading 期间不重复发请求；卸载时中断。
   */
  const abAutoKey = `${banditQuery}|${tick}`
  useEffect(() => {
    const q = banditQuery.trim()
    if (!q) return
    const timer = setTimeout(() => {
      void runAbCompareRef.current?.()
    }, 400)
    return () => clearTimeout(timer)
    // abAutoKey 把「查询词」与「模型 tick」合成一个依赖，
    // 两者任一变化都会重跑，等价于「输入变了」或「强化了」都重算。
    // runAbCompare 经 ref 转发，故无需进依赖数组。
  }, [abAutoKey])

  /**
   * 一键对比剧本（2026-11-21 要求 2）。
   *
   * 点击即填入词条并**立刻跑完 A/B 对比**，省掉「填词 → 再点运行」两步。
   * 刻意直接传 q 而不是依赖 banditQuery：setState 是异步的，
   * 用它去读会拿到上一轮的旧值。
   */
  const applyScenario = (q: string) => {
    setBanditQuery(q)
    if (abLoading) return
    setAbLoading(true)
    setAbError(null)
    void searchSites({ q, limit: 20 })
      .then((res) => {
        setAbResult({
          staticTop: labTop3(res.hits, LAB_STATIC_WEIGHTS),
          dynamicTop: labTop3(res.hits, predictArmWeights(model, q)),
        })
        setAbChannels(res.channelsUsed ?? [])
        setAbQuery(q)
      })
      .catch(() => setAbError('检索失败，请稍后重试。'))
      .finally(() => setAbLoading(false))
  }

  return (
    <div className="space-y-4">
          <Card className="nav-card-glow border-border/70 shadow-xs overflow-hidden">
            <CardHeader className="bg-muted/15 border-b border-border/50 pb-5">
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <div>
                  <CardTitle className="text-lg font-bold flex items-center gap-2">
                    <div className="p-1.5 rounded-lg bg-primary/10 text-primary">
                      <Layers className="w-4 h-4" />
                    </div>
                    <span>LinUCB 情境自适应多臂融合实时推演</span>
                  </CardTitle>
                  <CardDescription className="mt-1 text-xs sm:text-sm">
                    终结传统静态 RRF 的经验常数权重，根据当前输入的特征（中文/拼音/长度）动态求解最优置信上界权重。模型保存在本浏览器（localStorage），刷新与切换 Tab 后恢复，只影响本面板。
                  </CardDescription>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={resetArms}
                  className="text-xs h-8 border-border/70 hover:bg-accent gap-1.5 shrink-0"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>重置收益矩阵</span>
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-6 pt-6">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="md:col-span-2 space-y-2.5">
                  <label className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
                    <span>测试搜索输入：</span>
                    <span className="text-xs font-normal text-muted-foreground">(实时动态提取上下文特征向量 x)</span>
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <Input aria-label="搜索关键词（拼音 / 中文 / 长句）"
                      value={banditQuery}
                      onChange={(e) => setBanditQuery(e.target.value)}
                      placeholder="试着输入拼音 (vsc)、长句 (构建高可用架构) 或纯中文..."
                      className="text-xs sm:text-sm h-9 border-border/70 focus-visible:ring-primary/40"
                    />
                    {/* 2026-11-21 要求 2：把泛化的「中文长句 / 纯英文拼音」换成
                        4 个真实站内高频场景剧本。点击即填入词条并**自动跑完 A/B 对比**，
                        让访客 3 秒看懂「不同查询下哪个通道胜出」。 */}
                    <div className="flex flex-wrap gap-1.5 shrink-0">
                      {LAB_SCENARIOS.map((sc) => (
                        <Button
                          key={sc.query}
                          variant="secondary"
                          size="sm"
                          className="h-9 border border-border/50 px-2.5 text-[11px]"
                          title={sc.hint}
                          onClick={() => applyScenario(sc.query)}
                        >
                          <span className="font-medium">{sc.label}</span>
                          <span className="ml-1 font-mono text-[10px] text-muted-foreground">{sc.query}</span>
                        </Button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="p-3.5 rounded-xl border border-border/60 bg-muted/30 space-y-2 text-xs font-mono shadow-2xs">
                  <div className="font-semibold text-foreground flex items-center justify-between pb-1 border-b border-border/40">
                    <span>提取特征向量 x:</span>
                    <span className="text-xs text-muted-foreground font-normal">在线实时解算</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">长度归一 (lenNorm):</span>
                    <span className="font-bold text-primary font-mono">{contextFeatures.lenNorm}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">中文占比 (cjkRatio):</span>
                    <span className="font-bold text-primary font-mono">{contextFeatures.cjkRatio}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">英文占比 (alphaRatio):</span>
                    <span className="font-bold text-primary font-mono">{contextFeatures.alphaRatio}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">拼音似然 (pinyinProb):</span>
                    <span className="font-bold text-primary font-mono">{contextFeatures.pinyinProb}</span>              </div>
      <div className="flex justify-between">                <span className="text-muted-foreground">数字占比（digitRatio）:</span>                <span className="font-bold text-primary font-mono">{contextFeatures.digitRatio}</span>
                  </div>
                </div>
              </div>

              {/* 5 个通道的动态置信上界打分 */}
              <div className="space-y-3 pt-4 border-t border-border/50">
                <div className="text-xs sm:text-sm font-semibold flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                  <span className="flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-primary" />
                    <span>通道置信上界权重 w_a(q) 与在线反馈强化：</span>
                  </span>
                  <span className="text-xs text-muted-foreground font-normal">点击下方强化按钮模拟真实用户采纳反馈闭环</span>
                </div>
                {/* 2026-11-21 重构：单色黑条 → 双段堆叠条（利用 + 探索），
                    并修三处排版瑕疵：
                      ① 数字统一 toFixed(2) + tabular-nums 等宽对齐
                      ② 卡片改上下两层：「通道名 + 点击次数」一行，「大号数值」一行，
                         消除 SEMANTIC / PERSONAL 与「历史点击」贴脸
                      ③ 网格 @container 响应：窄容器 2 列、中 3 列、宽 5 列，不溢出 */}
                <div className="@container">
                  {/* 断点按实测标定（2026-11-21）：
                      容器是「主内容减去卡片内边距」，1440 视口实测 1070px。
                      Tailwind v4 容器断点：@2xl=672 / @3xl=768 / @4xl=896 / @5xl=1024 / @6xl=1152。
                      首版写 @6xl(1152) 导致 1070px 只落 3 列——5 张卡被挤成 3+2。
                      改 @5xl(1024)：1070 ≥ 1024 → 5 列；窄屏仍是 2 → 3 列递进。 */}
                  {/* 2026-11-23：640-1023px 给右下角浮坞让位——猫占 right 12px + 48px，
                       网格右列按钮 w-full 会伸到其下方（实测 768px 下重叠 10px）。 */}
                   <div className="grid grid-cols-2 gap-3 min-[640px]:max-[1023px]:pr-12 @3xl:grid-cols-3 @5xl:grid-cols-5">
                  {(Object.keys(predictedWeights) as (keyof typeof predictedWeights)[]).map((ch) => {
                    const bd = armBreakdown[ch as RetrievalChannel]
                    // 条的比例：以 2.5 为满标（与旧实现同口径），利用段在前、探索段在后
                    const SCALE = 2.5
                    const explPct = Math.min(100, (bd.exploitation / SCALE) * 100)
                    const explorePct = Math.min(100 - explPct, (bd.exploration / SCALE) * 100)
                    const delta = recentDelta[ch]
                    return (
                    <div
                      key={ch}
                      className="flex flex-col justify-between gap-2.5 rounded-xl border border-border/60 bg-card p-3 shadow-2xs transition-all hover:border-primary/40"
                    >
                      {/* 第一层：通道名 + 点击次数（两行，彻底消除贴脸） */}
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-xs font-semibold uppercase tracking-wide">{ch}</span>
                        <span className="shrink-0 whitespace-nowrap text-[11px] tabular-nums text-muted-foreground">
                          点击 {armClicks[ch] ?? 0} 次
                        </span>
                      </div>

                      {/* 第二层：大号等宽数值 + 增量浮动 */}
                      <div className="relative">
                        <div className="font-mono text-2xl font-bold tabular-nums text-primary">
                          {(predictedWeights[ch] ?? 0).toFixed(2)}
                        </div>
                        {typeof delta === 'number' && Math.abs(delta) >= 0.005 ? (
                          <span
                            aria-live="polite"
                            className={`absolute right-0 top-0 font-mono text-[11px] font-semibold tabular-nums ${delta > 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}
                          >
                            {delta > 0 ? '+' : ''}{delta.toFixed(2)}
                          </span>
                        ) : null}
                      </div>

                      {/* 双段堆叠条：实心=利用，浅色=探索 */}
                      <div>
                        <div
                          className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted"
                          role="img"
                          aria-label={`${ch} 通道：已知收益 ${bd.exploitation.toFixed(2)}，不确定度上界 ${bd.exploration.toFixed(2)}`}
                        >
                          <div className="h-full bg-primary transition-all duration-300" style={{ width: `${explPct}%` }} />
                          <div
                            className="h-full transition-all duration-300"
                            style={{
                              width: `${explorePct}%`,
                              backgroundImage:
                                'repeating-linear-gradient(45deg, hsl(var(--primary) / 0.35) 0 3px, transparent 3px 6px)',
                            }}
                          />
                        </div>
                        {/* 拆分数值：收益 + 探索 */}
                        <div className="mt-1 flex items-center justify-between gap-1 font-mono text-[10px] tabular-nums text-muted-foreground">
                          <span title="利用项 θᵀx：已观测到的均值收益">收益 {bd.exploitation.toFixed(2)}</span>
                          <span title="探索项 α√(xᵀA⁻¹x)：不确定度上界">探索 {bd.exploration.toFixed(2)}</span>
                        </div>
                      </div>

                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 w-full text-xs hover:bg-primary hover:text-primary-foreground"
                        onClick={() => rewardArm(ch)}
                      >
                        + 点击强化
                      </Button>
                    </div>
                    )
                  })}
                  </div>
                </div>
              </div>
              {/* A/B 对比：静态 RRF vs 动态 LinUCB（本地复算） */}    <div className="space-y-3 pt-4 mt-4 border-t border-border/50">
<div className="flex items-center justify-between gap-2 flex-wrap">
<h4 className="font-semibold text-sm">A/B 对比：静态 RRF vs 动态 LinUCB</h4>
<Button size="sm" variant="outline" onClick={runAbCompare} disabled={abLoading || !banditQuery.trim()}>          {abLoading ? "检索中…" : "用当前查询运行对比"}        </Button>
</div>
{/* 2026-11-21 结构化降噪：原为两段长文本公式 + 一段免责声明，
      把核心对比结果压在下面。改为「可折叠公式卡 + 轻量注脚条」，
      默认收起只留一行触发器，让 Top 3 对比成为视觉主角。 */}
<div
  className="rounded-lg border border-border/60 bg-muted/20"
  data-ab-formula-card=""
>
  <button
    type="button"
    aria-expanded={formulaOpen}
    aria-controls="ab-formula-body"
    onClick={() => setFormulaOpen((v) => !v)}
    className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
  >
    <span className="flex items-center gap-1.5">
      <Sigma className="h-3.5 w-3.5" aria-hidden />
      查看评分公式与静态权重
    </span>
    <ChevronDown className={`h-3.5 w-3.5 shrink-0 transition-transform ${formulaOpen ? 'rotate-180' : ''}`} aria-hidden />
  </button>
  {formulaOpen ? (
    <div id="ab-formula-body" className="space-y-3 border-t border-border/50 px-3 py-2.5">
      <div>
        <p className="mb-1.5 text-[11px] font-semibold text-foreground">静态 RRF 权重</p>
        <div className="grid grid-cols-2 gap-1.5 @sm:grid-cols-5">
          {(Object.keys(LAB_STATIC_WEIGHTS) as string[]).map((ch) => (
            <div key={ch} className="flex items-center justify-between gap-1 rounded-md border border-border/50 bg-background/70 px-1.5 py-1">
              <span className="font-mono text-[10px] uppercase text-muted-foreground">{ch}</span>
              <span className="font-mono text-[11px] font-semibold tabular-nums text-foreground">
                {(LAB_STATIC_WEIGHTS as Record<string, number>)[ch].toFixed(2)}
              </span>
            </div>
          ))}
        </div>
      </div>
      <div>
        <p className="mb-1 text-[11px] font-semibold text-foreground">融合分</p>
        <code className="block rounded-md border border-border/50 bg-background/70 px-2 py-1.5 font-mono text-[11px] leading-relaxed text-foreground">
          score(d) = Σ<sub>c</sub> w<sub>c</sub> / (60 + rank<sub>c</sub>(d)) × coverage
        </code>
        <p className="mt-1 text-[10px] text-muted-foreground">
          覆盖因子 coverage = 命中通道数 / 5，用于奖励「多路共识」的站点。
        </p>
      </div>
    </div>
  ) : null}
</div>

{/* 诚实声明：改为带 Info 图标的轻量注脚条，透明度不降、纵向只占一行 */}
<p className="flex items-start gap-1.5 rounded-md bg-amber-500/[0.06] px-2 py-1 text-[11px] leading-relaxed text-amber-700 dark:text-amber-400">
  <Info className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
  <span>动态侧为面板本地模型，不等于全站生产权重；点击强化（奖励恒 1、无名次、无负反馈）不写入生产 recordFeedback。</span>
</p>

{abError && <p className="text-xs text-destructive-text">{abError}</p>}      {abChannels && (        <p className="text-xs text-muted-foreground">          本次检索参与通道：{abChannels.length ? abChannels.join("、") : "无"}          {!abChannels.includes("semantic") && "（语义通道未参与：Lite 环境无向量配置）"}        </p>      )}      {abResult ? (        <div className="grid md:grid-cols-2 gap-4">
<div>
<h5 className="text-xs font-semibold mb-2">静态 RRF Top 3</h5>
<div className="space-y-2">              {abResult.staticTop.map((s, i) => (                <div key={s.hit.siteId} ref={(el) => { abRowRefs.current.set("s:" + s.hit.siteId, el) }}>
<p className="text-xs font-mono tabular-nums text-muted-foreground mb-1">#{i + 1} · 本地分数 {s.score.toFixed(3)}</p>
<ResultRow hit={s.hit} q={abQuery} />
</div>              ))}              {abResult.staticTop.length === 0 && <p className="text-xs text-muted-foreground">无结果</p>}            </div>
</div>
<div>
<h5 className="text-xs font-semibold mb-2">动态 LinUCB Top 3</h5>
<div className="space-y-2">              {abResult.dynamicTop.map((s, i) => (                <div key={s.hit.siteId} ref={(el) => { abRowRefs.current.set("d:" + s.hit.siteId, el) }}>
<p className="text-xs font-mono tabular-nums text-muted-foreground mb-1">#{i + 1} · 本地分数 {s.score.toFixed(3)}</p>
<ResultRow hit={s.hit} q={abQuery} />
</div>              ))}              {abResult.dynamicTop.length === 0 && <p className="text-xs text-muted-foreground">无结果</p>}            </div>
</div>
</div>      ) : (        !abLoading && <p className="text-xs text-muted-foreground">点击运行对比后，这里并排显示两套 Top 3。</p>      )}    </div>
</CardContent>
          </Card>
    </div>
  )
}
