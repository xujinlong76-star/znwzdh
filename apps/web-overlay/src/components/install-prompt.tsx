'use client'

import { useEffect, useState } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { Download, X } from "lucide-react"
import {
  INSTALL_DISMISS_KEY,
  INSTALL_VISIT_KEY,
  bumpVisitCount,
  installDismissedUntil,
  parseVisitCount,
  shouldOfferInstall,
} from "@/lib/install-prompt"
import { isStandalonePwa } from "@/lib/platform"
import { readRaw, readSessionRaw, removeRaw, writeRaw, writeSessionRaw } from '../lib/browser-storage'


interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>
}

// beforeinstallprompt 事件的跨组件暂存位（原声明在已删除的 growth-tracker，
// 2026-12-11 随成长系统删除迁至唯一剩余消费者本文件）。
declare global {
  interface Window {
    __navhubInstallPrompt?: Event & { prompt: () => Promise<void> }
  }
}
/**
 * PWA 安装提示：首页访问达阈值且未安装时弹出安装横幅，支持稍后提醒。
 * @returns 安装提示横幅；不满足展示条件时返回 null
 */
export function InstallPrompt() {
  const pathname = usePathname()
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null)
  const [visible, setVisible] = useState(false)
  // 仅在首页按访问阈值接管安装横幅：管理后台、插件详情（/marketplace/*）、投稿表单（/submit）、
  // 登录页（/auth/*）等专注子页不拦截 beforeinstallprompt，避免打断当前任务并消除浏览器
  // "Banner not shown: beforeinstallpromptevent.preventDefault() called" 告警。
  const isHomeRoute = pathname === "/"

  useEffect(() => {
    if (!isHomeRoute) return
    try {
      const counted = readSessionRaw("navhub:install-counted")
      const visitsRaw = readRaw(INSTALL_VISIT_KEY)
      const visits = counted ? parseVisitCount(visitsRaw) : bumpVisitCount(visitsRaw)
      if (!counted) {
        writeRaw(INSTALL_VISIT_KEY, String(visits))
        writeSessionRaw("navhub:install-counted", "1")
      }
      const dismissedUntil = Number(readRaw(INSTALL_DISMISS_KEY) ?? 0)
      // 统一走 lib/platform 的 isStandalonePwa：它同时认 standalone、fullscreen 与 iOS navigator.standalone。
      // 此前这里内联只判 "(display-mode: standalone)"，漏掉 fullscreen ——
      // 「装到主屏后以全屏方式打开」会被误判成未安装，反复弹出安装横幅。
      const standalone = isStandalonePwa()
      // 按访问次数、已忽略期限与是否已安装判定是否展示安装横幅
      const offer = (canPrompt: boolean) =>
        setVisible(shouldOfferInstall({ visits, dismissedUntil, now: Date.now(), standalone, canPrompt }))

      // 浏览器安装提示到达时接管：满足展示资格才拦截并存下提示事件
      const onPrompt = (e: Event) => {
        // 仅当用户真正满足展示安装横幅资格时，才 preventDefault 并接管提示；
        // 避免在不满足展示条件时盲目 preventDefault 导致浏览器抛出 "Banner not shown: preventDefault called" 告警
        const canOffer = shouldOfferInstall({ visits, dismissedUntil, now: Date.now(), standalone, canPrompt: true })
        if (!canOffer) return
        e.preventDefault()
        const promptEvent = e as BeforeInstallPromptEvent
        window.__navhubInstallPrompt = promptEvent
        window.dispatchEvent(new CustomEvent("navhub:install-available"))
        setDeferred(promptEvent)
        offer(true)
      }
      // 安装完成时隐藏横幅并清掉已存提示与访问计数
      const onInstalled = () => {
        setVisible(false)
        setDeferred(null)
        window.__navhubInstallPrompt = undefined
        removeRaw(INSTALL_VISIT_KEY)
      }
      window.addEventListener("beforeinstallprompt", onPrompt)
      window.addEventListener("appinstalled", onInstalled)
      offer(false)
      return () => {
        window.removeEventListener("beforeinstallprompt", onPrompt)
        window.removeEventListener("appinstalled", onInstalled)
      }
    } catch {
      // 隐私模式 / 存储被禁用：安装提示是增强，不阻断页面
    }
  }, [isHomeRoute])

  // 弹出安装提示：接受则清访问计数，拒绝则记一次忽略期限
  const install = async () => {
    if (!deferred) return
    await deferred.prompt()
    const choice = await deferred.userChoice
    try {
      if (choice.outcome === "accepted") {
        removeRaw(INSTALL_VISIT_KEY)
      } else {
        writeRaw(INSTALL_DISMISS_KEY, String(installDismissedUntil(Date.now())))
      }
    } catch {
      // 存储访问受限时不影响提示隐藏
    }
    setVisible(false)
    setDeferred(null)
  }

  // 稍后提醒：记一次忽略期限并隐藏横幅
  const later = () => {
    try {
      writeRaw(INSTALL_DISMISS_KEY, String(installDismissedUntil(Date.now())))
    } catch {
      // 存储访问受限时不影响提示隐藏
    }
    setVisible(false)
  }

  if (!visible || !deferred) return null

  return (
    <div className="fixed bottom-[calc(5rem+env(safe-area-inset-bottom,0px))] left-4 right-4 z-[80] sm:left-auto sm:right-4 sm:max-w-sm">
      <div className="rounded-xl border border-border/80 bg-background/95 p-3.5 shadow-lg backdrop-blur">
        <div className="flex items-start gap-2.5">
          <Download className="mt-0.5 h-4 w-4 text-primary" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">把58q8装到桌面</p>
            <p className="mt-0.5 text-xs text-muted-foreground">像 App 一样打开，离线也能看最近访问。</p>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <button onClick={install} className="rounded-md bg-primary min-h-11 px-4 py-2 text-xs font-medium text-primary-foreground">安装</button>
              <button onClick={later} className="inline-flex min-h-11 items-center px-2 text-xs text-muted-foreground">稍后</button>
              <Link href="/offline#home-guide" className="inline-flex min-h-11 items-center px-2 text-xs text-primary hover:underline">设为主页/新标签页引导</Link>
            </div>
          </div>
          <button onClick={later} aria-label="关闭安装提示" className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted"><X className="h-4 w-4" /></button>
        </div>
      </div>
    </div>
  )
}
