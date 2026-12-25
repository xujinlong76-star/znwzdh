'use client'

import { useState } from 'react'
import { extractFaviconMonogram, getDeterministicGradient } from '@/components/site-favicon'
import type { SiteThumbnail } from '@/lib/site-thumbnails'
import { cn } from '@/lib/utils'

/** 卡片视觉缩略图（自 navigation-card.tsx 拆分，行数棘轮治理）。 */
export function CardThumbnailVisual({
  thumbnail,
  title,
  boxClassName,
  imgClassName,
  monogramClassName,
  imgWidth,
  imgHeight,
  noBackdrop = false,
}: {
  thumbnail: SiteThumbnail
  title: string
  boxClassName: string
  imgClassName: string
  monogramClassName: string
  imgWidth: number
  imgHeight: number
  noBackdrop?: boolean
}) {
  "use memo"
  const [imgFailed, setImgFailed] = useState(false)
  const [prevSrc, setPrevSrc] = useState(thumbnail.src)
  if (prevSrc !== thumbnail.src) {
    setPrevSrc(thumbnail.src)
    setImgFailed(false)
  }
  const gradient = getDeterministicGradient(title || 'navhub')
  const monogram = extractFaviconMonogram(title || '')
  const showBackdrop = !noBackdrop || imgFailed
  return (
    <div
      aria-hidden="true"
      className={cn('relative flex items-center justify-center overflow-hidden select-none', boxClassName)}
      style={showBackdrop ? { background: gradient.cssGradient } : undefined}
    >
      {!imgFailed ? (
        <img
          src={thumbnail.src}
          alt={title ? `${title} 图标` : '站点图标'}
          width={imgWidth}
          height={imgHeight}
          loading="lazy"
          decoding="async"
          draggable={false}
          className={cn('relative z-10', imgClassName)}
          onError={() => setImgFailed(true)}
        />
      ) : (
        <span
          className={cn('font-bold leading-none drop-shadow-xs', monogramClassName)}
          style={{ color: gradient.textColor }}
        >
          {monogram}
        </span>
      )}
    </div>
  )
}
