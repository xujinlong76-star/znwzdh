/**
 * 全局单字符/数字快捷键的「让位」守卫（共享版）。
 *
 * 原来只活在 keyboard-shortcuts-dialog.tsx 的 handleKeyDown 闭包里：
 * 输入态判定（target 与 document.activeElement 双查）+ 弹窗打开判定，
 * 是全仓最全的一份。数字直达（useNumberDial）与视图切换共用同一份守卫，
 * 两处判定一旦分叉，就会出现「输入框里按数字跳站」或「对话框里按 Alt+1
 * 切视图」这类按键劫持。不要用 lib/user-preferences.ts 的 isEditableTarget，
 * 那份只认 INPUT/TEXTAREA/SELECT/contentEditable，认不出 role=textbox /
 * combobox / searchbox 的自定义输入框与 SELECT 里的 type-ahead。
 *
 * 纯 DOM 判定，不 import React：测试可直接传替身元素。
 */

/** 输入态判定（强版）：INPUT / TEXTAREA / SELECT / contentEditable / role 输入框 */
export function isTypingTarget(el: {
  tagName?: string
  isContentEditable?: boolean
  getAttribute?: (name: string) => string | null
} | null | undefined): boolean {
  if (!el) return false
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : ''
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (el.isContentEditable) return true
  const role = typeof el.getAttribute === 'function' ? el.getAttribute('role') : null
  return role === 'textbox' || role === 'combobox' || role === 'searchbox'
}

/**
 * 一次按键是否正落在输入态：只看 e.target 不够——下拉框（SELECT）里的
 * type-ahead 选词、role=textbox/combobox 的自定义输入框，target 都不是
 * INPUT/TEXTAREA；e.target 与当前焦点偶尔不一致时，以 activeElement 为准。
 */
export function isEventTargetTyping(e: {
  target?: unknown
}): boolean {
  const target = e.target as Parameters<typeof isTypingTarget>[0] | null
  if (isTypingTarget(target)) return true
  if (typeof document !== 'undefined') {
    return isTypingTarget(document.activeElement as Parameters<typeof isTypingTarget>[0] | null)
  }
  return false
}

/**
 * 元素自身或任一祖先是否被 display:none 藏起（计算样式判定）。
 *
 * 小猫猫挂件的聊天/游戏面板是典型：关闭态常驻 DOM、无 aria-hidden，
 * 但 display:none——不排除会让 isAnyDialogOpen 在首页永久为真，
 * 全站 dialog 守卫的快捷键（数字直达、全局撤销、批量键盘）全被压住。
 * 无 defaultView / 无 getComputedStyle（如 node 单测替身）时不排除，
 * 退回「存在即打开」，避免测试环境里守卫静默失效。
 */
function isHiddenByDisplay(el: Element, doc: Document): boolean {
  const view = doc.defaultView
  if (!view || typeof view.getComputedStyle !== 'function') return false
  let node: Element | null = el
  while (node) {
    if (view.getComputedStyle(node).display === 'none') return true
    node = node.parentElement
  }
  return false
}

/**
 * 是否有任意模态正打开：role=dialog / alertdialog 且未 aria-hidden、
 * 且未被 display:none 藏起。
 * 排除 aria-hidden：常驻 DOM 的抽屉关闭态也带 role=dialog，不排除会让
 * 全局快捷键在移动端永久失效；排除 display:none：同理，小猫猫挂件的
 * 关闭态面板没有 aria-hidden，但 display:none——只看属性会让首页的
 * 全局快捷键永久失效（2026-11-14 批量键盘 E2E 实测）。
 */
export function isAnyDialogOpen(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): boolean {
  if (!doc) return false
  const nodes = doc.querySelectorAll('[role="dialog"]:not([aria-hidden="true"]), [role="alertdialog"]:not([aria-hidden="true"])')
  return Array.from(nodes).some((el) => !isHiddenByDisplay(el, doc))
}

/**
 * 是否有任意 Radix 下拉菜单正打开：role=menu 且未 aria-hidden、
 * 且未被 display:none 藏起（同 isAnyDialogOpen 的 display:none 排除）。
 * isAnyDialogOpen 只认 dialog/alertdialog；home-diy-toolbar.tsx:300 的 Esc
 * 处理里早就补了 role=menu——批量键盘把这份判定收进共享守卫，两处同源，
 * 菜单打开时批量键必须让位（菜单自己的 Esc 收起菜单，批量 Esc 不抢）。
 */
