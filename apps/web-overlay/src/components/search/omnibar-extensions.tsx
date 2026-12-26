'use client'

/**
 * 万能栏扩展注册表：双面板（首页内联 / 全局 ⌘K）共享的富卡片与行级动作。
 *
 * 此前投机微部件、技术对比、架构方案、实操意图只在内联面板有，
 * Wayback 自愈只在 ⌘K 面板有——同一用户换个入口能力就变了。
 * 本模块把这些能力声明式注册：扩展自带 match（命中意图才渲染）与
 * 渲染，两个壳都挂同一份注册表，能力 100% 对齐。重型卡片经
 * dynamic(ssr:false) 按需下载，命中意图前不进交互 chunk。
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import dynamic from 'next/dynamic'
import { History, Loader2, Zap, ArrowUp, Bot, Clock, Code2, Compass, Download, FileJson, Fingerprint, Flame, Hash, HeartPulse, KeyRound, Layers, LayoutGrid, Link2, MessageCircleQuestion, Palette, PlusCircle, Radar, Radio, Settings, ShieldCheck, Sparkles, Star, Store, Tag, Video } from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'
import { healSiteWayback } from '@/lib/navhub-api/ecosystem'
import { readRaw } from '@/lib/browser-storage'
import { hasAdminAccess } from '@/lib/client-auto-auth'
import { safeWindowOpen } from '@/lib/safe-url'
import { preferredScrollBehavior } from '@/lib/motion'
import { classifyOmniIntent } from '@/lib/search/omni-command-router'
import type { ActionIntentCardData } from '@/components/action-intent-card'
import type { InstantIntentCardProps } from '@/components/search/InstantIntentCard'

const InstantIntentCard = dynamic(
  () => import('@/components/search/InstantIntentCard').then((m) => m.InstantIntentCard),
  { ssr: false },
)

export interface OmnibarIntentExtensionState {
  speculativeResult: InstantIntentCardProps['speculativeResult']
  comparisonMatrix: InstantIntentCardProps['comparisonMatrix']
  aiComparisonMatrix: InstantIntentCardProps['aiComparisonMatrix']
  aiComparisonLoading: boolean
  architectureRecipe: InstantIntentCardProps['architectureRecipe']
  aiRecipe: InstantIntentCardProps['aiRecipe']
  aiRecipeLoading: boolean
  actionIntentData: ActionIntentCardData | null
  actionIntentLoading: boolean
  triggerAiRecipe: () => Promise<void>
  /** 任一意图卡命中（壳据此决定是否预留卡片区） */
  hasIntent: boolean
}

/**
 * 意图扩展状态：本地即时分类（投机/对比/架构）+ AI 对比矩阵 +
 * 实操意图卡 + AI 配方触发。原内联面板独有逻辑，现双面板共享。
 */
