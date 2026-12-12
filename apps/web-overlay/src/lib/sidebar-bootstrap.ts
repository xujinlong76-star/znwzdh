/**
 * 桌面端侧栏折叠首屏预绘引导（水合前把 `[data-sidebar-collapsed]` 写进 `<html>`）。
 *
 * 解决 1024–1279px 窄桌面与已手动折叠用户的首屏横向 CLS：
 * 此前 `sidebar.tsx` SSR 默认按 256px 展开输出，客户端挂载后 `useEffect` 才折叠为 64px，
 * 导致整个主内容区卡片网格与顶栏在水合瞬间发生一次剧烈横向重排。
 * 本脚本与 `density-bootstrap.ts` 同款：纯静态常量拼接、无外部输入、不依赖 React。
 */

export const SIDEBAR_COLLAPSED_KEY = 'navhub_sidebar_collapsed_v1'

export const SIDEBAR_PREPAINT_SCRIPT = [
  '(function(){',
  'try{',
  'var k=' + JSON.stringify(SIDEBAR_COLLAPSED_KEY) + ';',
  'var saved=window.localStorage.getItem(k);',
  'var collapsed=false;',
  "if(saved==='1'){collapsed=true;}",
  "else if(saved!=='0'&&window.matchMedia&&window.matchMedia('(min-width: 1024px) and (max-width: 1279px)').matches){collapsed=true;}",
  "document.documentElement.setAttribute('data-sidebar-collapsed',collapsed?'true':'false');",
  '}catch(e){}',
  '})();',
].join('')
