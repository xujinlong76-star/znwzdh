/**
 * 投稿通道守卫（G1）：中枢为唯一投稿/审核队列，GitHub Issue 旁路已关闭。
 *
 * 此前 GITHUB_OWNER/REPO/PAT 三变量配齐时，投稿 BFF 会分流去建 GitHub Issue，
 * 审核也走 Issue 标签/留言/关 Issue——与中枢队列双轨，存在审错队列风险，
 * 且三变量同时供存储/资源功能，配齐即误触发。G1 删除两路由的 GitHub 分支：
 * POST 恒 submitToHub、GET 恒中枢转发、PATCH 恒中枢转发；三变量此后只供
 * 存储/资源功能，不控制投稿通道。本守卫钉死旁路不复活、防删过头。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

const route = overlaySource('src/app/api/submissions/route.ts')
const numberRoute = overlaySource('src/app/api/submissions/[number]/route.ts')
const types = overlaySource('src/types/submission.ts')
const envExample = readFileSync(resolve(HERE, '..', '..', '..', '.env.example'), 'utf8')

const FORBIDDEN = [
  'hasGithubChannel',
  'GITHUB_OWNER',
  'GITHUB_REPO',
  'GITHUB_PAT',
  'api.github.com',
  'generateIssueBody',
  'parseSubmissionFromIssueBody',
  'commitFile',
  '@/lib/github',
]

describe('投稿通道：中枢唯一，GitHub 旁路关闭', () => {
  it('两路由源码均无 GitHub 分流残留', () => {
    for (const token of FORBIDDEN) {
      expect(route, `submissions/route.ts 不得含 ${token}`).not.toContain(token)
      expect(numberRoute, `submissions/[number]/route.ts 不得含 ${token}`).not.toContain(token)
    }
  })

  it('types 删除 Issue 三导出，保留在用类型', () => {
    for (const token of ['SUBMISSION_LABELS', 'generateIssueBody', 'parseSubmissionFromIssueBody']) {
      expect(types, `types/submission.ts 不得含 ${token}`).not.toContain(token)
    }
    for (const token of ['SubmissionData', 'SubmissionIssue', 'SubmissionResponse']) {
      expect(types, `types/submission.ts 须保留 ${token}`).toContain(token)
    }
  })

  it('中枢路径仍在（防删过头）', () => {
    expect(route).toContain('submitToHub')
    expect(route).toContain("HUB_BASE + '/api/submissions'")
    // [number] 中枢 PATCH 转发锚点：先断言锚存在再 slice，防 -1 假绿
    const anchor = '${HUB_BASE}/api/submissions/${encodeURIComponent(issueNumber)}'
    const start = numberRoute.indexOf(anchor)
    expect(start, '中枢 PATCH 转发锚点必须存在').toBeGreaterThanOrEqual(0)
    const forward = numberRoute.slice(start, start + 600)
    expect(forward).toContain("method: 'PATCH'")
  })

  it('.env.example 三变量仍在且注明不控制投稿（防误删误伤存储/资源功能）', () => {
    for (const token of ['GITHUB_OWNER=', 'GITHUB_REPO=', 'GITHUB_PAT=']) {
      expect(envExample, `.env.example 须保留 ${token}`).toContain(token)
    }
    expect(envExample).toContain('不控制投稿')
  })
})
