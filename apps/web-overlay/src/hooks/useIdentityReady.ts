'use client'

/**
 * 「身份就绪」的统一入口（方案 v2 N1）。
 *
 * 背景：`getIdentity()` 只是一次 localStorage 读取，它无法区分两件事：
 *   1. 用户确实是匿名（SessionSync 已跑完，确认无会话）；
 *   2. 会话同步还没完成（刚打开页面，userId 尚未写入）。
 * 页面若在挂载时读一次就下结论，首次登录直接落在 `/favorites` 会整页按匿名渲染，
 * 且没有任何重试路径。
 *
 * 约定：
 * - `SessionSync` 每次完成都会广播一次 `navhub_identity_ready`（登录/匿名都发）；
 * - 身份变化（登录、合并、退出、跨标签页）广播 `navhub_identity_changed` /
 *   `navhub_identity_merged` / 原生 `storage`；
 * - 3 秒兜底：事件因异常缺失时按当前 `getIdentity()` 继续，绝不无限阻塞。
 *
 * 页面用法：只依赖 `identity` 触发取数/同步，不要自己在挂载时再读一次。
 */
import { useEffect, useState } from 'react'
import { getIdentity } from '@/lib/identity'
import { onStorageChange } from '@/lib/browser-storage'

interface IdentityReadyState {
  /** 当前身份（登录 userId 或 anon-*）；SSR/读取失败时为 null */
  identity: string | null
  /** 是否已经收到「会话同步完成」信号（或兜底超时） */
  ready: boolean
  isAnonymous: boolean
}

// 读当前登录身份，读不到返回 null
function readIdentity(): string | null {
  try {
    return getIdentity() || null
  } catch {
    return null
  }
}

// 从身份事件 detail 里取身份；无 detail 返回 undefined，调用方回读存储
function detailIdentity(event: Event): string | null | undefined {
  const detail = (event as CustomEvent<{ identity?: string | null }>).detail
  if (!detail || detail.identity === undefined) return undefined
  return detail.identity || null
}

/**
 * 等登录身份就绪：监听身份就绪/变更/合并事件，超时后仍未就绪按当前身份结算。
 * @param timeoutMs 等待超时毫秒数（默认 3000）
 * @returns 身份、是否已就绪与是否匿名
 */
export function useIdentityReady(timeoutMs = 3000): IdentityReadyState {
  // 首帧必须与 SSR 一致（identity=null / ready=false）：初始化器里同步读
  // localStorage 与 __navhubIdentityReady 标记会让客户端首帧与服务端分叉，
  // 凡按 ready/identity 分支渲染的 UI（/favorites 匿名提示等）都会 hydration
  // mismatch（响应式验收实测）。真实值统一在 effect 里结算——若标记已置位
  // 立即结算，不等事件/超时，SPA 内导航的体验不变。
  const [identity, setIdentity] = useState<string | null>(null)
  const [ready, setReady] = useState<boolean>(false)

  useEffect(() => {
    if ((window as unknown as { __navhubIdentityReady?: boolean }).__navhubIdentityReady) {
      setIdentity(readIdentity())
      setReady(true)
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    const clear = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    }
    const settle = (next?: string | null) => {
      setIdentity(next === undefined ? readIdentity() : next)
      setReady(true)
      clear()
    }

    const onReady = (event: Event) => settle(detailIdentity(event))
    const onChanged = (event: Event) => {
      const next = detailIdentity(event)
      setIdentity(next === undefined ? readIdentity() : next)
    }
    const onStorage = () => setIdentity(readIdentity())

    window.addEventListener('navhub_identity_ready', onReady)
    window.addEventListener('navhub_identity_changed', onChanged)
    window.addEventListener('navhub_identity_merged', onChanged)
    const offStorageChange = onStorageChange(onStorage)
    timer = setTimeout(() => settle(), timeoutMs)

    return () => {
      clear()
      window.removeEventListener('navhub_identity_ready', onReady)
      window.removeEventListener('navhub_identity_changed', onChanged)
      window.removeEventListener('navhub_identity_merged', onChanged)
      offStorageChange()
    }
  }, [timeoutMs])

  return {
    identity,
    ready,
    isAnonymous: Boolean(identity && identity.startsWith('anon-')),
  }
}
