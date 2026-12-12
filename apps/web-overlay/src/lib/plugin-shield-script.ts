/**
 * 浏览器插件隔离护盾脚本（首屏同步执行，根布局 <head> 内联）。
 *
 * 阻断宿主浏览器第三方插件（如 QoderWork 等）产生的无害通讯断开报错，
 * 并在水合前同步读取已删减的模块/分类掩码挂到 <html>（Anti-FOUC）。
 *
 * 内容是编译期常量：CSP nonce 档靠 sha256 哈希放行本脚本（见
 * lib/csp-script-hashes.ts），改动本字符串必须同步更新哈希，
 * test/csp-policy.test.ts 的哈希守卫会先红。
 */
import { prepaintRead } from './browser-storage'

export const PLUGIN_SHIELD_SCRIPT = `(function() {
  if (typeof window === 'undefined') return;
  function isExtensionError(err) {
    var m = (err && (err.message || err.reason || err)) || '';
    if (typeof m !== 'string') return false;
    return m.indexOf('Could not establish connection') !== -1 ||
           m.indexOf('Receiving end does not exist') !== -1 ||
           m.indexOf('message channel closed') !== -1 ||
           m.indexOf('Extension context invalidated') !== -1;
  }
  window.addEventListener('unhandledrejection', function(e) {
    if (e && isExtensionError(e.reason)) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);
  window.addEventListener('error', function(e) {
    if (e && (isExtensionError(e.message) || isExtensionError(e.error))) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return true;
    }
  }, true);
  try {
    var prunedRaw = ${prepaintRead('nav_pruned_ids')};
    if (prunedRaw) {
      var pruned = JSON.parse(prunedRaw);
      if (Array.isArray(pruned) && pruned.length > 0) {
        document.documentElement.setAttribute('data-pruned', pruned.join(' '));
      }
    }
  } catch (e) {}
})();`
