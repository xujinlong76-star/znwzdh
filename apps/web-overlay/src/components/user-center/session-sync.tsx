'use client'

/**
 * 会话 → 用户中心身份同步。
 *
 * 流程：
 *  1. 读取 NextAuth 会话；
 *  2. 已登录则 POST /api/me/sync（服务端 upsert users 表并返回 canonical userId）；
 *  3. 把 canonical userId 写入 localStorage（getIdentity 全局生效）；
 *  4. 若本机还有 anonId，调用 /api/me/merge 把匿名数据并入登录身份（幂等）。
 *
 * 只做一次（每个 identity+anon 组合），失败不阻塞页面；合并失败会在
 * /me 页面显示待处理状态。未登录时清掉陈旧 userId，回落到匿名身份。
 */
import { useEffect, useState } from 'react'
import { CLIENT_SESSION_INVALIDATED, probeClientSession } from '@/lib/client-session'
import { clearIdentity, getAnonId, getIdentity, setIdentity } from '@/lib/identity'
import { USER_ID_STORAGE_KEY } from '@/lib/identity-keys'
import { canonicalUserId } from '@/lib/me-identity'
import { readRaw, writeRaw } from '@/lib/browser-storage'


// 会话同步器：登录后同步会话身份，只广播一次「会话同步完成」
export function SessionSync() {
  const [sessionVersion, setSessionVersion] = useState(0)
  useEffect(() => {
    const refresh = () => {
      // 跳转目标页挂载时要等这轮确认，不能把上一轮「匿名已就绪」当成最终身份。
      ;(window as unknown as { __navhubIdentityReady?: boolean }).__navhubIdentityReady = false
      setSessionVersion((version) => version + 1)
    }
    window.addEventListener(CLIENT_SESSION_INVALIDATED, refresh)
    return () => window.removeEventListener(CLIENT_SESSION_INVALIDATED, refresh)
  }, [])

  useEffect(() => {
    let cancelled = false

    // 跑一次会话同步：登录与匿名都要广播就绪；返回是否已确认身份
    // （探测/同步失败 = 未确认，调用方安排重试，见下方调度）
    const run = async (): Promise<boolean> => {
      // 「会话同步完成」只广播一次：登录与匿名都要发，页面才能区分
      // 「确实是匿名」和「还没同步完」（见 hooks/useIdentityReady.ts）
      let announced = false
      // 广播「会话同步完成」：只广播一次，重复调用忽略
      const announceReady = (identity?: string | null) => {
        if (announced || cancelled) return
        announced = true
        const resolved = identity === undefined ? getIdentity() : identity
        try {
          ;(window as unknown as { __navhubIdentityReady?: boolean }).__navhubIdentityReady = true
        } catch {
          // 忽略
        }
        window.dispatchEvent(
          new CustomEvent('navhub_identity_ready', {
            detail: { identity: resolved },
          }),
        )
      }

      try {
        const probe = await probeClientSession()
        // 取不到会话 ≠ 未登录：网络中断 / 非 2xx / 正文坏了都保持本机身份，
        // 否则一次抖动就会把已同步的 userId 清掉，用户「掉回匿名」并重新触发合并
        if (cancelled || probe.kind !== 'ok') return false
        const session = probe.session
        if (!session.user?.id) {
          clearIdentity()
          return true
        }

        const expected = canonicalUserId(session.user)
        if (!expected) return false

        // 已经同步过的普通页面访问不再打一次 /api/me/sync（省掉每页一个写请求）；
        // 首次登录或 userId 被清理时仍走服务端 upsert。
        let identity = expected
        let storedUserId: string | null = null
        try {
          storedUserId = readRaw(USER_ID_STORAGE_KEY)
        } catch {
          storedUserId = null
        }
        if (storedUserId !== expected) {
          const sync = await fetch('/api/me/sync', { method: 'POST', cache: 'no-store' })
          if (!sync.ok) return false
          const data = (await sync.json()) as { identity?: string }
          if (cancelled || !data.identity) return false
          identity = data.identity
        }

        setIdentity(identity)
        window.dispatchEvent(new CustomEvent('navhub_identity_changed', { detail: { identity } }))

        const anon = getAnonId()
        if (!anon) return true
        const flag = `navhub.merge.${identity}.${anon}`
        try {
          if (readRaw(flag)) return true
        } catch {
          return true
        }

        const merge = await fetch('/api/me/merge', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ anonId: anon }),
          cache: 'no-store',
        })
        if (!cancelled && merge.ok) {
          try {
            writeRaw(flag, '1')
          } catch {
            // 存储不可用：下次仍会重试，合并本身幂等
          }
          window.dispatchEvent(new CustomEvent('navhub_identity_merged', { detail: { identity } }))
        } else if (!cancelled && merge.status === 401) {
          // 所有权证明失败（绑定校验不过）：重试不会自愈，记下跳过标记，
          // 不再每页重复打 merge 留红色 401；匿名数据留在原身份下不丢。
          try {
            writeRaw(flag, '1')
          } catch {
            // 存储不可用：下次仍会重试
          }
        }
        return true
      } catch {
        // 会话/中枢不可用：保持现状，不覆盖本地身份
        return false
      } finally {
        // 任何路径（登录 / 匿名 / 请求失败）都要解锁页面：失败时按当前身份继续，
        // 页面自身的降级态再处理「取数失败」，不让身份同步成为新的无限等待点
        announceReady()
      }
    }

    // 未确认就重试（2026-12-18 登录态分裂）：此前只跑一次，探测/同步
    // 撞上上游抖动就按匿名广播，/favorites、/me/history 在整个 SPA
    // 会话里永不自愈，而服务端渲染的 /me 显示已登录。退避重试有界
    // （5s/15s/30s），回前台再补一次；确认后（登录或真匿名）停。
    let confirmed = false
    let running = false
    let attempt = 0
    let timer: ReturnType<typeof setTimeout> | null = null
    const schedule = async () => {
      if (cancelled || confirmed || running) return
      running = true
      try {
        confirmed = await run()
      } finally {
        running = false
      }
      if (!cancelled && !confirmed && attempt < 3) {
        const delay = [5000, 15000, 30000][attempt]
        attempt += 1
        timer = setTimeout(() => void schedule(), delay)
      }
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') void schedule()
    }
    void schedule()
    window.addEventListener('focus', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
      window.removeEventListener('focus', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [sessionVersion])

  return null
}
