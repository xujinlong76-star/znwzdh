/**
 * 投稿审核标识守卫（5405 ISSUE-1 / 5415 备稿）：
 * 管理台只传 djb2 hash number 时，撞号投稿中枢回 409 且 UI 无重试入口，
 * 永久审不了。修复口径：管理台优先传列表已下发的真实 siteId，
 * Next PATCH 按通道分流校验（GitHub 通道仍纯数字 Issue 号；
 * 中枢通道放行 siteId 形态 + 兼容旧 hash number），409 的 siteIds 透传。
 * 本文件为源码守卫（同 submission-receipt-lookup.test.ts 风格）；
 * 行为用例（mock 中枢/GitHub、env 分流）见 5415 REPORT 守卫设计表，
 * 实施线须一并落地，不得只靠源码断言冒充行为验证。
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

describe('投稿审核标识：siteId 优先、按通道分流校验', () => {
  it('SubmissionIssue 类型带可选 siteId（中枢列表已下发、此前类型漏声明）', () => {
    const types = overlaySource('src/types/submission.ts')
    // 只看 SubmissionIssue 块：SubmissionResponse 本就有 siteId，全文断言会假绿
    const issueBlock = types.slice(types.indexOf('interface SubmissionIssue'), types.indexOf('interface SubmissionResponse'))
    expect(issueBlock).toContain('siteId?: string')
  })

  it('管理台通过/驳回都传 reviewId（siteId 优先、回退 number），不再直传 hash number', () => {
    const page = overlaySource('src/app/admin/submissions/page.tsx')
    expect(page).toContain('submission.siteId ?? String(submission.number)')
    expect(page).toContain('encodeURIComponent')
    expect(page).toContain('/api/submissions/${reviewId(submission)}')
    expect(page).toContain('/api/submissions/${reviewId(selectedSubmission)}')
    expect(page).not.toContain('/api/submissions/${submission.number}')
    expect(page).not.toContain('/api/submissions/${selectedSubmission.number}')
  })

  it('Next PATCH 按通道分流：GitHub 纯数字，中枢放行 siteId 形态并兼容旧 number', () => {
    const route = overlaySource('src/app/api/submissions/[number]/route.ts')
    expect(route).toContain('const idValid = hasGithubChannel()')
    // siteId 形态与 receipt 路由同口径
    expect(route).toContain('/^[A-Za-z0-9_-]{8,64}$/')
    // 不得退回无条件纯数字入口闸（那正是 siteId 被 400 挡死的死路）
    expect(route).not.toContain("if (!/^\\d+$/.test(issueNumber) || Number(issueNumber) <= 0) {")
  })

  it('中枢 409 的 siteIds 经 Next 透传，调用方有精确重试入口', () => {
    const route = overlaySource('src/app/api/submissions/[number]/route.ts')
    expect(route).toContain('Array.isArray(siteIds)')
    expect(route).toContain('...(Array.isArray(siteIds) ? { siteIds } : {})')
  })

  it('GitHub helper 的纯数字纵深校验保留（siteId 不得漏进 GitHub API URL）', () => {
    const route = overlaySource('src/app/api/submissions/[number]/route.ts')
    // updateIssueLabels / addIssueComment / closeIssue 三处 helper 各自校验
    expect(route.match(/if \(!\/\^\\d\+\$\/\.test\(issueNumber\)\)/g)?.length).toBe(3)
  })
})
