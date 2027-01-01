'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { AlertCircle, CheckCircle2, Loader2, MailCheck } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { describeAuthFailure } from '@/lib/auth-error-message'
import { DEFAULT_CALLBACK_URL, normalizeCallbackUrl, signInUrl } from '@/lib/safe-callback'

type Phase = 'loading' | 'success' | 'error'

/**
 * 邮箱验证页。
 *
 * 从 query 读 token，调用 /api/hub/account/verify-email 完成一次性消费。
 * 成功 → 引导登录；失败 → 提示重新发送。
 */
// 邮箱验证页：进页即用 token 调验证接口，展示成功或失败。
// query 挂载后读 window.location.search 入 state（2026-12-26）：不用
// useSearchParams，避免 CSR bailout 把 SSR 首帧打成空白空壳；首帧
// phase='loading' 提示 SSR 可见。
function VerifyEmailInner() {
  const router = useRouter()
  const [token, setToken] = useState('')
  const [tokenReady, setTokenReady] = useState(false)
  const [callbackUrl, setCallbackUrl] = useState(DEFAULT_CALLBACK_URL)
  const [email, setEmail] = useState('')
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    setToken(params.get('token') ?? '')
    setCallbackUrl(normalizeCallbackUrl(params.get('callbackUrl'), window.location.origin))
    setEmail(params.get('email')?.trim() ?? '')
    setTokenReady(true)
  }, [])
  const [phase, setPhase] = useState<Phase>('loading')
  const [message, setMessage] = useState('正在验证你的邮箱...')
  const [isResending, setIsResending] = useState(false)
  const [resendMessage, setResendMessage] = useState<string | null>(null)
  const started = useRef(false)

  // 链接失效/过期后真重发（此前「重新发送验证邮件」误链忘记密码页）
  const handleResend = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!email.trim() || isResending) return
    setIsResending(true)
    setResendMessage(null)
    try {
      const res = await fetch('/api/hub/account/resend-verification', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), callbackUrl }),
      })
      const data = await res.json().catch(() => ({}))
      setResendMessage(
        res.ok
          ? (data?.message ?? '若该邮箱已注册且未验证，验证邮件已发送')
          : (data?.error ?? '重新发送失败，请稍后重试'),
      )
    } catch {
      setResendMessage('网络异常，重新发送失败，请稍后重试')
    } finally {
      setIsResending(false)
    }
  }

  useEffect(() => {
    // tokenReady 前直接 return 且不置 started：否则首帧 token='' 先跑、
    // started 闩死，真 token 到达后永不消费，页面卡「缺少验证令牌」。
    if (!tokenReady) return
    if (started.current) return
    started.current = true
    if (!token) {
      setPhase('error')
      setMessage('缺少验证令牌，请通过邮件中的链接进入本页面')
      return
    }
    void (async () => {
      try {
        const res = await fetch('/api/hub/account/verify-email', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token }),
        })
        const data = await res.json().catch(() => ({}))
        if (res.ok) {
          setPhase('success')
          setMessage(data?.message ?? '邮箱验证成功')
        } else {
          setPhase('error')
          setMessage(describeAuthFailure(data, res.status, '验证失败，链接可能已失效或已使用'))
        }
      } catch {
        setPhase('error')
        setMessage('网络异常，请稍后重试')
      }
    })()
  }, [token, tokenReady])

  return (
    <main id="main-content" className="min-h-screen w-full bg-background flex items-center justify-center p-4">
      <Card className="w-full max-w-[400px] border-border/70 shadow-lg backdrop-blur-sm">
        <CardHeader className="space-y-1 pb-4">
          {/* 页级 h1（DS1204-A2 + D 线 a11y）：sr-only h1 供读屏，视觉标题仍走 CardTitle */}
          <h1 className="sr-only">邮箱验证</h1>
          <CardTitle className="text-xl sm:text-2xl text-center font-bold tracking-tight">邮箱验证</CardTitle>
          <CardDescription className="text-center text-xs sm:text-sm">
            验证你的邮箱以激活58q8账号
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-0">
          {phase === 'loading' && (
            <div className="flex flex-col items-center gap-3 py-6 text-center">
              <Loader2 className="w-6 h-6 animate-spin text-primary" />
              <p className="text-xs text-muted-foreground">{message}</p>
            </div>
          )}
          {phase === 'success' && (
            <div className="flex flex-col items-center gap-3 py-6 text-center">
              <CheckCircle2 className="w-8 h-8 text-emerald-500" />
              <p className="text-sm font-medium text-foreground">{message}</p>
              <p className="text-xs text-muted-foreground">现在可以使用邮箱或用户名和密码登录</p>
            </div>
          )}
          {phase === 'error' && (
            <div className="flex flex-col items-center gap-3 py-6 text-center">
              <AlertCircle className="w-8 h-8 text-destructive-text" />
              <p className="text-sm font-medium text-foreground">{message}</p>
              <Link
                href={signInUrl(callbackUrl)}
                className="inline-flex min-h-11 items-center px-2 text-xs text-primary hover:underline"
              >
                返回登录
              </Link>
            </div>
          )}
        </CardContent>
        {phase === 'success' && (
          <CardFooter className="flex flex-col gap-2 pt-2 border-t border-border/50">
            <Button className="w-full h-9 text-xs" onClick={() => router.push(signInUrl(callbackUrl, 'verified', email))}>
              <MailCheck className="mr-1.5 h-3.5 w-3.5" />
              前往登录
            </Button>
          </CardFooter>
        )}
        {phase === 'error' && (
          <CardFooter className="flex flex-col gap-2 pt-2 border-t border-border/50">
            <form onSubmit={handleResend} className="w-full space-y-2">
              <div className="space-y-1.5 text-left">
                <Label htmlFor="resend-email" className="text-xs font-medium">注册邮箱</Label>
                <Input
                  id="resend-email"
                  type="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={isResending}
                  autoComplete="email"
                  className="h-11 text-xs"
                />
              </div>
              <Button type="submit" className="w-full h-11 text-xs" disabled={isResending || !email.trim()}>
                {isResending ? '发送中...' : '重新发送验证邮件'}
              </Button>
              {resendMessage && (
                <p className="text-xs text-muted-foreground text-center">{resendMessage}</p>
              )}
            </form>
          </CardFooter>
        )}
      </Card>
    </main>
  )
}

// 页面入口：直接渲染表单（无 Suspense 空壳，SSR 首帧即完整表单）。
export default function VerifyEmailPage() {
  return <VerifyEmailInner />
}
