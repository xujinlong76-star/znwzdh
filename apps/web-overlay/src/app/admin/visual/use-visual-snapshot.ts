'use client'

import { useEffect, useState } from 'react'

export function useVisualSnapshot<T>(view: 'health' | 'jobs') {
  const [snapshot, setSnapshot] = useState<T | null>(null)
  const [paused, setPaused] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (paused) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let pending: AbortController | undefined
    let current = true

    function cancel() {
      if (timer) clearTimeout(timer)
      pending?.abort()
      pending = undefined
    }

    async function poll() {
      if (!current || document.hidden || pending) return
      const controller = new AbortController()
      pending = controller
      const timeout = setTimeout(() => controller.abort('timeout'), 12_000)
      try {
        const res = await fetch('/api/hub/admin/visual/' + view, {
          signal: controller.signal, credentials: 'same-origin', cache: 'no-store',
        })
        if (!res.ok) {
          if (!current || pending !== controller) return
          if (res.status === 401 || res.status === 403) setSnapshot(null)
          throw new Error(res.status === 401 || res.status === 403
            ? '当前会话无管理员权限，请重新登录。' : '暂时取不到数据，稍后重试。')
        }
        const data = await res.json() as T
        if (current && pending === controller && !controller.signal.aborted) {
          setSnapshot(data)
          setError('')
        }
      } catch (err) {
        if (current && pending === controller) {
          setError(controller.signal.aborted
            ? '请求超时，稍后重试。'
            : err instanceof Error && /^当前会话|^暂时取不到/.test(err.message)
              ? err.message : '无法连接数据源，稍后重试。')
        }
      } finally {
        clearTimeout(timeout)
        if (current && pending === controller) {
          pending = undefined
          setLoading(false)
          if (!document.hidden) timer = setTimeout(() => void poll(), 30_000)
        }
      }
    }

    const onVisibility = () => {
      cancel()
      if (!document.hidden) void poll()
    }
    document.addEventListener('visibilitychange', onVisibility)
    void poll()
    return () => {
      current = false
      cancel()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [view, paused])

  return { snapshot, paused, setPaused, error, loading }
}
