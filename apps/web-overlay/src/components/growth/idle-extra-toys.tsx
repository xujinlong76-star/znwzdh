'use client'

/**
 * 新增 10 款挂机自动解锁互动小玩法（严格使用语义化 Token，零原始色板类名）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Coins, Dices, Eye, Flame, Plus, RotateCcw, Sparkles, Utensils } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useToast } from '@/components/ui/use-toast'
import { growthDayKey } from '@/lib/growth'
import {
  DEFAULT_FOOD_LIST,
  PIANO_NOTES,
  createShuffledMemoryDeck,
  flipCoin,
  readIdleToysState,
  rollDice,
  writeIdleToysState,
  type IdlePerkId,
  type IdleToysState,
  type MemoryCardItem,
} from '@/lib/idle-perks'
import { cn } from '@/lib/utils'

// 播一段短提示音（起止频率滑音，默认正弦波）；浏览器禁音频时静默跳过
function playShortTone(freqStart: number, freqEnd: number, durationSec: number, type: OscillatorType = 'sine'): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    const now = ctx.currentTime
    osc.type = type
    osc.frequency.setValueAtTime(freqStart, now)
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + durationSec)
    }
    gain.gain.setValueAtTime(0.18, now)
    gain.gain.exponentialRampToValueAtTime(0.001, now + durationSec)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(now)
    osc.stop(now + durationSec + 0.01)
    osc.onended = () => {
      void ctx.close().catch(() => {
        // 音频上下文可能已被浏览器关闭；清理失败不影响本次视觉交互
      })
    }
  } catch {
    // 浏览器限制音频上下文时仅保持视觉交互
  }
}

/**
 * 挂机小玩具合集：泡泡纸、呼吸球、吃什么、反应力测试、电子琴、记忆翻牌、骰子与烟花等，按权益 id 渲染。
 * @param perkId 玩具权益 id
 * @returns 小玩具主体
 */
