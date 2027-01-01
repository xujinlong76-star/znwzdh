'use client'
import { useSiteViewModel } from '@/components/site-view-context'
import { useCurrentYear } from '@/lib/use-current-year'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { ArrowLeft, AlertCircle, UserPlus, Mail, Lock, User } from 'lucide-react'
import { Icons } from '@/components/icons'
import { DEFAULT_CALLBACK_URL, normalizeCallbackUrl } from '@/lib/safe-callback'
import { describeSignupFailure } from '@/lib/auth-error-message'
import { timeoutAwareErrorMessage } from '@/lib/fetch-timeout'
import { validateSignUpForm } from '@/lib/auth-form-validation'

/**
 * 用户注册页。
 *
 * 调用 /api/hub/account/register（BFF 转发到 API 中枢）。注册成功后引导用户
 * 查收验证邮件；开发环境未配 SMTP 时邮件会打印到 API 服务端日志。
 */
// 注册表单：提交用户名/邮箱/密码，成功后跳登录页并带已注册提示。
// query 挂载后读 window.location.search 入 state（2026-12-26）：不用
// useSearchParams，避免 CSR bailout 把 SSR 首帧打成空白空壳。
function SignUpInner() {
  const currentYear = useCurrentYear(useSiteViewModel()?.currentYear)
  const router = useRouter()
  const [callbackUrl, setCallbackUrl] = useState(DEFAULT_CALLBACK_URL)

  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  // 静态外壳可以先于客户端事件处理器出现；在慢速移动端抢先输入会在水合时
  // 被受控字段的空状态盖掉。等 React 已接管再开放输入与提交。
  const [isReady, setIsReady] = useState(false)
  // 读参须在开放输入前完成：同一 effect 内先读 callbackUrl 再 setIsReady。
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    setCallbackUrl(normalizeCallbackUrl(params.get('callbackUrl'), window.location.origin))
    setIsReady(true)
  }, [])
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)

  // 提交注册请求，成功 2.2 秒后跳登录页
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErrorMessage(null)
    setSuccessMessage(null)
    // 空字段/短密码先在本地拦下并明说（见 lib/auth-form-validation）。
    const validationError = validateSignUpForm(username, email, password)
    if (validationError) {
      setErrorMessage(validationError)
      return
    }
    setIsLoading(true)
    try {
      const res = await fetch('/api/hub/account/register', {
        method: 'POST',
        // 超时兜底：接口挂住时不能无限「注册中」（桌面深测空提交 >20s 超时）
        signal: AbortSignal.timeout(15_000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: username.trim(),
          email: email.trim(),
          password,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        setSuccessMessage(data?.message ?? '注册成功，请查收验证邮件')
        setIsLoading(false)
        // 短暂展示成功态后回到登录页（带已注册提示）
        setTimeout(() => {
          router.push(`/auth/signin?registered=1&email=${encodeURIComponent(email.trim())}`)
        }, 2200)
        return
      }
      setIsLoading(false)
      // 中枢包络的 error/code 是机器码（如 BAD_REQUEST），必须翻译成人话再展示
      setErrorMessage(describeSignupFailure(data, res.status))
    } catch (err) {
      setIsLoading(false)
      setErrorMessage(
        timeoutAwareErrorMessage(err, '注册请求超时，请检查网络后重试', '网络连接不稳定，请稍后重试。'),
      )
    }
  }

  return (
    <div className="grid min-h-screen w-full lg:grid-cols-2 bg-background">
      <div className="relative hidden h-full flex-col bg-muted p-10 text-white dark:border-r lg:flex select-none">
        <div className="absolute inset-0 bg-gradient-to-br from-zinc-950 via-zinc-900 to-zinc-950" />
        <div className="relative z-20 flex items-center text-lg font-medium">
          <Link href="/" className="flex items-center gap-2.5 transition-opacity hover:opacity-80">
            <div className="relative w-8 h-8 overflow-hidden rounded-lg border border-white/20 shadow-md">
              <img src="/icons/icon-192.png" alt="58q8 Logo" className="object-cover w-full h-full" />
            </div>
            <div className="flex flex-col">
              <span className="text-xl font-bold leading-none tracking-tight text-white">58q8</span>
              <span className="text-[11px] text-zinc-400 mt-0.5 tracking-wider uppercase font-semibold">
                Control Center
              </span>
            </div>
          </Link>
        </div>
        <div className="relative z-20 my-auto max-w-md space-y-4">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary/20 border border-primary/30 text-primary text-xs font-medium">
            <UserPlus className="w-3.5 h-3.5" />
            <span>创建你的账号</span>
          </div>
          <h2 className="text-3xl font-extrabold tracking-tight text-zinc-100">加入58q8</h2>
          <p className="text-sm text-zinc-400 leading-relaxed">
            注册后可云端同步收藏、个性化推荐与多端数据。验证邮箱后即可获得完整体验。
          </p>
        </div>
        <div className="relative z-20 mt-auto pt-6 border-t border-white/10 flex items-center justify-between text-xs text-zinc-400">
          <span suppressHydrationWarning>&copy; {currentYear ?? ''} 58q8 Team</span>
          <Link href="/" className="inline-flex min-h-11 items-center gap-1 px-2 hover:text-white transition-colors">
            <ArrowLeft className="w-3 h-3" />
            返回前台首页
          </Link>
        </div>
      </div>

      <main id="main-content" className="flex flex-col justify-center items-center p-4 sm:p-8">
        <div className="mx-auto flex w-full max-w-[390px] flex-col justify-center space-y-6">
          <div className="flex lg:hidden flex-col items-center gap-2 mb-2 text-center">
            <div className="relative w-10 h-10 overflow-hidden rounded-xl border border-border shadow-md">
              <img src="/icons/icon-192.png" alt="Logo" className="object-cover w-full h-full" />
            </div>
            {/* 移动端品牌行只留 logo，标题单份走 CardTitle（曾与卡片标题同屏重复） */}
          </div>

          <Card className="border-border/70 shadow-lg backdrop-blur-sm">
            <CardHeader className="space-y-1 pb-4">
              {/* 页级 h1（DS1204-A2 + D 线 a11y）：sr-only h1 供读屏，视觉标题仍走 CardTitle */}
              <h1 className="sr-only">创建账号</h1>
              <CardTitle className="text-xl sm:text-2xl text-center font-bold tracking-tight">创建账号</CardTitle>
              <CardDescription className="text-center text-xs sm:text-sm">
                填写信息即可完成注册，我们会发送验证邮件
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-4 pt-0">
              {errorMessage && (
                <div className="flex items-start gap-2.5 p-3 rounded-lg bg-destructive/15 border border-destructive/30 text-destructive-text text-xs leading-snug animate-in fade-in">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="flex-1">{errorMessage}</div>
                </div>
              )}
              {successMessage && (
                <div className="flex items-start gap-2.5 p-3 rounded-lg bg-primary/10 border border-primary/30 text-primary text-xs leading-snug animate-in fade-in">
                  <Mail className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="flex-1">{successMessage}</div>
                </div>
              )}

              <form onSubmit={handleSubmit} aria-busy={!isReady || isLoading} className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="username" className="text-xs font-medium flex items-center gap-1.5">
                    <User className="w-3.5 h-3.5 text-muted-foreground" />
                    用户名
                  </Label>
                  <Input
                    id="username"
                    type="text"
                    placeholder="例如 zhangsan"
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    disabled={!isReady || isLoading}
                    className="h-11 text-base"
                    autoComplete="username"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="email" className="text-xs font-medium flex items-center gap-1.5">
                    <Mail className="w-3.5 h-3.5 text-muted-foreground" />
                    邮箱
                  </Label>
                  <Input
                    id="email"
                    type="email"
                    placeholder="you@example.com"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={!isReady || isLoading}
                    className="h-11 text-base"
                    autoComplete="email"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="password" className="text-xs font-medium flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-muted-foreground" />
                    密码
                  </Label>
                  <Input
                    id="password"
                    type="password"
                    placeholder="至少 8 个字符"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={!isReady || isLoading}
                    className="h-11 text-base"
                    autoComplete="new-password"
                  />
                </div>

                <Button type="submit" className="w-full h-11 text-sm font-medium" disabled={!isReady || isLoading}>
                  {!isReady ? '正在准备表单…' : isLoading ? (
                    <>
                      <Icons.spinner className="mr-2 h-3.5 w-3.5 animate-spin" />
                      注册中...
                    </>
                  ) : (
                    <>
                      <UserPlus className="mr-1.5 h-3.5 w-3.5" />
                      注册
                    </>
                  )}
                </Button>
              </form>
            </CardContent>

            <CardFooter className="flex flex-col gap-2 pt-2 border-t border-border/50 text-center">
              <Link
                href={`/auth/signin?callbackUrl=${encodeURIComponent(callbackUrl)}`}
                rel="nofollow"
                className="text-xs text-muted-foreground hover:text-foreground inline-flex min-h-11 items-center gap-1 px-2 transition-colors"
              >
                <ArrowLeft className="w-3 h-3" />
                已有账号？返回登录
              </Link>
            </CardFooter>
          </Card>
        </div>
      </main>
    </div>
  )
}

// 页面入口：直接渲染表单（无 Suspense 空壳，SSR 首帧即完整表单）。
export default function SignUpPage() {
  return <SignUpInner />
}
