/**
 * 本地开发环境旧 Service Worker 与 CacheStorage 清理脚本（P2-12）。
 *
 * 从根布局抽出为单一事实源常量（与 baidu-auto-push.ts 同构）：
 * - 根布局 CspNonceScripts 以 `<Script strategy="afterInteractive">` 注入；
 * - 首页 hash 档微缓存（home-micro-cache.ts）从本常量实时计算 sha256，
 *   放行 Next.js 客户端水合后从 flight 载荷动态插入 DOM 的同一脚本，不静态抄 hash。
 *
 * 注意：保持原始缩进与首尾换行不变，否则与既有线上 hash 语义漂移。
 */
export const DEV_SW_CACHE_CLEANUP_SCRIPT = `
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
