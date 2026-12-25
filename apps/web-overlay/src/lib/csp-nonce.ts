import { headers } from 'next/headers'
import { cspNonceEnabled } from '@/lib/csp-policy'

/**
 * 服务端读取本请求 CSP nonce（proxy 以 x-nonce 请求头传入）。
 *
 * 只在 nonce 档（默认开，NAVHUB_CSP_NONCE=0 关）读 headers()：headers() 是动态 API，
 * 在 Cache Components 下会把调用方拖入动态渲染；非 nonce 档直接返回
 * undefined，静态壳与 ISR 行为与改造前一致。nonce 档下页面本就按请求
 * 渲染（nonce 每请求唯一，带 nonce 的 HTML 不可静态缓存），这是该档位
 * 的既定代价，见 docs/CSP-ROLLOUT.md nonce 节。
 */
export async function getCspNonce(): Promise<string | undefined> {
  if (!cspNonceEnabled(process.env)) return undefined
  const requestHeaders = await headers()
  // 首页 hash 档填充请求（proxy 内部标记 x-csp-mode: hash，外部伪造由
  // proxy 无条件剥离）：不输出 meta csp-nonce、内联脚本不挂 nonce，
  // 填充期对整份 HTML 实算 hash 配对下发（lib/home-micro-cache.ts）。
  // 客户端 srcdoc 沙盒在 hash 档读不到 meta nonce 即无 nonce 注入；
  // 首页消费面实查：xiaomaomao-loader 为同源外链脚本（'self' 放行），
  // video-*/site-decision-kit 不在首页组件树，沙盒 harness 不受影响。
  if (requestHeaders.get('x-csp-mode') === 'hash') return undefined
  const value = requestHeaders.get('x-nonce')
  return value && value.length > 0 ? value : undefined
}
