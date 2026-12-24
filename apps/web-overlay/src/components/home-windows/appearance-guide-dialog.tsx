'use client'

/**
 * 「外观、排版与新手向导」统一小窗口（A4）：
 * 将原先工具栏右侧堆叠的低频按钮（视图模式 / 密度 / 字号 / 皮肤 / DIY 开关；
 * 长辈模式开关已收敛到外观快捷浮层 + 命令面板，本弹窗只留文字指引）
 * 与正文中大面积的 OnboardingCard + 顶部遮挡的 HomepageBanner 设首页引导统一收拢，
 * 用时点击弹出、用完关闭。
 */
import { useEffect, useRef, useState } from 'react'
import { Bookmark, Cat, Check, Compass, Palette, SlidersHorizontal, Sparkles } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/registry/new-york/ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/registry/new-york/ui/tabs'
import { Button } from '@/registry/new-york/ui/button'
import { ViewModeToggle } from '@/components/view-mode-toggle'
import { DensityToggle } from '@/components/density-toggle'
import { FontSizeToggle } from '@/components/font-size-toggle'
import { HighContrastToggle } from '@/components/high-contrast-toggle'
import { SceneSwitcher } from '@/components/scene-switcher'
import { SkinPicker } from '@/components/skin-picker'
import { ModeToggle } from '@/components/mode-toggle'
import { SiteDisplayModeSwitcher } from '@/components/site-display-mode-switcher'
import { OnboardingCard } from '@/components/onboarding-card'
import { focusSearchInputWhenReady } from '@/components/search/global-spotlight-gateway'
import { useHomeDIY } from '@/lib/modular/use-home-diy'
import { trackDiyEvent } from '@/lib/diy-telemetry'
// 「已设为首页」标记键：沿用成长系统时期的键名，保住老用户的已领取状态；
// 成长系统已于 2026-12-11 删除，本键只剩向导完成标记语义。
const HOMEPAGE_BANNER_DISMISSED_KEY = 'navhub.growth.homepageBannerDismissed.v1'
import { toast } from '@/components/ui/use-toast'
import { readRaw, writeRaw } from '@/lib/browser-storage'


interface XiaomaomaoBridge {
  getState?: () => { alwaysDynamic: boolean; closed: boolean; play: boolean }
  setAlwaysDynamic?: (on: boolean) => boolean
  setCollapsed?: (closed: boolean) => boolean
  togglePlay?: (on?: boolean) => boolean
}

// 取小猫猫挂件的全局桥接对象（未挂载时返回 undefined）
function getCatBridge(): XiaomaomaoBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as unknown as { XIAOMAOMAO?: XiaomaomaoBridge }).XIAOMAOMAO
}

export interface AppearanceGuideDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  defaultTab?: 'appearance' | 'guide'
  /** 新增，可选：后台「首访引导卡」开关。缺省 true = 保持现状（向后兼容） */
  showOnboardingCard?: boolean
}

/**
 * 外观与引导弹窗：外观设置与首访引导双页签，含小猫猫挂件开关与设首页领取。
 * @param open 是否打开
 * @param onOpenChange 开关变化回调
 * @param defaultTab 默认页签
 * @param showOnboardingCard 是否显示首访引导卡
 * @returns 外观与引导弹窗
 */
