'use client'

import dynamic from 'next/dynamic'
import { useEffect, useState } from 'react'
import { spotlightModalHotkeyMatches, topSearchHotkeyMatches, useSpotlightShortcutMode } from '@/lib/user-preferences'
import {
  OPEN_SPOTLIGHT_EVENT,
  OPEN_UNIFIED_SEARCH_EVENT,
  type UnifiedSearchEventDetail,
  type UnifiedSearchMode,
} from '@/lib/search/unified-search-events'

const SpotlightModal = dynamic(
  () => import('@/components/search/spotlight-modal').then((m) => m.SpotlightModal),
  { ssr: false },
)

/**
 * 冷启动聚焦兜底（2026-11-26）：[data-search-input] 出现时立即聚焦，最多等 5 秒。
 *
 * 为什么不能只靠派发 navhub:focus-search：该事件在全仓的唯一监听者就是
 * SearchPalette 自身（search-palette.tsx）——面板 chunk 还没加载完、组件尚未挂载时，
 * 事件根本没有人收，1ae83668 的「派发事件让面板挂载」在真正冷启动的那一拍是空操作
 * （面板挂载后 input 必然已在 DOM，网守早走了直接聚焦分支，事件派不上用场）。
 * 面板是 dynamic(ssr:false) 且在顶栏里常渲染，chunk 加载已在进行中——这里只需等
 * input 出现再聚焦，不用、也不应再触发一次挂载。
 */
export function focusSearchInputWhenReady() {
  // 尝试聚焦顶栏搜索框：仅当焦点**真的落进**该 input 才算成功。
  // input 已在 DOM 不等于 focus() 生效——懒挂载面板首帧可能把 input
  // 挂在尚未可见的容器里（focus() 对不可见元素静默无效），或 input
  // 在聚焦后被面板重渲染换掉（新节点接管、焦点回落 body）；两种情况
  // 旧实现都会误报成功并停掉观察者，焦点再也回不来（2026-12-09
  // #581 分片 4/4 mobile-narrow 实证的竞态面之一）。
  const tryFocus = () => {
    const input = document.querySelector<HTMLInputElement>('[data-search-input]')
    if (!input) return false
    input.focus()
    if (document.activeElement !== input) return false
    input.select()
    return true
  }
  // 落点恢复（2026-12-10 #581）：聚焦成功不等于窗口内一直稳——input
  // 被面板重渲染换成新节点时焦点回落 body，若成功即 cleanup 停掉观察者
  // 就再也回不来（上一轮只验了「focus() 是否真的落点」，没覆盖落点后
  // 换节点这一半竞态）。窗口内持续守落点：仅当「落点过的 input 被换成
  // 新节点且焦点回落 body」时才重新聚焦新节点；焦点移到其他元素（用户
  // Tab/点击主动离开）、同一节点上焦点回落 body（用户点空白离开）或
  // input 整体消失时立即收工，绝不跟用户抢焦点。窗口上限仍是 AC-2.1
  // 的 5000ms（SPEC B-4 源码层护栏），加固靠窗口内重试，不靠拉长窗口；
  // chunk 加载超过 5s 本身即契约未达，e2e 侧以宽超时 + 重跑新窗口覆盖。
  let landedInput: HTMLInputElement | null = null
  const recoverFocus = () => {
    const input = document.querySelector<HTMLInputElement>('[data-search-input]')
    const active = document.activeElement
    if (input && active === input) {
      landedInput = input
      return true
    }
    if (landedInput) {
      const replaced = input !== null && input !== landedInput
      if (!replaced || (active !== null && active !== document.body)) {
        cleanup()
        return true
      }
    }
    if (tryFocus()) {
      landedInput = document.querySelector<HTMLInputElement>('[data-search-input]')
      return true
    }
    return false
  }
  const observer = new MutationObserver(() => {
    recoverFocus()
  })
  // 顶栏懒挂载监听者（LazySearchPalette / 移动搜索行）可能还没注册：
  // 首发 focus-search 若落在监听注册之前会被静默丢弃，input 永远不出现、
  // 观察者只能干等超时。等待期间周期性重发挂载事件，直到 input 出现
  // 或窗口结束（round9 CI 实证：网守已 preventDefault 但输入框恒不挂载）。
  // 焦点被后续渲染夺走时 DOM 未必再变（移动搜索行展开是 class 变化、
  // 观察者只看 childList 不触发），所以间隔里同时重试聚焦本身，
  // 不只重发事件——5000ms 窗口内 250ms 一档共约 20 次重试。
  const redispatch = window.setInterval(() => {
    if (recoverFocus()) return
    window.dispatchEvent(new CustomEvent('navhub:focus-search'))
  }, 250)
  const cleanup = () => {
    observer.disconnect()
    window.clearInterval(redispatch)
  }
  observer.observe(document.body, { childList: true, subtree: true })
  recoverFocus()
  window.setTimeout(cleanup, 5000)
}

/**
 * Spotlight 首屏网守（P1-3）。
 *
 * Spotlight 自身约 45 KB，并且要常驻监听呼出键才能在任意页面唤起。
 * 首屏只挂这个几十行的网守：第一次快捷键或 open-spotlight 事件才加载实现；
 * 实现挂载后由它自己接管后续快捷键与事件，网守随即卸载监听。
 *
 * 呼出键取用户中心的「搜索快捷键」偏好：写死 ⌘K 会让选了「仅 /」的用户
 * 无论怎么按都呼不出（该设置此前在全仓没有任何消费者）。
 */
export function GlobalSpotlightGateway({
  siteLinkTarget,
}: {
  siteLinkTarget?: string | null
} = {}) {
  const [mounted, setMounted] = useState(false)
  const [initialDetail, setInitialDetail] = useState<UnifiedSearchEventDetail>({})
  const shortcutMode = useSpotlightShortcutMode()

  useEffect(() => {
    if (mounted) return
    // 打开统一搜索弹窗（兼容旧 open-spotlight 与新 open-unified-search）
    const open = (e?: Event) => {
      const detail = (e as CustomEvent<UnifiedSearchEventDetail> | undefined)?.detail
      if (detail) setInitialDetail(detail)
      setMounted(true)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (topSearchHotkeyMatches(e, shortcutMode)) {
        const input = document.querySelector<HTMLInputElement>('[data-search-input]')
        if (input) {
          e.preventDefault()
          input.focus()
          input.select()
        } else {
          e.preventDefault()
          window.dispatchEvent(new CustomEvent('navhub:focus-search'))
          focusSearchInputWhenReady()
        }
        return
      }
      if (spotlightModalHotkeyMatches(e, shortcutMode)) {
        e.preventDefault()
        setInitialDetail({ mode: 'all' })
        setMounted(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener(OPEN_UNIFIED_SEARCH_EVENT, open)
    window.addEventListener(OPEN_SPOTLIGHT_EVENT, open)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener(OPEN_UNIFIED_SEARCH_EVENT, open)
      window.removeEventListener(OPEN_SPOTLIGHT_EVENT, open)
    }
  }, [mounted, shortcutMode])

  const initialMode: UnifiedSearchMode = initialDetail.mode ?? 'all'
  return mounted ? (
    <SpotlightModal
      initialOpen
      initialMode={initialMode}
      initialQuery={initialDetail.query}
      sceneTrigger={initialDetail.sceneTrigger}
      siteLinkTarget={siteLinkTarget}
    />
  ) : null
}
