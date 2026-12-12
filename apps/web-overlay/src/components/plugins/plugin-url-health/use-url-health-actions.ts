'use client'

/**
 * 网址包体检面板的单包操作层：体检、深度取证、趋势、AI 自愈、平替替换。
 * 全部请求带 data 层的 actionSignal（卸载取消）。
 * 由 plugin-url-health-panel.tsx 拆分（Wave 3 §6.3）。
 */

import { startTransition, useCallback } from 'react'
import {
  AuditResult,
  HealthTrendResult,
  DeepDiagnoseResult,
  AiHealResult,
  appliedUrlsOf,
  ownGet,
} from './types'
import { hubGet, hubSend } from '@/lib/navhub-api/core'
import type { UrlHealthData } from './use-url-health-data'

export function useUrlHealthActions(data: UrlHealthData) {
  const {
    results,
    setResults,
    setHistory,
    setError,
    sampleLimit,
    setExpandedPacks,
    setPackTabs,
    aiHealResults,
    setAiHealResults,
    setAiLoadingPacks,
    setFixingPacks,
    setFixSuccessPacks,
    setDeepResults,
    setDeepLoading,
    setTrendResults,
    setTrendLoading,
    setRunningSingle,
    markPackUrlsHealed,
    actionSignal,
  } = data

  const runAudit = useCallback(
    async (slug: string) => {
      const signal = actionSignal()
      setRunningSingle(slug)
      setError(null)
      try {
        const res = await hubSend<AuditResult>(`/plugins/${encodeURIComponent(slug)}/audit`, 'POST', {
          limit: sampleLimit,
          timeoutMs: 4000,
        }, signal)
        startTransition(() => {
          setResults((prev) => ({ ...prev, [slug]: res }))
          setHistory((prev) => ({
            ...prev,
            [slug]: {
              auditedAt: Date.now(),
              declared: res.declared,
              sampled: res.sampled,
              okCount: res.okCount,
              blockedCount: res.blockedCount,
              suspiciousCount: res.suspiciousCount ?? 0,
              brokenCount: res.brokenCount,
              reachability: res.reachability,
            },
          }))
          setExpandedPacks((prev) => new Set(prev).add(slug))
        })
      } catch (err) {
        if (signal.aborted) return
        setError(err instanceof Error ? err.message : `体检失败：${slug}`)
      } finally {
        setRunningSingle(null)
      }
    },
    [sampleLimit, actionSignal],
  )

  /**
   * 单站点深度取证。
   *
   * 与「抽样体检」的区别：体检是一次性把 30 条的结论压成一个百分比，
   * 深检是把某一条拆成 URL/DNS/重定向/HTTP/内容/归档六层证据。
   * 因此它按需触发（点一次查一条），不做列表预载。
   */
  const runDeepDiagnose = useCallback(async (slug: string, url: string) => {
    const signal = actionSignal()
    setDeepLoading({ slug, url })
    setError(null)
    try {
      const res = await hubSend<DeepDiagnoseResult>(`/plugins/${encodeURIComponent(slug)}/url-deep-diagnose`, 'POST', {
        url,
      }, signal)
      startTransition(() => {
        setDeepResults((prev) => ({ ...prev, [slug]: res }))
        setExpandedPacks((prev) => new Set(prev).add(slug))
      })
    } catch (err) {
      if (signal.aborted) return
      setError(err instanceof Error ? err.message : `深度取证失败：${slug}`)
    } finally {
      setDeepLoading(null)
    }
  }, [actionSignal])

  /** 加载某包的历史趋势（最多取 12 次体检，足够看方向） */
  const loadTrend = useCallback(async (slug: string) => {
    const signal = actionSignal()
    setTrendLoading(slug)
    // 与其他操作一致：先清掉上一条错误，否则「重试成功」后旧报错还挂在页面上
    setError(null)
    try {
      const res = await hubGet<HealthTrendResult>(
        `/plugins/${encodeURIComponent(slug)}/url-health/history?limit=12`,
        signal,
      )
      startTransition(() => {
        setTrendResults((prev) => ({ ...prev, [slug]: res }))
      })
    } catch (err) {
      if (signal.aborted) return
      setError(err instanceof Error ? err.message : `历史趋势加载失败：${slug}`)
    } finally {
      setTrendLoading(null)
    }
  }, [actionSignal])


  // AI 智能诊断自愈（仅生成/预览方案）
  const runAiHeal = useCallback(
    async (slug: string) => {
      const signal = actionSignal()
      setAiLoadingPacks((prev) => ({ ...prev, [slug]: true }))
      setError(null)
      try {
        let activeRes = ownGet(results, slug)
        if (!activeRes) {
          const fetched = await hubSend<AuditResult>(`/plugins/${encodeURIComponent(slug)}/audit`, 'POST', {
            limit: sampleLimit,
            timeoutMs: 4000,
          }, signal)
          activeRes = fetched
          startTransition(() => {
            setResults((prev) => ({ ...prev, [slug]: fetched }))
            setHistory((prev) => ({
              ...prev,
              [slug]: {
                auditedAt: Date.now(),
                declared: fetched.declared,
                sampled: fetched.sampled,
                okCount: fetched.okCount,
                blockedCount: fetched.blockedCount,
                suspiciousCount: fetched.suspiciousCount ?? 0,
                brokenCount: fetched.brokenCount,
                reachability: fetched.reachability,
              },
            }))
            setExpandedPacks((prev) => new Set(prev).add(slug))
          })
        }

        const brokenUrls = activeRes?.brokenItems?.map((i) => i.url) || []
        const suspiciousUrls = activeRes?.suspiciousItems?.map((i) => i.url) || []

        if (brokenUrls.length === 0 && suspiciousUrls.length === 0) {
          setAiHealResults((prev) => ({
            ...prev,
            [slug]: {
              ok: true,
              slug,
              diagnoses: [],
              overview: '🎉 经过实时体检，该网址包内全部抽样站点均处于健康可达状态，未检测到死链或可疑停放，无需进行平替与自愈修复！',
              model: '系统健康卫士',
            },
          }))
          setPackTabs((prev) => ({ ...prev, [slug]: 'ai' }))
          return
        }

        const healRes = await hubSend<AiHealResult>(`/plugins/${encodeURIComponent(slug)}/ai-heal`, 'POST', {
          brokenUrls,
          suspiciousUrls,
        }, signal)
        startTransition(() => {
          setAiHealResults((prev) => ({ ...prev, [slug]: healRes }))
          setPackTabs((prev) => ({ ...prev, [slug]: 'ai' }))
        })
      } catch (err) {
        if (signal.aborted) return
        setError(err instanceof Error ? err.message : `AI 自愈诊断失败: ${slug}`)
      } finally {
        setAiLoadingPacks((prev) => ({ ...prev, [slug]: false }))
      }
    },
    [results, sampleLimit, actionSignal],
  )

  // 单包傻瓜式一键全自动「探活 ➔ AI 匹配 ➔ 自动批量采纳最优平替并保存」（全程无弹窗）
  const runAutoHealPack = useCallback(
    async (slug: string) => {
      const signal = actionSignal()
      setAiLoadingPacks((prev) => ({ ...prev, [slug]: true }))
      setFixingPacks((prev) => ({ ...prev, [slug]: true }))
      startTransition(() => {
        setExpandedPacks((prev) => new Set(prev).add(slug))
      })
      setError(null)
      try {
        const existingHeal = ownGet(aiHealResults, slug)
        if (existingHeal && existingHeal.diagnoses && existingHeal.diagnoses.length > 0) {
          const usedUrls = new Set<string>()
          const replacements: Array<{ oldUrl: string; newUrl: string; newTitle: string }> = []
          const removeUrls: string[] = []
          for (const d of existingHeal.diagnoses) {
            const best =
              d.suggestedReplacements?.find((r) => !usedUrls.has(r.url.toLowerCase())) ||
              d.suggestedReplacements?.[0]
            if (best && best.url) {
              usedUrls.add(best.url.toLowerCase())
              replacements.push({ oldUrl: d.url, newUrl: best.url, newTitle: best.title })
            } else if (d.kind === 'broken') {
              removeUrls.push(d.url)
            }
          }

          if (replacements.length > 0 || removeUrls.length > 0) {
            const fixRes = await hubSend<{
              ok: boolean
              replacedCount: number
              removedCount: number
              remainingSites: number
            }>(`/plugins/${encodeURIComponent(slug)}/apply-health-fix`, 'POST', {
              replaceUrls: replacements,
              removeUrls,
            }, signal)
            markPackUrlsHealed(
              slug,
              [...replacements.map((r) => r.oldUrl), ...removeUrls],
              fixRes.replacedCount,
              fixRes.removedCount,
              fixRes.remainingSites,
            )
            const names = replacements.slice(0, 3).map((r) => r.newTitle).join('、')
            setFixSuccessPacks((prev) => ({
              ...prev,
              [slug]: `⚡ 全自动平替完成：已自动采纳 ${fixRes.replacedCount} 处高分平替${names ? `（${names}等）` : ''}${fixRes.removedCount > 0 ? `，清理 ${fixRes.removedCount} 条死链` : ''}，包内现有 ${fixRes.remainingSites} 条健康站点！`,
            }))
            return
          }
        }

        let activeRes = ownGet(results, slug)
        if (!activeRes) {
          const fetched = await hubSend<AuditResult>(`/plugins/${encodeURIComponent(slug)}/audit`, 'POST', {
            limit: sampleLimit,
            timeoutMs: 4000,
          }, signal)
          activeRes = fetched
          startTransition(() => {
            setResults((prev) => ({ ...prev, [slug]: fetched }))
            setHistory((prev) => ({
              ...prev,
              [slug]: {
                auditedAt: Date.now(),
                declared: fetched.declared,
                sampled: fetched.sampled,
                okCount: fetched.okCount,
                blockedCount: fetched.blockedCount,
                suspiciousCount: fetched.suspiciousCount ?? 0,
                brokenCount: fetched.brokenCount,
                reachability: fetched.reachability,
              },
            }))
          })
        }

        const brokenUrls = activeRes?.brokenItems?.map((i) => i.url) || []
        const suspiciousUrls = activeRes?.suspiciousItems?.map((i) => i.url) || []

        if (brokenUrls.length === 0 && suspiciousUrls.length === 0) {
          setFixSuccessPacks((prev) => ({
            ...prev,
            [slug]: '🎉 实时探活完成：全包抽样站点 100% 健康可达，无需平替！',
          }))
          return
        }

        const healRes = await hubSend<AiHealResult>(`/plugins/${encodeURIComponent(slug)}/ai-heal`, 'POST', {
          brokenUrls,
          suspiciousUrls,
          autoApply: true,
        }, signal)
        startTransition(() => {
          setAiHealResults((prev) => ({ ...prev, [slug]: healRes }))
          setPackTabs((prev) => ({ ...prev, [slug]: 'ai' }))
        })

        if (healRes.autoApplied && (healRes.autoApplied.replacedCount > 0 || healRes.autoApplied.removedCount > 0)) {
          markPackUrlsHealed(
            slug,
            // 同上：只标真正处理掉的，未找到候选的死链必须继续显示为待处理
            appliedUrlsOf(healRes.autoApplied),
            healRes.autoApplied.replacedCount,
            healRes.autoApplied.removedCount,
            healRes.autoApplied.remainingSites,
          )
          const names = (healRes.autoApplied.items ?? []).slice(0, 3).map((i) => i.newTitle).join('、')
          setFixSuccessPacks((prev) => ({
            ...prev,
            [slug]: `⚡ 全自动 AI 智愈完成：已自动采纳 ${healRes.autoApplied!.replacedCount} 处高分权威平替${names ? `（${names}等）` : ''}${healRes.autoApplied!.removedCount > 0 ? `，清理 ${healRes.autoApplied!.removedCount} 条死链` : ''}，包内现有 ${healRes.autoApplied!.remainingSites} 条健康站点！`,
          }))
        } else if (healRes.diagnoses && healRes.diagnoses.length > 0) {
          const usedUrls = new Set<string>()
          const replacements: Array<{ oldUrl: string; newUrl: string; newTitle: string }> = []
          const removeUrls: string[] = []
          for (const d of healRes.diagnoses) {
            const best =
              d.suggestedReplacements?.find((r) => !usedUrls.has(r.url.toLowerCase())) ||
              d.suggestedReplacements?.[0]
            if (best && best.url) {
              usedUrls.add(best.url.toLowerCase())
              replacements.push({ oldUrl: d.url, newUrl: best.url, newTitle: best.title })
            } else if (d.kind === 'broken') {
              removeUrls.push(d.url)
            }
          }
          if (replacements.length > 0 || removeUrls.length > 0) {
            const fixRes = await hubSend<{
              ok: boolean
              replacedCount: number
              removedCount: number
              remainingSites: number
            }>(`/plugins/${encodeURIComponent(slug)}/apply-health-fix`, 'POST', {
              replaceUrls: replacements,
              removeUrls,
            }, signal)
            markPackUrlsHealed(
              slug,
              [...replacements.map((r) => r.oldUrl), ...removeUrls],
              fixRes.replacedCount,
              fixRes.removedCount,
              fixRes.remainingSites,
            )
            const names = replacements.slice(0, 3).map((r) => r.newTitle).join('、')
            setFixSuccessPacks((prev) => ({
              ...prev,
              [slug]: `⚡ 全自动 AI 智愈完成：已自动采纳 ${fixRes.replacedCount} 处高分权威平替${names ? `（${names}等）` : ''}${fixRes.removedCount > 0 ? `，清理 ${fixRes.removedCount} 条死链` : ''}，包内现有 ${fixRes.remainingSites} 条健康站点！`,
            }))
          }
        }
      } catch (err) {
        if (signal.aborted) return
        setError(err instanceof Error ? err.message : `一键全自动平替失败: ${slug}`)
      } finally {
        setAiLoadingPacks((prev) => ({ ...prev, [slug]: false }))
        setFixingPacks((prev) => ({ ...prev, [slug]: false }))
      }
    },
    [aiHealResults, results, sampleLimit, markPackUrlsHealed, actionSignal],
  )

  // 一键净网修复：直接剔除死链（二次确认在调用点按钮处，与下架/隔离/删除同口径）
  const applyHealthFix = useCallback(
    async (slug: string, brokenUrls: string[]) => {
      const signal = actionSignal()
      setFixingPacks((prev) => ({ ...prev, [slug]: true }))
      try {
        const fixRes = await hubSend<{ ok: boolean; removedCount: number; remainingSites: number }>(
          `/plugins/${encodeURIComponent(slug)}/apply-health-fix`,
          'POST',
          { removeUrls: brokenUrls },
          signal,
        )
        markPackUrlsHealed(slug, brokenUrls, 0, fixRes.removedCount, fixRes.remainingSites)
        setFixSuccessPacks((prev) => ({
          ...prev,
          [slug]: `✅ 成功剔除 ${fixRes.removedCount} 条死链，包内现保留 ${fixRes.remainingSites} 条有效站点`,
        }))
      } catch (err) {
        if (signal.aborted) return
        setError(err instanceof Error ? err.message : `一键净网修复失败: ${slug}`)
      } finally {
        setFixingPacks((prev) => ({ ...prev, [slug]: false }))
      }
    },
    [markPackUrlsHealed, actionSignal],
  )

  // 单条直接采纳平替修复（无二次弹窗，秒级生效）
  const executeReplacement = useCallback(
    async (slug: string, oldUrl: string, newUrl: string, newTitle: string) => {
      const signal = actionSignal()
      setFixingPacks((prev) => ({ ...prev, [slug]: true }))
      try {
        const fixRes = await hubSend<{ ok: boolean; replacedCount: number; remainingSites: number }>(
          `/plugins/${encodeURIComponent(slug)}/apply-health-fix`,
          'POST',
          { replaceUrls: [{ oldUrl, newUrl, newTitle }] },
          signal,
        )
        markPackUrlsHealed(slug, [oldUrl], fixRes.replacedCount || 1, 0, fixRes.remainingSites)
        setFixSuccessPacks((prev) => ({
          ...prev,
          [slug]: `✅ 已成功将失效站点平替为 ${newTitle} (${newUrl})`,
        }))
      } catch (err) {
        if (signal.aborted) return
        setError(err instanceof Error ? err.message : `平替更新失败: ${slug}`)
      } finally {
        setFixingPacks((prev) => ({ ...prev, [slug]: false }))
      }
    },
    [markPackUrlsHealed, actionSignal],
  )

  // 批量直接采纳所有最优平替（无二次弹窗，秒级生效）
  const executeBatchReplacement = useCallback(
    async (
      slug: string,
      replacements: Array<{ oldUrl: string; newUrl: string; newTitle: string }>,
    ) => {
      const signal = actionSignal()
      setFixingPacks((prev) => ({ ...prev, [slug]: true }))
      try {
        const fixRes = await hubSend<{ ok: boolean; replacedCount: number; remainingSites: number }>(
          `/plugins/${encodeURIComponent(slug)}/apply-health-fix`,
          'POST',
          { replaceUrls: replacements },
          signal,
        )
        markPackUrlsHealed(
          slug,
          replacements.map((r) => r.oldUrl),
          fixRes.replacedCount,
          0,
          fixRes.remainingSites,
        )
        const names = replacements.slice(0, 3).map((r) => r.newTitle).join('、')
        setFixSuccessPacks((prev) => ({
          ...prev,
          [slug]: `⚡ 已成功一键批量采纳 ${fixRes.replacedCount} 处最优平替${names ? `（${names}等）` : ''}，包内现有 ${fixRes.remainingSites} 条健康站点！`,
        }))
      } catch (err) {
        if (signal.aborted) return
        setError(err instanceof Error ? err.message : `批量平替更新失败: ${slug}`)
      } finally {
        setFixingPacks((prev) => ({ ...prev, [slug]: false }))
      }
    },
    [markPackUrlsHealed, actionSignal],
  )

  // 展开/多选切换已归数据层（use-url-health-data 的 toggleExpand/toggleSelect），此处只管写/探活动作
  return {
    runAudit,
    runDeepDiagnose,
    loadTrend,
    runAiHeal,
    runAutoHealPack,
    applyHealthFix,
    executeReplacement,
    executeBatchReplacement,
  }
}

export type UrlHealthActions = ReturnType<typeof useUrlHealthActions>
