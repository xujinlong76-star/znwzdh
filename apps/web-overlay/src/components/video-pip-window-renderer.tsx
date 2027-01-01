'use client'

import React, { useState } from 'react'
import {
  isDocumentPipSupported,
  createDocumentPipController,
} from '@/lib/video-document-pip'
import { buildVideoPipContent } from '@/lib/video-pip-content'
import { Button } from '@/registry/new-york/ui/button'
import { PictureInPicture } from 'lucide-react'
import { toast } from 'sonner'

interface VideoPipWindowRendererProps {
  videoTitle: string
  currentSubtitle?: string
  lastCodeCommand?: string
}

/**
 * 视频画中画窗口渲染器：把字幕与代码命令渲染进 Document PiP 悬浮窗。
 * @param videoTitle 视频标题
 * @param currentSubtitle 当前字幕
 * @param lastCodeCommand 最新代码命令
 * @returns 画中画窗口渲染器
 */
export function VideoPipWindowRenderer({
  videoTitle,
  currentSubtitle,
  lastCodeCommand,
}: VideoPipWindowRendererProps) {
  const [, setIsPipOpen] = useState<boolean>(false)

  // 打开 Document PiP 悬浮窗：本组件没有视频元素引用，做不了标准 PiP/全屏降级，
  // 不支持时如实提示（旧文案谎称自动降级、实际直接 return，Safari/Firefox 必现）
  const handleLaunchDocumentPip = async () => {
    if (!isDocumentPipSupported()) {
      toast.error('当前浏览器不支持桌面伴学窗（Document Picture-in-Picture），请用 Chrome / Edge 打开')
      return
    }

    const controller = createDocumentPipController({ width: 440, height: 260 })
    const success = await controller.open((pipDoc) => {
      pipDoc.title = `⚡ ${videoTitle} - 悬浮伴学微窗`
      // 标题/字幕/命令行都是外部可控文本，构建收在 lib/video-pip-content.ts：
      // 那里全程 createElement + textContent，这段内容不进 HTML 解析器
      pipDoc.body.appendChild(buildVideoPipContent(pipDoc, { videoTitle, currentSubtitle, lastCodeCommand }))
    })

    setIsPipOpen(success)
    if (!success) {
      toast.error('桌面伴学窗打开失败，请重试')
    }
  }

  return (
    <Button
      variant="outline"
      size="sm"
      className="h-8 gap-1.5 text-xs"
      onClick={handleLaunchDocumentPip}
      title="弹出支持富文本字幕与一键代码复制的桌面画中画伴学悬浮窗"
    >
      <PictureInPicture className="w-3.5 h-3.5 text-sky-400" />
      <span>桌面伴学窗</span>
    </Button>
  )
}