export function AppearanceGuideDialog({
  open,
  onOpenChange,
  defaultTab = 'appearance',
  showOnboardingCard = true,
}: AppearanceGuideDialogProps) {
  const { isEditingLayout, toggleEditingLayout } = useHomeDIY()
  const [tab, setTab] = useState<'appearance' | 'guide'>(defaultTab)
  /**
   * 「试试搜索」意图标记。
   *
   * 为什么需要它：本弹窗是 Radix Dialog，自带焦点陷阱。卡片里的就地 `focus()` 会被
   * 陷阱抢回（W39 实测 activeIsTag:'button'）。唯一可靠顺序是**先关弹窗、再由宿主
   * 把焦点交给顶栏搜索框**；而「这次关闭是为了交焦点」只有本组件知道，所以用 ref 记
   * 意图，在 `onCloseAutoFocus` 里据此放行。
   *
   * 用 ref 而非 state：`onOpenChange(false)` 会让 navigation-content 直接卸载整个
   * AppearanceGuideDialog（navigation-content.tsx:2561 `{appearanceOpen ? … : null}`），
   * 卸载过程中再 setState 毫无意义；ref 对象被闭包持有，能活到卸载之后。
   */
  const searchIntentRef = useRef(false)
  const [claimedHomepage, setClaimedHomepage] = useState(false)
  const [hcAnnouncement, setHcAnnouncement] = useState('')
  const [catState, setCatState] = useState<{
    available: boolean
    alwaysDynamic: boolean
    closed: boolean
    play: boolean
  }>({
    available: false,
    // 与挂件默认一致（U-260：默认 false，60 秒闲置贴边才生效；打开小窗后由 getState 同步真实值）
    alwaysDynamic: false,
    closed: false,
    play: false,
  })

  useEffect(() => {
    setTab(defaultTab)
  }, [defaultTab, open])

  useEffect(() => {
    // 从小猫猫挂件桥接同步挂件状态到本弹窗
    const syncCat = () => {
      const api = getCatBridge()
      if (!api?.getState) return
      const s = api.getState()
      setCatState({
        available: true,
        alwaysDynamic: s.alwaysDynamic,
        closed: s.closed,
        play: s.play,
      })
    }
    syncCat()
    // 小猫猫挂件状态事件到达时重新同步挂件状态
    const handleCatEvent = () => syncCat()
    window.addEventListener('navhub:xiaomaomao-state', handleCatEvent)
    return () => window.removeEventListener('navhub:xiaomaomao-state', handleCatEvent)
  }, [open])

  // 高对比播报：本站内开关（工具栏 / 本弹窗）经同一事件总线同步，
  // 此处只监听事件播报一次；开关本身的状态与同步由 HighContrastToggle 管。
  useEffect(() => {
    // 高对比开关事件到达时播报一次开启 / 关闭
    const announce = (event: Event) => {
      const detail = (event as CustomEvent<{ on?: boolean }>).detail
      if (typeof detail?.on === 'boolean') {
        setHcAnnouncement(detail.on ? '已开启高对比' : '已关闭高对比')
      }
    }
    window.addEventListener('navhub:high-contrast-changed', announce)
    return () => window.removeEventListener('navhub:high-contrast-changed', announce)
  }, [open])

  useEffect(() => {
    try {
      const dismissed = readRaw(HOMEPAGE_BANNER_DISMISSED_KEY) === '1'
      setClaimedHomepage(dismissed)
    } catch {
      // 存储不可用时仅按未领取态展示
    }
  }, [open])

  // 标记已设首页：只写完成标记，不再有成长奖励回调（成长系统已删除）
  const handleClaimHomepage = () => {
    try {
      writeRaw(HOMEPAGE_BANNER_DISMISSED_KEY, '1')
    } catch {
      // 容错：无痕或配额限制不阻断标记流程
    }
    setClaimedHomepage(true)
    toast({
      title: '已标记为常用起始页',
      description: '感谢支持！Ctrl/⌘+D 可加入书签，或在浏览器设置中将本站设为主页。',
    })
  }

  /**
   * 引导卡第 2 步「试试搜索」：把焦点交给顶栏搜索框。
   *
   * 时序（每一步都有它要绕开的东西，别随手改顺序）：
   *   ① 先置意图标记 → 让随后的 `onCloseAutoFocus` 放行焦点；
   *   ② `onOpenChange(false)` 关弹窗，解开 Radix 焦点陷阱；
   *   ③ **window 级** `requestAnimationFrame`（不是组件内 state / effect）：
   *      navigation-content 在 appearanceOpen 转 false 时会**卸载整个组件**
   *      （navigation-content.tsx:2561），挂在组件生命周期上的回调会被一起清掉，
   *      只有挂在 window 上的 rAF 能活到卸载之后；
   *   ④ 派发 `navhub:focus-search`：冷启动时顶栏搜索框还没挂载，这个事件由
   *      LazySearchPalette（navigation-toolbar.tsx:121）收下并触发挂载；
   *   ⑤ `focusSearchInputWhenReady()` 兜底：事件在面板未挂载时没有收听者
   *      （该结论写在 global-spotlight-gateway.tsx:15-21 的注释里），所以必须同时
   *      等 input 真出现再聚焦。
   */
  const handleRequestSearch = () => {
    searchIntentRef.current = true
    onOpenChange(false)
    window.requestAnimationFrame(() => {
      window.dispatchEvent(new CustomEvent('navhub:focus-search'))
      focusSearchInputWhenReady()
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="min-w-0 max-w-[calc(100vw-1.5rem)] sm:max-w-[560px] w-[calc(100vw-1.5rem)] max-h-[84vh] flex flex-col gap-3 p-4 sm:p-5 overflow-hidden"
        onCloseAutoFocus={(event) => {
          /*
           * 「试试搜索」专用：阻止 Radix 把焦点还给触发按钮（react-dialog
           * DialogContentModal 的 onCloseAutoFocus 会 focus triggerRef），也阻止
           * FocusScope 卸载时把焦点还原到 previouslyFocusedElement
           * （@radix-ui/react-focus-scope 在 setTimeout(...,0) 里做，判据正是
           * `unmountEvent.defaultPrevented`）。两处都在这里被 preventDefault 挡掉，
           * 焦点才能留在我们随后移交的顶栏搜索框里。
           *
           * 其他关闭路径（Esc / 点遮罩 / 关闭按钮）不设意图标记，行为完全不变。
           */
          if (!searchIntentRef.current) return
          searchIntentRef.current = false
          event.preventDefault()
        }}
      >
        <DialogHeader className="shrink-0 pr-6 text-left">
          <DialogTitle className="flex items-center gap-2 text-base font-bold">
            <SlidersHorizontal className="h-4 w-4 text-primary" />
            <span>外观排版与新手向导</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            按需调节视觉风格、适老字号与 DIY 排版，或查看 3 步快速上手与设首页指南。
          </DialogDescription>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={(next) => setTab(next === 'guide' ? 'guide' : 'appearance')}
          className="flex min-h-0 flex-1 flex-col"
        >
          <TabsList className="grid w-full grid-cols-2 shrink-0 h-auto p-1">
            <TabsTrigger value="appearance" className="min-h-9 gap-1.5 text-xs">
              <Palette className="h-3.5 w-3.5" />
              <span>外观与排版</span>
            </TabsTrigger>
            <TabsTrigger value="guide" className="min-h-9 gap-1.5 text-xs">
              <Compass className="h-3.5 w-3.5" />
              <span>新手向导与设首页</span>
            </TabsTrigger>
          </TabsList>

          <div className="mt-2 min-h-0 flex-1 overflow-y-auto pr-1">
            <TabsContent value="appearance" className="mt-0 space-y-3">
              <SiteDisplayModeSwitcher variant="inline" />

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="flex items-center justify-between rounded-xl border border-border/70 bg-card/70 px-3 py-2">
                  <div>
                    <p className="text-xs font-semibold">视图模式</p>
                    <p className="text-[11px] text-muted-foreground">简洁流 / 混合 / 沉浸工作台</p>
                  </div>
                  <ViewModeToggle />
                </div>

                <div className="flex items-center justify-between rounded-xl border border-border/70 bg-card/70 px-3 py-2">
                  <div>
                    <p className="text-xs font-semibold">排版密度</p>
                    <p className="text-[11px] text-muted-foreground">紧凑 / 标准 / 宽敞</p>
                  </div>
                  <DensityToggle />
                </div>

                <div className="flex items-center justify-between rounded-xl border border-border/70 bg-card/70 px-3 py-2">
                  <div>
                    <p className="text-xs font-semibold">字号大小</p>
                    <p className="text-[11px] text-muted-foreground">标准 / 大字 / 特大字</p>
                  </div>
                  <FontSizeToggle />
                </div>

                {/* 长辈模式入口收敛（211 C 单）：开关只留外观快捷浮层（主）与
                    命令面板两处，本弹窗只留文字指引、不再渲染重复开关。 */}
                <div className="flex items-center justify-between rounded-xl border border-border/70 bg-card/70 px-3 py-2">
                  <div>
                    <p className="text-xs font-semibold">长辈适老模式</p>
                    <p className="text-[11px] text-muted-foreground">
                      特大字 + 宽松间距 + 48px 触控目标，在顶栏「外观与阅读」浮层或命令面板开启
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between rounded-xl border border-border/70 bg-card/70 px-3 py-2">
                  <div>
                    <p className="text-xs font-semibold">高对比</p>
                    <p className="text-[11px] text-muted-foreground">加深文字与边框，弱光下也看得清；与长辈模式可同时开启</p>
                  </div>
                  <HighContrastToggle />
                </div>

                <div className="flex items-center justify-between rounded-xl border border-border/70 bg-card/70 px-3 py-2">
                  <div>
                    <p className="text-xs font-semibold">我的场景预设</p>
                    <p className="text-[11px] text-muted-foreground">一键切换工作区布局</p>
                  </div>
                  <SceneSwitcher />
                </div>

                <div className="flex items-center justify-between rounded-xl border border-border/70 bg-card/70 px-3 py-2">
                  <div>
                    <p className="text-xs font-semibold">皮肤与明暗主题</p>
                    <p className="text-[11px] text-muted-foreground">成套主题皮肤 / 深浅模式</p>
                  </div>
                  <div className="flex items-center gap-1">
                    <SkinPicker />
                    <ModeToggle />
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-card/70 p-3">
                <div className="flex items-start gap-2">
                  <Cat className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                  <div>
                    <p className="text-xs font-semibold text-foreground">桌面动态萌宠（小猫猫）</p>
                    <p className="text-[11px] text-muted-foreground">
                      {catState.available
                        ? '支持开启「全时动态」保持持续动效不休眠，或进入「满屏陪玩」。'
                        : '挂件按需加载中，加载完成后可直接在此开关动效。'}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    disabled={!catState.available}
                    variant={catState.alwaysDynamic ? 'default' : 'outline'}
                    onClick={() => {
                      const next = getCatBridge()?.setAlwaysDynamic?.(!catState.alwaysDynamic)
                      if (typeof next === 'boolean') {
                        setCatState((prev) => ({ ...prev, alwaysDynamic: next }))
                      }
                    }}
                    className="h-9 text-xs"
                  >
                    {catState.alwaysDynamic ? '全时动态：开' : '全时动态：关'}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={!catState.available}
                    variant={catState.play ? 'secondary' : 'outline'}
                    onClick={() => {
                      const next = getCatBridge()?.togglePlay?.(!catState.play)
                      if (typeof next === 'boolean') {
                        setCatState((prev) => ({ ...prev, play: next }))
                      }
                    }}
                    className="h-9 gap-1 text-xs"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>{catState.play ? '退出陪玩' : '满屏陪玩'}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={!catState.available}
                    variant="outline"
                    onClick={() => {
                      const next = getCatBridge()?.setCollapsed?.(!catState.closed)
                      if (typeof next === 'boolean') {
                        setCatState((prev) => ({ ...prev, closed: next }))
                      }
                    }}
                    className="h-9 text-xs"
                  >
                    {catState.closed ? '唤回小猫' : '收成圆标'}
                  </Button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-xl border border-primary/25 bg-primary/5 p-3">
                <div>
                  <p className="text-xs font-semibold text-foreground">DIY 自由排版工坊</p>
                  <p className="text-[11px] text-muted-foreground">
                    开启后可自由隐藏、置顶、拖拽分类顺序与背景质感（快捷键 Ctrl/⌘+E）。
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={isEditingLayout ? 'default' : 'outline'}
                  onClick={() => {
                    // U-155：只在开启时计入分子；isEditingLayout=true 时文案是「退出 DIY」，
                    // 无条件上报会把退出也计入开启分子
                    if (!isEditingLayout) trackDiyEvent('diy_open_click')
                    toggleEditingLayout()
                    onOpenChange(false)
                  }}
                  className="h-10 shrink-0 gap-1.5 text-xs font-semibold"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>{isEditingLayout ? '退出 DIY' : '开启 DIY'}</span>
                </Button>
              </div>

              {/* 高对比切换播报：复用站内已有的 sr-only live-region 模式
                  （favorites/page、ai-copilot-drawer 同款 role="status"），
                  切换后读屏播报一次，平时不占视觉空间 */}
              <div role="status" aria-live="polite" className="sr-only">
                {hcAnnouncement}
              </div>
            </TabsContent>

            <TabsContent value="guide" className="mt-0 space-y-3">
              <div className="rounded-xl border border-primary/20 bg-primary/5 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Bookmark className="h-4 w-4 text-primary" />
                    <div>
                      <p className="text-xs font-semibold text-foreground">
                        设成浏览器起始页 / 收藏夹
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        按 <kbd className="rounded bg-muted px-1 font-mono text-[10px]">Ctrl/⌘+D</kbd> 一键收藏，或在浏览器设置 → 启动时打开特定网页。
                      </p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant={claimedHomepage ? 'secondary' : 'default'}
                    onClick={handleClaimHomepage}
                    className="h-9 shrink-0 gap-1 text-xs"
                  >
                    {claimedHomepage ? <Check className="h-3.5 w-3.5" /> : null}
                    <span>{claimedHomepage ? '已完成指引' : '我已收藏 / 设为首页'}</span>
                  </Button>
                </div>
              </div>

              <div className="[&>div]:mb-0">
                {showOnboardingCard ? <OnboardingCard onRequestSearch={handleRequestSearch} /> : null}
              </div>
            </TabsContent>
          </div>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
