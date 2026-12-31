/**
 * submissions GitHub 通道守卫。
 *
 * 中枢通道有 5 次/小时限流 + zod 长度上限；GitHub 通道此前只有真值
 * 检查：未登录可无限建 Issue 洪泛仓库、@mention 骚扰、超长字段插值
 * 进 Issue（title 超 256 被 GitHub 422 误报 500）、非字符串插值出
 * [object Object]。修复：共用入口按中枢口径校验类型/长度，GitHub
 * 分支加单 IP 5/小时 + 全局 60/小时限流回 429。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { RateLimiter } from '../src/lib/csp-report'
import {
  GITHUB_SUBMISSION_RATE,
  SUBMISSION_FIELD_LIMITS,
  validateSubmissionFields,
} from '../src/lib/submission-guard'
import type { SubmissionData } from '../src/types/submission'

const valid: SubmissionData = {
  title: '示例工具',
  url: 'https://example.com',
  description: '一个示例',
  category: 'ai-tools',
}

describe('validateSubmissionFields', () => {
  it('合法投稿放行（含可选字段缺省）', () => {
    expect(validateSubmissionFields(valid)).toBeNull()
    expect(
      validateSubmissionFields({ ...valid, subcategory: 'chat', submitterNote: '备注' }),
    ).toBeNull()
  })

  it('超长字段拒绝（与中枢口径一致）', () => {
    expect(
      validateSubmissionFields({ ...valid, title: 'x'.repeat(SUBMISSION_FIELD_LIMITS.title + 1) }),
    ).toContain('网站名称')
    expect(
      validateSubmissionFields({
        ...valid,
        description: 'x'.repeat(SUBMISSION_FIELD_LIMITS.description + 1),
      }),
    ).toContain('网站描述')
    expect(
      validateSubmissionFields({ ...valid, url: `https://e.com/${'x'.repeat(2048)}` }),
    ).toContain('网站地址')
    expect(
      validateSubmissionFields({
        ...valid,
        submitterNote: 'x'.repeat(SUBMISSION_FIELD_LIMITS.submitterNote + 1),
      }),
    ).toContain('投稿者备注')
  })

  it('非字符串字段拒绝，不插值脏数据', () => {
    const dirty = { ...valid, title: { toString: () => 'x' } } as unknown as SubmissionData
    expect(validateSubmissionFields(dirty)).toContain('格式不正确')
    const dirtyNote = { ...valid, submitterNote: 123 } as unknown as SubmissionData
    expect(validateSubmissionFields(dirtyNote)).toContain('格式不正确')
  })

  it('恰在上限放行', () => {
    expect(
      validateSubmissionFields({ ...valid, title: 'x'.repeat(SUBMISSION_FIELD_LIMITS.title) }),
    ).toBeNull()
  })
})

describe('GitHub 通道限流口径', () => {
  it('单 IP 第 6 次/小时被拒，全局帽兜底', () => {
    const limiter = new RateLimiter(
      GITHUB_SUBMISSION_RATE.perIpPerHour,
      GITHUB_SUBMISSION_RATE.globalPerHour,
      GITHUB_SUBMISSION_RATE.windowMs,
    )
    const now = 1_700_000_000_000
    for (let i = 0; i < GITHUB_SUBMISSION_RATE.perIpPerHour; i++) {
      expect(limiter.allow('1.2.3.4', now + i)).toBe(true)
    }
    expect(limiter.allow('1.2.3.4', now + 100)).toBe(false)
    expect(limiter.allow('5.6.7.8', now + 100)).toBe(true)
  })
})

describe('路由接线守卫', () => {
  const route = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../src/app/api/submissions/route.ts'),
    'utf8',
  )

  it('字段校验在分通道之前（两通道共用）', () => {
    const validateAt = route.indexOf('validateSubmissionFields(data)')
    const hubAt = route.indexOf('if (!hasGithubChannel())')
    expect(validateAt).toBeGreaterThan(-1)
    expect(hubAt).toBeGreaterThan(validateAt)
  })

  it('限流只在 GitHub 分支、建 Issue 之前，超限回 429', () => {
    const hubAt = route.indexOf('if (!hasGithubChannel())')
    const limitAt = route.indexOf('githubSubmissionLimiter.allow(clientKey)')
    const issueAt = route.indexOf('/issues`')
    expect(limitAt).toBeGreaterThan(hubAt)
    expect(issueAt).toBeGreaterThan(limitAt)
    expect(route).toContain('status: 429')
  })
})
