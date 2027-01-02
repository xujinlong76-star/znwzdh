/**
 * 视频采集与内容轮换 Webhook 消息通知引擎
 * 
 * 支持飞书 (Lark)、钉钉 (DingTalk)、企业微信、Slack 及通用 JSON Webhook，
 * 将自动采集轮换执行产出的结构化摘要推送给站长与运维团队。
 */

import type { VideoHarvestReport } from './video-harvester'
import { isAllowedHost } from './safe-url'

interface WebhookConfig {
  url?: string
  platform?: 'feishu' | 'dingtalk' | 'wecom' | 'slack' | 'generic'
}

/**
 * 采集 webhook 的安全契约（2026-12-05 R70，与 apps/api/src/alerts.ts 同口径）。
 *
 * URL 来自运维配置（`HARVEST_WEBHOOK_URL`，非用户输入），允许内网地址
 * （内网机器人是常见目标），因此不走 SSRF 守卫；但协议限定 http/https，
 * 且 169.254.0.0/16（链路本地，含云元数据端点）默认拒绝，除非运维显式声明
 * 允许（`HARVEST_WEBHOOK_ALLOW_LINK_LOCAL=1`）。URL（含机器人 token）
 * 永不记入日志与返回的错误串。
 * 若将来该值被接到管理后台/用户输入上，必须改走 SSRF 守卫。
 */
export function validateHarvestWebhookUrl(
  url: string,
  opts: { allowLinkLocal?: boolean } = {},
): { ok: true } | { ok: false; reason: string } {
  let parsed: URL
  try {
    parsed = new URL(String(url).trim())
  } catch {
    return { ok: false, reason: 'invalid-url' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'protocol-not-allowed' }
  }
  if (!opts.allowLinkLocal) {
    const host = parsed.hostname.replace(/^\[|\]$/g, '')
    const parts = host.split('.')
    if (
      parts.length === 4 &&
      parts.every((p) => /^\d+$/.test(p)) &&
      Number(parts[0]) === 169 &&
      Number(parts[1]) === 254
    ) {
      return { ok: false, reason: 'link-local-requires-explicit-opt-in' }
    }
  }
  return { ok: true }
}

/**
 * 生成 Markdown 格式的采集与轮换简报。
 *
 * 历史问题：本函数读的是 `report.dryRun` / `categoriesProcessed` / `totalHarvested` /
 * `summary.freshnessScoreAverage` / `details[]` —— 这套字段**不属于** `VideoHarvestReport`
 * （真实字段是 totalCheckedCategories / totalAddedCount / totalReplacedCount /
 * categorySummaries / degradedKeywords）。两套结构从未对齐，只是因为类型名
 * `HarvestRunReport` 根本不存在、又被 `ignoreBuildErrors` 放行，才一直没报错。
 *
 * 后果：配置 HARVEST_WEBHOOK_URL 后，`report.summary.freshnessScoreAverage` 会抛
 * TypeError，而调用方是 `void sendHarvestWebhookNotification(...)` → unhandled rejection。
 */
export function formatHarvestMarkdownReport(report: VideoHarvestReport): string {
  const lines: string[] = []
  lines.push('### 🚀 NavHub 视频知识库自动巡检与轮换简报')
  lines.push(`> 执行时间: ${new Date(report.timestamp).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}`)
  lines.push(`- **巡检分类**: ${report.totalCheckedCategories} 个`)
  lines.push(`- **本次新入库**: **${report.totalAddedCount}** 部`)
  lines.push(`- **替换过时内容**: **${report.totalReplacedCount}** 部`)

  const scanned = report.categorySummaries ?? []
  const withItems = scanned.filter(c => c.currentCount > 0)
  const avgFreshness = withItems.length > 0
    ? Math.round(withItems.reduce((sum, c) => sum + (c.averageFreshness ?? 0), 0) / withItems.length)
    : null
  lines.push(`- **全库平均新鲜度**: ${avgFreshness === null ? '—（暂无数据）' : `${avgFreshness} 分`}`)

  const changed = scanned.filter(c => c.addedCount > 0 || c.replacedCount > 0)
  if (changed.length > 0) {
    lines.push('', '#### 📌 各分类变更详情:')
    for (const c of changed) {
      lines.push(
        `- **${c.categoryTitle}**: 新增 +${c.addedCount}，替换 -${c.replacedCount}（当前均分 ${c.averageFreshness ?? '—'}）`
      )
    }
  }

  const degraded = report.degradedKeywords ?? []
  if (degraded.length > 0) {
    lines.push('', `#### ⚠️ 采集失败/跳过的关键词（${degraded.length}）:`)
    for (const d of degraded.slice(0, 10)) {
      lines.push(`- \`${d.keyword}\`：${d.reason}`)
    }
    if (degraded.length > 10) lines.push(`- …另有 ${degraded.length - 10} 条`)
  }

  return lines.join('\n')
}

