const SESSION_KEY = 'navhub_crdt_client_id'
const START_KEY = 'navhub.first-visit.started-at.v1'
let memory: { id: string; at: number } | null = null

function session() {
  if (typeof window === 'undefined') return null
  if (memory) return memory
  let id = `client_${globalThis.crypto.randomUUID()}`
  let at = Date.now()
  try {
    const storage = window.sessionStorage
    const existing = storage.getItem(SESSION_KEY)
    if (existing && /^[A-Za-z0-9_-]{1,64}$/.test(existing)) id = existing
    else storage.setItem(SESSION_KEY, id)
    const started = Number(storage.getItem(START_KEY))
    if (started > 0 && started <= at) at = started
    else storage.setItem(START_KEY, String(at))
  } catch {
    // 隐私模式仅保留本页内存身份，绝不阻断用户导航。
  }
  memory = { id, at }
  return memory
}

export async function firstVisitEvent(outcome: 'empty' | 'success', code?: 'search_results' | 'site_open') {
  const visit = session()
  if (!visit) return null
  // 完整会话 ID 做 SHA-256，避免长 ID 截断碰撞；阶段键不含 query/URL 等用户内容。
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(visit.id))
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('').slice(0, 48)
  return {
    kind: 'first_visit_navigation' as const,
    sessionId: visit.id,
    eventId: `fv_${hash}_${outcome === 'empty' ? 'b' : 's'}`,
    clientCreatedAt: visit.at,
    outcome,
    ...(code ? { code } : {}),
  }
}
