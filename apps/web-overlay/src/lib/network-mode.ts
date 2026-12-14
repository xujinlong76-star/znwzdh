'use client'

/**
 * 全局网络访问模式（`all` 全部站点 ⇄ `cn-direct` 仅国内直连）与三层防误杀判定引擎。
 *
 * 为什么必须把「需海外代理 (`isProxyRequiredSite`)」与「服务器探活 (`health.ok`)」解耦：
 *   本地 6,569 站实测表明，大量 100% 国内直连站（肯德基、国信证券、墨墨背单词、Pixabay、
 *   Namecheap 等）会因 WAF 拦云服务器 IP / 403 反爬 / OpenSSL 3 拒旧 TLS 握手而在探活里呈
 *   `health.ok = false`。直接拿 `health.ok = false` 隐藏会严重误杀正常网站。
 *
 * 三层精准判定（宁可漏藏冷门外站，绝不误杀正常国内站）：
 *   L1 强直连白名单：`.cn` 域 / 国内主流站点域 / 仅因 403·429·SSL 握手失败的站点 → 永不误杀；
 *   L2 确定需海外网络：130+ 权威海外受限域名家族 + 简介/标签显式声明 + 用户本机标记的不可直连站；
 *   L3 灰区宽容：`github.com` 开源项目在直连模式下默认保留，避免误伤 400+ 开源 AI Agent 生态。
 */
import { useCallback, useEffect, useState } from 'react'
export {
  KNOWN_CN_DIRECT_DOMAINS,
  PROXY_REQUIRED_DOMAINS,
  isProxyRequiredSite,
  type ProxyCheckInput,
} from '@/lib/proxy-site-rules'

export type NetworkMode = 'all' | 'cn-direct'

export const NETWORK_MODE_STORAGE_KEY = 'navhub:network-mode'
export const USER_BLOCKED_SITES_KEY = 'navhub:user-cn-blocked-sites'
const NETWORK_MODE_EVENT = 'navhub:network-mode-change'

export function readStoredNetworkMode(): NetworkMode {
  if (typeof window === 'undefined') return 'all'
  try {
    return window.localStorage.getItem(NETWORK_MODE_STORAGE_KEY) === 'cn-direct' ? 'cn-direct' : 'all'
  } catch {
    return 'all'
  }
}

export function writeStoredNetworkMode(mode: NetworkMode): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(NETWORK_MODE_STORAGE_KEY, mode)
    window.dispatchEvent(new CustomEvent(NETWORK_MODE_EVENT, { detail: mode }))
  } catch {
    // 隐私模式写不进 localStorage 时忽略
  }
}

export function readUserBlockedSiteIds(): Set<string> {
  if (typeof window === 'undefined') return new Set()
  try {
    const raw = window.localStorage.getItem(USER_BLOCKED_SITES_KEY)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((v): v is string => typeof v === 'string' && v.length > 0))
  } catch {
    return new Set()
  }
}

/** 用户在速览弹窗点击「国内打不开」时，把该站记入本机不可直连清单并广播刷新 */
export function markSiteUserBlocked(siteId: string): void {
  if (typeof window === 'undefined' || !siteId) return
  try {
    const set = readUserBlockedSiteIds()
    set.add(siteId)
    window.localStorage.setItem(USER_BLOCKED_SITES_KEY, JSON.stringify(Array.from(set).slice(-300)))
    window.dispatchEvent(new CustomEvent(NETWORK_MODE_EVENT))
  } catch {
    // ignore
  }
}

/** 用户撤销「国内打不开」标记（例如改点「实测免费/可用」） */
export function unmarkSiteUserBlocked(siteId: string): void {
  if (typeof window === 'undefined' || !siteId) return
  try {
    const set = readUserBlockedSiteIds()
    if (!set.delete(siteId)) return
    window.localStorage.setItem(USER_BLOCKED_SITES_KEY, JSON.stringify(Array.from(set)))
    window.dispatchEvent(new CustomEvent(NETWORK_MODE_EVENT))
  } catch {
    // ignore
  }
}

/**
 * 全站共享网络模式 Hook：
 *   - SSR 与首帧水合默认 'all'（保证 SEO 100% 完整且零 Hydration mismatch）；
 *   - 挂载后立即同步 localStorage，任意一处切换全站（首页/搜索/速览弹窗）即时联动。
 */
export function useNetworkMode() {
  const [mode, setModeState] = useState<NetworkMode>('all')
  const [userBlockedIds, setUserBlockedIds] = useState<Set<string>>(() => new Set())
  const [hydrated, setHydrated] = useState(false)

  useEffect(() => {
    setModeState(readStoredNetworkMode())
    setUserBlockedIds(readUserBlockedSiteIds())
    setHydrated(true)

    const sync = () => {
      setModeState(readStoredNetworkMode())
      setUserBlockedIds(readUserBlockedSiteIds())
    }
    const onStorage = (e: StorageEvent) => {
      if (e.key === NETWORK_MODE_STORAGE_KEY || e.key === USER_BLOCKED_SITES_KEY) {
        sync()
      }
    }
    window.addEventListener(NETWORK_MODE_EVENT, sync)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(NETWORK_MODE_EVENT, sync)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  const setMode = useCallback((next: NetworkMode) => {
    setModeState(next)
    writeStoredNetworkMode(next)
  }, [])

  const toggleMode = useCallback(() => {
    const next: NetworkMode = readStoredNetworkMode() === 'cn-direct' ? 'all' : 'cn-direct'
    setModeState(next)
    writeStoredNetworkMode(next)
  }, [])

  return {
    mode,
    isCnDirectOnly: hydrated && mode === 'cn-direct',
    userBlockedIds,
    setMode,
    toggleMode,
  }
}
