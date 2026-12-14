'use client'

/**
 * 视频播放页的播放控制条（上一部/下一部、线路切换、B 站换源、稍后再看，
 * 以及章节/沙箱/笔记/各类学习工具的入口按钮）。
 *
 * 2026-11-09 A-2 第二步：从 video-player-page.tsx 原样搬出，纯搬家不改行为；
 * 只有展示与回调，状态与弹窗开关仍由父组件持有。
 */
import type { ReactNode } from 'react'
import {
  Camera,
  Check,
  ChevronDown,
  Clock,
  Code2,
  DownloadCloud,
  Flame,
  FolderArchive,
  FolderTree,
  GitCompare,
  Languages,
  Layers,
  ListCollapse,
  MoreHorizontal,
  PenTool,
  Scissors,
  Share2,
  SkipBack,
  SkipForward,
  Sparkles,
  Timer,
  Webhook,
} from 'lucide-react'
import { Button } from "@/registry/new-york/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { BILI_ENGINE_OPTIONS } from '@/lib/bili-engine-options'
import type { NavigationSubItem, VideoMirrorSource } from '@/types/navigation'
import type { VideoPlayerTab } from '@/components/video-player-side-panel'

/** 控制条上各工具入口的打开动作（父组件侧全是 setShowX(true)） */
interface VideoPlayerToolOpeners {
  note: () => void
  poster: () => void
  /** 以下入口由父组件按「无数据不给入口」决定是否传入（2026-11-11 审计第二批）：
   *  bilingual* 仅在有真实字幕稿时。未传入即不渲染按钮。
   *  频谱 / 神经降噪 / P2P 网格 / 分轨 / P2P 蜂群五个入口已整体下线（无真实
   *  数据管线），不再保留 opener 位。
   *  AI 学习三件套（AI伴学 / 概念图谱 / 抽认卡）已合并为 aiLearning 一个
   *  入口：概念图谱的「仅真实章节」 gating 与抽认卡的卡片计数挪进中心弹窗内。 */
  aiLearning: () => void
  offline: () => void
  bilingualSubtitles?: () => void
  workspaceExport: () => void
  clipMaker: () => void
  pomodoro: () => void
  /** 视频采集中心唯一入口（手动采集与自动巡航是同一弹窗里的两个 tab） */
  harvest: () => void
  webhook: () => void
  bilingualTts?: () => void
}

interface VideoPlayerControlBarProps {
  currentIndex: number
  totalVideos: number
  onPrevVideo: () => void
  onNextVideo: () => void
  availableMirrors: VideoMirrorSource[]
  activeMirror: VideoMirrorSource | null
  onSwitchMirror: (mirrorId: string) => void
  biliEngine: string
  onBiliEngineChange: (engineId: string) => void
  inWatchLater: boolean
  onToggleWatchLater: () => void
  activeTab: VideoPlayerTab
  onTabChange: (tab: VideoPlayerTab) => void
  selectedVideo: NavigationSubItem | null
  chaptersCount: number
  codeMilestonesCount: number
  showSandbox: boolean
  onToggleSandbox: () => void
  showTelestrator: boolean
  onToggleTelestrator: () => void
  /** 脑图是否有真实数据（父组件按真实章节派生）：无则不渲染知识脑图入口 */
  mindmapAvailable?: boolean
  /** 桌面伴学窗按钮渲染在控制条同一行（该组件静态 import 由首屏体积守卫锁定） */
  pipRenderer: ReactNode
  openers: VideoPlayerToolOpeners
}

/**
 * 视频播放器控制条：上下集、换源、倍速、工具入口与页签切换。
 * @param currentIndex 当前集索引
 * @param totalVideos 视频总数
 * @param onPrevVideo 上一集回调
 * @param onNextVideo 下一集回调
 * @param availableMirrors 可用镜像源
 * @param activeMirror 当前镜像源
 * @param onSwitchMirror 切换镜像回调
 * @param biliEngine B 站引擎
 * @param onBiliEngineChange B 站引擎切换回调
 * @param inWatchLater 是否在稍后看
 * @param onToggleWatchLater 稍后看切换回调
 * @param activeTab 当前页签
 * @param onTabChange 页签切换回调
 * @param selectedVideo 当前视频
 * @param openers 各工具入口打开动作
 * @returns 播放器控制条
 */
