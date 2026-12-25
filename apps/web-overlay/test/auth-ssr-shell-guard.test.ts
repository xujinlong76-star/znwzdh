/**
 * auth 四页 SSR 直出守卫（2026-12-26，5395；备稿 5375 A 案）。
 *
 * 修的是什么：signin/signup/reset-password/verify-email 四页用
 * useSearchParams + 整页 Suspense 包裹，预渲染只出壳（signin 转圈、
 * 其余三页 fallback={null} 空白），表单须等 JS 水合才出现。
 * 修法：query 只在 effect/handler 内用 window.location.search 现读，
 * callbackUrl 白名单 normalizeCallbackUrl 不变，render 期不读 window。
 * forgot-password 为对照组（本就直出，不动）。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
/** overlay 与 apps/web 两份布局下都指向包根 */
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')
const page = (name: string) => read(`src/app/auth/${name}/page.tsx`)

const PAGES = ['signin', 'signup', 'reset-password', 'verify-email'] as const

describe('auth 四页：去 CSR bailout，预渲染直出表单', () => {
  for (const name of PAGES) {
    it(`${name} 不含 useSearchParams / 整页 Suspense，query 现读`, () => {
      const src = page(name)
      expect(src).not.toContain('useSearchParams')
      expect(src).not.toContain('<Suspense')
      expect(src).not.toContain('fallback={null}')
      expect(src).toContain('window.location.search')
      // render/useState 初始化器禁读 window（防水合不一致）
      expect(src).not.toMatch(/useState\(\(\) =>[^)]*window/)
    })
  }

  it('signin 直出登录表单，无转圈壳，白名单不变', () => {
    const src = page('signin')
    expect(src).not.toContain('加载登录页面')
    expect(src).toContain('<form')
    expect(src).toContain('type="password"')
    expect(src).toContain('normalizeCallbackUrl')
    expect(src).toContain('DEFAULT_CALLBACK_URL')
    expect(src).toContain('export default function SignInPage()')
  })

  it('signup 直出注册表单，callbackUrl 挂载后更新', () => {
    const src = page('signup')
    expect(src).toContain('<form')
    expect(src).toContain('DEFAULT_CALLBACK_URL')
    expect(src).toContain('export default function SignUpPage()')
  })

  it('reset-password 直出表单，token 在 handleSubmit 内现读', () => {
    const src = page('reset-password')
    expect(src).toContain('<form')
    expect(src).toContain('/api/hub/account/reset-password')
    expect(src.indexOf('handleSubmit')).toBeGreaterThan(-1)
    // 真 token 只在提交 handler 内现读（挂载 effect 只读存在性，见下条）：
    // handler 之后的 window.location.search 即提交现读点
    expect(src.lastIndexOf('window.location.search')).toBeGreaterThan(src.indexOf('handleSubmit'))
    expect(src).toContain('export default function ResetPasswordPage()')
  })

  it('reset-password 缺 token 警告条与禁用走 hasToken 三态，无悬空 token 引用', () => {
    const src = page('reset-password')
    // 警告条文案保留（防删警告条蒙混过关，6061）
    expect(src).toContain('缺少重置令牌，请通过邮件中的链接进入本页面')
    // token 存在性进三态 state：null=未挂载（SSR 首屏无假警告/不禁用）、
    // false=挂载后确认缺 token（警告+禁用）、true=有 token
    expect(src).toMatch(/const \[hasToken, setHasToken\] = useState<boolean \| null>\(null\)/)
    expect(src).toContain('hasToken === false')
    // 挂载 effect 必须把存在性写进三态（6097 非阻塞观察补硬）：
    // 删 effect 会使 hasToken 恒 null、警告永不显，旧守卫仍绿
    expect(src).toMatch(
      /useEffect\(\(\) => \{\s*setHasToken\(Boolean\(new URLSearchParams\(window\.location\.search\)\.get\('token'\)\)\)\s*\}, \[\]\)/,
    )
    // 警告条条件绑死三态 false（防只留文案、删条件）
    expect(src).toContain('{hasToken === false && !successMessage && (')
    // 三处 disabled（新密码/确认/提交）计数绑死（6097）：
    // 删一两处旧守卫仍绿，计数须恰为 3
    expect(src.match(/disabled=\{isLoading \|\| hasToken === false\}/g) ?? []).toHaveLength(3)
    // render 期不得再引用未声明的 token（f9436c72 悬空引用四处，TS2304）：
    // 警告条与三处 disabled 一律改走 hasToken
    expect(src).not.toContain('{!token')
    expect(src).not.toContain('disabled={isLoading || !token}')
    expect(src).not.toMatch(/!token\b/)
  })

  it('verify-email 直出验证中卡，started 防重与缺 token 文案不变', () => {
    const src = page('verify-email')
    expect(src).toContain('邮箱验证')
    expect(src).toContain('正在验证你的邮箱...')
    expect(src).toContain('started.current')
    expect(src).toContain('缺少验证令牌，请通过邮件中的链接进入本页面')
    expect(src).toContain('export default function VerifyEmailPage()')
  })

  it('对照组 forgot-password 本就直出（证明守卫非恒红）', () => {
    const src = page('forgot-password')
    expect(src).not.toContain('useSearchParams')
    expect(src).not.toContain('<Suspense')
    expect(src).toContain('<form')
  })
})
