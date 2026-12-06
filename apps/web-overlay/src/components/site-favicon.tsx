'use client'

import React, { useState } from 'react'
import { cn } from '@/lib/utils'
import { isAllowedHost, parseSiteUrl } from '@/lib/safe-url'
import { isRemoteRawFavicon, isThirdPartyIcon } from '@/lib/site-icon-guards'

export interface SiteFaviconProps {
  title?: string
  url?: string
  icon?: string | null
  useDefaultIcon?: boolean
  className?: string
  /**
   * 首屏主图标（如详情页 64px 徽标）传 `true`：`loading="lazy"` 在视口内的图上
   * 仍会让浏览器推迟一次解码调度，而这张图常常就是该页的 LCP 元素。
   */
  eager?: boolean
  /**
   * 无图时首字母徽标的字号类（默认 text-xs=12px，配 24–28px 小盒）。
   * 32px 行卡图标盒传 text-sm=14px（同行设计 P0-5），避免大盒小字。
   */
  monogramSizeClassName?: string
  /**
   * 服务端预解析的品牌底块（data-loader 经 brand-icon-registry 解析后下发）。
   * 缺省时客户端按 URL 用 8 条兜底表解析（API 直喂表面无预解析字段时保底块）。
   */
  logoTile?: 'light' | 'dark' | null
}

/* P2-1：渐变色板 Token 化——from/to 只引 globals.css 的 --gradient-brand-*-from/to，
   hex 值只出现在 globals.css 的 Token 定义处，本文件无裸 hex。
   字色按组实测取优（同行设计 P0-5）：此前 16 组全用白字，亮渐变上最差仅 1.98:1；
   现 01–14 用深字 --color-on-gradient-dark、15/16 用白字 --color-on-gradient，
   16 组最差（from/to/中点取最小）均 ≥4.5:1（verify-logs/peer-design-1201/contrast-check.mjs 实测）。
   深色模式沿用同值（渐变底块浅深同色，字色对比度相同）。 */
export const PRESET_GRADIENTS = [
  { from: 'var(--gradient-brand-01-from)', to: 'var(--gradient-brand-01-to)', textColor: 'var(--color-on-gradient-dark)' }, // 蓝紫极光
  { from: 'var(--gradient-brand-02-from)', to: 'var(--gradient-brand-02-to)', textColor: 'var(--color-on-gradient-dark)' }, // 蔚蓝海流
  { from: 'var(--gradient-brand-03-from)', to: 'var(--gradient-brand-03-to)', textColor: 'var(--color-on-gradient-dark)' }, // 极光翡翠
  { from: 'var(--gradient-brand-04-from)', to: 'var(--gradient-brand-04-to)', textColor: 'var(--color-on-gradient-dark)' }, // 暖阳晚霞
  { from: 'var(--gradient-brand-05-from)', to: 'var(--gradient-brand-05-to)', textColor: 'var(--color-on-gradient-dark)' }, // 霓虹浆果
  { from: 'var(--gradient-brand-06-from)', to: 'var(--gradient-brand-06-to)', textColor: 'var(--color-on-gradient-dark)' }, // 赛博电光
  { from: 'var(--gradient-brand-07-from)', to: 'var(--gradient-brand-07-to)', textColor: 'var(--color-on-gradient-dark)' }, // 春晓青柠
  { from: 'var(--gradient-brand-08-from)', to: 'var(--gradient-brand-08-to)', textColor: 'var(--color-on-gradient-dark)' }, // 珊瑚朝霞
  { from: 'var(--gradient-brand-09-from)', to: 'var(--gradient-brand-09-to)', textColor: 'var(--color-on-gradient-dark)' }, // 幻境晶体
  { from: 'var(--gradient-brand-10-from)', to: 'var(--gradient-brand-10-to)', textColor: 'var(--color-on-gradient-dark)' }, // 深邃星空
  { from: 'var(--gradient-brand-11-from)', to: 'var(--gradient-brand-11-to)', textColor: 'var(--color-on-gradient-dark)' }, // 浅滩清波
  { from: 'var(--gradient-brand-12-from)', to: 'var(--gradient-brand-12-to)', textColor: 'var(--color-on-gradient-dark)' }, // 幻彩紫晶
  { from: 'var(--gradient-brand-13-from)', to: 'var(--gradient-brand-13-to)', textColor: 'var(--color-on-gradient-dark)' }, // 熔岩烈焰
  { from: 'var(--gradient-brand-14-from)', to: 'var(--gradient-brand-14-to)', textColor: 'var(--color-on-gradient-dark)' }, // 森林薄雾
  { from: 'var(--gradient-brand-15-from)', to: 'var(--gradient-brand-15-to)', textColor: 'var(--color-on-gradient)' }, // 钛金属辉光
  { from: 'var(--gradient-brand-16-from)', to: 'var(--gradient-brand-16-to)', textColor: 'var(--color-on-gradient)' }, // 极夜苍穹
] as const

