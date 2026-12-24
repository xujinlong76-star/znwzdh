import { ArrowRight } from 'lucide-react'
import Link from 'next/link'
import { SOCIAL_PLATFORMS, SOCIAL_PLATFORM_BY_ID, type SocialPlatformId } from '@/lib/social-saves-import'
import type { ImportMode, StagingItem } from '@/lib/import-workbench'
import { MODE_META } from './bookmark-importer-meta'
import type { SocialFailure } from '@/lib/social-saves-import'

export interface BookmarkModeStepProps {
  changeMode: (next: ImportMode) => void
  items: StagingItem[]
  mode: ImportMode
  setError: React.Dispatch<React.SetStateAction<string | null>>
  setSocialFailures: React.Dispatch<React.SetStateAction<SocialFailure[]>>
  setSocialPlatform: React.Dispatch<React.SetStateAction<SocialPlatformId | 'auto'>>
  setSourceKind: React.Dispatch<React.SetStateAction<'browser' | 'social'>>
  socialPlatform: SocialPlatformId | 'auto'
  sourceKind: 'browser' | 'social'
}

/**
 * Step 1 模式选择（导入目标 + 来源切换；从 BookmarkImporter 拆出，
 * 调用方在 step===1 时渲染）。
 */
export function BookmarkModeStep({
  changeMode,
  items,
  mode,
  setError,
  setSocialFailures,
  setSocialPlatform,
  setSourceKind,
  socialPlatform,
  sourceKind,
}: BookmarkModeStepProps) {
  return (
    <>
      {/* 双目标模式：单一 Segmented Switcher，彻底移除强制跳往 /favorites 的中断式设计 */}
      <section aria-labelledby="mode-heading" className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="mode-heading" className="text-sm font-bold text-foreground">选择导入目标</h2>
          <Link href="/favorites" className="inline-flex min-h-6 items-center gap-1 py-1 text-xs text-muted-foreground hover:text-primary transition-colors">
            查看我的收藏夹 <ArrowRight className="w-3 h-3" aria-hidden="true" />
          </Link>
        </div>
        <div role="tablist" aria-label="导入目标模式" className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {MODE_META.map(({ key, label, hint, icon: Icon }) => {
            const active = mode === key
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => changeMode(key)}
                className={`text-left rounded-xl border p-3 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  active ? 'border-primary/50 bg-primary/5 shadow-xs' : 'border-border/70 bg-background/40 hover:border-primary/30'
                }`}
              >
                <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${active ? 'text-primary' : 'text-foreground'}`}>
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />{label}
                </span>
                <span className="block text-[11px] text-muted-foreground leading-relaxed mt-1">{hint}</span>
              </button>
            )
          })}
        </div>
      </section>

      {/* 第 3 批第 1 项：社交收藏归集——来源切换。社交是「本地导入式归集」：
          只认用户自己从平台导出的文件/粘贴，不登录、不调平台 API、不联网抓取。 */}
      <section aria-labelledby="source-heading" className="space-y-2.5">
        <h2 id="source-heading" className="text-sm font-bold text-foreground">选择收藏来源</h2>
        <div role="tablist" aria-label="收藏来源" className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {([
            { key: 'browser', label: '浏览器书签', hint: 'Chrome / Edge / Safari 等导出的 HTML、Markdown、OneTab、JSON' },
            { key: 'social', label: '社交平台收藏', hint: 'X、Reddit、GitHub Stars、Hacker News、Instagram、TikTok 的导出文件或链接粘贴' },
          ] as const).map(({ key, label, hint }) => {
            const active = sourceKind === key
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => { setSourceKind(key); setSocialFailures([]); setError(null) }}
                className={`min-h-[44px] text-left rounded-xl border p-3 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  active ? 'border-primary/50 bg-primary/5 shadow-xs' : 'border-border/70 bg-background/40 hover:border-primary/30'
                }`}
              >
                <span className={`text-xs font-semibold ${active ? 'text-primary' : 'text-foreground'}`}>{label}</span>
                <span className="block text-[11px] text-muted-foreground leading-relaxed mt-1">{hint}</span>
              </button>
            )
          })}
        </div>
        {sourceKind === 'social' && (
          <div className="space-y-2">
            <label htmlFor="social-platform" className="text-xs font-semibold text-foreground">平台（自动识别失败时请手动选）</label>
            <select
              id="social-platform"
              value={socialPlatform}
              onChange={(e) => setSocialPlatform(e.target.value as SocialPlatformId | 'auto')}
              className="w-full sm:w-auto min-h-[44px] rounded-xl border border-border/70 bg-background px-3 text-xs font-medium outline-none focus:ring-2 focus:ring-primary"
            >
              <option value="auto">自动识别（按文件名与内容判断）</option>
              {SOCIAL_PLATFORMS.map((p) => (
                <option key={p.id} value={p.id}>{p.label}（{p.acceptHint}）</option>
              ))}
            </select>
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              {socialPlatform === 'auto'
                ? '自动识别看文件名与内容：tweet.js / like.js → X，saved_posts.json → Instagram，含 news.ycombinator.com → Hacker News，含 html_url + full_name → GitHub Stars，含 subreddit → Reddit。认不出时会请你手动选，不猜。'
                : SOCIAL_PLATFORM_BY_ID[socialPlatform].howTo}
            </p>
            {items.length === 0 && (
              <div className="p-3 rounded-xl bg-muted/40 border border-border/60 text-[11px] text-muted-foreground leading-relaxed space-y-1" role="status">
                <p className="font-semibold text-foreground text-xs">还没有导入过社交收藏</p>
                {SOCIAL_PLATFORMS.map((p) => (
                  <p key={p.id}>· {p.label}：{p.howTo}支持 {p.acceptHint}。</p>
                ))}
                <p>导入后统一进你的网址库：自动按链接去重（与已有收藏按规范化 URL 比对）、自动归类与打标签建议，导入完成给一份去重报告（新增 / 重复 / 失败各多少）。TikTok 结构化导出暂不支持，请粘贴视频链接。导入全程在本地完成，不登录任何平台。</p>
              </div>
            )}
          </div>
        )}
      </section>
    </>
  )
}
