/**
 * CSP 策略构建器（§6.1 nonce 路线与构建期策略的共同事实源）。
 *
 * 两条下发路径共用同一份指令清单，区别只在 script-src 的信任机制：
 *  - 构建期路径（next.config.js headers()）：script-src 保留 'unsafe-inline'
 *    过渡档（首屏预涂脚本与 Next 动态内联脚本靠它放行）；
 *  - nonce 路径（proxy.ts 按请求生成 nonce）：script-src 改为
 *    'self' + 'nonce-…' + 预绘脚本哈希，去掉 'unsafe-inline'——注入的
 *    内联脚本没有 nonce 就会被拦，这才是 CSP 防 XSS 的实际收益。
 *    不用 'strict-dynamic'：2026-12-07 enforce 实测证伪——PPR 预渲染
 *    静态壳里的框架 chunk <script src> 在构建期写死、拿不到每请求
 *    nonce，strict-dynamic 使 'self' 对脚本失效，全站 chunk 被拦
 *    （collect-prod-enforce2/3：298 次 CSP 拦截、水合失效）。'self'
 *    放行同源构建产物，nonce+哈希管内联脚本，是 PPR 兼容的等价收紧。
 *
 * next.config.js 是 CJS 构建期文件、无法 import 本模块，故其指令清单与
 * 本模块逐字同源由 test/security-headers.test.ts 的同源断言守卫，
 * 改任何一处指令必须两边同批改（守卫会红）。
 *
 * 指令取舍依据（2026-12-07 评估 + 本线实测加载面）：
 *  - media-src 'self' https: blob:：video-bilibili-hd-player 的 direct
 *    阶段用外部 https streamUrl 直链播放，缺 media-src 时回落
 *    default-src 'self' 会全拦；blob: 覆盖 createObjectURL 媒体路径。
 *  - frame-src 'self' https:：站点预览/iframe 小组件嵌入任意 https 站点
 *    （域名不可枚举，W3 结论）；'self' 放行同源 iframe。http iframe
 *    由 upgrade-insecure-requests 升级到 https，http-only 站点预览
 *    在 enforce 下降级（site-peek 本就有失败兜底），不为 http 开口子。
 *  - img-src 含 blob:：marketplace 详情校验允许 blob: 预览图。
 *  - script-src 含 GA 精确域名：GA 外链脚本 enforce 下须可加载；
 *    只加精确域名，绝不加 https: 通配。
 *  - script-src 含 YouTube 精确域名（2026-12-18 播放器 unavailable
 *    根因）：/videos 播放器走 IFrame API，动态插入
 *    https://www.youtube.com/iframe_api 脚本；未放行时脚本被 CSP
 *    拦下、YouTube 视频恒不可播。只加 www.youtube.com 精确域名。
 *  - connect-src：同源 API/SSE + GA（googletagmanager 下发、google-analytics
 *    与 region1 区域端点收 beacon）+ PostHog 成长埋点直发端点。
 *    PostHog 端点与 NEXT_PUBLIC_POSTHOG_HOST 同源（构建期注入同一 env），
 *    非法值回落默认端点，绝不把任意字符串拼进策略。
 *  - style 拆分：style-src-elem 保留 'unsafe-inline'（组件库运行时注入
 *    <style>，如 chart.tsx；样式注入的 XSS 面远小于脚本，且 Next/CSS
 *    运行时注入无法逐个挂 nonce），style-src-attr 单独成策（React 行内
 *    style 属性，nonce 机制管不到属性）。style-src 本体保留作不支持
 *    elem/attr 拆分的旧浏览器回落。
 *  - worker-src 'self'：PWA 同源 /sw.js；无 blob worker 实测需求，
 *    引入时再加 blob: 并写明理由。
 *  - manifest-src 'self'：/manifest.webmanifest 同源生成。
 */

import { PREPAINT_SCRIPT_HASHES } from './csp-script-hashes'

export type CspMode = 'enforce' | 'report-only' | 'off'

export interface CspPolicyOptions {
  /** PostHog 直发端点（NEXT_PUBLIC_POSTHOG_HOST）；非法/缺省回落官方默认端点 */
  posthogHost?: string
}

export const DEFAULT_POSTHOG_HOST = 'https://us.i.posthog.com'
export const CSP_REPORT_ENDPOINT_NAME = 'csp-endpoint'

/** 校验 PostHog 端点：只接受 http(s) origin，非法回落默认端点（防策略注入）。 */
export function resolvePosthogOrigin(raw: string | undefined): string {
  if (!raw) return DEFAULT_POSTHOG_HOST
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return DEFAULT_POSTHOG_HOST
    return url.origin
  } catch {
    return DEFAULT_POSTHOG_HOST
  }
}

/**
 * script-src 三档判别联合（2026-12-25 点选 hash 档加入）：
 * - nonce：其余路由现行路线，每请求 nonce + 预绘哈希；
 * - hash：仅首页微缓存填充期实算的内联脚本 sha256 清单（与缓存 HTML
 *   字节配对，见 lib/home-micro-cache.ts）；flight 内联脚本内容随数据
 *   变化、不可构建期 hash，故 hash 只在填充期对该份 HTML 实算；
 * - transition：构建期过渡档（next.config.js 同源），保留 unsafe-inline。
 * style 三指令三档均保留 'unsafe-inline'（style-src-attr 的 React 行内
 * style 属性 hash/nonce 均管不到，强行收紧等于全站样式失效；有意保留
 * 非遗漏，规格 §1.4）。
 */