export function useOmnibarIntentExtensions(
  query: string,
  speculativeEnabled: boolean,
): OmnibarIntentExtensionState {
  const intent = useMemo(
    () => classifyOmniIntent(query, speculativeEnabled),
    [query, speculativeEnabled],
  )
  const [aiComparisonMatrix, setAiComparisonMatrix] =
    useState<InstantIntentCardProps['aiComparisonMatrix']>(null)
  const [aiComparisonLoading, setAiComparisonLoading] = useState(false)
  const [aiRecipe, setAiRecipe] = useState<InstantIntentCardProps['aiRecipe']>(null)
  const [aiRecipeLoading, setAiRecipeLoading] = useState(false)
  const [actionIntentData, setActionIntentData] = useState<ActionIntentCardData | null>(null)
  const [actionIntentLoading, setActionIntentLoading] = useState(false)

  // 实操意图卡：操作型查询（怎么/如何/转换/提取…）防抖调中枢意图接口
  useEffect(() => {
    setActionIntentData(null)
    const trimmed = query.trim()
    if (!trimmed || trimmed.length < 5) {
      setActionIntentLoading(false)
      return
    }
    const isActionQuery =
      /(怎么|如何|怎样|有没有|把.+转|去除|提取|在线|免安装|替代|制作|生成|转换|下载|压缩|how to|how do|how can|what is best|convert|extract|transcribe|remove)/i.test(
        trimmed,
      )
    if (!isActionQuery) {
      setActionIntentLoading(false)
      return
    }
    let cancelled = false
    const controller = new AbortController()
    setActionIntentLoading(true)
    const timer = setTimeout(() => {
      fetch(`/api/hub/intent/action?q=${encodeURIComponent(trimmed)}`, { signal: controller.signal })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!cancelled && data?.ok && data.isActionable) {
            setActionIntentData(data)
          }
        })
        .catch(() => {
          /* 降级或已取消 */
        })
        .finally(() => {
          if (!cancelled) setActionIntentLoading(false)
        })
    }, 380)
    return () => {
      cancelled = true
      clearTimeout(timer)
      controller.abort()
    }
  }, [query])

  // AI 对比矩阵：本地矩阵未命中的 vs 查询防抖调中枢对比接口
  useEffect(() => {
    setAiComparisonMatrix(null)
    setAiRecipe(null)
    setAiRecipeLoading(false)
    const trimmed = query.trim()
    if (!trimmed || intent.comparison) {
      setAiComparisonLoading(false)
      return
    }
    const isVsQuery = /^(.+?)\s*(?:\bvs\.?\b|\bVS\.?\b|\bpk\b|\bPK\b|对比|对决)\s*(.+?)$/i.test(trimmed)
    if (!isVsQuery) {
      setAiComparisonLoading(false)
      return
    }
    let cancelled = false
    const controller = new AbortController()
    setAiComparisonLoading(true)
    const timer = setTimeout(() => {
      fetch(`/api/hub/comparisons?q=${encodeURIComponent(trimmed)}`, { signal: controller.signal })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!cancelled && data?.ok && data.matrix) {
            setAiComparisonMatrix(data.matrix)
          }
        })
        .catch(() => {
          /* 降级或已取消 */
        })
        .finally(() => {
          if (!cancelled) setAiComparisonLoading(false)
        })
    }, 350)
    return () => {
      cancelled = true
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, intent.comparison])

  const triggerAiRecipe = useCallback(async () => {
    const trimmed = query.trim()
    if (!trimmed || aiRecipeLoading) return
    setAiRecipeLoading(true)
    try {
      const res = await fetch(`/api/hub/recipes?q=${encodeURIComponent(trimmed)}`)
      if (res.ok) {
        const data = await res.json()
        if (data?.item) {
          setAiRecipe(data.item)
        }
      }
    } catch {
      // 容错降级
    } finally {
      setAiRecipeLoading(false)
    }
  }, [query, aiRecipeLoading])

  return {
    speculativeResult: intent.speculative,
    comparisonMatrix: intent.comparison,
    aiComparisonMatrix,
    aiComparisonLoading,
    architectureRecipe: intent.architecture,
    aiRecipe,
    aiRecipeLoading,
    actionIntentData,
    actionIntentLoading,
    triggerAiRecipe,
    hasIntent: Boolean(
      intent.speculative || intent.comparison || intent.architecture || actionIntentData,
    ),
  }
}

export interface OmnibarIntentCardViewProps {
  query: string
  ext: OmnibarIntentExtensionState
  tools?: InstantIntentCardProps['tools']
  toolNavIndex?: InstantIntentCardProps['toolNavIndex']
  activeIndex?: number
  onToolSelect?: InstantIntentCardProps['onToolSelect']
}

/** 意图卡片区（纯呈现）：命中意图才下载 InstantIntentCard chunk 并渲染。 */
export function OmnibarIntentCardView({
  query,
  ext,
  tools = [],
  toolNavIndex = () => -1,
  activeIndex = -1,
  onToolSelect = () => {},
}: OmnibarIntentCardViewProps) {
  if (!ext.hasIntent && !ext.aiComparisonLoading && !ext.actionIntentLoading && tools.length === 0) {
    return null
  }
  return (
    <InstantIntentCard
      speculativeResult={ext.speculativeResult}
      comparisonMatrix={ext.comparisonMatrix}
      aiComparisonMatrix={ext.aiComparisonMatrix}
      aiComparisonLoading={ext.aiComparisonLoading}
      architectureRecipe={ext.architectureRecipe}
      aiRecipe={ext.aiRecipe}
      aiRecipeLoading={ext.aiRecipeLoading}
      actionIntentData={ext.actionIntentData}
      actionIntentLoading={ext.actionIntentLoading}
      query={query}
      onGenerateRecipe={ext.triggerAiRecipe}
      tools={tools}
      toolNavIndex={toolNavIndex}
      activeIndex={activeIndex}
      onToolSelect={onToolSelect}
    />
  )
}

