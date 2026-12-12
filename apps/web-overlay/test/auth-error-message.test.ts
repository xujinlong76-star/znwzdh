/**
 * 注册失败文案守卫：中枢包络的 error/code 是机器码，绝不原样露给用户；
 * 优先服务端人话，校验明细翻中文，兜底给可行动的一句话。
 */
import { describe, expect, it } from 'vitest'
import { describeSignupFailure } from '../src/lib/auth-error-message'

describe('describeSignupFailure', () => {
  it('原始 BAD_REQUEST 包络翻成人话，不露机器码', () => {
    const out = describeSignupFailure(
      { ok: false, error: 'BAD_REQUEST', code: 'BAD_REQUEST', message: '参数无效' },
      400,
    )
    expect(out).not.toContain('BAD_REQUEST')
    expect(out).toContain('检查')
  })

  it('校验明细按字段翻中文，不透出英文原文与字段名', () => {
    const out = describeSignupFailure(
      {
        error: 'BAD_REQUEST',
        message: '参数无效',
        details: [{ path: ['email'], message: 'String must contain at least 1 character(s)' }],
      },
      400,
    )
    expect(out).toContain('邮箱')
    expect(out).not.toContain('String')
    expect(out).not.toContain('email')
  })

  it('服务端人话优先透出（邮箱格式/标识不可用）', () => {
    expect(
      describeSignupFailure({ error: 'BAD_REQUEST', message: '邮箱格式不正确' }, 400),
    ).toBe('邮箱格式不正确')
    expect(
      describeSignupFailure(
        { error: 'CONFLICT', message: '该标识不可用，请更换或直接登录 / 找回密码' },
        409,
      ),
    ).toContain('不可用')
  })

  it('只有机器码时按码映射，未知码兜底且不露码', () => {
    expect(describeSignupFailure({ error: 'CONFLICT' }, 409)).toContain('不可用')
    const out = describeSignupFailure({ error: 'SOME_WEIRD_CODE' }, 400)
    expect(out).not.toContain('SOME_WEIRD_CODE')
    expect(out.length).toBeGreaterThan(8)
  })

  it('5xx 与 429 给服务侧说法，不怪用户输入', () => {
    expect(describeSignupFailure({ error: 'INTERNAL' }, 500)).toContain('暂时不可用')
    expect(describeSignupFailure(null, 429)).toContain('频繁')
  })
})
