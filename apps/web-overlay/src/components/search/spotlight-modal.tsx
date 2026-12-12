'use client'

/**
 * SpotlightModal (Omnibar Pro) —— 全局超级搜索与命令控制台（壳）。
 *
 * 状态与副作用在 hooks/use-spotlight-controller.ts，呈现子组件在
 * search/spotlight-presentation.tsx；本壳只负责组合两者。检索状态机走
 * 共享无头引擎 useUnifiedOmnibar（与内联面板同一份实现）。
 */

import { useSpotlightController, type SpotlightModalProps } from '@/hooks/use-spotlight-controller'
import {
  SpotlightAiPanel,
  SpotlightCommandList,
  SpotlightFooter,
  SpotlightHeader,
  SpotlightOnDemandModals,
  SpotlightSearchContent,
} from './spotlight-presentation'

/**
 * 超级搜索弹窗（超级控制台）：全局搜索与系统指令入口；Ctrl/⌘+K 聚焦顶栏搜索框，Ctrl/⌘+Shift+K 或 / 呼出。
 * @param initialOpen 初始是否打开
 * @param siteLinkTarget 站点链接打开方式
 * @returns 超级搜索弹窗
 */
export function SpotlightModal(props: SpotlightModalProps = {}) {
  const c = useSpotlightController(props)
  const { open, containerProps, scrimProps, handleKeyDown, listRef } = c
  return (
    <>
      {open && (
        <div className="fixed inset-0 z-50 flex items-start justify-center pt-[max(env(safe-area-inset-top,0px),0.5rem)] sm:pt-[10vh] px-2 sm:px-4 pb-[max(env(safe-area-inset-bottom,0px),0.5rem)] animate-in fade-in-0 duration-150">
          {/* 遮罩是面板的兄弟节点而不是包裹层：包裹层带 aria-hidden 会让读屏把对话框一起跳过 */}
          <div {...scrimProps} className="absolute inset-0 bg-background/80 backdrop-blur-md" />
          <div
            {...containerProps}
            className="relative z-10 w-full max-w-2xl bg-card/95 border border-border/80 shadow-2xl rounded-2xl overflow-hidden glass-surface flex flex-col max-h-[88dvh] sm:max-h-[75vh] outline-none"
            onKeyDown={handleKeyDown}
          >
            <SpotlightHeader c={c} />
            {/* 核心内容区 */}
            {/* 底部留白 pb-2：最后一行不被弹窗底边截断（2026-11-20 搜索修复） */}
            <div ref={listRef} className="overflow-y-auto p-2 pb-3 space-y-2 flex-1">
              <SpotlightCommandList c={c} />
              <SpotlightAiPanel c={c} />
              <SpotlightSearchContent c={c} />
            </div>
            <SpotlightFooter c={c} />
          </div>
        </div>
      )}

      <SpotlightOnDemandModals c={c} />
    </>
  )
}
