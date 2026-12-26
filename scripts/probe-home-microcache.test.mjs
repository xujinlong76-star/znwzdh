import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * probe-home-microcache 防回归（2026-12-26 真栈探针实测 bug）：
 * 7 处 scriptSrcOf 调用误传 fetch Response 而非 res.headers，实跑
 * `headers.get is not a function`，探针恒 FAIL 且掩盖真结果。
 * 本守卫在旧代码上必红：裸标识符调用 7 处、.headers 调用 0 处、无 --self-test。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = resolve(HERE, 'probe-home-microcache.mjs')

describe('probe-home-microcache scriptSrcOf 传参', () => {
  it('全部调用传 .headers，无裸 Response 标识符调用', () => {
    const src = readFileSync(SCRIPT, 'utf8')
    const callLines = src
      .split('\n')
      .filter((l) => l.includes('scriptSrcOf(') && !l.includes('function scriptSrcOf'))
      .filter((l) => !l.includes('probe-guard-allow'))
    const headerCalls = callLines.filter((l) => /scriptSrcOf\([A-Za-z_$][\w$]*\.headers\)/.test(l))
    // unavailable×2 + 匿名 + cookie×2 + 旁路循环 + 伪造头 = 7 处 CSP 断言
    expect(headerCalls.length).toBeGreaterThanOrEqual(7)
    const bareCalls = callLines.filter((l) =>
      /scriptSrcOf\((r1|r2|rc1|rc2|ra|rs|rq|rf|res)\)/.test(l),
    )
    expect(bareCalls).toEqual([])
    expect(src).toContain("typeof headers.get !== 'function'")
  })

  it('--self-test 无网络自检通过（Headers 提取/report-only/误传 Response 抛错）', () => {
    const out = execFileSync(process.execPath, [SCRIPT, '--self-test'], { encoding: 'utf8' })
    expect(out).toContain('self-test PASS')
  })
})
