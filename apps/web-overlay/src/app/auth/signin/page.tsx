'use client'

import { getCurrentSession, signInWithGithub, signInWithPassword } from '@/lib/auth-client'
import { useRouter } from 'next/navigation'
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Icons } from "@/components/icons"
import { useState, useEffect } from 'react'
import { useSiteViewModel } from '@/components/site-view-context'
import { useCurrentYear } from '@/lib/use-current-year'
import Link from 'next/link'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
} from "@/components/ui/card"
import { ShieldCheck, KeyRound, ArrowLeft, AlertCircle, CheckCircle2, Lock, User } from 'lucide-react'
import { NETWORK_FAILURE_STATUS, describeSignInFailure, isSignInSuccess } from '@/lib/signin-failure'
import { signinGithubPresentation } from '@/lib/signin-github-presentation'
import { DEFAULT_CALLBACK_URL, normalizeCallbackUrl } from '@/lib/safe-callback'
import { validateSignInForm } from '@/lib/auth-form-validation'

// 登录表单：账号密码登录，支持 OAuth 提供方，错误码映射中文提示。
// query 挂载后读 window.location.search 入 state（2026-12-26）：不用
// useSearchParams，避免 CSR bailout 把 SSR 首帧打成转圈空壳；初值均为
// SSR 安全值，首帧即完整表单。
function SignInContent() {
  const currentYear = useCurrentYear(useSiteViewModel()?.currentYear)
  const router = useRouter()
  const [callbackUrl, setCallbackUrl] = useState(DEFAULT_CALLBACK_URL)
  const [urlError, setUrlError] = useState<string | null>(null)
  const [justRegistered, setJustRegistered] = useState(false)
  const [registeredEmail, setRegisteredEmail] = useState('')
  // 静态外壳先于水合出现：慢速移动端抢先输入会被受控空状态盖掉，
  // 等挂载读参完成再开放输入与提交（与 signup 同款 isReady 门）。
  const [isReady, setIsReady] = useState(false)

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [errorAction, setErrorAction] = useState<'resend-verification' | 'forgot-password' | null>(null)
  const [isResending, setIsResending] = useState(false)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)
  // null = providers 探针未返回：先预留标签栏高度，返回后不跳版（2026-12-18）
  const [availableProviders, setAvailableProviders] = useState<string[] | null>(null)

  // 挂载后读 query 并探会话：必须先读参再探——否则已登录回跳会用初值
  // /me 误跳、丢掉 callbackUrl，指向 auth 页的防循环判断也会失效。
  // 已登录用户进登录页直接回跳（2026-12-18：此前已登录仍停在登录表单）。
  // callbackUrl 已过同源白名单；若它本身指向 auth 页则回首页防循环。
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const nextCallbackUrl = normalizeCallbackUrl(params.get('callbackUrl'), window.location.origin)
    setCallbackUrl(nextCallbackUrl)
    setUrlError(params.get('error'))
    setJustRegistered(params.get('registered') === '1')
    setRegisteredEmail(params.get('email') ?? '')
    setIsReady(true)
    let cancelled = false
    getCurrentSession()
      .then((session) => {
        if (cancelled || !session) return
        const target = nextCallbackUrl.startsWith('/auth/') ? '/' : nextCallbackUrl
        router.replace(target)
      })
      .catch(() => { /* 会话探测失败即按未登录处理，留在登录页即可 */ })
    return () => { cancelled = true }
    // 只在挂载时读一次参、探一次会话
  }, [])

  // 检测可用的登录方式
  useEffect(() => {
    fetch('/api/auth/providers')
      .then((res) => (res.ok ? res.json() : {}))
      .then((data) => {
        setAvailableProviders(Object.keys(data || {}))
      })
      .catch(() => {
        setAvailableProviders(['credentials'])
      })
  }, [])

  // 映射 URL 传来的 NextAuth 错误代码（与表单提交共用同一套文案，见 lib/signin-failure.ts）
  useEffect(() => {
    if (!urlError) return
    setErrorMessage(describeSignInFailure({ error: urlError }).message)
    // account_not_linked 等需要下一步动作（重发验证邮件）时一并渲染按钮，
    // 否则用户只看到提示却无路可走（2026-12-18）。
    setErrorAction(describeSignInFailure({ error: urlError }).action ?? null)
  }, [urlError])

  // 注册成功后跳回登录页：给出「已注册，请验证邮箱」的提示
  useEffect(() => {
    if (!justRegistered) return
    setErrorMessage(null)
    setSuccessMessage(
      registeredEmail
        ? `账号 ${registeredEmail} 已创建，请查收验证邮件完成激活`
        : '账号已创建，请查收验证邮件完成激活',
    )
  }, [justRegistered, registeredEmail])

  // 1. 凭证登录（密码 / Token）
  const handleCredentialsSignIn = async (e: React.FormEvent) => {
    e.preventDefault()
    setErrorMessage(null)
    setErrorAction(null)
    setSuccessMessage(null)
    // 空字段先在本地拦下并明说缺什么（见 lib/auth-form-validation）。
    const validationError = validateSignInForm(username, password)
    if (validationError) {
      setErrorMessage(validationError)
      return
    }
    setIsLoading(true)
    try {
      const res = await signInWithPassword({
        identifier: username.trim(),
        // 密码不 trim：注册/重置都按原文落哈希，登录 trim 会让带首尾
        // 空格的密码永远登不进来（2026-12-12 账号旅程深测）。
        password,
      })

      if (isSignInSuccess(res)) {
        // 软导航：留在当前文档内切到 /admin，admin layout 的 loading.tsx
        // 骨架随即接管等待态；硬导航会整文档卸载、白屏等 layout 的两次 await。
        router.push(callbackUrl)
        router.refresh()
        // 兜底：软导航在服务端慢时可能长时间不落地（登录已成功却停在
        // 「验证凭证中...」）。8s 后仍在登录页则硬跳转——会话 cookie 已
        // 落地，整文档导航必然能进目标页。
        window.setTimeout(() => {
          if (window.location.pathname.startsWith('/auth/signin')) {
            window.location.assign(callbackUrl)
          }
        }, 8000)
        return
      }
      // 失败（含「什么都没返回」）一律给出一句可行动的说明 —— 绝不静默收场：
      // 原来的兜底分支只把加载状态关掉，用户点下去什么都看不到。
      setIsLoading(false)
      const notice = describeSignInFailure(res)
      setErrorMessage(notice.message)
      setErrorAction(notice.action ?? null)
    } catch (err) {
      setIsLoading(false)
      setErrorMessage(describeSignInFailure({ status: NETWORK_FAILURE_STATUS }).message)
      console.error('Credentials signin error:', err)
    }
  }

  // SEC-02：一键进入旁路已删除。旁路须把 E2E 管理员口令经 NEXT_PUBLIC_ 打进客户端包
  // （playwright.config.ts 曾硬编码字面量口令并镜像进包），与 R49「生产无快捷通道」
  // 及 client-hardcoded-credentials 守卫相违。E2E 管理员登录改走正常密码表单
  // （e2e/helpers.ts signInAsAdmin），口令只从用例进程 env 取、不进包；
  // 服务端播种见 apps/api/src/admin-seed.ts（只认 NAVHUB_E2E_ADMIN_PASSWORD）。

  // 未验证邮箱：重发验证邮件（此前全站无此入口，邮件丢失即死路）
  const handleResendVerification = async () => {
    const email = username.trim()
    if (!email || isResending) return
    setIsResending(true)
    try {
      const res = await fetch('/api/hub/account/resend-verification', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        setErrorMessage(null)
        setErrorAction(null)
        setSuccessMessage(data?.message ?? '若该邮箱已注册且未验证，验证邮件已发送')
      } else {
        setErrorMessage(data?.error ?? '重新发送失败，请稍后重试')
      }
    } catch {
      setErrorMessage('网络异常，重新发送失败，请稍后重试')
    } finally {
      setIsResending(false)
    }
  }

  // 2. GitHub OAuth 登录
  const handleGithubSignIn = async () => {
    setErrorMessage(null)
    setIsLoading(true)
    try {
      await signInWithGithub(callbackUrl)
    } catch (error) {
      setIsLoading(false)
      setErrorMessage('无法唤起 GitHub 授权登录，请检查网络或使用密码登录')
      console.error('GitHub 登录失败:', error)
    }
  }

  const { hasGithub, brandCopy, tabsGridClass } = signinGithubPresentation(availableProviders ?? [])

  return (
    <div className="grid min-h-screen w-full lg:grid-cols-2 bg-background">
      <h1 className="sr-only">登录58q8</h1>
      {/* 左侧品牌展示 */}
      <div className="relative hidden h-full flex-col bg-muted p-10 text-white dark:border-r lg:flex select-none">
        <div className="absolute inset-0 bg-gradient-to-br from-zinc-950 via-zinc-900 to-zinc-950" />
        <div className="relative z-20 flex items-center text-lg font-medium">
          <Link href="/" className="flex items-center gap-2.5 transition-opacity hover:opacity-80">
            <div className="relative w-8 h-8 overflow-hidden rounded-none border border-white/20 shadow-md">
              <img
                src="/icons/icon-192.png"
                alt="58q8 Logo"
                className="object-cover w-full h-full"
              />
            </div>
            <div className="flex flex-col">
              <span className="text-xl font-bold leading-none tracking-tight text-white">
                58q8
              </span>
              <span className="text-[11px] text-zinc-400 mt-0.5 tracking-wider uppercase font-semibold">
                Control Center
              </span>
            </div>
          </Link>
        </div>
        <div className="relative z-20 my-auto max-w-md space-y-4">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary/20 border border-primary/30 text-primary text-xs font-medium">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>账号安全登录</span>
          </div>
          <h2 className="text-3xl font-extrabold tracking-tight text-zinc-100">
            收藏、同步与个性化推荐
          </h2>
          <p className="min-h-10 text-sm text-zinc-400 leading-relaxed">
            {brandCopy}
          </p>
        </div>
        <div className="relative z-20 mt-auto pt-6 border-t border-white/10 flex items-center justify-between text-xs text-zinc-400">
          {/* 年份由客户端时钟计算：客户端组件在 SSR 与 hydrate 各算一次，
              跨年边界（或时区差）会得到不同文本 → 水合文本不一致告警。
              年份是装饰性内容，单点抑制即可（改为挂载后计算会闪一下）。 */}
          <span suppressHydrationWarning>&copy; {currentYear ?? ''} 58q8 Team</span>
          <Link href="/" className="inline-flex min-h-11 items-center gap-1 px-2 hover:text-white transition-colors">
            <ArrowLeft className="w-3 h-3" />
            返回前台首页
          </Link>
        </div>
      </div>

      {/* 右侧登录表单 —— 这一列才是页面主体，地标落在这里 */}
      <main id="main-content" className="flex flex-col justify-center items-center p-4 sm:p-8">
        <div className="mx-auto flex w-full max-w-[390px] flex-col justify-center space-y-6">
          {/* 移动端展示 Logo */}
          <div className="flex lg:hidden flex-col items-center gap-2 mb-2 text-center">
            <div className="relative w-10 h-10 overflow-hidden rounded-none border border-border shadow-md">
              <img
                src="/icons/icon-192.png"
                alt="Logo"
                className="object-cover w-full h-full"
              />
            </div>
            <span className="text-xl font-bold tracking-tight">58q8</span>
          </div>

          <Card className="border-border/70 shadow-lg backdrop-blur-sm">
            <CardHeader className="space-y-1 pb-4">
              {/* 页级 h1（DS1204-A2）：CardTitle 渲染 h3，登录页此前无 h1 */}
              <h1 className="text-xl sm:text-2xl text-center font-bold leading-none tracking-tight">
                登录58q8
              </h1>
              <CardDescription className="text-center text-xs sm:text-sm">
                输入账号和密码继续
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-4 pt-0">
              {errorMessage && (
                <div className="flex items-start gap-2.5 p-3 rounded-lg bg-destructive/15 border border-destructive/30 text-destructive-text text-xs leading-snug animate-in fade-in">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="flex-1">
                    {errorMessage}
                    {errorAction === 'resend-verification' && (
                      <button
                        type="button"
                        onClick={handleResendVerification}
                        disabled={isResending}
                        className="mt-2 block min-h-11 rounded-md border border-destructive/40 px-3 text-xs font-medium hover:bg-destructive/15 disabled:opacity-60"
                      >
                        {isResending ? '发送中...' : '重新发送验证邮件'}
                      </button>
                    )}
                    {errorAction === 'forgot-password' && (
                      <Link
                        href="/auth/forgot-password"
                        className="mt-2 inline-flex min-h-11 items-center rounded-md border border-destructive/40 px-3 text-xs font-medium hover:bg-destructive/15"
                      >
                        去忘记密码重置
                      </Link>
                    )}
                  </div>
                </div>
              )}

              {successMessage && (
                <div className="flex items-start gap-2.5 p-3 rounded-lg bg-primary/10 border border-primary/30 text-primary text-xs leading-snug animate-in fade-in">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="flex-1">{successMessage}</div>
                </div>
              )}

              <Tabs defaultValue="credentials" className="w-full">
                {availableProviders === null ? (
                  // providers 未知时占位同高，避免标签栏出现时表单下跳
                  <div aria-hidden className="mb-4 h-11 rounded-lg bg-muted/50" />
                ) : null}
                {/* GitHub 入口只在 providers 探针确认已配置时出现：
                    未配置时整页不展示 GitHub 标签，也不向用户暴露内部配置细节。 */}
                <TabsList className={`grid w-full ${tabsGridClass} mb-4 ${availableProviders === null ? 'hidden' : ''}`}>
                  <TabsTrigger value="credentials" className="min-h-11 text-xs">
                    <KeyRound className="w-3.5 h-3.5 mr-1.5" />
                    账号密码
                  </TabsTrigger>
                  {hasGithub && (
                    <TabsTrigger value="github" className="min-h-11 text-xs">
                      <Icons.github className="w-3.5 h-3.5 mr-1.5" />
                      GitHub 账号
                    </TabsTrigger>
                  )}
                </TabsList>

                {/* 邮箱密码登录面板 */}
                <TabsContent value="credentials" className="space-y-3 mt-0">
                  <form onSubmit={handleCredentialsSignIn} className="space-y-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="username" className="text-xs font-medium flex items-center gap-1.5">
                        <User className="w-3.5 h-3.5 text-muted-foreground" />
                        邮箱
                      </Label>
                      <Input
                        id="username"
                        type="email"
                        placeholder="输入注册邮箱"
                        required
                        autoComplete="email"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        disabled={!isReady || isLoading}
                        className="h-11 text-xs"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <Label htmlFor="password" className="text-xs font-medium flex items-center gap-1.5">
                          <Lock className="w-3.5 h-3.5 text-muted-foreground" />
                          密码
                        </Label>
                        <span className="text-[11px] text-muted-foreground">
                          管理员账号同样在此登录
                        </span>
                      </div>
                      <Input
                        id="password"
                        type="password"
                        placeholder="输入密码"
                        required
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        disabled={!isReady || isLoading}
                        className="h-11 text-xs"
                      />
                    </div>

                    <Button
                      type="submit"
                      className="w-full h-11 text-xs font-medium"
                      disabled={!isReady || isLoading}
                    >
                      {isLoading ? (
                        <>
                          <Icons.spinner className="mr-2 h-3.5 w-3.5 animate-spin" />
                          验证凭证中...
                        </>
                      ) : (
                        <>
                          <KeyRound className="mr-1.5 h-3.5 w-3.5" />
                          登 录
                        </>
                      )}
                    </Button>
                  </form>

                </TabsContent>

                {/* GitHub OAuth 面板：未配置时不渲染（入口已在上方一并隐藏） */}
                {hasGithub && (
                  <TabsContent value="github" className="space-y-3 mt-0">
                    <div className="space-y-3">
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        使用 GitHub 账号快速登录。管理员权限会在进入后台时按白名单校验。
                      </p>
                      <Button
                        onClick={handleGithubSignIn}
                        className="w-full h-11 bg-[#24292F] hover:bg-[#24292F]/90 text-white text-xs font-medium"
                        disabled={!isReady || isLoading}
                      >
                        {isLoading ? (
                          <>
                            <Icons.spinner className="mr-2 h-3.5 w-3.5 animate-spin" />
                            正在跳转 GitHub 授权...
                          </>
                        ) : (
                          <>
                            <Icons.github className="mr-2 h-3.5 w-3.5" />
                            GitHub 账号快捷登录
                          </>
                        )}
                      </Button>
                    </div>
                  </TabsContent>
                )}
              </Tabs>
            </CardContent>

            <CardFooter className="flex flex-col gap-2 pt-2 border-t border-border/50 text-center">
              <div className="flex items-center justify-center gap-3">
                <Link
                  href={`/auth/signup?callbackUrl=${encodeURIComponent(callbackUrl)}`}
                  rel="nofollow"
                  className="text-xs text-muted-foreground hover:text-foreground inline-flex min-h-11 items-center gap-1 px-2 transition-colors"
                >
                  注册新账号
                </Link>
                <span className="text-border-foreground/40">·</span>
                <Link
                  href="/auth/forgot-password"
                  className="text-xs text-muted-foreground hover:text-foreground inline-flex min-h-11 items-center gap-1 px-2 transition-colors"
                >
                  忘记密码
                </Link>
              </div>
              <Link
                href="/"
                className="text-xs text-muted-foreground hover:text-foreground inline-flex min-h-11 items-center gap-1 px-2 transition-colors"
              >
                <ArrowLeft className="w-3 h-3" />
                返回网站首页
              </Link>
            </CardFooter>
          </Card>
        </div>
      </main>
    </div>
  )
}

/**
 * 登录页入口：直接渲染登录表单（无 Suspense 空壳，SSR 首帧即完整表单）。
 */
export default function SignInPage() {
  return <SignInContent />
}
