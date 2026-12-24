/**
 * 主题首屏引导（水合前把解析后的主题 class 写进 <html>）。
 *
 * P0-2 地板瘦身：next-themes 与自研 theme-runtime 双主题系统并存，
 * next-themes 实际只承担 class 切换 + system 跟随 + 存储同步三件小事。
 * 现收敛为自研实现（components/theme-provider.tsx），本文件提供与
 * next-themes 内联脚本等价的 prepaint 脚本：判据与 provider 完全一致
 * （存储键 'theme'、值 light/dark/system、system 按媒体查询解析），
 * 否则脚本写完 React 又改一遍，等于把闪烁搬个时间。
 *
 * 依赖边界：本文件由 app/layout.tsx（服务端组件）使用，只能 import 纯模块
 * （同 density-bootstrap 的教训：不得 import 依赖 React hook 的模块）。
 */

import { prepaintRead } from './browser-storage'

export const THEME_STORAGE_KEY = 'theme'

export type ThemeValue = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'

export function isThemeValue(value: unknown): value is ThemeValue {
  return value === 'light' || value === 'dark' || value === 'system'
}

/**
 * 内联脚本正文。唯一插值是经枚举校验的 defaultTheme（站点设置解析结果），
 * 不含任何用户自由输入。
 */
export function buildThemePrepaintScript(defaultTheme: ThemeValue): string {
  return [
    '(function(){',
    'try{',
    `var d=${JSON.stringify(defaultTheme)};`,
    `var t=${prepaintRead(THEME_STORAGE_KEY)};`,
    "if(t!=='light'&&t!=='dark'&&t!=='system')t=d;",
    "var r=t==='system'?(window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):t;",
    'var el=document.documentElement;',
    "el.classList.remove('light','dark');",
    'el.classList.add(r);',
    'el.style.colorScheme=r;',
    '}catch(e){}',
    '})();',
  ].join('')
}
