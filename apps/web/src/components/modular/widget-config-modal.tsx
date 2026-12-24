'use client'

import React, { useState, useEffect, useRef } from 'react'
import type { WidgetInstance } from '@/types/modular'
import { WIDGET_REGISTRY } from '@/lib/modular/registry'
import { X, Sliders, Check, RotateCcw } from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'
import { useOverlayBehavior } from '@/components/ui/overlay'

interface WidgetConfigModalProps {
  widget: WidgetInstance | null
  isOpen: boolean
  onClose: () => void
  onSaveConfig: (id: string, newConfig: Record<string, unknown>, newTitle?: string) => void
}

/**
 * 小组件配置弹窗：按模块定义渲染参数表单，可改标题、恢复默认值。
 * @param widget 待配置小组件
 * @param isOpen 是否打开
 * @param onClose 关闭回调
 * @param onSaveConfig 保存配置回调
 * @returns 小组件配置弹窗；未打开或无组件时返回 null
 */
export function WidgetConfigModal({
  widget,
  isOpen,
  onClose,
  onSaveConfig,
}: WidgetConfigModalProps) {
  const [configValues, setConfigValues] = useState<Record<string, unknown>>({})
  const [customTitle, setCustomTitle] = useState('')
  const titleInputRef = useRef<HTMLInputElement | null>(null)
  // 早于 hook 取一次模块定义：对话框名称要在渲染第一帧就在场（def 在提前 return 之后才取）
  const defForLabel = widget ? WIDGET_REGISTRY[widget.type] : undefined
  const { containerProps, scrim } = useOverlayBehavior({
    open: isOpen,
    onClose,
    // 名称带上是哪个模块：读屏只念「配置模块参数」时，同时开着两个模块的配置弹窗就分不出来
    ariaLabel: defForLabel ? `配置模块参数 · ${defForLabel.title}` : '配置模块参数',
    // 打开即聚焦标题输入框：改标题是这个弹窗最高频的操作
    initialFocusRef: titleInputRef,
  })

  useEffect(() => {
    if (widget) {
      setConfigValues(widget.config || {})
      setCustomTitle(widget.customTitle || '')
    }
  }, [widget])

  if (!isOpen || !widget) return null

  const def = WIDGET_REGISTRY[widget.type]
  if (!def) return null

  const schemas = def.configSchema || []

  // 修改某个配置字段的值
  const handleFieldChange = (key: string, value: unknown) => {
    setConfigValues((prev) => ({
      ...prev,
      [key]: value,
    }))
  }

  // 保存小组件配置与自定义标题并关闭弹窗
  const handleSave = (e: React.FormEvent) => {
    e.preventDefault()
    onSaveConfig(widget.id, configValues, customTitle.trim() || undefined)
    onClose()
  }

  // 恢复全部配置字段为默认值并清空自定义标题
  const handleResetDefaults = () => {
    const defaults: Record<string, unknown> = {}
    schemas.forEach((s) => {
      defaults[s.key] = s.defaultValue
    })
    setConfigValues(defaults)
    setCustomTitle('')
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {scrim}
      <div
        {...containerProps}
        className="relative w-full max-w-md bg-background border border-border/80 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[85dvh] outline-none"
      >
        {/* 顶部标题栏 */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border/50 bg-muted/20">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center text-primary">
              <Sliders className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-foreground">配置模块参数</h2>
              <p className="text-xs text-muted-foreground">{def.title}</p>
            </div>
          </div>
          <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full" aria-label="关闭" title="关闭" onClick={onClose}>
            <X className="w-4 h-4" />
          </Button>
        </div>

        {/* 配置表单：字段多时内部滚动，底部按钮栏固定可达 */}
        <form onSubmit={handleSave} className="p-6 space-y-4 overflow-y-auto">
          {/* 自定义模块标题 */}
          <div className="space-y-1.5">
            <label htmlFor="widget-custom-title" className="text-xs font-semibold text-foreground">模块显示标题</label>
            <input id="widget-custom-title"
              ref={titleInputRef}
              type="text"
              placeholder={def.title}
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              className="w-full text-base sm:text-xs px-3 py-2 rounded-xl border border-border bg-background outline-none focus:border-primary/60"
            />
            <p className="text-xs text-muted-foreground">留空则默认使用模块官方标题</p>
          </div>

          {/* 专属配置项 */}
          {schemas.length > 0 ? (
            schemas.map((schema) => (
              <div key={schema.key} className="space-y-1.5">
                <label className="text-xs font-semibold text-foreground flex items-center justify-between">
                  <span>{schema.label}</span>
                  {schema.description && (
                    <span className="text-xs text-muted-foreground font-normal">{schema.description}</span>
                  )}
                </label>

                {schema.type === 'select' && (
                  <select aria-label={schema.label}
                    value={String(configValues[schema.key] ?? schema.defaultValue ?? '')}
                    onChange={(e) => handleFieldChange(schema.key, e.target.value)}
                    className="w-full text-base sm:text-xs px-3 py-2 rounded-xl border border-border bg-background outline-none focus:border-primary/60"
                  >
                    {schema.options?.map((opt) => (
                      <option key={String(opt.value)} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                )}

                {schema.type === 'boolean' && (
                  <label className="flex items-center gap-2 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={Boolean(configValues[schema.key] ?? schema.defaultValue)}
                      onChange={(e) => handleFieldChange(schema.key, e.target.checked)}
                      className="rounded border-border text-primary focus:ring-primary h-4 w-4"
                    />
                    <span className="text-xs text-muted-foreground">启用此特性</span>
                  </label>
                )}

                {schema.type === 'number' && (
                  <input aria-label={schema.label}
                    type="number"
                    value={Number(configValues[schema.key] ?? schema.defaultValue ?? 0)}
                    onChange={(e) => handleFieldChange(schema.key, Number(e.target.value))}
                    className="w-full text-base sm:text-xs px-3 py-2 rounded-xl border border-border bg-background outline-none focus:border-primary/60"
                  />
                )}

                {schema.type === 'text' && (
                  <input aria-label={schema.label}
                    type="text"
                    value={String(configValues[schema.key] ?? schema.defaultValue ?? '')}
                    onChange={(e) => handleFieldChange(schema.key, e.target.value)}
                    className="w-full text-base sm:text-xs px-3 py-2 rounded-xl border border-border bg-background outline-none focus:border-primary/60 font-mono"
                  />
                )}
              </div>
            ))
          ) : (
            <div className="py-4 text-center text-xs text-muted-foreground bg-muted/20 rounded-xl border border-border/50">
              该模块无需额外参数，可直接自定义标题与尺寸排版。
            </div>
          )}

          {/* 底部按钮栏 */}
          <div className="flex items-center justify-between pt-3 border-t border-border/50">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleResetDefaults}
              className="text-xs text-muted-foreground hover:text-foreground gap-1"
            >
              <RotateCcw className="w-3 h-3" />
              <span>恢复默认</span>
            </Button>

            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={onClose} className="text-xs">
                取消
              </Button>
              <Button type="submit" size="sm" className="text-xs gap-1 shadow-xs">
                <Check className="w-3.5 h-3.5" />
                <span>保存并应用</span>
              </Button>
            </div>
          </div>
        </form>
      </div>
    </div>
  )
}
