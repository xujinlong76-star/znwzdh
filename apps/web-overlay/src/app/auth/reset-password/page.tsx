'use client'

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
import { ArrowLeft, AlertCircle, CheckCircle2, Lock, KeyRound } from 'lucide-react'
import { Icons } from '@/components/icons'
import { describeAuthFailure } from '@/lib/auth-error-message'

/**
 * 重置密码页。
 *
 * 从 query 读 token，填写新密码后调用 /api/hub/account/reset-password。
 * 令牌一次性消费，成功后引导登录。
 */
// 重置密码表单：校验 8 位以上与两次一致后提交 token 与新密码。
// query 挂载后读 window.location.search 入 state（2026-12-26）：不用
// useSearchParams，避免 CSR bailout 把 SSR 首帧打成空白空壳。
function ResetPasswordInner() {
  const router = useRouter()
  const [token, setToken] = useState('')
  // tokenReady 前不判「缺少令牌」：带 token 的链接首帧 token 尚为 ''，
  // 直接判缺会闪无效提示。
  const [tokenReady, setTokenReady] = useState(false)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    setToken(params.get('token') ?? '')
    setTokenReady(true)
  }, [])

  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)

  // 校验后提交重置请求，成功 1.8 秒后跳登录页
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErrorMessage(null)
    setSuccessMessage(null)
    if (password.length < 8) {
      setErrorMessage('密码至少 8 个字符')
      return
    }
    if (password !== confirm) {
      setErrorMessage('两次输入的密码不一致')
      return
    }
    setIsLoading(true)
    try {
      const res = await fetch('/api/hub/account/reset-password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token, password }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        setSuccessMessage(data?.message ?? '密码已重置')
        setIsLoading(false)
        setTimeout(() => router.push('/auth/signin'), 1800)
        return
      }
      setIsLoading(false)
      setErrorMessage(describeAuthFailure(data, res.status, '重置失败，链接可能已失效'))
    } catch {
      setIsLoading(false)
      setErrorMessage('网络异常，请稍后重试')
    }
  }

  return (
    <main id="main-content" className="min-h-screen w-full bg-background flex items-center justify-center p-4">
      <Card className="w-full max-w-[400px] border-border/70 shadow-lg backdrop-blur-sm">
        <CardHeader className="space-y-1 pb-4">
          {/* 页级 h1（DS1204-A2 + D 线 a11y）：sr-only h1 供读屏，视觉标题仍走 CardTitle */}
          <h1 className="sr-only">设置新密码</h1>
          <CardTitle className="text-xl sm:text-2xl text-center font-bold tracking-tight">设置新密码</CardTitle>
          <CardDescription className="text-center text-xs sm:text-sm">
            为你的58q8账号设置一个新密码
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
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
    <div className="flex-1">
      <div>{successMessage}</div>
      <div className="mt-1">其他设备已退出登录。</div>
    </div>
            </div>
          )}
          {tokenReady && !token && !successMessage && (
            <div className="flex items-start gap-2.5 p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-400 text-xs leading-snug">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="flex-1">缺少重置令牌，请通过邮件中的链接进入本页面</div>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="password" className="text-xs font-medium flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-muted-foreground" />
                新密码
              </Label>
              <Input
                id="password"
                type="password"
                placeholder="至少 8 个字符"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={isLoading || !token}
                className="h-9 text-xs"
                autoComplete="new-password"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="confirm" className="text-xs font-medium flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-muted-foreground" />
                确认新密码
              </Label>
              <Input
                id="confirm"
                type="password"
                placeholder="再次输入新密码"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                disabled={isLoading || !token}
                className="h-9 text-xs"
                autoComplete="new-password"
              />
            </div>
            <Button type="submit" className="w-full h-9 text-xs font-medium" disabled={isLoading || !token}>
              {isLoading ? (
                <>
                  <Icons.spinner className="mr-2 h-3.5 w-3.5 animate-spin" />
                  提交中...
                </>
              ) : (
                <>
                  <KeyRound className="mr-1.5 h-3.5 w-3.5" />
                  重置密码
                </>
              )}
            </Button>
          </form>
        </CardContent>
        <CardFooter className="flex flex-col gap-2 pt-2 border-t border-border/50 text-center">
          <Link
            href="/auth/signin"
            className="text-xs text-muted-foreground hover:text-foreground inline-flex min-h-11 items-center gap-1 px-2 transition-colors"
          >
            <ArrowLeft className="w-3 h-3" />
            返回登录
          </Link>
        </CardFooter>
      </Card>
    </main>
  )
}

// 页面入口：直接渲染表单（无 Suspense 空壳，SSR 首帧即完整表单）。
export default function ResetPasswordPage() {
  return <ResetPasswordInner />
}
