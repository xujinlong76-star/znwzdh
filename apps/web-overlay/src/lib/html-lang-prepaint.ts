/**
 * html lang 预绘脚本（水合前、样式表之前同步执行）。
 *
 * 根布局全站共用、<html lang="zh-CN"> 恒定（读 headers() 按路由切换会让
 * 全部路由在 Cache Components 下被判 blocking 预渲染，见 csp-script-hashes
 * 头注释）；英文路由 /en 与 /en/* 在首绘前把 documentElement.lang 改 en，
 * 读屏/翻译按英文处理。SSR 首字节 html lang 仍 zh-CN 为已知残余，
 * og:locale 与 main lang=en 已在服务端标注。
 *
 * 此前脚本内联在 /en 页且未登记 CSP 哈希，enforce 档 script-src 拦截后
 * DOM lang 实际仍 zh-CN（部署 #340 回读 ISSUES）。现收敛为 lib 常量由
 * 根布局注入，哈希登记在 csp-script-hashes.ts，改字符串须同步哈希。
 */
export const HTML_LANG_PREPAINT_SCRIPT =
  "if(location.pathname==='/en'||location.pathname.indexOf('/en/')===0)document.documentElement.lang='en'"