/** 自带扩展状态的意图卡片区（壳不需读取 hasIntent 时用这个）。 */
export function OmnibarIntentCards({
  query,
  speculativeEnabled,
  ...viewProps
}: { query: string; speculativeEnabled: boolean } & Omit<OmnibarIntentCardViewProps, 'query' | 'ext'>) {
  const ext = useOmnibarIntentExtensions(query, speculativeEnabled)
  return <OmnibarIntentCardView query={query} ext={ext} {...viewProps} />
}

export interface WaybackHealActionProps {
  siteId: string
  /** 自愈成功后修补命中行（引擎 patchHit） */
  onHealed: (siteId: string, recoveryUrl: string) => void
  onToast: (kind: 'success' | 'info' | 'error', title: string, description?: string) => void
}

/**
 * 管理员探针的模块级缓存：同一页内多行 broken 站点共用一次探针，
 * 不逐行发请求。登录/登出走整页导航，模块随之重置，不会拿旧结论。
 */
let adminProbePromise: Promise<boolean> | null = null
function probeAdminAccess(): Promise<boolean> {
  if (!adminProbePromise) adminProbePromise = hasAdminAccess()
  return adminProbePromise
}

/**
 * Wayback 死链一键自愈行级动作：调取历史快照替换死链。
 * 原 ⌘K 面板独有，现双面板共享（内联面板此前只有静态徽标无动作）。
 *
 * 显隐与服务端能力同口径：heal 写接口经 hub 网关按 write 作用域要求
 * 管理员会话（hub-route-policy：read/write/admin → 管理员会话），匿名与
 * 普通登录用户点击必 403。故 fail-closed：默认不渲染，挂载后用服务端
 * 唯一口径探针 hasAdminAccess()（含 GitHub 白名单，F-09 同先例）确认
 * 管理员会话后才出现。静态徽标（「快照自愈」/「可能死链」）在调用方
 * 渲染、不受此门控影响，匿名仍可见站点不可达提示。
 */
export function WaybackHealAction({ siteId, onHealed, onToast }: WaybackHealActionProps) {
  const [healing, setHealing] = useState(false)
  const [canHeal, setCanHeal] = useState(false)
  useEffect(() => {
    let cancelled = false
    probeAdminAccess().then((ok) => {
      if (!cancelled) setCanHeal(ok)
    })
    return () => {
      cancelled = true
    }
  }, [])
  const handleHeal = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation()
      setHealing(true)
      try {
        const res = await healSiteWayback(siteId, { replaceUrl: true, markActive: true })
        if (res.ok && res.healed && res.recoveryUrl) {
          onToast('success', '时间机器自愈成功！已替换为 Wayback 历史镜像快照')
          onHealed(siteId, res.recoveryUrl)
        } else {
          onToast('info', res.message || '未在 Wayback 找到历史快照，建议点击即时归档保存')
          if (res.saveUrl) safeWindowOpen(res.saveUrl)
        }
      } catch {
        onToast('error', '自愈请求失败', '云端暂不可用，请稍后重试')
      } finally {
        setHealing(false)
      }
    },
    [siteId, onHealed, onToast],
  )
  if (!canHeal) return null
  return (
    <Button
      size="sm"
      variant="outline"
      className="h-7 text-[11px] gap-1 px-2 border-amber-500/30 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10"
      title="调取 Wayback Machine 历史快照自愈修复此站点"
      disabled={healing}
      onClick={handleHeal}
    >
      {healing ? <Loader2 className="w-3 h-3 animate-spin" /> : <History className="w-3 h-3" />}
      <span>自愈</span>
    </Button>
  )
}

/**
 * 扩展注册表（声明式清单）：双面板能力对齐的单一事实源。
 * 新增富卡片/行级动作先在此登记，再由两壳挂载。
 */