export type CspScriptMode =
  | { kind: 'nonce'; nonce: string }
  | { kind: 'hash'; hashes: readonly string[] }
  | { kind: 'transition' }

const SHA256_HASH_RE = /^sha256-[A-Za-z0-9+/]{43}=$/

/** hash 清单净化：只接受标准 sha256-base64 形态、去重、防策略注入。 */
export function sanitizeScriptHashes(hashes: readonly string[]): string[] {
  return [...new Set(hashes.filter((h) => SHA256_HASH_RE.test(h)))]
}

/**
 * 构建 CSP 指令串（不含 report-uri/report-to 上报尾巴）。
 * @param nonce 传入时走 nonce 档 script-src；缺省为构建期过渡档
 */
export function buildCspDirectives(nonce?: string, options: CspPolicyOptions = {}): string {
  return buildCspDirectivesForMode(
    nonce ? { kind: 'nonce', nonce } : { kind: 'transition' },
    options,
  )
}

/** 三档统一构建：除 script-src 外其余指令三档逐字一致（单测钉死）。 */
export function buildCspDirectivesForMode(
  mode: CspScriptMode,
  options: CspPolicyOptions = {},
): string {
  const posthogOrigin = resolvePosthogOrigin(options.posthogHost)
  // nonce/hash 档额外放行首屏预绘脚本的 sha256 哈希：预绘脚本在静态壳
  // 里同步执行、拿不到每请求 nonce，靠哈希放行（见 csp-script-hashes.ts）。
  // 'self' 放行同源 chunk（strict-dynamic 与 PPR 静态壳不兼容，实测证伪
  // 见文件头注释）。hash 档清单 = 预绘哈希 ∪ 填充期实算哈希（去重）。
  const prepaint = PREPAINT_SCRIPT_HASHES.map((h) => `'${h}'`).join(' ')
  const scriptSrc =
    mode.kind === 'nonce'
      ? `script-src 'self' 'nonce-${mode.nonce}' ${prepaint} https://www.googletagmanager.com https://www.youtube.com https://zz.bdstatic.com`
      : mode.kind === 'hash'
        ? `script-src 'self' ${[...new Set([...PREPAINT_SCRIPT_HASHES, ...sanitizeScriptHashes(mode.hashes)])].map((h) => `'${h}'`).join(' ')} https://www.googletagmanager.com https://www.youtube.com https://zz.bdstatic.com`
        : "script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://www.youtube.com https://zz.bdstatic.com"
  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "style-src-elem 'self' 'unsafe-inline'",
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src 'self' https://www.googletagmanager.com https://www.google-analytics.com https://region1.google-analytics.com ${posthogOrigin}`,
    "media-src 'self' https: blob:",
    "frame-src 'self' https:",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    'upgrade-insecure-requests',
  ].join('; ')
}

/** 完整 CSP 头值：指令 + report-uri + report-to（双通道并存）。 */
export function buildCspHeaderValue(args: {
  nonce?: string
  /** 三档判别联合；传入时优先于 nonce 旧入参 */
  mode?: CspScriptMode
  reportUri: string
  posthogHost?: string
}): string {
  const directives = args.mode
    ? buildCspDirectivesForMode(args.mode, { posthogHost: args.posthogHost })
    : buildCspDirectives(args.nonce, { posthogHost: args.posthogHost })
  return `${directives}; report-uri ${args.reportUri}; report-to ${CSP_REPORT_ENDPOINT_NAME}`
}

/** Reporting-Endpoints 头值（report-to 的端点声明，与策略里的 report-to 名字对应）。 */
export function buildReportingEndpointsValue(reportUri: string): string {
  return `${CSP_REPORT_ENDPOINT_NAME}="${reportUri}"`
}

/**
 * 档位解析（proxy 运行时与 next.config.js 构建期同口径）：
 * NAVHUB_CSP=off 全关；NAVHUB_CSP=1 enforce（优先于 report-only）；
 * NAVHUB_CSP_REPORT_ONLY=1 回观察档（逃生门）；dev 默认观察档（Next dev
 * HMR 依赖 eval，enforce 会打挂热更新，显式 NAVHUB_CSP=1 仍可强制）；
 * 其余默认 enforce（2026-12-07 William 拍板：§6.1 nonce 档 enforce
 * 实测零拦截 + report-only 采集零 CSP 违规，观察证据已齐）。
 * NAVHUB_CSP_REPORT_ONLY=0 语义为「明确不要观察档」即 enforce（旧口径
 * 默认观察档时 =0 为全关；彻底关闭改用 NAVHUB_CSP=off）。
 */
export function resolveCspMode(env: Record<string, string | undefined>): CspMode {
  if (env.NAVHUB_CSP === 'off') return 'off'
  if (env.NAVHUB_CSP === '1') return 'enforce'
  if (env.NAVHUB_CSP_REPORT_ONLY === '1') return 'report-only'
  if (env.NODE_ENV === 'development') return 'report-only'
  return 'enforce'
}

/**
 * nonce 路线开关：默认开（2026-12-07 随默认 enforce 一并翻转——enforce
 * 的实际 XSS 收益在 nonce 档，构建期档 script-src 仍带 'unsafe-inline'
 * 过渡）；NAVHUB_CSP_NONCE=0 时回构建期路径（next.config.js 下发）。
 */
export function cspNonceEnabled(env: Record<string, string | undefined>): boolean {
  return env.NAVHUB_CSP_NONCE !== '0'
}
