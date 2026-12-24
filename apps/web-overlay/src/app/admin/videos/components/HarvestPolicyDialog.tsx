'use client'

import { useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/registry/new-york/ui/dialog'
import { Button } from '@/registry/new-york/ui/button'
import { Input } from '@/registry/new-york/ui/input'
import { Label } from '@/registry/new-york/ui/label'
import type { VideoHarvestPolicy, VideoPlatformType } from '@/types/navigation'

const HARVEST_PLATFORM_OPTIONS: Array<{ id: VideoPlatformType; label: string }> = [
  { id: 'bilibili', label: '哔哩哔哩 (WBI)' },
  { id: 'dailymotion', label: 'Dailymotion' },
  { id: 'youtube', label: 'YouTube' },
  { id: 'ted', label: 'TED Talks' },
  { id: 'vimeo', label: 'Vimeo' },
]

interface HarvestPolicyDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  categoryTitle: string
  policy?: VideoHarvestPolicy
  onSave: (policy: VideoHarvestPolicy) => Promise<void>
}

/**
 * 视频采集策略弹窗：开关、关键词、平台与数量上下限；越界值保存时夹取。
 */
export function HarvestPolicyDialog({
  open,
  onOpenChange,
  categoryTitle,
  policy,
  onSave,
}: HarvestPolicyDialogProps) {
  const [enabled, setEnabled] = useState(policy?.enabled ?? true)
  const [keywords, setKeywords] = useState((policy?.keywords || []).join(', '))
  const [selectedPlatforms, setSelectedPlatforms] = useState<VideoPlatformType[]>(
    policy?.platforms && policy.platforms.length > 0
      ? policy.platforms
      : ['bilibili', 'dailymotion']
  )
  const [maxItems, setMaxItems] = useState(policy?.maxItems ?? 12)
  const [minDurationSec, setMinDurationSec] = useState(policy?.minDurationSec ?? 180)
  const [autoReplaceOutdated, setAutoReplaceOutdated] = useState(policy?.autoReplaceOutdated ?? true)
  const [saving, setSaving] = useState(false)

  // 勾选/取消勾选一个采集平台，至少保留一个
  const togglePlatform = (plat: VideoPlatformType) => {
    setSelectedPlatforms((prev) =>
      prev.includes(plat)
        ? prev.length > 1
          ? prev.filter((p) => p !== plat)
          : prev
        : [...prev, plat]
    )
  }

  // 校验并 clamp 数值后保存采集策略
  const handleSave = async () => {
    setSaving(true)
    try {
      const parsedKeywords = keywords
        .split(/[,，\n]/)
        .map(k => k.trim())
        .filter(Boolean)

      // 本弹窗不是 <form>，HTML min/max 不会触发原生校验；BFF 又不跑 zod，
      // 所以越界值必须在这里 clamp，否则 100000/-30 会被写进策略并在采集时误用。
      const clampInt = (v: unknown, lo: number, hi: number, fallback: number) => {
        const n = Math.trunc(Number(v))
        return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback
      }
      const updatedPolicy: VideoHarvestPolicy = {
        enabled,
        keywords: parsedKeywords,
        platforms: selectedPlatforms.length > 0 ? selectedPlatforms : ['bilibili'],
        maxItems: clampInt(maxItems, 3, 2000, 600),
        minDurationSec: clampInt(minDurationSec, 30, 3600, 180),
        autoReplaceOutdated,
      }

      await onSave(updatedPolicy)
      onOpenChange(false)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span>「{categoryTitle}」自动采集与轮换策略</span>
          </DialogTitle>
          <DialogDescription>
            配置该分类的自动热点采集关键词与保鲜淘汰机制。入库门槛是写死的严标准
            （播放 5 万，或 1 万播放 + 100 点赞，或 5000 播放 + 200 点赞 + 50 弹幕，
            置顶 / 人工 / 精选除外），这里改不了。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2 text-sm">
          <div className="flex items-center justify-between p-3 rounded-lg border bg-muted/40">
            <div>
              <div className="font-medium">启用本分类自动热点采集</div>
              <div className="text-xs text-muted-foreground mt-0.5">
                开启后，系统将定期根据配置词搜索并自动收录优质视频
              </div>
            </div>
            <input
              type="checkbox"
              id="policy-enabled"
              aria-label="启用本分类自动热点采集"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="policy-keywords" className="text-xs font-medium">主题采集关键词 (以逗号隔开)</Label>
            <Input
              id="policy-keywords"
              placeholder="例如：Cursor 教程, MCP 协议, DeepSeek 实战"
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              用于搜索匹配高赞视频，建议设置 3-6 个精准核心词。
            </p>
          </div>

          <div className="space-y-1.5 pt-1">
            <Label className="text-xs font-medium">启用多平台采集源通道</Label>
            <div className="grid grid-cols-3 gap-2">
              {HARVEST_PLATFORM_OPTIONS.map((opt) => {
                const active = selectedPlatforms.includes(opt.id)
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => togglePlatform(opt.id)}
                    className={`px-2.5 py-1.5 rounded-md border text-xs text-left transition-colors ${
                      active
                        ? 'border-primary bg-primary/10 text-primary font-medium'
                        : 'border-border bg-background text-muted-foreground hover:bg-muted/50'
                    }`}
                  >
                    {active ? '✓ ' : ''}{opt.label}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 pt-1">
            <div className="space-y-1.5">
              <Label htmlFor="policy-max-items" className="text-xs font-medium">分类最大容量 (个)</Label>
              <Input
                id="policy-max-items"
                type="number"
                min={3}
                max={2000}
                value={maxItems}
                onChange={(e) => setMaxItems(Number(e.target.value))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="policy-min-duration" className="text-xs font-medium">最短时长过滤 (秒)</Label>
              <Input
                id="policy-min-duration"
                type="number"
                min={30}
                step={30}
                value={minDurationSec}
                onChange={(e) => setMinDurationSec(Number(e.target.value))}
              />
              <p className="text-[11px] text-muted-foreground">180秒 = 3分钟，过滤纯碎片短视频</p>
            </div>
          </div>

          <div className="flex items-center gap-2 pt-2 border-t">
            <input
              type="checkbox"
              id="policy-auto-replace"
              checked={autoReplaceOutdated}
              onChange={(e) => setAutoReplaceOutdated(e.target.checked)}
              className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
            />
            <Label htmlFor="policy-auto-replace" className="text-xs cursor-pointer">
              开启优胜劣汰：当容量满或内容过时时，允许用高分新视频自动替换
            </Label>
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-0 pt-2 border-t">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button size="sm" disabled={saving} onClick={handleSave}>
            {saving ? '保存中...' : '保存策略'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
