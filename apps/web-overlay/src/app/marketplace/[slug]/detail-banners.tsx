'use client'

/**
* 插件详情状态横幅：隔离体检（quarantined）与待审核（pending）提示。
* 从 plugin-detail-view 壳抽出（壳瘦身守卫 <1150 行），静态导入不进懒加载 chunk，
* 保证首屏即见状态提示。
*/
import { AlertTriangle, Info} from 'lucide-react'
import { Badge} from '@/components/ui/badge'

export function PluginStatusBanners({ status}: { status: string}) {
return (
<>
{/* 隔离体检警告（R4-4：隔离只由管理员人工决定，不再是系统自动熔断） */}
{status === 'quarantined' && (
<div className="p-4 rounded-2xl border border-destructive/40 bg-destructive/15 text-destructive-text flex items-start gap-3">
<AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
<div className="text-xs sm:text-sm">
<h4 className="font-bold">⚠️ 该插件已被隔离体检 (Quarantined)</h4>
<p className="text-xs mt-1 text-destructive-text leading-relaxed">
因累计收到多次社区用户违规举报，管理员已将该插件隔离，暂停普通访客一键安装。
山羊胡管理员审核确认安全后将恢复上架。
</p>
</div>
</div>
)}

{/* 待审核状态提示（作者/管理员视角可见） */}
{status === 'pending' && (
<div className="p-4 rounded-2xl border border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200 flex items-start gap-3">
<Info className="w-5 h-5 shrink-0 mt-0.5 text-amber-700 dark:text-amber-400" />
<div className="text-xs sm:text-sm">
<h4 className="font-bold flex items-center gap-2">
<span>⏳ 该插件当前处于状态</span>
<Badge variant="outline" className="text-[10px] bg-amber-500/20 text-amber-800 dark:text-amber-200 border-amber-500/30">
作者与管理员可见
</Badge>
</h4>
<p className="text-xs mt-1 text-amber-800/90 dark:text-amber-200/90 leading-relaxed">
插件清单已提交至中枢审核队列，目前仅您本人与管理员可见。审核通过后将面向全网公开展示并建立语义检索索引。
</p>
</div>
</div>
)}
</>
)
}