export function isAnyMenuOpen(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): boolean {
  if (!doc) return false
  const nodes = doc.querySelectorAll('[role="menu"]:not([aria-hidden="true"])')
  return Array.from(nodes).some((el) => !isHiddenByDisplay(el, doc))
}

/** 焦点是否正落在 dnd-kit 拖拽手柄上（键盘拖拽进行中时焦点一定在这里） */
export function isDragHandleFocused(
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): boolean {
  if (!doc) return false
  const active = doc.activeElement as HTMLElement | null
  return Boolean(active?.hasAttribute?.('data-diy-drag-handle'))
}

/**
 * 收集页面上已打开的其它对话框根节点（本层除外）。
 *
 * 口径与 isAnyDialogOpen 同源：role=dialog / alertdialog、未 aria-hidden、
 * 未被 display:none 藏起（小猫猫挂件关闭态面板只满足 display:none 一条，
 * 不排除会把它误认成打开的对话框）。
 */
export function collectOtherDialogRoots(
  ownRoot: Element | null,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): Element[] {
  if (!doc || !ownRoot) return []
  const nodes = doc.querySelectorAll(
    '[role="dialog"]:not([aria-hidden="true"]), [role="alertdialog"]:not([aria-hidden="true"])',
  )
  return Array.from(nodes).filter((el) => el !== ownRoot && !isHiddenByDisplay(el, doc))
}

/**
 * 本层对话框是否应认领这次 Escape（纯判定，可单测）。
 *
 * 背景（2026-12-01 速览弹窗 Esc 关不掉）：页面上同时存在两套 Escape 监听，
 * 都挂在 document 捕获阶段，先注册者先执行——
 *   1. useOverlayBehavior（overlay.tsx）：任一手写浮层打开时挂上，Escape 时
 *      无条件 stopPropagation + preventDefault，只关 overlayStack 顶层；
 *   2. Radix DismissableLayer：速览弹窗的 Escape 监听，且需两轮 passive
 *      effect 才挂上（先注册 layer，再重渲染挂监听）。
 * 于是两个丢键窗口：① 另一浮层开着时，overlay 的监听先执行，把本应关速览
 * 的 Escape 吃掉；② 速览刚可见、Radix 监听未挂上时按 Escape，键直接丢了。
 *
 * 判定规则（顶层优先，不抢不吞）：
 *   - ownRoot 未挂载：不认领；
 *   - target 不是节点（document / 焦点尚在 body、自动聚焦未完成）：不属于
 *     别的对话框，认领——这正是窗口 ②；
 *   - target 落在别的已打开对话框里：让对方先关，本层不认领——这正是窗口 ①；
 *   - 其余（落在自己层内、或不属于任何对话框）：认领。
 */
export function shouldDialogHandleEscape(
  target: EventTarget | null,
  ownRoot: { contains(node: Node | null): boolean } | null,
  otherRoots: ReadonlyArray<{ contains(node: Node | null): boolean }>,
): boolean {
  if (!ownRoot) return false
  const node = target as Node | null
  if (!node || typeof node.nodeType !== 'number') return true
  if (otherRoots.some((root) => root.contains(node))) return false
  return true
}

/**
 * 速览弹窗关闭后焦点应回到哪（R1，2026-12-01）。
 *
 * 背景：tap 路径上 openPeek 记录的是 document.activeElement——tap/mousedown
 * 会把焦点移到被点的「速览与行动」Eye 按钮（tabIndex=-1），关闭后焦点就
 * 回到这个 Tab 序列外的按钮，而不是卡片主链接；键盘用户按 Tab 会跳到按
 * 钮之后的下一个可聚焦元素，读屏读到的也是按钮名而非卡片。
 * 归一化：优先取触发卡片的主链接（与 restorePeekFocus 的 siteId 回查同一
 * 选择器），tap 与 Space 统一回主链接；卡片不在文档里时回退 activeElement。
 */
export function resolvePeekReturnTarget(
  siteId: string | null | undefined,
  doc: Document | undefined,
  fallback: HTMLElement | null,
): HTMLElement | null {
  if (siteId && doc?.querySelector) {
    const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(siteId) : siteId
    const link = doc.querySelector(
      `[data-navhub-site-id="${escaped}"] a[data-prefetch-target]`,
    ) as HTMLElement | null
    if (link) return link
  }
  return fallback
}
