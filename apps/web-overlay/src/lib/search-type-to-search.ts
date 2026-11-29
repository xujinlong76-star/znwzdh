/**
 * 首页顶栏搜索框「首字直输」（type-to-search）判定。
 *
 * 背景：首屏的搜索框是一枚 <button>（LazySearchPalette 未挂载态），约 1500 行的
 * SearchPalette 本体是 dynamic(ssr:false) 按需加载——按钮没有接管首字按键，
 * 用户到首页直接打字会被静默吞掉，必须先点一下再等 chunk。
 *
 * 本函数只判「这次按键是否应挂载面板并把该字符作为初始查询」：
 *  - 可打印单字符（字母/数字/中文单字/符号，含 Shift 后的大写）→ 返回该字符；
 *  - 其余一律返回 null：'/'（全局快捷键，开超级搜索弹窗）、带 ctrl/meta/alt 的
 *    组合键（mod+K 聚焦顶栏、mod+Shift+K 开弹窗）、Enter/Space/Tab/方向键等
 *    功能键（按钮原生行为已覆盖）、IME 组字中的 'Process' 等多字符 key。
 *  - 例外：Ctrl+Alt 同真视为 AltGr（部分键盘布局输 @/€ 的方式），按可打印字符处理。
 *
 * 判据与 user-preferences.ts 的快捷键分流（topSearchHotkeyMatches /
 * spotlightModalHotkeyMatches）互斥：同一按键不会同时触发两条路。
 */

/** 直输判定需要的最少按键信息（KeyboardEvent 的子集，便于单测与复用）。 */
export interface TypeToSearchKeyEvent {
  key: string
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
}

/**
 * 返回应作为初始查询的首字；不应挂载时返回 null。
 *
 * 注意：调用方在非 null 时必须同时挂载面板并把返回值透传给 SearchPalette 的
 * initialQuery，否则首字仍会丢（只挂载不传值 = 白挂载）。
 */
export function typeToSearchInitialQuery(event: TypeToSearchKeyEvent): string | null {
  const { key } = event
  if (typeof key !== 'string' || key.length !== 1) return null
  // AltGr（Ctrl+Alt 同时按下）是部分键盘布局输入可打印字符的方式（如德语键盘的 @/€），
  // 不是快捷键组合：两者同真时按 AltGr 处理，允许直输；单独的 ctrl 或 alt 仍拦。
  // meta（Cmd/Win）组合一律拦。
  const altGr = Boolean(event.ctrlKey && event.altKey)
  if (event.metaKey) return null
  if ((event.ctrlKey || event.altKey) && !altGr) return null
  // '/' 是超级搜索弹窗的呼出键（非输入态），交给全局网守，不在这里抢。
  if (key === '/') return null
  // 空格是按钮的原生激活键（按下即点按），不是查询字符；交给按钮默认行为。
  if (key === ' ') return null
  return key
}