export function IdleExtraToyBody({ perkId }: { perkId: IdlePerkId }) {
  const { toast } = useToast()
  const dayKey = growthDayKey(new Date())
  const [toys, setToys] = useState<IdleToysState>(() => readIdleToysState(dayKey))

  const updateToys = useCallback((updater: (prev: IdleToysState) => IdleToysState) => {
    setToys((prev) => {
      const next = updater(prev)
      writeIdleToysState(next)
      return next
    })
  }, [])

  // 2. 无限解压泡泡纸 (4x4 = 16)
  const [poppedMask, setPoppedMask] = useState<boolean[]>(() => Array(16).fill(false))

  // 4. 4-7-8 呼吸球
  const [breathRunning, setBreathRunning] = useState(false)
  const [breathPhaseIdx, setBreathPhaseIdx] = useState<0 | 1 | 2>(0)
  const [breathSecLeft, setBreathSecLeft] = useState(4)
  const [breathCycles, setBreathCycles] = useState(0)

  // 6. 今天吃什么
  const [foodInput, setFoodInput] = useState('')
  const [pickedFood, setPickedFood] = useState<string | null>(null)
  const [foodRolling, setFoodRolling] = useState(false)
  const foodTimerRef = useRef<number | null>(null)

  // 8. 20-20-20 护眼闹钟
  const [eyePhase, setEyePhase] = useState<'work' | 'rest'>('work')
  const [eyeRunning, setEyeRunning] = useState(false)
  const [eyeSeconds, setEyeSeconds] = useState(20 * 60)

  // 10. 毫秒反应力测试
  const [reactPhase, setReactPhase] = useState<'idle' | 'wait' | 'go' | 'done' | 'early'>('idle')
  const [reactMs, setReactMs] = useState<number | null>(null)
  const reactTimerRef = useRef<number | null>(null)
  const reactStartRef = useRef<number>(0)

  // 12. 迷你电子琴
  const [activeNote, setActiveNote] = useState<string | null>(null)
  const pianoTimersRef = useRef<number[]>([])

  // 13. 记忆翻牌挑战
  const [cards, setCards] = useState<MemoryCardItem[]>(() => createShuffledMemoryDeck())
  const [flipped, setFlipped] = useState<number[]>([])
  const [moves, setMoves] = useState(0)
  const memoryLockRef = useRef(false)
  const memoryTimerRef = useRef<number | null>(null)

  // 15. 硬币 & D20 骰子
  const [diceHistory, setDiceHistory] = useState<string[]>([])
  const [lastRoll, setLastRoll] = useState<string | null>(null)

  // 16. 烟花庆祝台
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const sparksRef = useRef<Array<{ x: number; y: number; vx: number; vy: number; alpha: number; hue: number }>>([])
  const rafRef = useRef<number | null>(null)

  // 统一卸载清理定时器/动画帧
  useEffect(() => {
    return () => {
      if (foodTimerRef.current !== null) window.clearInterval(foodTimerRef.current)
      if (reactTimerRef.current !== null) window.clearTimeout(reactTimerRef.current)
      if (memoryTimerRef.current !== null) window.clearTimeout(memoryTimerRef.current)
      for (const tid of pianoTimersRef.current) window.clearTimeout(tid)
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current)
    }
  }, [])

  // 4-7-8 呼吸计时器
  useEffect(() => {
    if (!breathRunning) return
    const durations = [4, 7, 8] as const
    const id = window.setInterval(() => {
      setBreathSecLeft((prev) => {
        if (prev > 1) return prev - 1
        setBreathPhaseIdx((phase) => {
          const nextPhase = ((phase + 1) % 3) as 0 | 1 | 2
          if (nextPhase === 0) setBreathCycles((c) => c + 1)
          setBreathSecLeft(durations[nextPhase]!)
          return nextPhase
        })
        return 1
      })
    }, 1000)
    return () => window.clearInterval(id)
  }, [breathRunning])

  // 20-20-20 护眼倒计时
  useEffect(() => {
    if (!eyeRunning) return
    const id = window.setInterval(() => {
      setEyeSeconds((prev) => {
        if (prev > 1) return prev - 1
        if (eyePhase === 'work') {
          playShortTone(523, 659, 0.16)
          setEyePhase('rest')
          toast({ title: '👀 20 分钟用眼已到', description: '请向 6 米外远眺放松 20 秒。' })
          return 20
        }
        playShortTone(659, 784, 0.14)
        setEyePhase('work')
        updateToys((s) => ({ ...s, eyeBreaks: s.eyeBreaks + 1 }))
        toast({ title: '✨ 护眼小憩完成', description: '已记录 1 次科学远眺休息。' })
        return 20 * 60
      })
    }, 1000)
    return () => window.clearInterval(id)
  }, [eyeRunning, eyePhase, toast, updateToys])

  // 钢琴快捷键（聚焦区域即可用 A-K）
  const triggerNote = useCallback((noteObj: (typeof PIANO_NOTES)[number]) => {
    playShortTone(noteObj.freq, noteObj.freq, 0.28, 'triangle')
    setActiveNote(noteObj.note)
    const t = window.setTimeout(() => setActiveNote((cur) => (cur === noteObj.note ? null : cur)), 180)
    pianoTimersRef.current.push(t)
  }, [])

  const launchFireworkAt = useCallback((x: number, y: number) => {
    const hue = Math.floor(Math.random() * 360)
    for (let i = 0; i < 26; i += 1) {
      const angle = (Math.PI * 2 * i) / 26 + (Math.random() - 0.5) * 0.25
      const speed = 1.6 + Math.random() * 3.2
      sparksRef.current.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 0.6,
        alpha: 1,
        hue: (hue + Math.floor(Math.random() * 35)) % 360,
      })
    }
    if (rafRef.current !== null) return
    // 烟花动画帧：更新火花位置与透明度，熄灭后停帧
    const tick = () => {
      const canvas = canvasRef.current
      if (!canvas) {
        rafRef.current = null
        return
      }
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        rafRef.current = null
        return
      }
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      const alive: typeof sparksRef.current = []
      for (const s of sparksRef.current) {
        s.x += s.vx
        s.y += s.vy
        s.vy += 0.06
        s.alpha -= 0.022
        if (s.alpha > 0.02) {
          ctx.globalAlpha = s.alpha
          ctx.fillStyle = `hsl(${s.hue}, 85%, 60%)`
          ctx.beginPath()
          ctx.arc(s.x, s.y, 2.3, 0, Math.PI * 2)
          ctx.fill()
          alive.push(s)
        }
      }
      ctx.globalAlpha = 1
      sparksRef.current = alive
      if (alive.length > 0) {
        rafRef.current = window.requestAnimationFrame(tick)
      } else {
        rafRef.current = null
      }
    }
    rafRef.current = window.requestAnimationFrame(tick)
  }, [])

  if (perkId === 'water') {
    const cups = Math.min(8, toys.waterCups)
    return (
      <div className="mt-3 space-y-2.5 rounded-xl border border-border/60 bg-background/70 p-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-foreground tabular-nums">
            今日喝水 <strong className="text-primary">{toys.waterCups}</strong> / 8 杯（{toys.waterCups * 250} ml）
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              className="h-7 px-2.5 text-[11px]"
              onClick={() => {
                playShortTone(540, 720, 0.08)
                updateToys((s) => ({ ...s, waterDayKey: dayKey, waterCups: s.waterCups + 1 }))
              }}
            >
              +1 杯
            </Button>
            {toys.waterCups > 0 && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[11px]"
                onClick={() => updateToys((s) => ({ ...s, waterDayKey: dayKey, waterCups: 0 }))}
              >
                清零
              </Button>
            )}
          </div>
        </div>
        <div className="grid grid-cols-8 gap-1.5" aria-label="今日喝水杯数进度">
          {Array.from({ length: 8 }, (_, idx) => (
            <div
              key={idx}
              className={cn(
                'h-2.5 rounded-full transition-colors',
                idx < cups ? 'bg-primary' : 'bg-muted',
              )}
            />
          ))}
        </div>
        {toys.waterCups >= 8 && (
          <p className="text-[11px] font-medium text-success-foreground">💧 已达成今日 2000ml 科学补水目标！</p>
        )}
      </div>
    )
  }

  if (perkId === 'bubble') {
    const allPopped = poppedMask.every(Boolean)
    return (
      <div className="mt-3 space-y-2 rounded-xl border border-border/60 bg-background/70 p-3 text-xs">
        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span className="tabular-nums">累计捏爆 <strong className="text-foreground">{toys.bubblesPopped}</strong> 个</span>
          <button
            type="button"
            onClick={() => setPoppedMask(Array(16).fill(false))}
            className="text-primary hover:underline font-medium"
          >
            {allPopped ? '✨ 换新泡泡纸' : '重置本张'}
          </button>
        </div>
        <div className="grid grid-cols-8 gap-1.5">
          {poppedMask.map((popped, i) => (
            <button
              key={i}
              type="button"
              disabled={popped}
              aria-label={`泡泡 ${i + 1}`}
              onClick={() => {
                playShortTone(640, 180, 0.05)
                setPoppedMask((prev) => prev.map((v, idx) => (idx === i ? true : v)))
                updateToys((s) => ({ ...s, bubblesPopped: s.bubblesPopped + 1 }))
              }}
              className={cn(
                'h-7 rounded-full border text-[11px] transition-all',
                popped
                  ? 'scale-90 border-border/30 bg-muted/40 text-muted-foreground opacity-50'
                  : 'border-primary/40 bg-primary/15 text-primary shadow-2xs hover:scale-105 active:scale-75',
              )}
            >
              {popped ? '·' : '○'}
            </button>
          ))}
        </div>
      </div>
    )
  }

  if (perkId === 'breath') {
    const phaseMeta = [
      { label: '慢吸气', scale: 'scale-110 bg-primary/25 border-primary/50' },
      { label: '静屏息', scale: 'scale-110 bg-category/20 border-category/50' },
      { label: '缓呼气', scale: 'scale-75 bg-muted border-border' },
    ][breathPhaseIdx]!
    return (
      <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-background/70 p-3 text-xs">
        <div className="flex items-center gap-3">
          <div
            className={cn(
              'flex h-12 w-12 shrink-0 items-center justify-center rounded-full border-2 font-mono text-sm font-bold text-foreground transition-transform duration-1000',
              breathRunning ? phaseMeta.scale : 'scale-90 bg-muted/50 border-border',
            )}
          >
            {breathRunning ? `${breathSecLeft}s` : '4-7-8'}
          </div>
          <div>
            <p className="font-semibold text-foreground">{breathRunning ? phaseMeta.label : '随时开始深度呼吸'}</p>
            <p className="text-[11px] text-muted-foreground tabular-nums">已完成 {breathCycles} 轮循环</p>
          </div>
        </div>
        <Button
          type="button"
          size="sm"
          variant={breathRunning ? 'outline' : 'default'}
          className="h-8 px-3 text-xs shrink-0"
          onClick={() => {
            if (breathRunning) {
              setBreathRunning(false)
            } else {
              setBreathPhaseIdx(0)
              setBreathSecLeft(4)
              setBreathRunning(true)
            }
          }}
        >
          {breathRunning ? '停止' : '开始'}
        </Button>
      </div>
    )
  }

  if (perkId === 'eat') {
    const allFoods = [...DEFAULT_FOOD_LIST, ...toys.customFoods]
    // 随机摇吃的：快速滚动 10 次后停下并提示音
    const handleRollFood = () => {
      if (foodRolling || allFoods.length === 0) return
      setFoodRolling(true)
      let step = 0
      foodTimerRef.current = window.setInterval(() => {
        step += 1
        setPickedFood(allFoods[Math.floor(Math.random() * allFoods.length)]!)
        if (step >= 10) {
          if (foodTimerRef.current !== null) window.clearInterval(foodTimerRef.current)
          foodTimerRef.current = null
          setFoodRolling(false)
          playShortTone(440, 660, 0.1)
        }
      }, 65)
    }
    // 把输入的菜名加入自定义菜单（最多 20 个）并选中它
    const handleAddFood = () => {
      const v = foodInput.trim().slice(0, 20)
      if (!v) return
      if (!allFoods.includes(v)) {
        updateToys((s) => ({ ...s, customFoods: [...s.customFoods, v].slice(-20) }))
      }
      setPickedFood(v)
      setFoodInput('')
    }
    return (
      <div className="mt-3 space-y-2 rounded-xl border border-border/60 bg-background/70 p-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-semibold text-foreground truncate">
            <Utensils className="h-3.5 w-3.5 text-primary shrink-0" aria-hidden />
            {pickedFood ? `今天就吃：${pickedFood}` : `菜单池共 ${allFoods.length} 道`}
          </span>
          <Button type="button" size="sm" className="h-7 px-2.5 text-[11px] shrink-0" disabled={foodRolling} onClick={handleRollFood}>
            {foodRolling ? '抽取中…' : '帮我决定'}
          </Button>
        </div>
        <div className="flex items-center gap-1.5">
          <Input
            value={foodInput}
            onChange={(e) => setFoodInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleAddFood() }}
            placeholder="追加菜名（如 猪肚鸡）"
            aria-label="追加菜名"
            className="h-7 text-[11px]"
          />
          <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-[11px] shrink-0" onClick={handleAddFood}>
            <Plus className="h-3 w-3" aria-hidden />
          </Button>
        </div>
      </div>
    )
  }

  if (perkId === 'eyecare') {
    const mins = Math.floor(eyeSeconds / 60)
    const secs = eyeSeconds % 60
    return (
      <div className="mt-3 space-y-2 rounded-xl border border-border/60 bg-background/70 p-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Eye className="h-4 w-4 text-primary shrink-0" aria-hidden />
            <span className="font-mono text-lg font-bold text-foreground tabular-nums">
              {String(mins).padStart(2, '0')}:{String(secs).padStart(2, '0')}
            </span>
            <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
              {eyePhase === 'work' ? '用眼计时' : '远眺 20 秒中'}
            </span>
          </div>
          <span className="text-[11px] text-muted-foreground tabular-nums">已护眼 {toys.eyeBreaks} 次</span>
        </div>
        <div className="flex items-center gap-1.5">
          <Button type="button" size="sm" className="h-7 px-2.5 text-[11px]" onClick={() => setEyeRunning((r) => !r)}>
            {eyeRunning ? '暂停' : '开启护眼'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 px-2 text-[11px]"
            onClick={() => {
              setEyeRunning(false)
              setEyePhase('work')
              setEyeSeconds(20 * 60)
            }}
          >
            <RotateCcw className="h-3 w-3" aria-hidden />
          </Button>
        </div>
      </div>
    )
  }

  if (perkId === 'reaction') {
    // 开始反应力测试：随机 1.3–3.3 秒后亮绿灯
    const startTest = () => {
      if (reactTimerRef.current !== null) window.clearTimeout(reactTimerRef.current)
      setReactPhase('wait')
      setReactMs(null)
      const delay = 1300 + Math.floor(Math.random() * 2000)
      reactTimerRef.current = window.setTimeout(() => {
        reactStartRef.current = performance.now()
        setReactPhase('go')
      }, delay)
    }
    // 反应力测试点按：绿灯前点算抢跑，绿灯后点记录毫秒数并刷新最佳成绩
    const handleTap = () => {
      if (reactPhase === 'idle' || reactPhase === 'done' || reactPhase === 'early') {
        startTest()
        return
      }
      if (reactPhase === 'wait') {
        if (reactTimerRef.current !== null) window.clearTimeout(reactTimerRef.current)
        reactTimerRef.current = null
        setReactPhase('early')
        return
      }
      const elapsed = Math.max(1, Math.round(performance.now() - reactStartRef.current))
      setReactMs(elapsed)
      setReactPhase('done')
      playShortTone(660, 880, 0.08)
      updateToys((s) => ({
        ...s,
        bestReactionMs: s.bestReactionMs === null ? elapsed : Math.min(s.bestReactionMs, elapsed),
      }))
    }
    return (
      <div className="mt-3 space-y-2 rounded-xl border border-border/60 bg-background/70 p-3 text-xs">
        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span>{reactMs !== null ? `本次：${reactMs} ms` : '变绿后立即点击测试'}</span>
          <span className="font-mono tabular-nums">
            最快 PB：{toys.bestReactionMs !== null ? `${toys.bestReactionMs} ms` : '—'}
          </span>
        </div>
        <button
          type="button"
          onClick={handleTap}
          className={cn(
            'w-full h-11 rounded-xl border text-xs font-semibold transition-colors',
            reactPhase === 'go'
              ? 'border-success bg-success/20 text-success-foreground'
              : reactPhase === 'wait'
                ? 'border-pinned/50 bg-pinned/15 text-pinned-foreground'
                : 'border-border bg-muted/40 text-foreground hover:bg-muted/70',
          )}
        >
          {reactPhase === 'idle' && '点击开始测速'}
          {reactPhase === 'wait' && '等待变绿…千万别抢跑'}
          {reactPhase === 'go' && '⚡ 现在点我！'}
          {reactPhase === 'early' && '抢跑了！点击重测'}
          {reactPhase === 'done' && `⚡ ${reactMs} ms — 再测一次`}
        </button>
      </div>
    )
  }

  if (perkId === 'piano') {
    // 弹一闪一闪亮晶晶：按 280ms 间隔依次触发琴键
    const playTwinkle = () => {
      for (const tid of pianoTimersRef.current) window.clearTimeout(tid)
      pianoTimersRef.current = []
      const seq = [0, 0, 4, 4, 5, 5, 4, 3, 3, 2, 2, 1, 1, 0]
      seq.forEach((idx, step) => {
        const tid = window.setTimeout(() => {
          triggerNote(PIANO_NOTES[idx]!)
        }, step * 280)
        pianoTimersRef.current.push(tid)
      })
    }
    return (
      <div
        className="mt-3 space-y-2 rounded-xl border border-border/60 bg-background/70 p-3 text-xs outline-none focus-within:ring-1 focus-within:ring-primary"
        tabIndex={0}
        onKeyDown={(e) => {
          const hit = PIANO_NOTES.find((n) => n.key === e.key.toLowerCase())
          if (hit) triggerNote(hit)
        }}
      >
        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span>点按或聚焦后按 A–K 弹奏</span>
          <button type="button" onClick={playTwinkle} className="text-primary hover:underline font-medium">
            ♪ 示范小星星
          </button>
        </div>
        <div className="grid grid-cols-8 gap-1">
          {PIANO_NOTES.map((n) => (
            <button
              key={n.note}
              type="button"
              onClick={() => triggerNote(n)}
              className={cn(
                'h-12 rounded-lg border text-[10px] font-mono flex flex-col items-center justify-end pb-1 transition-all',
                activeNote === n.note
                  ? 'bg-primary text-primary-foreground border-primary scale-95'
                  : 'bg-card border-border text-foreground hover:bg-muted/60',
              )}
            >
              <span>{n.label.split(' ')[0]}</span>
            </button>
          ))}
        </div>
      </div>
    )
  }

  if (perkId === 'memory') {
    const allMatched = cards.every((c) => c.matched)
    // 记忆翻牌点卡：翻两张比对，配对成功留牌，失败 620ms 后扣回
    const handleCardClick = (idx: number) => {
      if (memoryLockRef.current || flipped.includes(idx) || cards[idx]?.matched) return
      const nextFlipped = [...flipped, idx]
      setFlipped(nextFlipped)
      if (nextFlipped.length < 2) return
      const nextMoves = moves + 1
      setMoves(nextMoves)
      const [a, b] = nextFlipped as [number, number]
      if (cards[a]!.icon === cards[b]!.icon) {
        playShortTone(523, 660, 0.08)
        const updated = cards.map((c, i) => (i === a || i === b ? { ...c, matched: true } : c))
        setCards(updated)
        setFlipped([])
        if (updated.every((c) => c.matched)) {
          updateToys((s) => ({
            ...s,
            bestMemoryMoves: s.bestMemoryMoves === null ? nextMoves : Math.min(s.bestMemoryMoves, nextMoves),
          }))
          toast({ title: '🧠 记忆翻牌通关！', description: `共用了 ${nextMoves} 步配对全部卡片。` })
        }
      } else {
        memoryLockRef.current = true
        memoryTimerRef.current = window.setTimeout(() => {
          setFlipped([])
          memoryLockRef.current = false
        }, 620)
      }
    }
    return (
      <div className="mt-3 space-y-2 rounded-xl border border-border/60 bg-background/70 p-3 text-xs">
        <div className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
          <span>
            步数 <strong className="text-foreground">{moves}</strong> · 最佳 {toys.bestMemoryMoves ?? '—'}
          </span>
          <button
            type="button"
            onClick={() => {
              if (memoryTimerRef.current !== null) window.clearTimeout(memoryTimerRef.current)
              memoryLockRef.current = false
              setCards(createShuffledMemoryDeck())
              setFlipped([])
              setMoves(0)
            }}
            className="text-primary hover:underline font-medium"
          >
            {allMatched ? '🎉 再玩一局' : '重新洗牌'}
          </button>
        </div>
        <div className="grid grid-cols-4 gap-1.5">
          {cards.map((card, i) => {
            const revealed = card.matched || flipped.includes(i)
            return (
              <button
                key={card.id}
                type="button"
                aria-label={`记忆卡 ${i + 1}`}
                onClick={() => handleCardClick(i)}
                className={cn(
                  'h-9 rounded-lg border text-base transition-all',
                  card.matched
                    ? 'border-success/40 bg-success/10'
                    : revealed
                      ? 'border-primary/50 bg-primary/10'
                      : 'border-border bg-muted/50 hover:bg-muted text-muted-foreground text-xs',
                )}
              >
                {revealed ? card.icon : '?'}
              </button>
            )
          })}
        </div>
      </div>
    )
  }

  if (perkId === 'dice') {
    // 记录一次掷骰结果（保留最近 5 条）并提示音
    const pushRoll = (label: string) => {
      playShortTone(360, 520, 0.08)
      setLastRoll(label)
      setDiceHistory((prev) => [label, ...prev].slice(0, 5))
    }
    return (
      <div className="mt-3 space-y-2 rounded-xl border border-border/60 bg-background/70 p-3 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" variant="outline" className="h-7 gap-1 px-2 text-[11px]" onClick={() => pushRoll(flipCoin() === 'heads' ? '正面 (做!)' : '反面 (缓!)')}>
            <Coins className="h-3 w-3" aria-hidden /> 抛硬币
          </Button>
          <Button type="button" size="sm" variant="outline" className="h-7 gap-1 px-2 text-[11px]" onClick={() => pushRoll(`D6: ${rollDice(6)}`)}>
            <Dices className="h-3 w-3" aria-hidden /> 掷 D6
          </Button>
          <Button type="button" size="sm" variant="outline" className="h-7 gap-1 px-2 text-[11px]" onClick={() => pushRoll(`D20: ${rollDice(20)}`)}>
            <Sparkles className="h-3 w-3" aria-hidden /> 掷 D20
          </Button>
        </div>
        {lastRoll && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="font-semibold text-primary">结果：{lastRoll}</span>
            {diceHistory.slice(1).map((h, i) => (
              <span key={i} className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{h}</span>
            ))}
          </div>
        )}
      </div>
    )
  }

  if (perkId === 'fireworks') {
    return (
      <div className="mt-3 space-y-2 rounded-xl border border-border/60 bg-background/70 p-3 text-xs">
        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span>点击画布任意处放飞烟花</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 gap-1 px-2.5 text-[11px]"
            onClick={() => {
              const canvas = canvasRef.current
              if (!canvas) return
              launchFireworkAt(canvas.width * (0.25 + Math.random() * 0.5), canvas.height * (0.25 + Math.random() * 0.4))
              playShortTone(320, 760, 0.14)
            }}
          >
            <Flame className="h-3 w-3 text-primary" aria-hidden /> 连环礼花
          </Button>
        </div>
        <canvas
          ref={canvasRef}
          width={320}
          height={120}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect()
            const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * e.currentTarget.width
            const y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * e.currentTarget.height
            launchFireworkAt(x, y)
            playShortTone(380, 820, 0.12)
          }}
          className="h-28 w-full cursor-crosshair rounded-lg border border-border/60 bg-card"
        />
      </div>
    )
  }

  return null
}
