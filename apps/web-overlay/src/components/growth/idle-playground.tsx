'use client'

/**
 * 挂机乐园（IdlePlayground）：无上限挂机陪伴看板 + 6 大自动解锁趣味玩法工坊。
 *
 * 由 growth-panel.tsx 按需 dynamic import，严格使用语义化样式 Token，
 * 所有音频玩法均使用纯浏览器 Web Audio 合成并负责释放 AudioContext。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Clock,
  Gift,
  Lock,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/use-toast'
import {
  availableIdleBoxes,
  completePomodoroAction,
  growthDayKey,
  openIdleMysteryBoxAction,
  recordMuyuClickAction,
  todayIdleMinutes,
  type GrowthProfile,
} from '@/lib/growth'
import {
  IDLE_BOX_INTERVAL_MINUTES,
  IDLE_PERK_CATEGORIES,
  drawDailyFortune,
  getIdlePerkStatuses,
  getIdleStage,
  getNextLockedPerk,
  type IdlePerkCategory,
  type IdlePerkStatus,
} from '@/lib/idle-perks'
import { IdleExtraToyBody } from '@/components/growth/idle-extra-toys'
import { cn } from '@/lib/utils'

type NoiseKind = 'rain' | 'cafe' | 'fire' | 'ocean'

const NOISE_OPTIONS: ReadonlyArray<{ id: NoiseKind; label: string; emoji: string }> = [
  { id: 'rain', label: '细雨窗畔', emoji: '🌧️' },
  { id: 'cafe', label: '午后咖啡馆', emoji: '☕' },
  { id: 'fire', label: '壁炉微火', emoji: '🔥' },
  { id: 'ocean', label: '深海潮汐', emoji: '🌊' },
]

const MUYU_FLOAT_WORDS = ['+1 功德', '+1 灵感', '+1 心静', '+1 好运']

// 创建白噪音引擎（雨 / 海 / 咖啡馆 / 篝火）：循环噪声经滤波后播放，返回停止函数；不支持返回 null
function createAmbientEngine(kind: NoiseKind, volume: number): (() => void) | null {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return null
    const ctx = new AudioCtx()
    const bufferSize = ctx.sampleRate * 2
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate)
    const data = buffer.getChannelData(0)
    let lastOut = 0
    for (let i = 0; i < bufferSize; i += 1) {
      const white = Math.random() * 2 - 1
      if (kind === 'cafe' || kind === 'fire') {
        lastOut = (lastOut + 0.03 * white) / 1.03
        data[i] = lastOut * 3.2
      } else {
        lastOut = (lastOut + 0.08 * white) / 1.08
        data[i] = lastOut * 2.0
      }
    }

    const src = ctx.createBufferSource()
    src.buffer = buffer
    src.loop = true

    const filter = ctx.createBiquadFilter()
    filter.type = kind === 'rain' ? 'bandpass' : 'lowpass'
    filter.frequency.value =
      kind === 'rain' ? 1100 : kind === 'cafe' ? 680 : kind === 'fire' ? 420 : 520

    const masterGain = ctx.createGain()
    masterGain.gain.value = Math.max(0, Math.min(1, volume)) * 0.35

    let lfo: OscillatorNode | null = null
    if (kind === 'ocean') {
      lfo = ctx.createOscillator()
      const lfoGain = ctx.createGain()
      lfo.frequency.value = 0.14
      lfoGain.gain.value = 260
      lfo.connect(lfoGain)
      lfoGain.connect(filter.frequency)
      lfo.start()
    }

    src.connect(filter)
    filter.connect(masterGain)
    masterGain.connect(ctx.destination)
    src.start()

    return () => {
      try {
        src.stop()
        lfo?.stop()
        void ctx.close()
      } catch {
        // 忽略关闭异常
      }
    }
  } catch {
    return null
  }
}

// 敲一下赛博木鱼：460Hz 滑到 145Hz 的短促木鱼音
function playMuyuTone(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    const now = ctx.currentTime
    osc.frequency.setValueAtTime(460, now)
    osc.frequency.exponentialRampToValueAtTime(145, now + 0.11)
    gain.gain.setValueAtTime(0.24, now)
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(now)
    osc.stop(now + 0.15)
    osc.onended = () => {
      void ctx.close().catch(() => {
        // 音频上下文可能已被浏览器关闭；清理失败不影响本次视觉反馈
      })
    }
  } catch {
    // 浏览器限制音频上下文时仅保留视觉反馈
  }
}

// 秒数转 MM:SS 时钟文案
function formatClockSeconds(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60)
  const secs = totalSeconds % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

/**
 * 挂机游乐场：运势签、白噪音电台、番茄钟、赛博木鱼、极光屏保等挂机权益，按解锁态渲染。
 * @param profile 成长档案
 * @param onProfileChange 成长档案变化回调
 * @returns 挂机游乐场
 */
