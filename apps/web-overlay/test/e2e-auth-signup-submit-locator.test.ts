/**
 * E2E 注册页提交按钮定位器守卫（fixall 2026-12-21 14:17，#844）。
 *
 * 背景：auth-flow「慢速加载」用例用 `form button[type="submit"]` 定位注册
 * 提交按钮，但全站聊天挂件同页渲染了另一个 submit 按钮（xm-send「发送」），
 * Playwright strict mode 命中 2 个元素确定性判红（#1144 CI job
 * 156544223740 实证，retry 同败）。定位器必须按可访问名锁定两态文案（未就绪「正在准备表单…」/就绪「注册」），
 * exact「注册」在慢速加载阶段找不到元素（#1153 首版 CI 实证）；本守卫防退回。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

function authFlowSpec(): string {
  const candidates = ['../../../e2e/auth-flow.spec.ts', '../../e2e/auth-flow.spec.ts'].map((rel) =>
    fileURLToPath(new URL(rel, import.meta.url)),
  )
  const hit = candidates.find((p) => existsSync(p))
  if (!hit) throw new Error('无法定位 e2e/auth-flow.spec.ts（候选：' + candidates.join(' | ') + '）')
  return readFileSync(hit, 'utf8')
}

describe('E2E 注册页提交按钮定位器（防聊天挂件 submit 污染）', () => {
  it('慢速加载用例按两态可访问名锁定，不用裸 form submit 选择器', () => {
    const src = authFlowSpec()
    expect(src).not.toContain(`locator('form button[type="submit"]')`)
    expect(src).toContain(`const submit = page.getByRole('button', { name: /^(注册|正在准备表单…)$/ });`)
  })
})
