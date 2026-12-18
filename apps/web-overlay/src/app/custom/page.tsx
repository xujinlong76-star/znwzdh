import { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { Container } from '@/components/ui/container'
import { ModularCanvasClient } from '@/components/modular/modular-canvas-client'
import { StarterPresetPicker } from '@/components/diy/starter-preset-picker'
import { Footer } from '@/components/footer'
import Link from 'next/link'
import { ArrowLeft, LayoutGrid, Sparkles, Move, Maximize2, ShieldCheck } from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'

// 自愈周期（ISR 3600s）：本页是静态外壳（数据都在客户端）。缺 NAVHUB_SITE_URL 的
// 构建会把 http://localhost:3000 兜底地址（canonical/og:url/og:image/JSON-LD）烤进
// revalidate=false 的永久快照，被 check-isr-routes.mjs 判红；按门禁提示「给它 revalidate」
// 补一份自愈周期即可。生产配置了 NAVHUB_SITE_URL 时地址本就正确，行为不变。
// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

export async function generateMetadata(): Promise<Metadata> {
  const title = '模块化自定义工作台'
  const description = '全响应式 12 栅格模块化页面系统，支持鼠标自由拖拽换位、双轴尺寸缩放、独立小组件即插即用与本地静止持久化。'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，根 layout OG 无 url，
    // 分享卡缺 og:url。经工厂补齐同源 title/description + 自指 og:url；
    // robots noindex 不动、不写 canonical（noindex 页 canonical 是冲突
    // 信号，照 #909 /videos/player 口径）。
    ...(await pageShareMetadata({ url: '/custom', title, description })),
  }
}

/**
 * 模块化自定义工作台页：拖拽模块排版。
 */
export default function CustomPage() {
  return (
    <div className="min-h-screen flex flex-col bg-background selection:bg-primary/20">
      <main id="main-content" className="flex-1 py-4 sm:py-8">
        <Container className="space-y-6">
          {/* 顶部 Hero 展板 */}
          <div className="relative overflow-hidden rounded-2xl border border-border/80 p-4 sm:p-8 glass-surface subtle-mesh shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Button
                    asChild
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2.5 rounded-full text-xs text-muted-foreground hover:text-foreground hover:bg-background/80 border border-border/50 gap-1.5 transition-all"
                  >
                    <Link href="/">
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>返回主页</span>
                    </Link>
                  </Button>
                  <span className="text-xs text-muted-foreground">/ 模块化排版系统</span>
                </div>
                <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight bg-clip-text text-transparent bg-gradient-to-r from-foreground via-foreground/90 to-muted-foreground flex items-center gap-2.5">
                  <LayoutGrid className="w-6 h-6 text-primary shrink-0" />
                  <span>模块化自定义工作台</span>
                </h1>
                <p className="text-xs sm:text-sm text-muted-foreground max-w-2xl leading-relaxed">
                  页面由多个独立功能模块组成。支持开启编辑后通过鼠标自由拖拽模块位置、横向及纵向缩放尺寸，并在移动端、平板与宽屏桌面间平滑自适应。
                </p>
              </div>

              {/* 架构特性指标胶囊 */}
              <div className="flex flex-wrap sm:flex-col items-start sm:items-end gap-1.5 shrink-0">
                <span className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full bg-primary/10 text-primary border border-primary/20 font-medium">
                  <Move className="w-3.5 h-3.5" />
                  <span>鼠标自由拖拽换位</span>
                </span>
                <span className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full bg-indigo-500/10 text-indigo-700 dark:text-indigo-400 border border-indigo-500/20 font-medium">
                  <Maximize2 className="w-3.5 h-3.5" />
                  <span>12 栅格无级缩放</span>
                </span>
                <span className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20 font-medium">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>独立沙箱 · 本地持久化</span>
                </span>
                <span className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 font-medium">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>支持 Ctrl+Z 历史撤销</span>
                </span>
              </div>
            </div>
          </div>

          {/* 新手预设包：4 套角色工作台一键套用（首访必见，常驻） */}
          <StarterPresetPicker />

          {/* 模块化排版核心画布 */}
          <ModularCanvasClient />
        </Container>
      </main>

      <Footer />
    </div>
  )
}
