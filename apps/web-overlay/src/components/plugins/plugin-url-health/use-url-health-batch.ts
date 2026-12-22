'use client'

/**
 * 网址包体检面板的批量层：批量体检、批量自愈编排与报告导出。
 * 批量循环在取消信号（卸载/停止）时即时停。由 plugin-url-health-panel.tsx 拆分（Wave 3 §6.3）。
 */

import { startTransition, useCallback } from 'react'
import {
  SitePackListItem,
  AuditResult,
  AiHealResult,
  appliedUrlsOf,
  ownGet,
} from './types'
import { hubSend } from '@/lib/navhub-api/core'
import { failureToastOptions } from '@/lib/failure-guidance'
import { toast } from 'sonner'
import type { UrlHealthData } from './use-url-health-data'

export function useUrlHealthBatch(data: UrlHealthData) {
  const {
    packs,
    history,
    results,
    setResults,
    setHistory,
    sampleLimit,
    setFixSuccessPacks,
    setAiHealResults,
    setBatchState,
    cancelBatchRef,
    setBatchCompleteNotice,
    markPackUrlsHealed,
    actionSignal,
    globalMetrics,
  } = data

  const startBatchAudit = useCallback(
    async (targets: SitePackListItem[]) => {
      if (targets.length === 0) return
      const signal = actionSignal()
      cancelBatchRef.current = false
      setBatchCompleteNotice(null)
      setBatchState({
        isRunning: true,
        currentSlug: targets[0].slug,
        completed: 0,
        total: targets.length,
        mode: 'audit',
      })

      let foundBroken = 0
      let foundSuspicious = 0

      for (let i = 0; i < targets.length; i++) {
        if (cancelBatchRef.current || signal.aborted) break
        const pack = targets[i]
        startTransition(() => {
          setBatchState((prev) => ({ ...prev, currentSlug: pack.slug, completed: i, mode: 'audit' }))
        })

        try {
          const res = await hubSend<AuditResult>(`/plugins/${encodeURIComponent(pack.slug)}/audit`, 'POST', {
            limit: sampleLimit,
            timeoutMs: 4000,
          }, signal)
          startTransition(() => {
            setResults((prev) => ({ ...prev, [pack.slug]: res }))
            setHistory((prev) => ({
              ...prev,
              [pack.slug]: {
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
          })
          foundBroken += res.brokenCount || 0
          foundSuspicious += res.suspiciousCount || 0
        } catch {
          if (signal.aborted) break
          // 单包失败不打断整批队列
        }
      }

      setBatchState({
        isRunning: false,
        currentSlug: null,
        completed: targets.length,
        total: targets.length,
        mode: 'audit',
      })

      if (!cancelBatchRef.current) {
        setBatchCompleteNotice(
          `本轮批量体检顺利完成！共扫描 ${targets.length} 个网址包，共检出 ${foundBroken} 条确认死链与 ${foundSuspicious} 处疑似劫持停放。`,
        )
      }
    },
    [sampleLimit, actionSignal],
  )

  // 傻瓜式批量全自动「探活 ➔ AI 匹配高质平替 ➔ 自动采纳保存」编排器
  const startBatchAutoHeal = useCallback(
    async (targets: SitePackListItem[]) => {
      if (targets.length === 0) return
      const signal = actionSignal()
      cancelBatchRef.current = false
      setBatchCompleteNotice(null)
      setBatchState({
        isRunning: true,
        currentSlug: targets[0].slug,
        completed: 0,
        total: targets.length,
        mode: 'auto-heal',
      })

      let totalReplaced = 0
      let totalRemoved = 0
      let healedPackCount = 0

      for (let i = 0; i < targets.length; i++) {
        if (cancelBatchRef.current || signal.aborted) break
        const pack = targets[i]
        startTransition(() => {
          setBatchState((prev) => ({ ...prev, currentSlug: pack.slug, completed: i, mode: 'auto-heal' }))
        })

        try {
          let activeRes = ownGet(results, pack.slug)
          if (!activeRes) {
            const fetched = await hubSend<AuditResult>(`/plugins/${encodeURIComponent(pack.slug)}/audit`, 'POST', {
              limit: sampleLimit,
              timeoutMs: 4000,
            }, signal)
            activeRes = fetched
            startTransition(() => {
              setResults((prev) => ({ ...prev, [pack.slug]: fetched }))
              setHistory((prev) => ({
                ...prev,
                [pack.slug]: {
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

          const brokenUrls = activeRes?.brokenItems?.map((item) => item.url) || []
          const suspiciousUrls = activeRes?.suspiciousItems?.map((item) => item.url) || []
          if (brokenUrls.length === 0 && suspiciousUrls.length === 0) continue

          const healRes = await hubSend<AiHealResult>(`/plugins/${encodeURIComponent(pack.slug)}/ai-heal`, 'POST', {
            brokenUrls,
            suspiciousUrls,
            autoApply: true,
          }, signal)
          startTransition(() => {
            setAiHealResults((prev) => ({ ...prev, [pack.slug]: healRes }))
          })

          if (healRes.autoApplied && (healRes.autoApplied.replacedCount > 0 || healRes.autoApplied.removedCount > 0)) {
            totalReplaced += healRes.autoApplied.replacedCount
            totalRemoved += healRes.autoApplied.removedCount
            healedPackCount++
            const names = (healRes.autoApplied.items ?? []).slice(0, 3).map((it) => it.newTitle).join('、')
            markPackUrlsHealed(
              pack.slug,
              /*
                只标记后端实际处理过的 URL。按 [...brokenUrls, ...suspiciousUrls] 标记
                会把「没找到合格候选、仍留在清单里」的死链也标成已解决——界面上一片
                「已修复」，实际死链还在。
              */
              appliedUrlsOf(healRes.autoApplied),
              healRes.autoApplied.replacedCount,
              healRes.autoApplied.removedCount,
              healRes.autoApplied.remainingSites,
            )
            setFixSuccessPacks((prev) => ({
              ...prev,
              [pack.slug]: `⚡ 全自动平替完成：已自动采纳 ${healRes.autoApplied!.replacedCount} 处高分平替${names ? `（${names}等）` : ''}${healRes.autoApplied!.removedCount > 0 ? `，清理 ${healRes.autoApplied!.removedCount} 条死链` : ''}！`,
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
              }>(`/plugins/${encodeURIComponent(pack.slug)}/apply-health-fix`, 'POST', {
                replaceUrls: replacements,
                removeUrls,
              }, signal)
              totalReplaced += fixRes.replacedCount
              totalRemoved += fixRes.removedCount
              healedPackCount++
              markPackUrlsHealed(
                pack.slug,
                [...replacements.map((r) => r.oldUrl), ...removeUrls],
                fixRes.replacedCount,
                fixRes.removedCount,
                fixRes.remainingSites,
              )
              const names = replacements.slice(0, 3).map((r) => r.newTitle).join('、')
              setFixSuccessPacks((prev) => ({
                ...prev,
                [pack.slug]: `⚡ 全自动平替完成：已自动采纳 ${fixRes.replacedCount} 处高分平替${names ? `（${names}等）` : ''}${fixRes.removedCount > 0 ? `，清理 ${fixRes.removedCount} 条死链` : ''}！`,
              }))
            }
          }
        } catch {
          if (signal.aborted) break
          // 单包失败不打断整批全自动队列
        }
      }

      setBatchState({
        isRunning: false,
        currentSlug: null,
        completed: targets.length,
        total: targets.length,
        mode: 'auto-heal',
      })

      if (!cancelBatchRef.current) {
        setBatchCompleteNotice(
          healedPackCount > 0
            ? `⚡ 傻瓜式全自动体检与平替圆满完成！共扫描 ${targets.length} 个网址包，自动治愈 ${healedPackCount} 个异常包（采纳最优平替 ${totalReplaced} 处、净网剔除死链 ${totalRemoved} 条）。`
            : `🎉 全自动巡检完成！共扫描 ${targets.length} 个网址包，全部处于健康可达状态，无需平替。`,
        )
      }
    },
    [results, sampleLimit, markPackUrlsHealed, actionSignal],
  )


  const stopBatch = useCallback(() => {
    cancelBatchRef.current = true
    setBatchState((prev) => ({ ...prev, isRunning: false, currentSlug: null }))
  }, [])

  const exportReport = useCallback(
    (format: 'json' | 'md') => {
      try {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
        if (format === 'json') {
        const payload = {
          generatedAt: new Date().toISOString(),
          metrics: globalMetrics,
          packs: packs.map((p) => ({
            slug: p.slug,
            name: p.name,
            version: p.version,
            audit: ownGet(results, p.slug) || ownGet(history, p.slug) || null,
          })),
        }
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = `navhub-plugin-health-report-${timestamp}.json`
        a.click()
        URL.revokeObjectURL(url)
      } else {
        let md = `# 58q8插件网址体检与治理快照报告\n\n`
        md += `> 生成时间：${new Date().toLocaleString('zh-CN')} | 网址包总数：${packs.length} | 已测包数：${globalMetrics.auditedPacks}\n\n`
        md += `### 全局汇总指标\n`
        md += `- 累计抽样 URL: **${globalMetrics.totalSampled}** 条\n`
        md += `- 综合健康度: **${globalMetrics.reachability ?? '--'}%**\n`
        md += `- 确认健康可达: **${globalMetrics.totalOk}** 条\n`
        md += `- WAF 防护放行: **${globalMetrics.totalBlocked}** 条\n`
        md += `- 疑似停放/软404: **${globalMetrics.totalSuspicious}** 条\n`
        md += `- 确认死链: **${globalMetrics.totalBroken}** 条\n\n`
        md += `### 网址包体检明细清单\n\n`
        md += `| 网址包名称 | Slug | 抽样条数 | 可达率 | 死链数 | 疑似停放 | 状态 |\n`
        md += `| :--- | :--- | :--- | :--- | :--- | :--- | :--- |\n`
        for (const p of packs) {
          const s = ownGet(results, p.slug) || ownGet(history, p.slug)
          const reach = s?.reachability !== null && s?.reachability !== undefined ? `${Math.round(s.reachability * 100)}%` : '未测'
          const broken = s?.brokenCount ?? '--'
          const susp = s?.suspiciousCount ?? '--'
          const status = s ? (s.brokenCount ? '异常' : '健康') : '待测'
          md += `| ${p.name} | \`${p.slug}\` | ${s?.sampled ?? '--'} | ${reach} | ${broken} | ${susp} | ${status} |\n`
        }
        const blob = new Blob([md], { type: 'text/markdown' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = `navhub-plugin-health-report-${timestamp}.md`
        a.click()
        URL.revokeObjectURL(url)
      }
      toast.success(format === 'json' ? '体检报告（JSON）已导出' : '体检报告（Markdown）已导出')
      } catch (err) {
        toast.error('导出体检报告失败', failureToastOptions(err, () => exportReport(format)))
      }
    },
    [globalMetrics, packs, results, history],
  )

  return {
    startBatchAudit,
    startBatchAutoHeal,
    stopBatch,
    exportReport,
  }
}

export type UrlHealthBatch = ReturnType<typeof useUrlHealthBatch>
