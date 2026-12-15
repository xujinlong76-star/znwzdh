'use client'
/**
 * 短剧热榜 DIY 显式开启状态（2026-11-22）。
 * 默认关：短剧只在该分类上下文出现，不占全局首屏。
 * 存储读写失败一律按关处理（隐私模式不炸页）。
 */
import { useEffect, useState } from 'react'
import { readDramaHotlistOptIn, DRAMA_OPT_IN_STORAGE_KEY } from '@/lib/modular/workspace-presets'
import { getBrowserStorage, onStorageChange } from '@/lib/browser-storage'


/**
 * 读短剧热榜加入开关：存于 localStorage，监听 storage 与自定义事件跨组件同步。
 * @returns 是否已加入短剧热榜
 */
export function useDramaHotlistOptIn(): boolean {
  const [optIn, setOptIn] = useState(false)

  useEffect(() => {
    try {
      setOptIn(readDramaHotlistOptIn(getBrowserStorage()))
    } catch {
      setOptIn(false)
    }
    // 响应 DIY 面板在另一个组件里改同一开关
    const sync = () => {
      try {
        setOptIn(readDramaHotlistOptIn(getBrowserStorage()))
      } catch {
        setOptIn(false)
      }
    }
    const offStorageChange = onStorageChange(sync)
    window.addEventListener(DRAMA_OPT_IN_STORAGE_KEY + ':changed', sync)
    return () => {
      offStorageChange()
      window.removeEventListener(DRAMA_OPT_IN_STORAGE_KEY + ':changed', sync)
    }
  }, [])

  return optIn
}
