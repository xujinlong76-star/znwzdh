'use client'

/**
 * 天气小卡。
 *
 * 历史问题：这张卡渲染的是源码里写死的一张静态表（上海常年 24°C、北京常年 21°C），
 * 注册表标题却叫「实时天气」。用户据此决定穿什么出门，假数据比没数据更糟。
 * 现在数据走服务端 /api/weather 代取 Open-Meteo，取不到就明确失败并说明原因。
 *
 * 温度单位与 /weather 页同源：偏好 tempUnit（本机快照 + 账号同步）是唯一来源，
 * 挂件挂载时读它；卡片齿轮里的「温度单位」（config.unit）是旧入口，挂载时采纳
 * 一次写回偏好（采纳水位见 CONFIG_UNIT_ADOPTED_KEY），不再另存一份单位值。
 * 卡上的单位切换仍是本卡临时状态（unitOverride），因此带「临时」标记；
 * 要长期生效，到 /weather 页切换，或点卡片齿轮里的「温度单位」。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Droplets,
  MapPin,
  RefreshCw,
  Sun,
  Thermometer,
  TriangleAlert,
  Wind,
} from 'lucide-react'

import { isLoggedIn } from '@/lib/identity'
import { saveSettingsPatchToCloud } from '@/lib/me-settings-save'
import { readLocalUserSettings, writeLocalUserSettings } from '@/lib/user-settings'
import {
  WEATHER_CITIES,
  ageLabel,
  aqiLevel,
  describeWeatherCode,
  formatTemp,
  hourLabel,
  normalizeUnit,
  observedAtLabel,
  resolveCityKey,
  windLabel,
  type WeatherIconKind,
  type WeatherPayload,
  type WeatherUnit,
} from '@/lib/modular/weather'
import { readRaw, writeRaw } from '@/lib/browser-storage'


interface WeatherWidgetProps {
  config?: {
    city?: string
    unit?: 'celsius' | 'fahrenheit'
  }
}

type State =
  | { kind: 'loading' }
  | { kind: 'error'; reason: string; message: string }
  | { kind: 'ready'; payload: WeatherPayload }

/** 失败原因 → 用户能照着做下一步的文案 */
const REASON_HINT: Record<string, string> = {
  unknown_city: '配置的城市标识不在内置城市表中，请在卡片设置里换一个。',
  timeout: '气象服务响应慢（8 秒超时），稍后重试通常就好。',
  network: '服务端连不上气象上游（DNS/连接/TLS 异常）。',
  upstream_status: '气象上游返回了错误状态码。',
  bad_response: '气象上游返回的内容无法解析成天气数据。',
  rate_limited: '刷新过于频繁被服务端限流，等一分钟再试。',
  blocked: '气象请求被服务端 SSRF 防护拒绝（域名解析到了内网地址）。',
  request_failed: '请求未能发出（本地服务不可用或网络异常）。',
}

// 天气图标：按天气种类返回对应 Lucide 图标
function WeatherGlyph({ kind, className }: { kind: WeatherIconKind; className?: string }) {
  const cls = className ?? 'w-4 h-4'
  if (kind === 'sun') return <Sun className={`${cls} text-amber-500`} />
  if (kind === 'rain') return <CloudRain className={`${cls} text-blue-500`} />
  if (kind === 'snow') return <CloudSnow className={`${cls} text-sky-400`} />
  if (kind === 'fog') return <CloudFog className={`${cls} text-slate-400`} />
  if (kind === 'storm') return <CloudLightning className={`${cls} text-violet-500`} />
  return <CloudSun className={`${cls} text-sky-500`} />
}

/** 缺失就是缺失：渲染「—」，不用 0 顶替（0°C 是真实温度，不是「没数据」） */
function tempOrDash(value: number | null | undefined, unit: WeatherUnit): string {
  return formatTemp(typeof value === 'number' ? value : null, unit)
}

