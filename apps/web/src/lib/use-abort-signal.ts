'use client'

/**
 * 动作类请求的取消句柄（Wave 3 §6.3）：用户触发的写/轮询/目录拉取统一挂
 * AbortSignal，组件卸载即掐断在途请求，旧回包不再写状态。两个变体：
 * - useActionAbortSignal：复用同一控制器（未取消时），适合并行动作共用；
 * - useLatestAbortController：每次取新控制器并掐断上一轮，适合列表重拉。
 */
import { useCallback, useEffect, useRef } from 'react'

export function useActionAbortSignal(onUnmount?: () => void): () => AbortSignal {
  const ctrlRef = useRef<AbortController | null>(null)
  const onUnmountRef = useRef(onUnmount)
  onUnmountRef.current = onUnmount
  useEffect(() => () => { ctrlRef.current?.abort(); ctrlRef.current = null; onUnmountRef.current?.() }, [])
  return useCallback(() => {
    if (!ctrlRef.current || ctrlRef.current.signal.aborted) ctrlRef.current = new AbortController()
    return ctrlRef.current.signal
  }, [])
}

export function useLatestAbortController(): () => AbortController {
  const ctrlRef = useRef<AbortController | null>(null)
  useEffect(() => () => ctrlRef.current?.abort(), [])
  return useCallback(() => {
    ctrlRef.current?.abort()
    return (ctrlRef.current = new AbortController())
  }, [])
}
