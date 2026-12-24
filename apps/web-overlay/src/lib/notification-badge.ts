export interface UnreadEligibility {
  ready: boolean
  identity: string | null
  isAnonymous: boolean
}

// 判断是否应跟踪未读数：就绪、有身份且非匿名才跟踪
export function shouldTrackUnread(state: UnreadEligibility): boolean {
  return state.ready && Boolean(state.identity) && !state.isAnonymous
}

// 未读数徽标文案：≤0 返回 null，超过 9 显示 9+，其余显示数字
export function unreadBadgeText(unread: number): string | null {
  if (!Number.isFinite(unread) || unread <= 0) return null
  return unread > 9 ? '9+' : String(Math.trunc(unread))
}