/**
 * 齿轮采纳水位：记下上次已采纳进共享偏好的 config.unit 值。
 * 齿轮只在用户显式改过单位时才写 config.unit（配置弹窗不物化默认值），
 * 但采纳过一次后它就成了旧值：页面切过单位后，挂件再挂载不能拿它把偏好
 * 顶回去 —— 只有与水位不同的新值（即用户刚在齿轮里改过）才再采纳一次。
 */
const CONFIG_UNIT_ADOPTED_KEY = 'navhub_weather_unit_config_adopted_v1'

/**
 * 天气小组件：展示城市实时天气与体感温度，支持摄氏 / 华氏切换与手动刷新。
 * @param config 小组件配置
 * @returns 天气小组件
 */
export function WeatherWidget({ config }: WeatherWidgetProps) {
  const isAuto = !config?.city || config.city.trim().toLowerCase() === 'auto'
  const resolved = resolveCityKey(isAuto ? undefined : config?.city)
  const city = WEATHER_CITIES[resolved.key]!
  const requestCityKey = isAuto ? 'auto' : resolved.key
  // 单一来源：温度单位偏好 tempUnit（本机快照 + 账号同步），与 /weather 页同源。
  // SSR 首帧固定 'celsius' 防 Hydration Mismatch，挂载后同步本机 tempUnit（P1-5）。
  const [prefUnit, setPrefUnit] = useState<WeatherUnit>('celsius')
  const [unitOverride, setUnitOverride] = useState<WeatherUnit | null>(null)
  const unit = unitOverride ?? prefUnit

  useEffect(() => {
    setPrefUnit(readLocalUserSettings().tempUnit)
  }, [])

  // 保存温度单位偏好：写本机，登录时尽力同步云端
  function persistTempUnit(next: WeatherUnit) {
    setPrefUnit(next)
    try {
      writeLocalUserSettings({ tempUnit: next })
    } catch {
      // 本机写失败不阻断显示：本次仍用新单位
    }
    if (isLoggedIn()) {
      // 云端同步尽力而为：失败时本机仍生效，下次改单位再同步
      void saveSettingsPatchToCloud({ tempUnit: next }).catch(() => {
        /* 云端同步是尽力而为：失败时本机偏好仍生效。 */
      })
    }
  }

  const [state, setState] = useState<State>({ kind: 'loading' })
  const [refreshing, setRefreshing] = useState(false)
  const reqId = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  const load = useCallback(async (cityKey: string, fresh: boolean) => {
    const id = ++reqId.current
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setState({ kind: 'loading' })
    if (fresh) setRefreshing(true)
    try {
      const url = `/api/weather?city=${encodeURIComponent(cityKey)}${fresh ? '&fresh=1' : ''}`
      const res = await fetch(url, { signal: controller.signal, cache: 'no-store' })
      // 非 JSON 响应（网关错误页等）在这里读不出 reason，下面的分支会用 HTTP 状态码兜底；
      // 空对象不会被当成一次成功观测，因此不会伪装成「今天 0℃」。
      const data: unknown = await res.json().catch(() => {
        return null
      })
      if (id !== reqId.current) return
      const body = (data ?? {}) as Record<string, unknown>
      if (!res.ok || body.ok !== true) {
        setState({
          kind: 'error',
          reason: typeof body.reason === 'string' ? body.reason : `http_${res.status}`,
          message: typeof body.message === 'string' ? body.message : `天气接口返回 HTTP ${res.status}`,
        })
        return
      }
      setState({ kind: 'ready', payload: body as unknown as WeatherPayload })
    } catch (err) {
      if (id !== reqId.current) return
      if (err instanceof DOMException && err.name === 'AbortError') return
      setState({ kind: 'error', reason: 'request_failed', message: '天气请求未能发出' })
    } finally {
      if (id === reqId.current) {
        setRefreshing(false)
        if (abortRef.current === controller) abortRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    void load(requestCityKey, false)
    return () => abortRef.current?.abort()
  }, [requestCityKey, load])

  // 齿轮 → 偏好：config.unit 与水位不同时，说明用户刚在齿轮里改过单位，
  // 采纳一次写回共享偏好，/weather 页下次打开即同步；与水位相同时是旧值，
  // 不采纳（页面切过的单位不会被顶回去）。
  useEffect(() => {
    const raw = config?.unit
    if (raw !== 'celsius' && raw !== 'fahrenheit') return
    let adopted: string | null = null
    try {
      adopted = readRaw(CONFIG_UNIT_ADOPTED_KEY)
    } catch {
      // 读不到水位就当没采纳过：最坏多采纳一次，与偏好同值时无副作用
    }
    if (adopted === raw) return
    try {
      writeRaw(CONFIG_UNIT_ADOPTED_KEY, raw)
    } catch {
      // 水位写失败不阻断：下次挂载可能重复采纳，同值时无副作用
    }
    if (readLocalUserSettings().tempUnit !== raw) {
      persistTempUnit(raw)
    }
    // 只在挂载时跑一次：后续变化由水位键去重
  }, [])

  // 同设备另一处改了偏好（/weather 页切换、另一张卡采纳）时即时跟随，
  // 不用等下次挂载。writeLocalUserSettings 会发 navhub_settings_changed。
  useEffect(() => {
    // 用户设置里的温度单位变化时同步本组件偏好
    const onSettings = (e: Event) => {
      const detail = (e as CustomEvent).detail as { tempUnit?: unknown } | undefined
      if (detail?.tempUnit === undefined) return
      setPrefUnit(normalizeUnit(detail.tempUnit))
    }
    window.addEventListener('navhub_settings_changed', onSettings)
    return () => window.removeEventListener('navhub_settings_changed', onSettings)
  }, [])

  const payload = state.kind === 'ready' ? state.payload : null
  const current = payload?.current ?? null
  const days = payload?.days ?? []
  const aqi = payload?.aqi ?? null
  const level = aqiLevel(aqi)
  const condition = describeWeatherCode(current?.code ?? null)
  const wind = windLabel(current?.windDirectionDeg ?? null, current?.windSpeedKmh ?? null)
  const displayCityName = payload?.cityName || (isAuto ? '当前位置' : city.name)
  const displayCityRegion = payload?.cityRegion ?? (isAuto ? '' : city.region)
  const detailCityKey = payload?.cityKey || (isAuto ? 'auto' : resolved.key)

  return (
    <div className="h-full flex flex-col justify-between p-3.5 select-none space-y-2">
      {/* 顶部城市与单位/刷新操作 */}
      <div className="flex items-center justify-between gap-2 border-b border-border/40 pb-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground min-w-0">
          <MapPin className="w-3.5 h-3.5 text-primary shrink-0" />
          <a
            href={`/weather?city=${encodeURIComponent(detailCityKey)}`} rel="nofollow"
            className="truncate hover:underline"
            title="打开天气详情页"
          >
            {displayCityName}
          </a>
          {displayCityRegion && (
            <span className="text-xs text-muted-foreground font-normal shrink-0">({displayCityRegion})</span>
          )}
          {payload?.locationSource === 'ip' && (
            <span
              className="text-[10px] px-1.5 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20 font-normal shrink-0"
              title="根据当前访问 IP 自动定位，可在卡片设置中固定城市"
            >
              IP 定位
            </span>
          )}
          {payload?.stale && (
            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/30 font-normal shrink-0">
              旧观测
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {unitOverride !== null && (
            <span
              className="text-[10px] px-1 py-0.5 rounded-full border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400 leading-none"
              title="卡上的切换只影响本卡本次显示，不会写回配置"
            >
              临时
            </span>
          )}
          <button
            onClick={() => setUnitOverride(unit === 'celsius' ? 'fahrenheit' : 'celsius')}
            className="text-xs font-mono px-2 py-0.5 rounded-full bg-muted/60 hover:bg-muted text-muted-foreground hover:text-foreground border border-border/40 transition-colors"
            title="仅本卡临时切换显示单位；永久设置请到天气页切换，或点卡片齿轮里的「温度单位」"
          >
            {unit === 'celsius' ? '切换至 °F' : '切换至 °C'}
          </button>
          <button
            onClick={() => void load(requestCityKey, true)}
            disabled={refreshing}
            className="text-xs px-1.5 py-0.5 rounded-full bg-muted/60 hover:bg-muted text-muted-foreground hover:text-foreground border border-border/40 transition-colors disabled:opacity-50"
            title="重新向上游取一次（服务端结果缓存 10 分钟）"
          >
            <RefreshCw className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {!isAuto && resolved.unknown && (
        <p className="text-[11px] text-amber-700 dark:text-amber-400 leading-relaxed shrink-0">
          配置的城市「{resolved.requested}」不在内置城市表中，已改用{city.name}。可用值：
          {Object.keys(WEATHER_CITIES).join(' / ')}。
        </p>
      )}

      {state.kind === 'loading' && (
        <div className="flex-1 flex flex-col items-center justify-center gap-1.5 text-xs text-muted-foreground">
          <RefreshCw className="w-4 h-4 animate-spin" />
          正在获取{isAuto ? '当前位置' : city.name}的实时观测…
        </div>
      )}

      {state.kind === 'error' && (
        <div className="flex-1 flex flex-col items-center justify-center gap-1.5 text-center">
          <TriangleAlert className="w-4 h-4 text-amber-500" />
          <p className="text-xs text-muted-foreground leading-relaxed">{state.message}</p>
          <p className="text-[11px] text-muted-foreground leading-relaxed">
            {REASON_HINT[state.reason] ?? '可以重试，或在卡片设置里换个城市。'}
          </p>
          <button onClick={() => void load(requestCityKey, true)} className="text-xs text-primary hover:underline">
            重试
          </button>
        </div>
      )}

      {state.kind === 'ready' && (
        <>
          {/* 实时观测 */}
          <div className="flex items-center justify-between py-1">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center shrink-0">
                <WeatherGlyph kind={condition.kind} className="w-6 h-6" />
              </div>
              <div className="min-w-0">
                <div className="text-2xl font-bold font-mono tracking-tight text-foreground">
                  {tempOrDash(current?.tempC, unit)}
                </div>
                <div className="text-xs text-muted-foreground font-medium flex items-center gap-1.5 flex-wrap">
                  <span className="truncate">{condition.label}</span>
                  {level ? (
                    <span
                      className={`text-[10px] border px-1.5 py-0.5 rounded-full font-mono ${
                        level.tone === 'good'
                          ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border-emerald-500/20'
                          : level.tone === 'moderate'
                            ? 'text-amber-700 dark:text-amber-400 bg-amber-500/10 border-amber-500/20'
                            : 'text-rose-700 dark:text-rose-400 bg-rose-500/10 border-rose-500/20'
                      }`}
                      title="美国 EPA AQI 口径，由空气质量上游单独提供"
                    >
                      AQI {Math.round(aqi!)} {level.label}
                    </span>
                  ) : (
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full font-mono border border-border/40 text-muted-foreground">
                      AQI 未知
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* 体感 / 湿度 / 风力：缺哪项显示「—」 */}
            <div className="text-right text-xs text-muted-foreground space-y-1 shrink-0">
              <div className="flex items-center justify-end gap-1">
                <Thermometer className="w-3 h-3 text-orange-500" />
                <span>体感 {tempOrDash(current?.feelsLikeC, unit)}</span>
              </div>
              <div className="flex items-center justify-end gap-1">
                <Droplets className="w-3 h-3 text-sky-500" />
                <span>
                  湿度 {current?.humidity === null || current === null ? '—' : `${Math.round(current.humidity)}%`}
                </span>
              </div>
              <div className="flex items-center justify-end gap-1">
                <Wind className="w-3 h-3 text-teal-500" />
                <span>{wind ?? '—'}</span>
              </div>
            </div>
          </div>

          {/* 未来 6 小时迷你条：点进 /weather 看完整 24 小时 */}
          {payload?.hourly && payload.hourly.length > 0 && (
            <div className="flex gap-1.5 pt-1 border-t border-border/40 overflow-x-auto">
              {payload.hourly.slice(0, 6).map((h) => {
                const hc = describeWeatherCode(h.code)
                return (
                  <a
                    key={h.time}
                    href={`/weather?city=${encodeURIComponent(detailCityKey)}`} rel="nofollow"
                    className="flex flex-col items-center gap-0.5 px-2 py-1 rounded-lg bg-muted/30 border border-border/30 text-[10px] shrink-0"
                    title={`${h.time} · ${hc.label}`}
                  >
                    <span className="text-muted-foreground font-mono">{hourLabel(h.time)}</span>
                    <WeatherGlyph kind={hc.kind} className="w-3 h-3" />
                    <span className="font-mono font-medium text-foreground">{tempOrDash(h.tempC, unit)}</span>
                    <span className="text-info-foreground font-mono">
                      {h.precipProb === null ? '—' : `${Math.round(h.precipProb)}%`}
                    </span>
                  </a>
                )
              })}
            </div>
          )}

          {/* 近四日趋势胶囊（含今天）；完整 7 日在 /weather */}
          <div className="grid grid-cols-4 gap-1.5 pt-1 border-t border-border/40">
            {days.slice(0, 4).map((d, idx) => {
              const dc = describeWeatherCode(d.code)
              return (
                <div
                  key={d.date || idx}
                  className="flex items-center justify-between px-2 py-1 rounded-lg bg-muted/30 border border-border/30 text-xs"
                  title={`${d.date || '日期未知'} · ${dc.label}`}
                >
                  <span className="text-muted-foreground">{idx < 3 ? d.label : d.date ? d.date.slice(5) : d.label}</span>
                  <div className="flex items-center gap-1 font-mono font-medium">
                    <WeatherGlyph kind={dc.kind} className="w-2.5 h-2.5" />
                    <span>{tempOrDash(d.highC, unit)}</span>
                    <span className="text-muted-foreground">/{tempOrDash(d.lowC, unit)}</span>
                  </div>
                </div>
              )
            })}
            {days.length === 0 && (
              <div className="col-span-4 text-xs text-muted-foreground text-center py-1">上游未返回预报数据</div>
            )}
          </div>
          <div className="text-right -mt-1">
            <a
              href={`/weather?city=${encodeURIComponent(detailCityKey)}`} rel="nofollow"
              className="text-[11px] text-primary hover:underline"
            >
              查看 7 日预报 →
            </a>
          </div>
        </>
      )}

      <div className="text-[10px] text-muted-foreground font-mono space-y-0.5 shrink-0">
        {payload?.stale ? (
          <p className="text-amber-700 dark:text-amber-400">
            本次刷新未成功，以下是 {ageLabel(payload.staleAt ?? payload.fetchedAt)}的历史观测。
          </p>
        ) : (
          <p>观测时间 {observedAtLabel(current?.observedAt ?? null)}（{displayCityName}本地）</p>
        )}
        <p className="text-center">
          数据源 Open-Meteo ·{' '}
          {state.kind === 'ready' ? `${ageLabel(payload!.fetchedAt)}更新` : '尚未取到数据'}
        </p>
        {aqi === null && payload?.aqiNote && <p className="text-center text-muted-foreground">{payload.aqiNote}</p>}
      </div>
    </div>
  )
}
