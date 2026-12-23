/**
 * 投稿回执用户旅程守卫（PR #1243 复核 ISSUES 1+2）：
 * 表单须展示可复制的查询凭据 siteId（number 只是哈希展示号、不可查），
 * www 须有查询入口：BFF GET 透传中枢 receipt 端点 + 前端查询组件。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayPath(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return hit
}
const overlaySource = (rel: string) => readFileSync(overlayPath(rel), 'utf8')

describe('投稿回执闭环：凭据可复制 + www 查询入口', () => {
  it('表单成功态展示可复制 siteId 查询凭据，不只展示哈希编号', () => {
    const form = overlaySource('src/components/submission-form.tsx')
    expect(form).toContain('result.receipt.siteId')
    // 复制走统一 copyText（非安全上下文直调 Clipboard API 会同步抛错且无反馈，#1340）
    expect(form).toContain('copyText(result.receipt!.siteId)')
    expect(form).not.toContain('navigator.clipboard')
    expect(form).toContain('查询凭据')
  })

  it('BFF GET /api/submissions/receipt/[siteId] 透传中枢且不缓存', () => {
    const bff = overlaySource('src/app/api/submissions/receipt/[siteId]/route.ts')
    expect(bff).toContain("'/api/submissions/receipt/'")
    expect(bff).toContain('hubBaseUrl()')
    expect(bff).toContain('no-store')
  })

  it('BFF 转发净化 XFF，中枢限流按真实 IP 分桶不全站共桶', () => {
    const bff = overlaySource('src/app/api/submissions/receipt/[siteId]/route.ts')
    expect(bff).toContain('sanitizeForwardedFor')
    expect(bff).toContain("request.headers.get('x-forwarded-for')")
    expect(bff).toContain("'x-forwarded-for'")
  })

  it('复制按钮有成功/失败反馈，不静默失败', () => {
    const form = overlaySource('src/components/submission-form.tsx')
    expect(form).toContain('已复制')
    expect(form).toContain('复制失败')
    expect(form).toContain("setCopyState(copied.ok ? 'done' : 'failed')")
    // 新投稿重置复制态，防新凭据继承「已复制」假成功
    expect(form).toContain("setCopyState('idle')")
  })

  it('查询组件凭 siteId 查状态，含 rejected 原因展示，挂在投稿页', () => {
    const lookup = overlaySource('src/components/submission-receipt-lookup.tsx')
    expect(lookup).toContain('/api/submissions/receipt/')
    expect(lookup).toContain('rejected')
    expect(lookup).toContain('reason')
    const page = overlaySource('src/app/submit/page.tsx')
    expect(page).toContain('SubmissionReceiptLookup')
  })
})