/**
 * 分发推送 Webhook 告警通知
 */
export async function sendHarvestWebhookNotification(
  report: VideoHarvestReport,
  config?: WebhookConfig
): Promise<{ success: boolean; error?: string }> {
  const webhookUrl = config?.url || process.env.HARVEST_WEBHOOK_URL
  if (!webhookUrl) {
    return { success: true } // 未配置时静默忽略
  }

  // 2026-12-05 R70：协议 + 链路本地校验（与 alerts.ts 同口径）；不合规直接
  // 拒绝，不发请求。显式声明走 HARVEST_WEBHOOK_ALLOW_LINK_LOCAL=1。
  const checked = validateHarvestWebhookUrl(webhookUrl, {
    allowLinkLocal: process.env.HARVEST_WEBHOOK_ALLOW_LINK_LOCAL === '1',
  })
  if (!checked.ok) {
    return { success: false, error: `Webhook URL 未通过校验: ${checked.reason}` }
  }

  try {
    // 放在 try 内：格式化本身也可能因为脏数据抛错，
    // 之前它在 try 外，调用方又是 `void ...` → unhandled rejection。
    const markdownContent = formatHarvestMarkdownReport(report)
    let payload: Record<string, unknown>

    // 按解析后的主机名判定平台，不做子串匹配（evil.com/?feishu.cn 不算飞书）
    if (isAllowedHost(webhookUrl, ['feishu.cn', 'larksuite.com'])) {
      // 飞书富文本/卡片消息
      payload = {
        msg_type: 'interactive',
        card: {
          header: {
            title: {
              tag: 'plain_text',
              content: `🎬 视频库自动轮换通知 [${report.dryRun ? '预览（未写库）' : '已应用'}]`
            },
            template: report.totalReplacedCount > 0 ? 'orange' : 'blue'
          },
          elements: [
            {
              tag: 'markdown',
              content: markdownContent
            }
          ]
        }
      }
    } else if (isAllowedHost(webhookUrl, ['dingtalk.com'])) {
      // 钉钉 Markdown 消息
      payload = {
        msgtype: 'markdown',
        markdown: {
          title: '🎬 视频知识库自动轮换报告',
          text: markdownContent
        }
      }
    } else if (isAllowedHost(webhookUrl, ['slack.com'])) {
      // Slack 消息
      payload = {
        text: `*🎬 视频知识库自动轮换报告*\n\n${markdownContent}`
      }
    } else {
      // 通用 Webhook 规范
      payload = {
        event: 'video.harvest.completed',
        report,
        markdown: markdownContent,
        sentAt: Date.now()
      }
    }

    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      // 不跟随重定向（与 alerts.ts SEC-22 同口径）：守卫只校验初始 URL，
      // 自动跟随 302/307 可把 POST 带到 169.254/16 等被明令拒绝的目标。
      redirect: 'manual',
      signal: AbortSignal.timeout(8000)
    })

    if (!response.ok) {
      // 只回状态码，不回响应体：上游响应体可能原样回显请求 URL（含机器人 token），
      // 而调用方会把 error 串写进日志/报告（2026-12-05 R70）。
      return { success: false, error: `Webhook returned HTTP ${response.status}` }
    }

    return { success: true }
  } catch {
    // 只记固定文案，不打印 err 对象：fetch 失败的 cause 里可能含目标地址
    //（如 `connect ECONNREFUSED 169.254.169.254:80`），会把 URL 带进日志。
    console.error('[WebhookNotifier] Failed to send notification')
    return { success: false, error: 'Webhook 投递失败' }
  }
}