export const OMNIBAR_EXTENSIONS = [
  { id: 'speculative', title: '投机微部件（0-RTT 即时计算）', surfaces: ['palette', 'spotlight'] },
  { id: 'comparison', title: '技术对比矩阵', surfaces: ['palette', 'spotlight'] },
  { id: 'architecture', title: '架构方案配方', surfaces: ['palette', 'spotlight'] },
  { id: 'action-intent', title: '实操意图卡', surfaces: ['palette', 'spotlight'] },
  { id: 'wayback-heal', title: 'Wayback 死链自愈', surfaces: ['palette', 'spotlight'] },
  { id: 'geek-tools', title: '极客微工具（> b64/jwt/time…）', surfaces: ['palette', 'spotlight'] },
  { id: 'quicklinks', title: '参数化快捷链接', surfaces: ['palette', 'spotlight'] },
  { id: 'ai-tab', title: 'AI 找站 Tab', surfaces: ['palette'] },
  { id: 'similar-tab', title: '找相似 Tab', surfaces: ['palette'] },
  { id: 'diy-commands', title: 'DIY/场景指令', surfaces: ['palette'] },
  { id: 'system-commands', title: '系统指令控制台', surfaces: ['spotlight'] },
  { id: 'videos', title: '视频召回', surfaces: ['spotlight'] },
] as const

export interface SpotlightSystemCommandActions {
  close: () => void
  setQuery: (q: string) => void
  navigate: (href: string) => void
  openHealthAudit: () => void
  openStarMap: () => void
  openAirdrop: () => void
  openCopilot: () => void
  modKey: string
  toastSuccess: (title: string) => void
}

export interface SpotlightCommandAction {
  id: string
  title: string
  description: string
  icon: typeof Zap
  category: string
  handler: () => void
}