export function IdlePlayground({
  profile,
  onProfileChange,
}: {
  profile: GrowthProfile
  onProfileChange: (next: GrowthProfile) => void
}) {
  const { toast } = useToast()
  const idleToday = todayIdleMinutes(profile)
  const idleTotal = profile.idleTotalMinutes ?? 0
  const stage = getIdleStage(idleToday)
  const perkStatuses = getIdlePerkStatuses(idleTotal)
  const nextLocked = getNextLockedPerk(idleTotal)
  const boxes = availableIdleBoxes(profile)

  // 1. 运势签状态
  const [fortuneSalt, setFortuneSalt] = useState(0)
  const [lastBoxBanner, setLastBoxBanner] = useState<string | null>(null)

  // 2. 白噪音电台状态
  const [noiseKind, setNoiseKind] = useState<NoiseKind>('rain')
  const [noisePlaying, setNoisePlaying] = useState(false)
  const [noiseVol, setNoiseVol] = useState(55)
  const noiseStopRef = useRef<(() => void) | null>(null)

  // 3. 陪伴番茄钟状态
  const [pomoMode, setPomoMode] = useState<'focus' | 'break'>('focus')
  const [pomoRunning, setPomoRunning] = useState(false)
  const [pomoLeft, setPomoLeft] = useState(25 * 60)

  // 4. 赛博木鱼连击状态
  const [muyuFx, setMuyuFx] = useState<Array<{ id: number; text: string }>>([])
  const muyuSeq = useRef(0)

  // 5. 极光禅意屏保状态
  const [zenOpen, setZenOpen] = useState(false)
  const [zenNow, setZenNow] = useState<Date>(() => new Date())
  const [perkFilter, setPerkFilter] = useState<'all' | 'unlocked' | 'locked' | IdlePerkCategory>('all')

  useEffect(() => {
    return () => {
      noiseStopRef.current?.()
      noiseStopRef.current = null
    }
  }, [])

  useEffect(() => {
    noiseStopRef.current?.()
    noiseStopRef.current = null
    if (!noisePlaying) return
    const stop = createAmbientEngine(noiseKind, noiseVol / 100)
    if (!stop) {
      setNoisePlaying(false)
      toast({ title: '当前浏览器环境不支持 Web Audio 音频合成', variant: 'destructive' })
      return
    }
    noiseStopRef.current = stop
    return () => {
      stop()
      if (noiseStopRef.current === stop) noiseStopRef.current = null
    }
  }, [noisePlaying, noiseKind, noiseVol, toast])

  useEffect(() => {
    if (!pomoRunning) return
    const id = window.setInterval(() => {
      setPomoLeft((prev) => {
        if (prev <= 1) {
          setPomoRunning(false)
          if (pomoMode === 'focus') {
            const res = completePomodoroAction()
            onProfileChange(res.profile)
            toast({
              title: '🍅 专注番茄完成！',
              description: res.gained > 0 ? `已收获陪伴奖励 +${res.gained} XP，起身活动喝口水吧。` : '今日番茄经验已达上限，记得适当休息哦。',
            })
            setPomoMode('break')
            return 5 * 60
          }
          toast({ title: '☕ 休息结束', description: '随时可以开启下一个专注番茄。' })
          setPomoMode('focus')
          return 25 * 60
        }
        return prev - 1
      })
    }, 1000)
    return () => window.clearInterval(id)
  }, [pomoRunning, pomoMode, onProfileChange, toast])

  useEffect(() => {
    if (!zenOpen) return
    setZenNow(new Date())
    const timer = window.setInterval(() => setZenNow(new Date()), 1000)
    // 极光屏保内按 Esc 退出
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setZenOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('keydown', onKey)
    }
  }, [zenOpen])

  const handleOpenBox = useCallback(() => {
    const { profile: next, result } = openIdleMysteryBoxAction()
    onProfileChange(next)
    if (!result.ok) {
      toast({ title: '暂无待开启盲盒', description: result.quote })
      return
    }
    const msg = `${result.isCrit ? '⚡ 暴击双倍 ' : ''}+${result.gainedXp} XP · ${result.quote}`
    setLastBoxBanner(msg)
    toast({ title: '🎁 陪伴盲盒已开启', description: msg })
  }, [onProfileChange, toast])

  // 敲木鱼：播音并记一次点击，飘字 850ms 后消失
  const handleTapMuyu = () => {
    playMuyuTone()
    const next = recordMuyuClickAction(1)
    onProfileChange(next)
    const seq = ++muyuSeq.current
    const text = MUYU_FLOAT_WORDS[seq % MUYU_FLOAT_WORDS.length]!
    setMuyuFx((prev) => [...prev.slice(-4), { id: seq, text }])
    window.setTimeout(() => {
      setMuyuFx((prev) => prev.filter((item) => item.id !== seq))
    }, 850)
  }

  const dayKey = growthDayKey(new Date())
  const fortune = drawDailyFortune(dayKey, fortuneSalt)
  const minsUntilNextBox = IDLE_BOX_INTERVAL_MINUTES - (idleTotal % IDLE_BOX_INTERVAL_MINUTES)

  // 渲染某挂机权益的内容：未解锁显示剩余分钟与进度，已解锁按权益类型分流
  const renderPerkBody = (perk: IdlePerkStatus) => {
    if (!perk.unlocked) {
      return (
        <div className="mt-3 space-y-2">
          <div className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
            <span className="inline-flex items-center gap-1">
              <Lock className="h-3 w-3 shrink-0" aria-hidden />
              保持页面在前台即可自动解锁
            </span>
            <span className="font-mono font-medium text-foreground">还差 {perk.remainingMinutes} 分钟</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-primary transition-all duration-300" style={{ width: `${perk.progressPct}%` }} />
          </div>
        </div>
      )
    }

    if (perk.id === 'fortune') {
      return (
        <div className="mt-3 space-y-2 rounded-xl border border-border/60 bg-background/70 p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="rounded-full bg-pinned/15 px-2 py-0.5 text-[10px] font-semibold text-pinned-foreground">
              {fortune.level}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2.5 text-[11px]"
              onClick={() => setFortuneSalt((s) => s + 1)}
            >
              再摇一签
            </Button>
          </div>
          <p className="font-semibold text-foreground">{fortune.headline}</p>
          <p className="text-[11px] text-muted-foreground">
            <strong className="text-success-foreground">宜：</strong>{fortune.good}
          </p>
          <p className="text-[11px] text-muted-foreground">
            <strong className="text-pinned-foreground">忌：</strong>{fortune.avoid}
          </p>
          <p className="text-[11px] text-muted-foreground">💡 {fortune.tip}</p>
        </div>
      )
    }

    if (perk.id === 'ambient') {
      return (
        <div className="mt-3 space-y-2.5 rounded-xl border border-border/60 bg-background/70 p-3 text-xs">
          <div className="flex flex-wrap gap-1.5">
            {NOISE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setNoiseKind(opt.id)}
                className={cn(
                  'rounded-lg border px-2 py-1 text-[11px] transition-colors',
                  noiseKind === opt.id
                    ? 'border-primary/50 bg-primary/10 font-medium text-primary'
                    : 'border-border/60 bg-background text-muted-foreground hover:text-foreground',
                )}
              >
                {opt.emoji} {opt.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2.5">
            <Button
              type="button"
              size="sm"
              variant={noisePlaying ? 'default' : 'outline'}
              className="h-8 gap-1.5 px-3 text-xs shrink-0"
              onClick={() => setNoisePlaying((v) => !v)}
            >
              {noisePlaying ? <Pause className="h-3.5 w-3.5" aria-hidden /> : <Play className="h-3.5 w-3.5" aria-hidden />}
              {noisePlaying ? '暂停播放' : '开始伴航'}
            </Button>
            <div className="flex flex-1 items-center gap-1.5 min-w-0">
              {noiseVol === 0 ? <VolumeX className="h-3.5 w-3.5 text-muted-foreground shrink-0" /> : <Volume2 className="h-3.5 w-3.5 text-muted-foreground shrink-0" />}
              <input
                type="range"
                min={0}
                max={100}
                value={noiseVol}
                aria-label="白噪音音量"
                onChange={(e) => setNoiseVol(Number(e.target.value))}
                className="w-full accent-primary cursor-pointer"
              />
            </div>
          </div>
        </div>
      )
    }

    if (perk.id === 'pomodoro') {
      return (
        <div className="mt-3 space-y-2 rounded-xl border border-border/60 bg-background/70 p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-xl font-bold tracking-tight text-foreground tabular-nums">
              {formatClockSeconds(pomoLeft)}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setPomoRunning(false)
                  setPomoMode('focus')
                  setPomoLeft(25 * 60)
                }}
                className={cn(
                  'rounded-md px-2 py-0.5 text-[11px] border',
                  pomoMode === 'focus' ? 'border-primary/40 bg-primary/10 text-primary font-medium' : 'border-border/60 text-muted-foreground',
                )}
              >
                专注 25m
              </button>
              <button
                type="button"
                onClick={() => {
                  setPomoRunning(false)
                  setPomoMode('break')
                  setPomoLeft(5 * 60)
                }}
                className={cn(
                  'rounded-md px-2 py-0.5 text-[11px] border',
                  pomoMode === 'break' ? 'border-primary/40 bg-primary/10 text-primary font-medium' : 'border-border/60 text-muted-foreground',
                )}
              >
                小憩 5m
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                className="h-7 px-2.5 text-[11px]"
                onClick={() => setPomoRunning((r) => !r)}
              >
                {pomoRunning ? '暂停' : '开始'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2 text-[11px]"
                onClick={() => {
                  setPomoRunning(false)
                  setPomoLeft(pomoMode === 'focus' ? 25 * 60 : 5 * 60)
                }}
              >
                <RotateCcw className="h-3 w-3" aria-hidden />
              </Button>
            </div>
            <span className="text-[11px] text-muted-foreground tabular-nums">
              已完成 <strong className="text-foreground">{profile.pomodoroCompleted ?? 0}</strong> 轮
            </span>
          </div>
        </div>
      )
    }

    if (perk.id === 'muyu') {
      return (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-background/70 p-3">
          <div className="space-y-0.5">
            <p className="text-xs font-medium text-foreground">
              累计敲击 <strong className="font-mono text-primary tabular-nums">{profile.muyuClicks ?? 0}</strong> 次
            </p>
            <p className="text-[11px] text-muted-foreground">写代码卡壳时敲两下，切换思路</p>
          </div>
          <div className="relative shrink-0">
            {muyuFx.map((fx) => (
              <span
                key={fx.id}
                className="pointer-events-none absolute -top-5 right-1 animate-bounce whitespace-nowrap text-[11px] font-semibold text-primary"
              >
                {fx.text}
              </span>
            ))}
            <Button
              type="button"
              size="sm"
              className="h-9 px-3.5 text-xs font-semibold active:scale-95 transition-transform"
              onClick={handleTapMuyu}
            >
              🐱 敲木鱼
            </Button>
          </div>
        </div>
      )
    }

    if (perk.id === 'zen-clock') {
      return (
        <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-background/70 p-3">
          <span className="text-[11px] text-muted-foreground">
            全屏时钟 + 实时呼吸极光，把站点挂在副屏陪伴
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 gap-1.5 px-3 text-xs shrink-0"
            onClick={() => setZenOpen(true)}
          >
            <Clock className="h-3.5 w-3.5" aria-hidden />
            开启屏保
          </Button>
        </div>
      )
    }

    if (perk.id === 'mystery-box') {
      return (
        <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/10 p-3">
          <span className="text-[11px] font-medium text-primary">
            👑 已激活殿堂荣耀：盲盒 2× 暴击率翻倍（36%）
          </span>
          <Button
            type="button"
            size="sm"
            disabled={boxes <= 0}
            className="h-8 px-3 text-xs shrink-0"
            onClick={handleOpenBox}
          >
            开盒 ({boxes})
          </Button>
        </div>
      )
    }

    return <IdleExtraToyBody perkId={perk.id} />
  }

  const unlockedCount = perkStatuses.filter((p) => p.unlocked).length
  const visiblePerks = perkStatuses.filter((p) => {
    if (perkFilter === 'all') return true
    if (perkFilter === 'unlocked') return p.unlocked
    if (perkFilter === 'locked') return !p.unlocked
    return p.category === perkFilter
  })

  return (
    <div className="space-y-4">
      {/* 顶部无上限挂机陪伴控制台 */}
      <section
        data-idle-playground="true"
        aria-label="无上限挂机陪伴"
        className="rounded-2xl border border-border/70 bg-card/85 p-4 shadow-xs sm:p-5 space-y-3.5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                <Sparkles className="h-4 w-4 text-primary" aria-hidden />
                无上限挂机陪伴工坊
              </h3>
              <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                {stage.icon} {stage.label}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              今日专注挂机 <strong className="font-semibold text-foreground tabular-nums">{idleToday}</strong> 分钟（不设上限） · 累计陪伴{' '}
              <strong className="font-semibold text-foreground tabular-nums">{idleTotal}</strong> 分钟 · {stage.xpRule}
            </p>
          </div>

          <Button
            type="button"
            size="sm"
            variant={boxes > 0 ? 'default' : 'outline'}
            className="h-9 gap-1.5 px-3 text-xs shrink-0"
            onClick={handleOpenBox}
          >
            <Gift className="h-3.5 w-3.5" aria-hidden />
            {boxes > 0 ? `开启陪伴盲盒 (${boxes})` : `再挂 ${minsUntilNextBox}m 掉盲盒`}
          </Button>
        </div>

        {lastBoxBanner && (
          <div className="rounded-xl border border-primary/30 bg-primary/10 px-3 py-2 text-xs font-medium text-primary">
            {lastBoxBanner}
          </div>
        )}

        {/* 三档无限收益曲线 */}
        <div className="grid gap-2 text-[11px] sm:grid-cols-4">
          <div className="rounded-xl border border-border/60 bg-background/60 px-2.5 py-2">
            <span className="font-semibold text-foreground">1–30 分钟 · 高效档</span>
            <p className="mt-0.5 text-muted-foreground">每分钟 +1 XP（吃倍率）</p>
          </div>
          <div className="rounded-xl border border-border/60 bg-background/60 px-2.5 py-2">
            <span className="font-semibold text-foreground">31–120 分钟 · 深度档</span>
            <p className="mt-0.5 text-muted-foreground">每 2 分钟 +1 XP，解锁工坊</p>
          </div>
          <div className="rounded-xl border border-border/60 bg-background/60 px-2.5 py-2">
            <span className="font-semibold text-foreground">121+ 分钟 · 无限陪伴</span>
            <p className="mt-0.5 text-muted-foreground">不断档，每 5 分钟 +1 XP</p>
          </div>
          <div className="rounded-xl border border-border/60 bg-background/60 px-2.5 py-2">
            <span className="font-semibold text-foreground">每 {IDLE_BOX_INTERVAL_MINUTES} 分钟 · 掉落盲盒</span>
            <p className="mt-0.5 text-muted-foreground">随机 +8~25 XP 不占日限</p>
          </div>
        </div>

        {nextLocked && (
          <div className="rounded-xl border border-border/60 bg-muted/35 px-3 py-2 text-[11px] text-muted-foreground flex items-center justify-between gap-2">
            <span>
              下一项挂机自动解锁：<strong className="text-foreground">{nextLocked.icon} {nextLocked.title}</strong>
            </span>
            <span className="font-mono font-semibold text-primary shrink-0">还差 {nextLocked.remainingMinutes} 分钟</span>
          </div>
        )}
      </section>

      {/* 玩法分类与状态筛选条 */}
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="筛选挂机趣味玩法">
        {IDLE_PERK_CATEGORIES.map((cat) => (
          <button
            key={cat.id}
            type="button"
            onClick={() => setPerkFilter(cat.id)}
            className={cn(
              'rounded-full border px-3 py-1 text-xs transition-colors',
              perkFilter === cat.id
                ? 'border-primary/40 bg-primary/10 font-semibold text-primary'
                : 'border-border/60 bg-card/60 text-muted-foreground hover:text-foreground',
            )}
          >
            {cat.id === 'all' ? `${cat.label} (${perkStatuses.length})` : cat.label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setPerkFilter('unlocked')}
          className={cn(
            'rounded-full border px-3 py-1 text-xs transition-colors',
            perkFilter === 'unlocked'
              ? 'border-success/40 bg-success/10 font-semibold text-success-foreground'
              : 'border-border/60 bg-card/60 text-muted-foreground hover:text-foreground',
          )}
        >
          已解锁 ({unlockedCount})
        </button>
        <button
          type="button"
          onClick={() => setPerkFilter('locked')}
          className={cn(
            'rounded-full border px-3 py-1 text-xs transition-colors',
            perkFilter === 'locked'
              ? 'border-primary/40 bg-primary/10 font-semibold text-primary'
              : 'border-border/60 bg-card/60 text-muted-foreground hover:text-foreground',
          )}
        >
          待解锁 ({perkStatuses.length - unlockedCount})
        </button>
      </div>

      {/* 16 大挂机自动解锁趣味玩法网格 */}
      <section aria-label="挂机解锁趣味玩法" className="grid gap-3 sm:grid-cols-2">
        {visiblePerks.map((perk) => (
          <div
            key={perk.id}
            data-idle-perk={perk.id}
            data-unlocked={perk.unlocked ? 'true' : 'false'}
            className={cn(
              'flex flex-col justify-between rounded-2xl border p-4 transition-colors',
              perk.unlocked
                ? 'border-border/80 bg-card/85 shadow-2xs'
                : 'border-border/50 bg-muted/25 opacity-90',
            )}
          >
            <div>
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-xl leading-none" aria-hidden>{perk.icon}</span>
                  <h4 className="truncate text-sm font-semibold text-foreground">{perk.title}</h4>
                </div>
                <span
                  className={cn(
                    'shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium tabular-nums',
                    perk.unlocked
                      ? 'border-success/30 bg-success/10 text-success-foreground'
                      : 'border-border/60 bg-background text-muted-foreground',
                  )}
                >
                  {perk.unlocked ? '已解锁' : `累计 ${perk.unlockMinutes} 分钟解锁`}
                </span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{perk.desc}</p>
            </div>

            {renderPerkBody(perk)}
          </div>
        ))}
      </section>

      {/* 极光禅意全屏屏保浮层 */}
      {zenOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="极光禅意挂机屏保"
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-background/95 backdrop-blur-xl p-6 text-center select-none overflow-hidden"
        >
          <div className="pointer-events-none absolute -top-24 left-1/4 h-80 w-80 rounded-full bg-primary/15 blur-3xl animate-pulse" />
          <div className="pointer-events-none absolute -bottom-24 right-1/4 h-80 w-80 rounded-full bg-category/15 blur-3xl animate-pulse" />

          <div className="relative z-10 space-y-4 max-w-md">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-xs font-medium text-primary">
              {stage.icon} 挂机陪伴中 · 今日第 {idleToday} 分钟
            </span>
            <div className="font-mono text-6xl sm:text-7xl font-bold tracking-tight text-foreground tabular-nums">
              {zenNow.toLocaleTimeString('zh-CN', { hour12: false })}
            </div>
            <p className="text-sm text-muted-foreground">{fortune.headline} · {fortune.tip}</p>
            <div className="pt-4">
              <Button type="button" variant="outline" size="sm" onClick={() => setZenOpen(false)}>
                退出屏保（Esc）
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
