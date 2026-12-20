'use client'

/**
 * 详情页站点截图槽（U-5）。
 *
 * 契约与 #308 决策五件套的截图槽同口径：screenshotKey 是站内路径
 * （/api/assets/screenshots/…）或完整 http(s) URL 时渲染真图；
 * 其余一律真实占位（站点图标 +「暂无截图」），不拿占位图冒充截图。
 * 采集管线（screenshot_capture 任务 + scripts/screenshot-capture.mjs）
 * 逐步回填后，占位会逐站变成真图。
 */
import { ImageOff } from 'lucide-react'
import { SiteFavicon } from '@/components/site-favicon'

/** screenshotKey → 可渲染的 img src；不合规（空/相对路径/非 http）回 null 走占位 */
export function screenshotSrc(key: string | null | undefined): string | null {
  if (!key) return null
  const v = key.trim()
  if (/^https?:\/\//i.test(v) || v.startsWith('/')) return v
  return null
}

export function SiteScreenshot({
  title,
  url,
  iconKey,
  screenshotKey,
}: {
  title: string
  url: string
  iconKey?: string | null
  screenshotKey?: string | null
}) {
  const shot = screenshotSrc(screenshotKey)
  return (
    <figure
      data-site-screenshot=""
      data-visual-role="screenshot"
      aria-label={shot ? `${title} 界面截图` : `${title} 暂无截图`}
      className={
        shot
          ? 'relative overflow-hidden rounded-none border border-border/60 bg-background/60 aspect-[16/10] max-h-[320px] w-full'
          : 'relative overflow-hidden rounded-none border border-border/70 bg-muted/30 px-4 py-3.5 w-full'
      }
    >
      {shot ? (
        // 站点截图资产为站内静态图，不走优化器以免改写真实截图
        <img
          src={shot}
          alt={`${title} 界面截图`}
          className="absolute inset-0 w-full h-full object-cover object-top"
          loading="lazy"
        />
      ) : (
        <div className="flex items-center justify-between gap-3 text-muted-foreground">
          <div className="flex items-center gap-3 min-w-0">
            <span data-site-icon-frame="" className="w-10 h-10 shrink-0 rounded-none bg-card border border-border/70 p-1 flex items-center justify-center overflow-hidden">
              <SiteFavicon title={title} url={url} icon={iconKey ?? undefined} />
            </span>
            <div className="min-w-0">
              <p className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                <ImageOff className="w-3.5 h-3.5 text-muted-foreground shrink-0" aria-hidden />
                <span>暂无截图</span>
              </p>
              <p className="text-[11px] text-muted-foreground truncate">{url}</p>
            </div>
          </div>
          <span className="hidden sm:inline-block shrink-0 text-[11px] text-muted-foreground">
            截图同步后展示
          </span>
        </div>
      )}
    </figure>
  )
}
