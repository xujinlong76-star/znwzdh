/**
 * 内联脚本的 CSP sha256 哈希清单（nonce 档与 hash 档共用）。
 *
 * 哈希从登记表（csp-inline-scripts.ts）的脚本常量自动复算注入，
 * 禁止手写哈希：改任何登记脚本字符串，哈希自动跟随，不存在「改脚本
 * 漏改哈希」的漂移面；test/csp-policy.test.ts 与
 * test/csp-hash-tier.test.ts 仍从源码常量独立复算逐项比对，登记表
 * 漏项或复算口径变化先红、不会静默放行错位。
 *
 * 为什么预绘脚本用哈希而不是 nonce：预绘脚本必须在静态壳里、样式表
 * 之前同步执行（防主题/密度/字号闪烁），而 nonce 每请求唯一、只能由
 * 动态渲染注入——根布局读 headers() 会让全部路由在 Cache Components
 * 下被判 blocking 预渲染（2026-12-07 隔离栈实测 /_not-found 生成
 * 失败）。预绘脚本内容是编译期常量，哈希放行与静态壳天然兼容。
 * hash 档（NAVHUB_CSP_HASH=1，2026-12-25）把同一机制扩到全部登记
 * 内联脚本，替代 per-request nonce 使 HTML 逐字节可缓存（nginx
 * 15 秒微缓存前提）；框架 flight 脚本无法哈希的未覆盖面见
 * csp-policy.ts 的 CSP_HASH_UNCOVERED_INLINE。
 *
 * 哈希口径：对 dangerouslySetInnerHTML 输出的脚本字节做 SHA-256 后
 * base64（CSP 'sha256-…' 标准形态），不含 <script> 标签本身。
 * 本模块只被服务端引用（csp-policy → proxy/layout），node:crypto
 * 同步复算在 Next 16 proxy 的 Node runtime 与 RSC 均可用。
 */
import { createHash } from 'node:crypto'
import {
  buildGaConfigScript,
  DEV_SW_CLEANUP_SCRIPT,
  PREPAINT_INLINE_SCRIPTS,
} from './csp-inline-scripts'

function sha256(script: string): string {
  return 'sha256-' + createHash('sha256').update(script, 'utf8').digest('base64')
}

/** 首屏预绘脚本哈希（nonce 档 script-src 放行静态壳预绘脚本用）。 */
export const PREPAINT_SCRIPT_HASHES: readonly string[] = PREPAINT_INLINE_SCRIPTS.map(sha256)

/**
 * hash 档全部登记内联脚本哈希：预绘 + dev SW 清理 + GA 配置
 * （gaId 为白名单校验后的值，null 时不含 GA 项——layout 此时也不
 * 渲染 GA 脚本，两边同口径）。
 */
export function inlineScriptHashes(gaId: string | null): readonly string[] {
  const scripts = [...PREPAINT_INLINE_SCRIPTS, DEV_SW_CLEANUP_SCRIPT]
  if (gaId) scripts.push(buildGaConfigScript(gaId))
  return scripts.map(sha256)
}
