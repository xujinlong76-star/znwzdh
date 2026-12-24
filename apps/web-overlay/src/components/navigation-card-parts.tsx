'use client'

/**
 * 导航卡片子件：视觉缩略图、健康徽标与「只看失效」开关
 * （从 navigation-card.tsx 拆出，文件行数棘轮真实拆分；逻辑原样移动）。
 */
import { useState } from 'react'
import type { NavigationSubItem } from '@/types/navigation'
import { extractFaviconMonogram, getDeterministicGradient } from '@/components/site-favicon'
import type { SiteThumbnail } from '@/lib/site-thumbnails'
import { cn } from '@/lib/utils'
import { buildDeadLinkWaybackUrl } from '@/lib/dead-link'
import { healthDotClass, siteHealthTitle, type SiteHealthState } from '@/lib/site-health'

/**
 * 视觉缩略图（P1 #9：视觉卡片——缩略图一半）。
 *
 * 只渲染解析器已经确认的真实图片（品牌图标 / 自定义 icon / favicon 代理，
 * 见 lib/site-thumbnails.ts），不编造、不接截图服务。盒子尺寸由调用方
 * 固定（横幅 h-28 / 标准卡大图标 w-12 h-12），图片懒加载、加载失败时
 * 回落为与图标管线同款的确定性渐变首字母徽标——盒子尺寸不变，所以
 * 图片无论成功、失败还是还在加载，卡片都不会发生布局偏移。
 * 图片对读屏是装饰性的（标题已是链接文本），外层 aria-hidden 不进读屏；
 * alt 仍写真实站点名（与 SiteFavicon 同口径），服务图片搜索——此前
 * alt="" 致首页 32/40 张品牌图标图无文本信号（SEO 审计 2026-12-24）。
 */
export function CardThumbnailVisual({
  thumbnail,
  title,
  boxClassName,
  imgClassName,
  monogramClassName,
  // P2-11：与 imgClassName 的 CSS 显示尺寸一致（rich 56 / 默认 36），让 <img>
  // 自带宽高、盒子尺寸不依赖父级 class；object-contain 下图片按原比例缩放，
  // 宽高属性只定纵横比预留、不拉伸图片。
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
  // 与 SiteFavicon 同款的换源复位：同一位置复用给另一站点时，
  // 旧图的失败态不能把新图也钉死成首字母徽标。
  // 用 state 存上一次 src（React 官方「渲染期调整 state」模式）而非 ref：
  // 渲染期写 ref 会让 React Compiler 对本组件 bailout（2026-12-04 试点改写，
  // 行为等价：setImgFailed(false) 在已为 false 时为无操作）。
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

/**
 * 健康徽标（03 §4.2：与速览弹窗同款式——圆点 + 文案）。
 *
 * 渲染用 `siteHealthState()` 的分级（不用旧二元口径）；`state` 为 null
 * （未巡检）时调用方不渲染本组件——徽标只在有巡检事实时出现，不占位、
 * 不写“检测中”。徽标是纯展示信息，不做成按钮；`title` 悬停是补充信息，
 * 种类文案本身已在可见文本里（§7）。零新增请求：health 随分片静态下发。
 *
 * 2026-11-25 UI 评审 P1-4：① 圆点配色走 healthDotClass() 的 Token
 * （bg-success / bg-pinned / bg-destructive），不再用 raw emerald/amber/rose；
 * ② 静态快照不再 animate-pulse（脉动暗示实时监控，数据其实随分片下发）；
 * ③ 延迟数字不再进徽标正文（可访问 7035ms 与绿灯并列是矛盾信号），
 * 完整「HTTP code · latency · 巡检日期」留在 title；>1s 延迟由文案分档
 * （响应较慢/缓慢）并转琥珀警示档，详见 site-health.ts。
 *
 * “看存档”只在疑似失效 / 已失效时出现：卡片没有 `createdAt`（导航 JSON
 * 无此字段），一律用 `*` 回落（最新快照），`title` 写明“查看最近存档快照”，
 * 不编一个假时间戳（§4.3）。徽标本体留在 pointer-events-none 的内容层里
 * （点徽标仍是点卡片、打开原站），只有“看存档”链接本身可点。
 */
export function CardHealthBadge({
  href,
  health,
  state,
}: {
  href: string
  health: NavigationSubItem['health']
  state: SiteHealthState
}) {
  "use memo"
  const title = siteHealthTitle(health)
  const showArchive = state.state === 'dead' || state.state === 'suspect-soft404'
  return (
    <span
      // nav-site-health-badge：展示分层窄容器规则的钩子（<640px 容器内只留圆点，
      // 藏文案与存档链，见 display-mode.css @container 块）。
      className="nav-site-health-badge inline-flex shrink-0 items-center gap-1 font-mono text-[11px] text-muted-foreground"
      title={title ?? undefined}
    >
      <span aria-hidden="true" className={cn('h-2 w-2 rounded-full', healthDotClass(state))} />
      <span className="nav-site-health-label">{state.label}</span>
      {showArchive && (
        <a
          href={buildDeadLinkWaybackUrl(href)}
          target="_blank"
          rel="noopener noreferrer nofollow"
          title="查看最近存档快照"
          className="nav-site-health-archive pointer-events-auto underline underline-offset-2 hover:text-foreground"
        >
          看存档
        </a>
      )}
    </span>
  )
}

/**
 * 「只看失效」开关（03 §7，show-failing-only）：默认关闭，只在用户主动
 * 打开时生效；开关状态不进 URL、不持久化（纯视图筛选，刷新即复位）。
 * 列表方持有 `checked` 状态、把 `showFailingOnly` 透传给每张卡片；
 * 开关打开且无失败时，列表方显示空态文案 `ALL_SITES_ACCESSIBLE_EMPTY_TEXT`。
 */
export function FailingOnlyToggle({
  checked,
  onChange,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  "use memo"
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label="只看失效站点"
      title="只显示巡检异常的站点"
      onClick={() => onChange(!checked)}
      className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-background/60 px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground"
    >
      <span
        aria-hidden="true"
        className={cn('h-2 w-2 rounded-full', checked ? 'bg-rose-500' : 'bg-muted-foreground/50')}
      />
      <span>只看失效</span>
    </button>
  )
}

/** 「只看失效」开关打开且无失败时的空态文案（03 §7）。 */
export const ALL_SITES_ACCESSIBLE_EMPTY_TEXT = '全部站点均可访问'
