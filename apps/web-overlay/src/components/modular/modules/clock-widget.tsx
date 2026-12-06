'use client'

import React, { useState, useEffect, useRef } from 'react'
import Link from 'next/link'
import { Play, Pause, RotateCcw, Clock as ClockIcon } from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'
import { formatLunarDate, formatLunarDateExact } from '@/lib/lunar-date'
import {
  nearestExamCountdown,
  type ExamUrgencyTier,
} from '@/lib/exam-calendar'

const POMO_PRESETS = [
  { label: '15分', seconds: 15 * 60, desc: '快速冲刺' },
  { label: '25分', seconds: 25 * 60, desc: '标准番茄' },
  { label: '45分', seconds: 45 * 60, desc: '深度心流' },
]

/**
 * 时钟卡倒计时行配色：与首页考试条带徽章同档（≤7 天琥珀、≤3 天/明天/
 * 今天红），relaxed 沿用 sky 配方；小字用 red-700 / amber-700 / sky-700
 *（白底 ≥4.8:1），深色档 red-400 / amber-400 / sky-400。
 */
const COUNTDOWN_LINE_CLASS: Record<ExamUrgencyTier, string> = {
  today: 'text-red-700 dark:text-red-400',
  tomorrow: 'text-red-700 dark:text-red-400',
  urgent: 'text-red-700 dark:text-red-400',
  soon: 'text-amber-700 dark:text-amber-400',
  relaxed: 'text-sky-700 dark:text-sky-400',
}

/**
 * 时钟番茄钟小组件：实时时钟 + 农历，25 分钟番茄倒计时（后台节流后自动追平）。
 * @param config 小组件配置
 * @returns 时钟番茄钟小组件
 */
