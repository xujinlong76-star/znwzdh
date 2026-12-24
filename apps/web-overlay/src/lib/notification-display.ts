/**
 * 通知展示共享 helper（通知修复 PR1）：通知中心与管理员面板共用。
 *
 * - notificationBodyText：存量兼容渲染。PR1 之前投稿通知 body 是裸 JSON
 *   （{"siteId":...} / {"siteId":...,"reason":...}）并原样渲染给用户；
 *   新通知已是人话，但存量行不做 DB 改写，靠这里把旧 JSON 译成人话。
 * - notificationLinkLabel：link 标签按 kind 映射。此前写死「查看插件」，
 *   投稿/追剧/备份等通知的链接全被叫成插件（ISSUE-7）。
 */

const LINK_LABELS: Record<string, string> = {
  submission_pending: '去审核',
  submission_approved: '查看站点',
  submission_rejected: '查看汇报',
  wanted_site_found: '查看站点',
  // drama_update 的 link 本体随 PR2 调序同批补（避追剧线占用 drama 任务文件）；
  // 映射先行全 kind 覆盖，无 link 时前端不渲染链接，无假面。
  drama_update: '去追剧',
  backup_due: '去备份',
  sync_failed: '去重试',
  plugin_update_available: '去升级',
  retention_completed: '查看任务',
  job_failed: '查看任务',
  backup_failed: '查看任务',
}

/** 通知 link 的展示标签：plugin_* 审核类统一「查看插件」，未知 kind 兜底「查看详情」。 */
export function notificationLinkLabel(kind: string): string {
  if (kind.startsWith('plugin_') && kind !== 'plugin_update_available') return '查看插件'
  return LINK_LABELS[kind] ?? '查看详情'
}

/**
 * 通知 body 的展示文本：人话原样；存量裸 JSON（含 siteId/reason）译成人话——
 * 有 reason 显示 reason，无 reason 按 kind 区分管理员/用户侧降级句。
 */
export function notificationBodyText(body: string | null | undefined, kind: string): string {
  if (!body) return ''
  const trimmed = body.trim()
  if (!trimmed.startsWith('{')) return body
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed && typeof parsed === 'object' && ('siteId' in parsed || 'reason' in parsed)) {
      const reason = (parsed as { reason?: unknown }).reason
      if (typeof reason === 'string' && reason.trim()) return reason.trim()
      return kind === 'submission_pending' ? '有投稿待审核，点开处理。' : '投稿状态已更新，点开查看。'
    }
  } catch {
    // 非 JSON 的花括号开头文本原样展示，不吞用户内容。
  }
  return body
}
