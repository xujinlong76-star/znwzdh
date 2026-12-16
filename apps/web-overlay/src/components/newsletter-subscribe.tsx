'use client'

import { useState } from 'react'

/**
 * 快讯订阅入口（分发资产种子，战略审计 2026-12-16）：页脚常驻表单。
 * 双重确认：提交后只发确认邮件，点击邮件按钮确认才算订阅；
 * 未确认不进发送名单。蜜罐字段 website 正常用户恒为空。
 * 走同源 /api/hub/* 代理到中枢 /api/newsletter/subscribe。
 */
export function NewsletterSubscribe() {
  const [email, setEmail] = useState('')
  const [state, setState] = useState<'idle' | 'sending' | 'done' | 'error'>('idle')

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const website = String(new FormData(event.currentTarget).get('website') ?? '')
    setState('sending')
    try {
      const res = await fetch('/api/hub/newsletter/subscribe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), website }),
      })
      setState(res.ok ? 'done' : 'error')
    } catch {
      setState('error')
    }
  }

  if (state === 'done') {
    return (
      <p role="status" className="text-xs leading-relaxed text-muted-foreground">
        确认邮件已发出——打开邮箱点击确认按钮，才算订阅成功。没收到请检查垃圾箱。
      </p>
    )
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-2" aria-label="订阅快讯">
      <label htmlFor="newsletter-email" className="text-xs font-semibold text-foreground">
        订阅快讯
      </label>
      <div className="flex gap-2">
        <input
          id="newsletter-email"
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="你的邮箱"
          autoComplete="email"
          className="min-h-9 w-44 rounded-md border border-border bg-background px-2.5 text-xs text-foreground"
        />
        {/* 蜜罐：真人看不见也不会填，机器人填了服务端静默丢弃 */}
        <input
          type="text"
          name="website"
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
          className="hidden"
        />
        <button
          type="submit"
          disabled={state === 'sending'}
          className="min-h-9 rounded-md border border-border px-3 text-xs text-foreground transition-colors hover:text-foreground disabled:opacity-60"
        >
          {state === 'sending' ? '发送中…' : '订阅'}
        </button>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        新工具与简报精选，邮件确认后才发送，随时可退订。
        {state === 'error' && <span role="alert"> 提交失败，请稍后再试。</span>}
      </p>
    </form>
  )
}