// FNV-1a 哈希：算字符串的 32 位无符号哈希
export function fnv1aHash(str: string): number {
  let hash = 2166136261
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

// 按种子算确定性渐变：同一站点永远同一套配色
export function getDeterministicGradient(seed: string): {
  from: string
  to: string
  textColor: string
  angle: number
  cssGradient: string
} {
  const normalizedSeed = (seed || 'navhub').trim().toLowerCase()
  const hash = fnv1aHash(normalizedSeed)
  const paletteIndex = hash % PRESET_GRADIENTS.length
  const palette = PRESET_GRADIENTS[paletteIndex]!
  const angleSteps = [135, 45, 120, 160, 90]
  // 必须用无符号右移：hash 是 32 位无符号，`>>` 会先转成有符号，
  // hash ≥ 2^31 时变成负数，负索引取到 undefined，SSR 就渲染出
  // `linear-gradient(undefineddeg, …)` 这条无效 CSS，图标底色直接丢失。
  const angle = angleSteps[(hash >>> 4) % angleSteps.length]!

  return {
    from: palette.from,
    to: palette.to,
    textColor: palette.textColor,
    angle,
    cssGradient: `linear-gradient(${angle}deg, ${palette.from}, ${palette.to})`,
  }
}

// 从站点名称提首字字母：严格取标题首个有效汉字或英文字母，不从 URL 取
export function extractFaviconMonogram(title: string, _url?: string): string {
  const cleanTitle = (title || '').trim()
  if (cleanTitle) {
    // 严格从站点名称 (title) 提取第一个有效汉字或英文字母，严禁从 url hostname 提取
    const stripped = cleanTitle.replace(/^[\p{P}\p{S}\s]+/u, '')
    if (stripped.length > 0) {
      const char = stripped[0]!
      if (/[\u4e00-\u9fa5]/.test(char)) return char
      if (/[a-zA-Z0-9]/.test(char)) return char.toUpperCase()
    }
  }

  return '山'
}

export { isRemoteRawFavicon } from '@/lib/site-icon-guards'

/**
 * 客户端图标解析（2026-12-07 §2.1 下沉后）：品牌映射表与标题规则已迁
 * lib/server/brand-icon-registry.ts，由 data-loader 在数据装配期预解析
 * 为 /brand-icons/… 路径下发；客户端只做守卫校验——合法自定义图标
 * （含服务端预解析的品牌路径）直通，第三方图标服务与远端盲猜
 * favicon 探测地址拦截后返回 ''，由组件回落 /api/hub/assets/icon
 * 同源代理兜底。完整解析语义（品牌表/标题规则/GitHub 头像）见
 * 注册表 resolveSiteIcon，iconbatch 测试断言已改指注册表。
 */
const RESOLVED_ICON_CACHE = new Map<string, string>()

// 解析站点图标（客户端守卫版）：合法自定义图标直通，其余返回 '' 走代理兜底
export function resolveSiteIcon(
  url?: string,
  title?: string,
  customIcon?: string | null
): string {
  const cacheKey = `${url ?? ''}\0${title ?? ''}\0${customIcon ?? ''}`
  const cached = RESOLVED_ICON_CACHE.get(cacheKey)
  if (cached !== undefined) return cached
  const resolved = resolveSiteIconClient(customIcon)
  if (RESOLVED_ICON_CACHE.size < 4096) {
    RESOLVED_ICON_CACHE.set(cacheKey, resolved)
  }
  return resolved
}

function resolveSiteIconClient(customIcon?: string | null): string {
  if (
    customIcon &&
    typeof customIcon === 'string' &&
    customIcon.trim().length > 0 &&
    !isThirdPartyIcon(customIcon.trim()) &&
    !isRemoteRawFavicon(customIcon.trim())
  ) {
    return customIcon.trim()
  }
  return ''
}

/**
 * 品牌底块客户端兜底表：与服务端注册表 LOGO_TILE_MAP 同源的 8 条
 * （改动须同步 lib/server/brand-icon-registry.ts，守卫测试逐键比对）。
 * 导航数据经 data-loader 预解析后以 logoTile prop 下发，本表只服务
 * API 直喂表面（搜索/相似/收藏等无预解析字段的数据）。
 */
const CLIENT_LOGO_TILE_FALLBACK: Record<string, 'light' | 'dark'> = {
  'ollama.com': 'light',
  'sourcehut.org': 'light',
  'notion.com': 'light',
  'radix-ui.com': 'light',
  'tianyin.163.com': 'light',
  'haiper.ai': 'dark',
  'geekpark.net': 'light',
  'cnki.net': 'dark',
}

/** 底块 class：主题无关固定底色 + 与 Cursor 芯片同款的内边距、描边与圆角。 */
export const LOGO_TILE_CLASSES: Record<'light' | 'dark', string> = {
  light: 'bg-white p-0.5 border border-border/30 rounded-xs',
  dark: 'bg-neutral-900 p-0.5 border border-border/30 rounded-xs',
}

// 按 URL 解析品牌色块（客户端兜底）：O(labels) 逐级剥离查表，解析失败或无匹配返回 null
export function resolveLogoTile(url?: string): 'light' | 'dark' | null {
  if (!url || typeof url !== 'string') return null
  try {
    const parsed = parseSiteUrl(url.trim())
    if (!parsed) return null
    let hostname = parsed.hostname.toLowerCase()
    if (hostname.startsWith('www.')) {
      hostname = hostname.slice(4)
    }
    let candidate = hostname
    for (;;) {
      const hit = CLIENT_LOGO_TILE_FALLBACK[candidate]
      if (hit !== undefined) return hit
      const dot = candidate.indexOf('.')
      if (dot < 0) return null
      candidate = candidate.slice(dot + 1)
    }
  } catch {
    return null
  }
}

/**
 * 记录加载失败过的图标地址，避免同一会话里反复发起失效请求。
 *
 * 带 TTL：瞬时网络抖动 / 代理冷启动失败不能把一个站点**永久**钉死成字母徽标。
 * 之前用 Set 不过期，一次失败后该 URL 在本页生命周期内再也不会重试，
 * 正是「高频工具长期显示纯字母色块」的隐藏成因之一。
 */
const FAILED_FAVICON_TTL_MS = 5 * 60 * 1000
const failedFaviconCache = new Map<string, number>()

// 判断图标是否已知加载失败：过期后清除记录，允许重试
export function isKnownBadIcon(src: string): boolean {
  const failedAt = failedFaviconCache.get(src)
  if (failedAt === undefined) return false
  if (Date.now() - failedAt > FAILED_FAVICON_TTL_MS) {
    failedFaviconCache.delete(src)
    return false
  }
  return true
}

// 记图标加载失败：记入失败缓存，带时间戳
export function markIconFailed(src: string): void {
  failedFaviconCache.set(src, Date.now())
}

/**
 * 站点图标：优先真实图标，失败时按标题首字渲染字母占位。
 * @param title 站点标题
 * @param url 站点地址
 * @param icon 自定义图标
 * @param useDefaultIcon 是否用默认图标
 * @param className 追加类名
 * @param eager 是否立即加载
 * @param monogramSizeClassName 字母占位字号类名
 * @returns 站点图标
 */
export const SiteFavicon = React.memo(function SiteFavicon({
  title = '',
  url,
  icon,
  useDefaultIcon = false,
  className = 'w-full h-full object-contain',
  eager = false,
  monogramSizeClassName = 'text-xs',
  logoTile: logoTileProp,
}: SiteFaviconProps) {
  "use memo"
  const [imgError, setImgError] = useState(false)
  const [imgLoaded, setImgLoaded] = useState(false)
  const imgRef = React.useRef<HTMLImageElement | null>(null)

  // 1. 综合计算有效图标地址
  let effectiveIcon = resolveSiteIcon(url, title, icon)
  if (!effectiveIcon && url && (url.startsWith('http://') || url.startsWith('https://'))) {
    // 图标代理端点由中枢提供（apps/api/src/routes/assets.ts）
    // 通过 /api/hub 隧道代理，已在网关清单中登记为 public
    effectiveIcon = `/api/hub/assets/icon?url=${encodeURIComponent(url)}${title ? `&title=${encodeURIComponent(title)}` : ''}`
  }

  // 当有效图标地址变化时重置状态（不仅仅跟踪 icon，防止同位切换 url/title 时沿用旧的 imgLoaded）
  // 用 state 存上一次 effectiveIcon（渲染期调整 state 模式）而非 ref：
  // 渲染期写 ref 会让 React Compiler 对本组件 bailout（2026-12-04 第二批改写，行为等价）。
  const [prevEffectiveIcon, setPrevEffectiveIcon] = useState(effectiveIcon)
  if (prevEffectiveIcon !== effectiveIcon) {
    setPrevEffectiveIcon(effectiveIcon)
    setImgError(false)
    setImgLoaded(false)
  }

  // 特殊站点图标自愈：部分站点原生返回纯白/透明矢量图，在浅色底色下对比度不足（如 Cursor 官网透明白立方体）
  //
  // 2026-11-21 修 CodeQL #140：原判定是 url.toLowerCase().includes('cursor.com')，
  // 属**子串匹配**——https://evil.com/?cursor.com 与 https://cursor.com.evil.com/
  // 都会命中，等于让任意站点冒充 Cursor 拿到它的图标自愈逻辑（可被用来做
  // 视觉仿冒/钓鱼页的图标伪装）。改为标准 URL 解析 + hostname 严格比对。
  const isCursorSite = Boolean(
    (title && title.toLowerCase().includes('cursor')) ||
    (url && isAllowedHost(url, ['cursor.com']))
  )

  // 深色底块统一处理：黑标/黑字标给浅色块、白字标给深色块（LOGO_TILE_MAP）；
  // 与 Cursor 芯片互斥——cursor.com 不在 map 里，tile 优先于芯片。
  const logoTile = logoTileProp ?? resolveLogoTile(url)

  // 宽版 logo（中央气象台 255x65、国家哲学 385x56）：横长条在方形卡片里
  // object-contain 后上下留空已够、左右贴边，img 级统一加 p-1 免得贴边；
  // nmc 自带浅色底，深色卡上会露白矩形是已知特性，只加 p-1、不加深色底块。
  const isWideLogoSite =
    effectiveIcon === '/brand-icons/nmc.png' || effectiveIcon === '/brand-icons/ncpssd.png'

  const monogram = extractFaviconMonogram(title, url)
  const gradient = getDeterministicGradient(title || url || 'navhub')
  const shouldRenderImg = !useDefaultIcon && !imgError && Boolean(effectiveIcon) && !isKnownBadIcon(effectiveIcon)

  // 水合与缓存即时感知：若图片已由浏览器完成解码（或来自本地/HTTP缓存），立即置为已加载，防止依赖 onLoad 漏触发
  // React Compiler 第二批：原 useCallback([]) 由 Compiler 自动等价 memo 化，故删除手写版。
  const handleImgRef = (node: HTMLImageElement | null) => {
    imgRef.current = node
    if (node && node.complete) {
      if (node.naturalWidth > 1) {
        setImgLoaded(true)
      } else if (node.naturalWidth === 1 || node.naturalWidth === 0) {
        // 尚未开始加载或空像素，等待 onLoad/onError
      }
    }
  }

  // 2. 双层渲染架构 (Dual-Layer Architecture)：
  // 底层（Layer 1）：确定性彩色首字母/汉字徽标，常驻存在，零延迟、零灰块
  // 顶层（Layer 2）：真实图片图标，未解码/加载前透明，成功加载后平滑淡入（透明矢量图不透底）
  return (
    <div
      className={cn('relative w-full h-full flex items-center justify-center overflow-hidden rounded-xs select-none', className)}
      title={title}
      aria-label={title ? `${title} 图标` : '站点图标'}
    >
      {/* 底层（Layer 1）：图片未加载完成或加载失败时立即呈现确定性彩色首字母徽标，杜绝空白占位；真实图标就绪后卸载以防透明图透底 */}
      {(!shouldRenderImg || !imgLoaded) && (
        <div
          className={cn('absolute inset-0 flex items-center justify-center font-bold rounded-xs shadow-[inset_0_1px_1px_rgba(255,255,255,0.4),0_1px_2px_rgba(0,0,0,0.15)] ring-1 ring-white/20 dark:ring-white/10', monogramSizeClassName)}
          style={{
            background: gradient.cssGradient,
            color: gradient.textColor,
          }}
        >
          <span className="leading-none font-semibold tracking-wider drop-shadow-xs select-none">{monogram}</span>
        </div>
      )}
      {/* 顶层（Layer 2）：真实站点图标，解码完成后平滑显现 */}
      {shouldRenderImg && (
        <img
          ref={handleImgRef}
          src={effectiveIcon}
          alt={title ? `${title} 图标` : '站点图标'}
          className={cn(
            'relative z-10 w-full h-full object-contain transition-opacity duration-150',
            imgLoaded ? 'opacity-100' : 'opacity-0',
            logoTile
              ? LOGO_TILE_CLASSES[logoTile]
              : isCursorSite
                ? 'bg-muted/40 dark:bg-muted/20 rounded-xs p-0.5 border border-border/30'
                : undefined,
            isWideLogoSite && 'p-1'
          )}
          loading={eager ? 'eager' : 'lazy'}
          fetchPriority={eager ? 'high' : 'low'}
          decoding="async"
          width={24}
          height={24}
          onError={() => {
            markIconFailed(effectiveIcon)
            setImgError(true)
          }}
          onLoad={(e) => {
            if (
              e.currentTarget.complete &&
              (e.currentTarget.naturalWidth <= 1 ||
                (e.currentTarget.naturalWidth === 16 &&
                  e.currentTarget.naturalHeight === 16 &&
                  // 同理：includes 会被 https://evil.com/?google.com/s2/favicons 骗过，
                  // 改为按 hostname 判断图标是否来自 Google favicon 服务。
                  isAllowedHost(effectiveIcon, ['google.com', 'gstatic.com'])))
            ) {
              markIconFailed(effectiveIcon)
              setImgError(true)
            } else if (e.currentTarget.naturalWidth > 1) {
              setImgLoaded(true)
            }
          }}
        />
      )}
    </div>
  )
})