export function ClockWidget({ config: _config }: { config?: Record<string, any> }) {
  const [time, setTime] = useState<Date | null>(null)
  const [lunarLabel, setLunarLabel] = useState('')
  const [isPomodoro, setIsPomodoro] = useState(false)
  const [totalSeconds, setTotalSeconds] = useState(25 * 60)
  const [pomodoroSeconds, setPomodoroSeconds] = useState(25 * 60)
  const [isRunning, setIsRunning] = useState(false)
  const endAtRef = useRef<number | null>(null)

  useEffect(() => {
    setTime(new Date())
    // 单 timer 驱动时钟显示 + 番茄倒计时（原双 interval：1s 时钟 + 500ms 番茄各跑各的）。
    // 专注运行时 500ms 档（倒计时跟手），待机时 1000ms 档（省一半渲染）。
    const intervalMs = isRunning ? 500 : 1000
    const timer = setInterval(() => {
      setTime(new Date())
      if (isRunning && endAtRef.current) {
        const remaining = Math.max(0, Math.ceil((endAtRef.current - Date.now()) / 1000))
        setPomodoroSeconds(remaining)
        if (remaining <= 0) {
          setIsRunning(false)
          endAtRef.current = null
        }
      }
    }, intervalMs)
    return () => clearInterval(timer)
  }, [isRunning])

  useEffect(() => {
    // 基于时间戳倒计时（而非 prev-1 累加）：setInterval 在后台标签页会被
    // 浏览器节流到分钟级，累加法会累积漂移；每次启动/恢复时以真实
    // Date.now() 锚定终点，节流恢复后自动追平，不丢秒。
    if (isRunning && pomodoroSeconds > 0 && endAtRef.current === null) {
      endAtRef.current = Date.now() + pomodoroSeconds * 1000
    } else if (!isRunning) {
      endAtRef.current = null
    }
  }, [isRunning])

  // 农历串：先用 Intl 同步直出（首屏不等待）；东八区再用
  // lunar-javascript 异步校正一次——两源在 2026–2028 仅
  // 2027-02-06~03-07 这 30 天不一致，平时结果相同、不闪变。
  // lunar-javascript 用动态 import，不进首屏包。
  useEffect(() => {
    if (!time) return
    setLunarLabel(formatLunarDate(time))
    if (time.getTimezoneOffset() !== -480) return
    let cancelled = false
    formatLunarDateExact(time).then((exact) => {
      if (!cancelled && exact) setLunarLabel(exact)
    })
    return () => {
      cancelled = true
    }
  }, [time])

  if (!time) {
    return <div className="h-full flex items-center justify-center text-xs text-muted-foreground font-mono">加载时钟...</div>
  }

  const hours = String(time.getHours()).padStart(2, '0')
  const minutes = String(time.getMinutes()).padStart(2, '0')
  const seconds = String(time.getSeconds()).padStart(2, '0')

  // 时钟卡倒计时行：最近一场未结束考试的一行文案（纯派生，不写存储）。
  // time 每秒 tick 一次，午夜边界自动翻到下一场；十二场全结束返回
  // undefined，该行隐藏。只在时钟模式显示，专注模式不打扰。
  const countdown = nearestExamCountdown(time.getTime())

  const pomoMinutes = String(Math.floor(pomodoroSeconds / 60)).padStart(2, '0')
  const pomoSecs = String(pomodoroSeconds % 60).padStart(2, '0')
  const progressPercent = Math.min(100, Math.max(0, ((totalSeconds - pomodoroSeconds) / totalSeconds) * 100))

  return (
    <div className="h-full flex flex-col justify-between p-3 select-none space-y-1.5">
      {/* 顶部标题栏与模式切换 */}
      <div className="flex items-center justify-between text-xs text-muted-foreground border-b border-border/40 pb-2">
        <div className="flex items-center gap-1.5 font-medium">
          <ClockIcon className="w-3.5 h-3.5 text-primary" />
          <span>{isPomodoro ? '番茄沉浸专注' : '本地精准时钟'}</span>
        </div>
        <div className="flex items-center gap-1 bg-muted/40 p-0.5 rounded-lg border border-border/40">
          <button
            type="button"
            onClick={() => setIsPomodoro(false)}
            className={`min-h-6 px-2.5 py-1 rounded text-xs transition-colors cursor-pointer ${
              !isPomodoro ? 'bg-background text-foreground font-semibold shadow-2xs' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            时钟
          </button>
          <button
            type="button"
            onClick={() => setIsPomodoro(true)}
            className={`min-h-6 px-2.5 py-1 rounded text-xs transition-colors cursor-pointer ${
              isPomodoro ? 'bg-background text-foreground font-semibold shadow-2xs' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            专注
          </button>
        </div>
      </div>

      {/* 核心时间展示区 */}
      <div className="flex-1 flex flex-col items-center justify-center py-1">
        {!isPomodoro ? (
          <div className="text-center space-y-1">
            <div className="font-mono text-3xl sm:text-4xl font-extrabold tracking-tight bg-clip-text text-transparent bg-gradient-to-r from-foreground to-muted-foreground">
              {hours}:{minutes}
              <span className="text-lg text-primary font-normal">:{seconds}</span>
            </div>
            <div className="text-xs text-muted-foreground font-mono">
              {time.toLocaleDateString('zh-CN', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Shanghai' })}
              {lunarLabel ? ` · ${lunarLabel}` : ''}
            </div>
            {countdown && (
              <Link
                href="/exam"
                className={`text-xs font-mono font-semibold hover:underline ${COUNTDOWN_LINE_CLASS[countdown.tier]}`}
              >
                {countdown.label} ›
              </Link>
            )}
          </div>
        ) : (
          <div className="w-full text-center space-y-2">
            {/* 倒计时数字 */}
            <div className="font-mono text-3xl sm:text-4xl font-extrabold tracking-tight text-primary flex items-center justify-center gap-1">
              <span>{pomoMinutes}:{pomoSecs}</span>
              {isRunning && (
                <span className="flex h-2 w-2 relative">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
                </span>
              )}
            </div>

            {/* 专注进度条 */}
            <div className="w-3/4 mx-auto bg-muted/50 h-1.5 rounded-full overflow-hidden border border-border/40">
              <div
                className="bg-primary h-full transition-all duration-300 rounded-full"
                style={{ width: `${progressPercent}%` }}
              />
            </div>

            {/* 预设时长选择 */}
            <div className="flex items-center justify-center gap-1.5 pt-0.5">
              {POMO_PRESETS.map((preset) => (
                <button
                  type="button"
                  key={preset.seconds}
                  disabled={isRunning}
                  onClick={() => {
                    setTotalSeconds(preset.seconds)
                    setPomodoroSeconds(preset.seconds)
                  }}
                  className={`min-h-6 text-xs px-2.5 py-1 rounded-md border transition-colors disabled:opacity-50 cursor-pointer ${
                    totalSeconds === preset.seconds
                      ? 'bg-primary/15 text-primary border-primary/30 font-semibold'
                      : 'border-border/40 text-muted-foreground hover:bg-muted'
                  }`}
                  title={preset.desc}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            {/* 控制按钮 */}
            <div className="flex items-center justify-center gap-1.5">
              <Button
                size="sm"
                variant="outline"
                className={`h-7 px-3 text-xs rounded-full gap-1 transition-all ${
                  isRunning
                    ? 'border-amber-500/30 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10'
                    : 'border-emerald-500/30 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10'
                }`}
                onClick={() => setIsRunning(!isRunning)}
              >
                {isRunning ? (
                  <Pause className="w-3 h-3 fill-amber-500" />
                ) : (
                  <Play className="w-3 h-3 fill-emerald-500" />
                )}
                <span>{isRunning ? '暂停专注' : '开始专注'}</span>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0 rounded-full text-muted-foreground hover:text-foreground"
                onClick={() => {
                  setIsRunning(false)
                  setPomodoroSeconds(totalSeconds)
                }}
                title="重置倒计时"
              >
                <RotateCcw className="w-3 h-3" />
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* 底部状态 */}
      <div className="pt-1 text-xs text-muted-foreground text-center font-mono truncate">
        {isPomodoro
          ? isRunning
            ? '心流模式运行中 · 保持专注'
            : '就绪 · 点击开始进入心流'
          : '本地系统时区 · 毫秒级精度同步'}
      </div>
    </div>
  )
}
