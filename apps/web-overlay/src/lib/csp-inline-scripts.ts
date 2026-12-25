/**
 * 内联脚本登记表（CSP hash 档的唯一事实源，2026-12-25 hash 档）。
 *
 * hash 档的安全前提是「内联脚本零用户输入、内容完全自控」：浏览器只
 * 执行哈希逐字命中的脚本。本表登记全部自有可执行内联脚本——首屏预绘
 * （编译期常量）、dev SW 清理（编译期常量）、GA 配置（唯一带参项，
 * 参数只接受白名单 GA ID）。csp-script-hashes.ts 从本表自动复算
 * sha256 注入 script-src，禁止手写哈希：改脚本字符串哈希自动跟随，
 * 新增内联脚本必须先登记进本表，否则 hash 档下会被 CSP 拦下
 * （test/csp-hash-tier.test.ts 守卫清单与策略一致）。
 *
 * 不在本表内的内联内容（如实登记，见 csp-policy.ts 的
 * CSP_HASH_UNCOVERED_INLINE）：Next 框架 flight/$RC 流式脚本（内容随
 * 路由与数据变化、无法哈希）、srcdoc 沙盒 harness（用户交互后动态
 * 拼装）。application/ld+json 是数据块不是可执行脚本，script-src
 * 不拦截（json-ld.tsx 注释有隔离栈实测依据），无需登记。
 */
import { buildThemePrepaintScript } from './theme-bootstrap'
import { DENSITY_PREPAINT_SCRIPT } from './density-bootstrap'
import { FONT_SIZE_PREPAINT_SCRIPT } from './font-size'
import { ELDER_MODE_PREPAINT_SCRIPT } from './elder-mode'
import { HIGH_CONTRAST_PREPAINT_SCRIPT } from './high-contrast'
import { PLUGIN_SHIELD_SCRIPT } from './plugin-shield-script'
import { HTML_LANG_PREPAINT_SCRIPT } from './html-lang-prepaint'

/**
 * 首屏预绘脚本全集（主题三变体 + 密度/字号/长辈/高对比/插件盾/语言）。
 * 静态壳里样式表之前同步执行，nonce 档靠哈希放行、hash 档同理。
 */
export const PREPAINT_INLINE_SCRIPTS: readonly string[] = [
  buildThemePrepaintScript('light'),
  buildThemePrepaintScript('dark'),
  buildThemePrepaintScript('system'),
  DENSITY_PREPAINT_SCRIPT,
  FONT_SIZE_PREPAINT_SCRIPT,
  ELDER_MODE_PREPAINT_SCRIPT,
  HIGH_CONTRAST_PREPAINT_SCRIPT,
  PLUGIN_SHIELD_SCRIPT,
  HTML_LANG_PREPAINT_SCRIPT,
]

/**
 * 本地开发环境旧 SW 与 CacheStorage 清理脚本（layout afterInteractive
 * 注入，编译期常量；非 localhost 运行时自退）。字符串与 layout 原
 * 内联模板逐字一致，抽出登记只为哈希可复算，不改执行语义。
 */
export const DEV_SW_CLEANUP_SCRIPT = `
              (function() {
                if (typeof window === 'undefined') return;
                if (window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') return;
                if ('serviceWorker' in navigator) {
                  navigator.serviceWorker.getRegistrations().then(function(regs) {
                    for (var i = 0; i < regs.length; i++) regs[i].unregister();
                  }).catch(function() {});
                }
                if ('caches' in window) {
                  caches.keys().then(function(keys) {
                    for (var j = 0; j < keys.length; j++) caches.delete(keys[j]);
                  }).catch(function() {});
                }
              })();
            `

/**
 * GA ID 白名单校验：GA_ID 会内插进内联脚本与 script src，非法值
 * （如环境注入 `"><script>`）直接不注入，避免存储型 XSS；hash 档
 * 同理——非法值不生成脚本、不进哈希清单。layout 与 proxy 共用本口径，
 * 保证「渲染的脚本」与「哈希放行的脚本」永远是同一段。
 */
export function resolveSafeGaId(raw: string | undefined): string | null {
  return raw && /^G-[A-Z0-9]+$/.test(raw) ? raw : null
}

/** GA 配置内联脚本（唯一带参登记项；gaId 必须先过 resolveSafeGaId）。 */
export function buildGaConfigScript(gaId: string): string {
  return `
                  window.dataLayer = window.dataLayer || [];
                  function gtag(){dataLayer.push(arguments);}
                  gtag('js', new Date());
                  gtag('config', '${gaId}');
                `
}