/** ⌘K 系统指令控制台的指令表（声明式扩展，壳只注入动作）。 */
export function buildSpotlightSystemCommands(
  actions: SpotlightSystemCommandActions,
): SpotlightCommandAction[] {
  const { close, setQuery, navigate, openHealthAudit, openStarMap, openAirdrop, openCopilot, modKey, toastSuccess } = actions
  return [
    {
      id: 'cmd-audit',
      title: '全站健康自治巡检与无感自愈 (Autonomous Health)',
      description: '扫描死链与 301 重定向，调取 Wayback 快照并推荐同生态平替',
      icon: HeartPulse,
      category: '智能自愈',
      handler: () => {
        close()
        openHealthAudit()
      },
    },
    {
      id: 'cmd-tool-b64',
      title: '> b64 (Base64 极速编解码)',
      description: '本地纯前端 UTF-8 安全 Base64 编码与解码',
      icon: Code2,
      category: '极客微工具',
      handler: () => {
        setQuery('> b64 ')
      },
    },
    {
      id: 'cmd-tool-jwt',
      title: '> jwt (JWT 验签与声明解析)',
      description: '秒级解析 Header/Payload JSON 并计算过期时间',
      icon: KeyRound,
      category: '极客微工具',
      handler: () => {
        setQuery('> jwt ')
      },
    },
    {
      id: 'cmd-tool-time',
      title: '> time (Unix 时间戳与日期换算)',
      description: '毫秒级/秒级时间戳、本地时间与相对时间双向转换',
      icon: Clock,
      category: '极客微工具',
      handler: () => {
        setQuery('> time now')
      },
    },
    {
      id: 'cmd-tool-uuid',
      title: '> uuid (UUID v4 随机生成器)',
      description: '批量生成标准安全 RFC4122 v4 UUID',
      icon: Fingerprint,
      category: '极客微工具',
      handler: () => {
        setQuery('> uuid 1')
      },
    },
    {
      id: 'cmd-tool-hash',
      title: '> hash (WebCrypto 哈希计算)',
      description: '本地计算 SHA-256、SHA-1 与 SHA-512 摘要',
      icon: Hash,
      category: '极客微工具',
      handler: () => {
        setQuery('> hash ')
      },
    },
    {
      id: 'cmd-tool-json',
      title: '> json (JSON 格式化与校验)',
      description: '实时语法校验、结构美化与单行压缩',
      icon: FileJson,
      category: '极客微工具',
      handler: () => {
        setQuery('> json ')
      },
    },
    {
      id: 'cmd-tool-url',
      title: '> url (URL Component 编解码)',
      description: 'encodeURIComponent 与 decodeURIComponent 双向转换',
      icon: Link2,
      category: '极客微工具',
      handler: () => {
        setQuery('> url ')
      },
    },
    {
      id: 'cmd-canvas',
      title: '工作台画布 (Modular Canvas)',
      description: '跳转至拖拽式模块化生产力看板',
      icon: LayoutGrid,
      category: '页面直达',
      handler: () => {
        close()
        navigate('/custom')
      },
    },
    {
      id: 'cmd-copilot',
      title: 'AI Web Copilot 智能助手',
      description: `呼出右下角全局 AI 生产力浮窗抽屉 (${modKey}+J)`,
      icon: Bot,
      category: 'AI 交互',
      handler: () => {
        close()
        openCopilot()
      },
    },
    {
      id: 'cmd-ask',
      title: '问问我的收藏',
      description: '在自己的收藏里带引用问答，找不到就老实说不知道',
      icon: MessageCircleQuestion,
      category: 'AI 交互',
      handler: () => {
        close()
        navigate('/ask')
      },
    },
    {
      id: 'cmd-similar',
      title: '相似网站发现雷达 (SimilarSites)',
      description: '输入任意网址/域名秒查 5 维相似平替与 VS 横评',
      icon: Radar,
      category: '页面直达',
      handler: () => {
        close()
        navigate('/similar')
      },
    },
    {
      id: 'cmd-marketplace',
      title: '插件生态市场 (Marketplace)',
      description: '发现并安装主题、网址包、搜索引擎与微组件',
      icon: Store,
      category: '页面直达',
      handler: () => {
        close()
        navigate('/marketplace')
      },
    },
    {
      id: 'cmd-admin',
      title: '系统管理中心 (Admin Console)',
      description: '站点审校、模型配置、Token 遥测大盘与安全凭据',
      icon: ShieldCheck,
      category: '管理面',
      handler: () => {
        close()
        navigate('/admin')
      },
    },
    {
      id: 'cmd-theme-dark',
      title: '切换为深色模式 (Dark Theme)',
      description: '一键将界面色彩方案设为深色暗夜',
      icon: Palette,
      category: '界面外观',
      handler: () => {
        document.documentElement.classList.add('dark')
        toastSuccess('已切换为深色暗夜模式')
        close()
      },
    },
    {
      id: 'cmd-theme-light',
      title: '切换为浅色模式 (Light Theme)',
      description: '一键将界面色彩方案设为清新明亮',
      icon: Palette,
      category: '界面外观',
      handler: () => {
        document.documentElement.classList.remove('dark')
        toastSuccess('已切换为浅色明亮模式')
        close()
      },
    },
    {
      id: 'cmd-backup',
      title: '快速备份与数据导出 (Export Backup)',
      description: '导出全量导航站点与自定义布局为 JSON 快照',
      icon: Download,
      category: '数据安全',
      handler: () => {
        close()
        window.open('/api/navigation/export', '_blank', 'noopener,noreferrer')
        toastSuccess('已触发系统快照导出备份')
      },
    },
    {
      id: 'cmd-graph',
      title: '全景 2D 知识星图与拓扑演进中枢 (Star Map)',
      description: '可视化全站星系拓扑、技术演进最短寻路与关联边探测',
      icon: Compass,
      category: '知识网络',
      handler: () => {
        close()
        openStarMap()
      },
    },
    {
      id: 'cmd-dedup',
      title: '全站跨分类雷同站点查重审计 (Duplicate Sites)',
      description: '智能扫描高重合度站点并提供标签融合与冗余清洗建议',
      icon: Layers,
      category: '质量巡检',
      handler: () => {
        close()
        openStarMap()
      },
    },
    {
      id: 'cmd-airdrop',
      title: 'NavDrop 跨标签页快传 (Local First)',
      description: '在同一浏览器的标签页之间直连书签、主题与工作台排版；跨设备请改用导出备份',
      icon: Radio,
      category: '本地协同',
      handler: () => {
        close()
        openAirdrop()
      },
    },
    {
      id: 'cmd-category',
      title: '全站分类总览与即时检索 (Category Index)',
      description: '全量层级分类目录树、存活站点数统计与 0-RTT 即时类目定位',
      icon: LayoutGrid,
      category: '页面直达',
      handler: () => {
        close()
        navigate('/category')
      },
    },
    {
      id: 'cmd-submit',
      title: '投稿新站点与收录申请 (Submit New Site)',
      description: '提交优质开发工具、开源项目或官方技术文档至中枢审核',
      icon: PlusCircle,
      category: '生态贡献',
      handler: () => {
        close()
        navigate('/submit')
      },
    },
    {
      id: 'cmd-videos',
      title: '精选技术视频库 (Video Hub)',
      description: '全屏技术视频聚合看板与分类索引（精选高保鲜课程）',
      icon: Video,
      category: '页面直达',
      handler: () => {
        close()
        navigate('/videos')
      },
    },
    {
      id: 'cmd-hot',
      title: '今日热榜与全站风向标 (Trending & Hot Sites)',
      description: '查看全站访问热度榜与最新收录站点排行榜',
      icon: Flame,
      category: '页面直达',
      handler: () => {
        close()
        navigate('/hot')
      },
    },
    {
      id: 'cmd-collections',
      title: '精选合集与路线图 (Curated Collections & Roadmaps)',
      description: '浏览按技术领域与成长阶段策划的深度主题合集',
      icon: Layers,
      category: '页面直达',
      handler: () => {
        close()
        navigate('/collections')
      },
    },
    {
      id: 'cmd-tags',
      title: '技术标签全景知识库 (Tags Index)',
      description: '探索全站技术栈标签分布、分类交叉与标签云',
      icon: Tag,
      category: '知识网络',
      handler: () => {
        close()
        navigate('/tags')
      },
    },
    {
      id: 'cmd-sites',
      title: '站点收录总库与目录 (Sites Catalog)',
      description: '全量分页浏览全站已收录的优质站点与工具索引',
      icon: Compass,
      category: '页面直达',
      handler: () => {
        close()
        navigate('/sites')
      },
    },
    {
      id: 'cmd-favorites',
      title: '我的收藏夹与本地金库 (My Favorites & Vault)',
      description: '管理私人专属收藏、分类文件夹与本地离线金库',
      icon: Star,
      category: '个人中心',
      handler: () => {
        close()
        navigate('/favorites')
      },
    },
    {
      id: 'cmd-admin-videos',
      title: '视频采集管理 (Video Harvester & Operations)',
      description: '多平台视频自动采集策略、保鲜度评分与生命周期轮换治理',
      icon: Video,
      category: '管理面',
      handler: () => {
        close()
        navigate('/admin/videos')
      },
    },
    {
      id: 'cmd-import',
      title: '书签导入与解析 (Import Bookmarks)',
      description: '从 Chrome、Edge 或 HTML 书签文件批量导入并智能分类',
      icon: Download,
      category: '数据管理',
      handler: () => {
        close()
        navigate('/import')
      },
    },
    {
      id: 'cmd-user-center',
      title: '个人中心与偏好设置 (Account & Preferences)',
      description: '查看收藏、快捷键偏好、搜索引擎绑定与会话安全设置',
      icon: Settings,
      category: '系统设置',
      handler: () => {
        close()
        navigate('/me')
      },
    },
    {
      id: 'cmd-fluid',
      title: '动态流光毛玻璃背景切换 (Toggle Fluid Glass)',
      description: '开启或关闭极致平滑的流体渐变磨砂画布壁纸背景',
      icon: Sparkles,
      category: '界面外观',
      handler: () => {
        window.dispatchEvent(new CustomEvent('toggle-fluid-glass'))
        let isNow = false
        try {
          isNow = readRaw('navhub_fluid_glass_enabled') === 'true'
        } catch {
          // 存储访问受限
        }
        toastSuccess(isNow ? '已开启动态流光毛玻璃背景' : '已关闭流光背景')
        close()
      },
    },
    {
      id: 'cmd-pwa-guide',
      title: '设为主页 / 新标签页与安装引导',
      description: '查看主流浏览器手动设为主页、新标签页与离线安装步骤（不自动改写设置）',
      icon: Download,
      category: '页面导航',
      handler: () => {
        close()
        navigate('/offline#home-guide')
      },
    },
    {
      id: 'cmd-scroll-top',
      title: '回到页面顶部 (Back to Top)',
      description: '平滑滚动回页面顶部（替代已移除的底部悬浮快捷导航回顶键）',
      icon: ArrowUp,
      category: '页面导航',
      handler: () => {
        close()
        window.scrollTo({ top: 0, behavior: preferredScrollBehavior() })
      },
    },
  ]
}
