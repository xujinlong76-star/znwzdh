/**
 * /admin 单跳守卫（前端升级 §6.2）。
 *
 * proxy 的 /admin 守卫、readServerSession、readRemoteSession 三处会话读取
 * 此前串行两跳（get-session → auth-nh/session）；API 自解模式落地后三处
 * 只许一次 fetch 直达 /api/auth-nh/session。本守卫钉死「不再出现
 * /api/auth/get-session 的串行预取」，防双跳回潮。
 *
 * 例外：session-governance.ts 的 subject 来自独立已建立会话（auth()），
 * 其严格绑定校验保留，不在本守卫范围。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

const SINGLE_HOP_FILES = [
  'src/proxy.ts',
  'src/lib/auth-server-session.ts',
  'src/lib/auth.ts',
]

describe('/admin 会话读取单跳', () => {
  for (const rel of SINGLE_HOP_FILES) {
    it(`${rel} 不再串行预取 get-session`, () => {
      const src = overlaySource(rel)
      expect(src).not.toContain("/api/auth/get-session")
    })

    it(`${rel} 直达 auth-nh/session 自解端点`, () => {
      const src = overlaySource(rel)
      expect(src).toContain("/api/auth-nh/session")
    })
  }

  it('proxy /admin 守卫保留 fail-closed 重定向（未登录与 AccessDenied 两路）', () => {
    const src = overlaySource('src/proxy.ts')
    expect(src).toContain('/auth/signin?callbackUrl=')
    expect(src).toContain('error=AccessDenied')
    expect(src).toContain('isAdminAccessAllowed')
  })

  it('session-governance 严格绑定校验保留（subject 独立来源不单跳化）', () => {
    const src = overlaySource('src/lib/session-governance.ts')
    expect(src).toContain("'x-navhub-subject': session.user.id")
    expect(src).toContain('data.userId !== session.user.id')
  })
})