export function VideoPlayerControlBar({
  currentIndex,
  totalVideos,
  onPrevVideo,
  onNextVideo,
  availableMirrors,
  activeMirror,
  onSwitchMirror,
  biliEngine,
  onBiliEngineChange,
  inWatchLater,
  onToggleWatchLater,
  activeTab,
  onTabChange,
  selectedVideo,
  chaptersCount,
  codeMilestonesCount,
  showSandbox,
  onToggleSandbox,
  showTelestrator,
  onToggleTelestrator,
  mindmapAvailable,
  pipRenderer,
  openers,
}: VideoPlayerControlBarProps) {
  const showBiliEngine = Boolean(
    selectedVideo && (selectedVideo.videoConfig?.type === 'bilibili' || selectedVideo.videoConfig?.bvid || selectedVideo.videoConfig?.aid)
  )
  const hasSourceControl = availableMirrors.length > 0 || showBiliEngine
  const activeBiliOpt = BILI_ENGINE_OPTIONS.find(o => o.id === biliEngine)
  const sourceTriggerLabel = showBiliEngine
    ? (biliEngine && biliEngine !== 'auto' && activeBiliOpt ? `线路: ${activeBiliOpt.shortLabel}` : '画质与线路')
    : (activeMirror?.label || '画质与线路')

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/40" data-testid="video-control-bar">
      <div className="flex items-center gap-1.5 flex-wrap">
        {/* 上下集切换 */}
        <Button
          variant="outline"
          size="sm"
          className="h-8 gap-1 text-xs"
          disabled={currentIndex <= 0}
          onClick={onPrevVideo}
          title="上一部视频 ( [ 键 )"
        >
          <SkipBack className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">上一部</span>
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-8 gap-1 text-xs"
          disabled={currentIndex < 0 || currentIndex >= totalVideos - 1}
          onClick={onNextVideo}
          title="下一部视频 ( ] 键 )"
        >
          <span className="hidden sm:inline">下一部</span>
          <SkipForward className="w-3.5 h-3.5" />
        </Button>

        {/* 唯一主 CTA：AI 学习中心（AI伴学 / 概念图谱 / 抽认卡三件套合为一个入口） */}
        <Button
          variant="default"
          size="sm"
          className="h-8 gap-1.5 text-xs font-medium shadow-xs"
          onClick={openers.aiLearning}
          title="AI 学习中心：AI伴学检索、概念图谱穿梭与抽认卡复习"
          data-testid="video-primary-ai-cta"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>AI 学习</span>
        </Button>

        {/* 高频轻量操作 1：记笔记 */}
        <Button
          variant="outline"
          size="sm"
          className="h-8 gap-1.5 text-xs"
          onClick={openers.note}
          title="记录时间戳笔记"
        >
          <Camera className="w-3.5 h-3.5 text-emerald-500" />
          <span>记笔记</span>
        </Button>

        {/* 高频轻量操作 2：稍后再看 */}
        <Button
          variant={inWatchLater ? 'secondary' : 'outline'}
          size="sm"
          className="h-8 gap-1.5 text-xs"
          onClick={onToggleWatchLater}
          title="加入/移出稍后再看"
        >
          {inWatchLater ? <Check className="w-3.5 h-3.5 text-primary" /> : <Clock className="w-3.5 h-3.5" />}
          <span>{inWatchLater ? '已在稍后再看' : '稍后再看'}</span>
        </Button>

        {/* 合并后的唯一「画质与线路」下拉菜单（镜像源 + B 站 6 级解析引擎收敛一处） */}
        {hasSourceControl && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 text-xs cursor-pointer"
                title="切换播放线路与画质引擎（默认后台自动优选）"
                data-testid="video-source-menu-trigger"
              >
                <Layers className="w-3.5 h-3.5 text-primary" />
                <span>{sourceTriggerLabel}</span>
                <ChevronDown className="w-3 h-3 opacity-60" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-64 text-xs">
              {availableMirrors.length > 0 && (
                <>
                  <DropdownMenuLabel className="text-[11px] text-muted-foreground font-semibold">
                    播放线路
                  </DropdownMenuLabel>
                  {availableMirrors.map(m => (
                    <DropdownMenuItem
                      key={m.id}
                      onClick={() => onSwitchMirror(m.id)}
                      className="flex items-center justify-between cursor-pointer"
                    >
                      <span>{m.label}</span>
                      {activeMirror?.id === m.id && <Check className="w-3.5 h-3.5 text-primary ml-2 shrink-0" />}
                    </DropdownMenuItem>
                  ))}
                </>
              )}
              {availableMirrors.length > 0 && showBiliEngine && <DropdownMenuSeparator />}
              {showBiliEngine && (
                <>
                  <DropdownMenuLabel className="text-[11px] text-muted-foreground font-semibold">
                    高清解析引擎（默认自动优选）
                  </DropdownMenuLabel>
                  {BILI_ENGINE_OPTIONS.map(opt => (
                    <DropdownMenuItem
                      key={opt.id}
                      onClick={() => onBiliEngineChange(opt.id)}
                      className="flex items-center justify-between py-1.5 cursor-pointer"
                    >
                      <div className="flex flex-col min-w-0 pr-2">
                        <span className="font-medium text-foreground">{opt.name}</span>
                        <span className="text-[10px] text-muted-foreground truncate">{opt.desc}</span>
                      </div>
                      {(biliEngine === opt.id || (!biliEngine && opt.id === 'auto')) && (
                        <Check className="w-3.5 h-3.5 text-primary shrink-0" />
                      )}
                    </DropdownMenuItem>
                  ))}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        {/* 演练沙箱快捷开关（激活时高亮提示收起） */}
        {showSandbox && (
          <Button
            variant="secondary"
            size="sm"
            className="h-8 gap-1.5 text-xs"
            onClick={onToggleSandbox}
            title="收起代码演练沙箱"
          >
            <Code2 className="w-3.5 h-3.5 text-primary" />
            <span>收起沙箱</span>
          </Button>
        )}

        {/* 低频与进阶工具统一折叠进「更多工具」菜单，消除首屏 20+ 按钮墙与站长内部入口暴露 */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs cursor-pointer"
              title="更多学习与导出工具"
              data-testid="video-more-tools-trigger"
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
              <span>更多工具</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56 text-xs">
            <DropdownMenuLabel className="text-[11px] text-muted-foreground font-semibold">
              伴学与演练
            </DropdownMenuLabel>
            <DropdownMenuItem
              onClick={onToggleSandbox}
              className="flex items-center justify-between cursor-pointer"
              title="代码演练沙箱"
            >
              <span className="flex items-center gap-2">
                <Code2 className="w-3.5 h-3.5 text-primary" />
                <span>{showSandbox ? '收起沙箱' : '演练沙箱'}</span>
              </span>
              {showSandbox && <Check className="w-3.5 h-3.5 text-primary" />}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={onToggleTelestrator}
              className="flex items-center justify-between cursor-pointer"
              title="同屏白板涂鸦与时间戳画笔"
            >
              <span className="flex items-center gap-2">
                <PenTool className="w-3.5 h-3.5 text-sky-500" />
                <span>{showTelestrator ? '收起涂鸦' : '屏幕涂鸦'}</span>
              </span>
              {showTelestrator && <Check className="w-3.5 h-3.5 text-primary" />}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={openers.pomodoro}
              className="flex items-center gap-2 cursor-pointer"
              title="深度沉浸学习番茄钟与粉红噪音白噪音"
            >
              <Timer className="w-3.5 h-3.5 text-rose-500" />
              <span>专注番茄</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={openers.poster}
              className="flex items-center gap-2 cursor-pointer"
              title="生成精美时间戳分享卡片"
            >
              <Share2 className="w-3.5 h-3.5 text-pink-500" />
              <span>分享海报</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={openers.offline}
              className="flex items-center gap-2 cursor-pointer"
              title="离线缓存（仅保存视频元数据，不下载视频文件）"
            >
              <DownloadCloud className="w-3.5 h-3.5 text-blue-500" />
              <span>离线缓存</span>
            </DropdownMenuItem>

            {/* 桌面端侧栏面板快捷跳转（移动端侧栏不渲染，仅桌面端可见，F-03） */}
            <DropdownMenuItem
              onClick={() => onTabChange('chapters')}
              className="flex items-center gap-2 cursor-pointer max-md:hidden"
            >
              <ListCollapse className="w-3.5 h-3.5 text-primary" />
              <span>AI 章节 ({chaptersCount})</span>
            </DropdownMenuItem>
            {codeMilestonesCount > 0 && (
              <DropdownMenuItem
                onClick={() => onTabChange('diff')}
                className="flex items-center gap-2 cursor-pointer max-md:hidden"
                title="代码演进与前后对比"
              >
                <GitCompare className="w-3.5 h-3.5 text-blue-500" />
                <span>代码演进 ({codeMilestonesCount})</span>
              </DropdownMenuItem>
            )}
            {mindmapAvailable && (
              <DropdownMenuItem
                onClick={() => onTabChange('mindmap')}
                className="flex items-center gap-2 cursor-pointer max-md:hidden"
                title="AI 知识图谱与脑图"
              >
                <FolderTree className="w-3.5 h-3.5 text-emerald-500" />
                <span>知识脑图</span>
              </DropdownMenuItem>
            )}

            {(openers.bilingualSubtitles || openers.bilingualTts) && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-[11px] text-muted-foreground font-semibold">
                  字幕与朗读
                </DropdownMenuLabel>
                {openers.bilingualSubtitles && (
                  <DropdownMenuItem
                    onClick={openers.bilingualSubtitles}
                    className="flex items-center gap-2 cursor-pointer"
                    title="双语字幕实时对齐与 SRT/WebVTT 导出"
                  >
                    <Languages className="w-3.5 h-3.5 text-indigo-500" />
                    <span>双语字幕</span>
                  </DropdownMenuItem>
                )}
                {openers.bilingualTts && (
                  <DropdownMenuItem
                    onClick={openers.bilingualTts}
                    className="flex items-center gap-2 cursor-pointer"
                    title="AI 实时双语字幕与语音重译旁白"
                  >
                    <Languages className="w-3.5 h-3.5 text-cyan-500" />
                    <span>双语TTS</span>
                  </DropdownMenuItem>
                )}
              </>
            )}

            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-[11px] text-muted-foreground font-semibold">
              工程与扩展
            </DropdownMenuLabel>
            <DropdownMenuItem
              onClick={openers.workspaceExport}
              className="flex items-center gap-2 cursor-pointer"
              title="一键打包生成完整 Git 工程与 Gist"
            >
              <FolderArchive className="w-3.5 h-3.5 text-amber-500" />
              <span>工程导出</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={openers.clipMaker}
              className="flex items-center gap-2 cursor-pointer"
              title="精细微知识点切片与剪辑清单（JSON）导出"
            >
              <Scissors className="w-3.5 h-3.5 text-amber-500" />
              <span>微切片</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={openers.harvest}
              className="flex items-center gap-2 cursor-pointer"
              title="视频采集中心：手动热点采集与自动巡航"
            >
              <Flame className="w-3.5 h-3.5 text-amber-500" />
              <span>视频采集</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={openers.webhook}
              className="flex items-center gap-2 cursor-pointer"
              title="多源数据流与 Webhook 自动化回调"
            >
              <Webhook className="w-3.5 h-3.5 text-emerald-500" />
              <span>Webhook</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {/* 桌面画中画伴学悬浮窗 */}
        <span className="hidden lg:inline-flex">{pipRenderer}</span>
      </div>
      <span className="text-xs text-muted-foreground font-mono">
        {currentIndex >= 0 ? `${currentIndex + 1} / ${totalVideos}` : ''}
      </span>
    </div>
  )
}
