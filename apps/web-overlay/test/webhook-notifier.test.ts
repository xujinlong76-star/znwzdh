/**
 * 采集 webhook 通知校验（2026-12-05 R70，W4b 新建）。
 *
 * 与 apps/api/src/alerts.ts 同口径：协议须为 http/https；字面 IP 落在
 * 169.254.0.0/16 默认拒绝（云元数据段），除非运维显式声明
 * HARVEST_WEBHOOK_ALLOW_LINK_LOCAL=1。URL（含机器人 token）永不记入日志与
 * 返回的错误串；非 200 只回状态码，不回上游响应体。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  sendHarvestWebhookNotification,
  validateHarvestWebhookUrl,
} from '../src/lib/webhook-notifier'
import type { VideoHarvestReport } from '../src/lib/video-harvester'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function stubFetch(status = 200, body = 'ok') {
  const calls: Array<{ url: string; body: string; redirect?: string }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), body: String(init?.body ?? ''), redirect: init?.redirect })
      return new Response(body, { status })
    }),
  )
  return calls
}

function report(): VideoHarvestReport {
  return {
    timestamp: Date.now(),
    dryRun: true,
    totalCheckedCategories: 1,
    totalHarvestedCount: 0,
    totalAddedCount: 0,
    totalReplacedCount: 0,
    additions: [],
    replacements: [],
    degradedKeywords: [],
    categorySummaries: [],
  }
}

describe('validateHarvestWebhookUrl（R70）', () => {
  it('https / http 正常 webhook 通过', () => {
    expect(validateHarvestWebhookUrl('https://hooks.feishu.cn/hook')).toEqual({ ok: true })
    expect(validateHarvestWebhookUrl('http://10.0.0.5:8080/hook')).toEqual({ ok: true })
  })

  it('非 http(s) 协议拒绝', () => {
    expect(validateHarvestWebhookUrl('ftp://alert.example/hook')).toEqual({
      ok: false,
      reason: 'protocol-not-allowed',
    })
  })

  it('非法 URL 拒绝', () => {
    expect(validateHarvestWebhookUrl('not a url')).toEqual({ ok: false, reason: 'invalid-url' })
  })

  it('169.254.0.0/16 字面 IP 默认拒绝，显式声明才放行', () => {
    expect(validateHarvestWebhookUrl('http://169.254.169.254/latest/meta-data/')).toEqual({
      ok: false,
      reason: 'link-local-requires-explicit-opt-in',
    })
    expect(
      validateHarvestWebhookUrl('http://169.254.169.254/latest/meta-data/', {
        allowLinkLocal: true,
      }),
    ).toEqual({ ok: true })
  })

  it('主机名形式不做 DNS 后判定（契约局限，见 webhook-notifier 注释）', () => {
    expect(validateHarvestWebhookUrl('https://metadata.google.internal/hook')).toEqual({
      ok: true,
    })
  })
})

describe('sendHarvestWebhookNotification（R70）', () => {
  it('未配置 URL 时静默忽略，不发请求', async () => {
    const calls = stubFetch()
    expect(await sendHarvestWebhookNotification(report())).toEqual({ success: true })
    expect(calls).toHaveLength(0)
  })

  it('无效 URL 不发请求，返回校验失败', async () => {
    const calls = stubFetch()
    const result = await sendHarvestWebhookNotification(report(), {
      url: 'http://169.254.169.254/hook',
    })
    expect(result.success).toBe(false)
    expect(result.error).toContain('未通过校验')
    expect(result.error).not.toContain('169.254.169.254')
    expect(calls).toHaveLength(0)
  })

  it('显式声明 HARVEST_WEBHOOK_ALLOW_LINK_LOCAL=1 后链路本地地址可投递', async () => {
    const calls = stubFetch()
    vi.stubEnv('HARVEST_WEBHOOK_ALLOW_LINK_LOCAL', '1')
    const result = await sendHarvestWebhookNotification(report(), {
      url: 'http://169.254.169.254/hook',
    })
    expect(result).toEqual({ success: true })
    expect(calls).toHaveLength(1)
  })

  it('200 即成功；飞书地址走 interactive 卡片 payload', async () => {
    const calls = stubFetch()
    const result = await sendHarvestWebhookNotification(report(), {
      url: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc',
    })
    expect(result).toEqual({ success: true })
    expect(calls).toHaveLength(1)
    const payload = JSON.parse(calls[0]!.body) as { msg_type?: string }
    expect(payload.msg_type).toBe('interactive')
  })

  it('非 200 只回状态码，不回上游响应体（响应体可能回显含 token 的 URL）', async () => {
    const calls = stubFetch(500, 'upstream echoed https://hooks.slack.com/services/SECRET-TOKEN')
    const result = await sendHarvestWebhookNotification(report(), {
      url: 'https://hooks.slack.com/services/T000/B000/XXXX',
    })
    expect(result.success).toBe(false)
    expect(result.error).toBe('Webhook returned HTTP 500')
    expect(result.error).not.toContain('SECRET-TOKEN')
    expect(calls).toHaveLength(1)
  })

  it('不跟随重定向：302 按未送达处理，防绕过链路本地守卫（SEC-22 同口径）', async () => {
    const calls = stubFetch(302, '')
    const result = await sendHarvestWebhookNotification(report(), {
      url: 'https://hooks.example.com/hook',
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.redirect).toBe('manual')
    expect(result).toEqual({ success: false, error: 'Webhook returned HTTP 302' })
  })

  it('fetch 抛错只回固定文案，不带目标地址', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('connect ECONNREFUSED 169.254.169.254:80')
      }),
    )
    const result = await sendHarvestWebhookNotification(report(), {
      url: 'https://hooks.example.com/hook',
    })
    expect(result).toEqual({ success: false, error: 'Webhook 投递失败' })
  })
})
