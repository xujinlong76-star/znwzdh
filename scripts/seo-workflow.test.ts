import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { parseWorkflow, splitJobSteps, stripYamlCommentLines } from './lib/ci-workflow.mjs'
import { defusedEntryFor } from './lib/ci-defused.mjs'

it('PR 真实 HTTP SEO 检查进入阻塞作业并保留 JSON 证据', () => {
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')
  const parsed = parseWorkflow(ci)
  expect(parsed.aggregated).toContain('check-isr-live')
  const previewJob = parsed.jobs.find(job => job.name === 'check-isr-live')!
  const steps = splitJobSteps(previewJob.block).map(stripYamlCommentLines)
  const audit = steps.find(step => /^\s+id: seo-http$/m.test(step))!
  expect(audit).toBeDefined()
  expect(audit).not.toMatch(/continue-on-error:|\|\|\s*true/)
  expect(audit).toContain('node scripts/seo-audit.mjs --base=http://localhost:3000')
  const upload = steps.find(step => /path: \/tmp\/seo-audit-pr.json/.test(step))!
  expect(upload).toContain('always()')
  expect(defusedEntryFor('check-isr-live')?.gates.map(gate => gate.id)).toContain('seo-http')
  const web = parsed.jobs.find(job => job.name === 'test-web')!
  expect(splitJobSteps(web.block).find(step => /id: web-lint/.test(step))).toContain('eslint . --max-warnings 0')
})

it('运行时审计有 nightly 和成功生产部署触发，权限只读且不提交 IndexNow', () => {
  const workflow = readFileSync(new URL('../.github/workflows/seo-runtime.yml', import.meta.url), 'utf8')
  expect(workflow).toContain('schedule:')
  expect(workflow).toContain('deployment_status:')
  expect(workflow).toContain("github.event.deployment_status.state == 'success'")
  expect(workflow).toContain('contents: read')
  expect(workflow).toContain('node scripts/seo-audit.mjs')
  expect(workflow).not.toContain('indexnow-submit')
})
