'use client'

/**
 * 对照表视图（Batch 4 Phase 1 第 2 项；U-7 双模式）。
 *
 * 数据来自 `GET /api/compare?siteIds=`：全部在本人收藏 → favorites 模式
 * （备注/迁移/价格数值/刷新验证齐全）；匿名或混选 → public 模式
 * （只比公开真实数据，个人格与编辑动作不渲染，空值显「暂无」）。
 * 接口错误报诚实错误，不渲染空表。
 *
 * 呈现约定（设计 §3.3 + 评审判定）：
 *   - 并排对照：行 = 可见维度，列 = 站点（2–4 列）；移动端卡片堆叠
 *     `grid-cols-1 md:grid-cols-2 xl:grid-cols-4`（断点 md 768px / xl 1280px；
 *     4 列只在 xl（1280px+）展开，md/lg 保持 2 列——lg 4 列每卡过挤）；
 *   - 每格 = 值 + 来源 + 日期，缺失显式“未验证”（公开模式“暂无”），不填充模板句；
 *   - 差异高亮只高亮“值不同”的行（复用 `border-primary/40 + bg-primary/5`），
 *     不标谁赢、无 `winner`；
 *   - 分流结论只写按场景分流的一句话，注明依据是哪几个格子；结论只能引用
 *     对照表内的 siteId（客户端白名单校验，见 lib/compare.ts）；
 *   - 结论保存走本机 localStorage（`navhub.compare.notes.v1`），对照页内设
 *     “已保存的对照结论”区（可查看、可删除），保存即真实可见；
 *     禁止把结论塞进某站的 `note`。
 *
 * 本组件由 `app/compare/page.tsx` 经 `next/dynamic` + `{ ssr: false }` 懒加载，
 * 不进 `/compare` 首屏 chunk。
 */

import { useEffect, useMemo, useState } from 'react'
import { useActionAbortSignal } from '@/lib/use-abort-signal'
import Link from 'next/link'
import { getApiToken, hubUrl } from '@/lib/navhub-api/core'
import { copyText } from '@/lib/clipboard'
import { buildCompareShareHref, buildCompareShortlistMarkdown } from '@/lib/compare-shortlist'
import { safeHref } from '@/lib/safe-url'
import { SiteOutboundLink } from '@/components/site-outbound-link'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import {


  COMPARE_SCENARIOS,
  PRICE_CURRENCIES,
  PRICE_PERIODS,
  buildCompareConclusion,
  compareCellDateLabel,
  compareRowDiffers,
  deleteCompareNote,
  formatCellValue,
  formatVerifiedDate,
  isRobotsDisallowedSite,
  TOOL_FACT_DIMENSIONS,
  normalizeComparisonItems,
  normalizeCompareMode,
  priceAmountToMinor,
  priceMinorToAmount,
  readCompareNotes,
  readPriceRobotsDisallowedSiteIds,
  readRobotsDisallowedSiteIds,
  rememberPriceRobotsDisallowedSiteId,
  rememberRobotsDisallowedSiteId,
  saveCompareNote,
  verifyOutcomeMessage,
  visibleCompareDimensions,
  type ComparisonCell,
  type ComparisonItem,
  type CompareDimensionKey,
  type CompareMode,
  type CompareScenarioKey,
  type PriceScrapeCandidate,
  type SavedCompareNote,
  type VerifyStatusResult,
} from '@/lib/compare'

/** Record 安全读：hasOwn 防 siteId='constructor' 等原型键返回函数冒充状态 */

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

function ownGet<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

class CompareFetchError extends Error {
  status: number
  // 构造带 HTTP 状态码的对比拉取错误
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

// 拉取 2–4 个站点的对比数据（收藏/公开双模式）：401/404/400 透出服务端人话错误，其余按状态码兜底
async function fetchCompareItems(
  siteIds: string[], signal?: AbortSignal,
): Promise<{ items: ComparisonItem[]; mode: CompareMode }> {
  const token = getApiToken()
  const res = await fetch(
    hubUrl('/api/compare?siteIds=' + siteIds.map(encodeURIComponent).join('&siteIds=')),
    {
      headers: {
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      }, signal,
    },
  )
  if (!res.ok) {
    // 诚实错误：透出服务端的人话 message；401/404 不渲染空表。
    let message = ''
    try {
      const body: unknown = await res.json()
      if (body && typeof body === 'object' && typeof (body as Record<string, unknown>).message === 'string') {
        message = (body as Record<string, unknown>).message as string
      }
    } catch {
      // 非 JSON 错误体：用状态码兜底文案
    }
    if (res.status === 401) {
      throw new CompareFetchError(401, message || '登录状态已失效，请重新登录后再查看。')
    }
    if (res.status === 404) {
      throw new CompareFetchError(404, message || '其中有站点不存在，或已不在可对比状态。')
    }
    if (res.status === 400) {
      throw new CompareFetchError(400, message || '请勾选 2–4 个站点进行对比。')
    }
    throw new CompareFetchError(res.status, message || `对照接口返回 HTTP ${res.status}，请稍后重试。`)
  }
  const data: unknown = await res.json()
  return { items: normalizeComparisonItems(data), mode: normalizeCompareMode(data) }
}

// 拉取某站点的验证状态；请求失败或响应非法时返回 null，不抛错
async function fetchVerifyStatus(siteId: string, signal?: AbortSignal): Promise<VerifyStatusResult | null> {
  const token = getApiToken()
  const res = await fetch(hubUrl('/api/sites/' + encodeURIComponent(siteId) + '/verify'), {
    headers: {
      Accept: 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    }, signal,
  })
  if (!res.ok) return null
  const data: unknown = await res.json().catch(() => {
    /* 响应体不是合法 JSON（空体/HTML 错误页）：按无验证结果处理，下行判空返回 null */
    return null
  })
  if (!data || typeof data !== 'object') return null
  return data as VerifyStatusResult
}

// 延时指定毫秒
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// 对比表单元格：价格格过期加徽标 / 灰显，副行注明来源与核实或更新日期
function CellValue({
  cell,
  dimensionKey,
  mode,
}: {
  cell: ComparisonCell
  dimensionKey: CompareDimensionKey
  mode: CompareMode
}) {
  // U-7：公开模式空值明说「暂无」（该维度没有公开数据），收藏模式沿用「未验证」。
  const emptyLabel = mode === 'public' ? '暂无' : '未验证'
  const displayValue = formatCellValue(cell, emptyLabel)
  const hasValue = displayValue !== emptyLabel
  const verified = cell.verified && hasValue
  const date = formatVerifiedDate(cell.verifiedAt)
  // 副行日期加定语：维护/价格/tool-facts 核验格的日期是核实时间，其余格
  // 是站点/收藏记录的更新时间（分面/备注格的日期是 updatedAt，不是核实日期）。
  const dateLabel = compareCellDateLabel(dimensionKey)
  // 价格格：stale（90–180 天）加琥珀色“可能过期”徽标；expired（>180 天，
  // verified 为 false 但有值）整格灰显 + “未验证”；无记录显空值文案。
  const isPrice = dimensionKey === 'price'
  // tool-facts 核验格 stale=已过 TTL：与价格格同加徽标，不得以已核验面目裸显。
  const staleBadge =
    cell.stale === true
      ? isPrice
        ? '可能过期'
        : TOOL_FACT_DIMENSIONS.includes(dimensionKey)
          ? '已过期，待复核'
          : null
      : null
  const expired = isPrice && !cell.verified && hasValue
  // 副行未验证标记：有值但未核实（如计费“未标注”、过期价格）两模式都标；
  // 空值时收藏模式标“未验证”，公开模式值本身已是“暂无”不再重复。
  const unverifiedSuffix = verified ? '' : hasValue || mode === 'favorites' ? ' · 未验证' : ''
  return (
    <div className={cn('min-w-0', expired && 'opacity-60')}>
      <div className="text-sm text-foreground break-words">
        {displayValue}
        {staleBadge && (
          <span className="ml-1.5 px-1.5 py-px rounded text-[10px] font-semibold bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/30">
            {staleBadge}
          </span>
        )}
      </div>
      <div className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
        {cell.source ? `来源：${cell.source}` : '来源未标注'}
        {date ? ` · ${dateLabel} ${date}` : ''}
        {unverifiedSuffix}
      </div>
    </div>
  )
}

/**
 * 横向对比视图：并排对比 2–4 个收藏站点的各维度，支持刷新验证、价格内联编辑与分流结论存档。
 * @param siteIds 待对比的站点 id（2–4 个）
 * @returns 对比视图
 */
export function CompareView({
  siteIds,
  onModeChange,
}: {
  siteIds: string[]
  /** U-7：模式回传页面壳（快照面板只在 favorites 模式渲染）。 */
  onModeChange?: (mode: CompareMode) => void
}) {
  const [items, setItems] = useState<ComparisonItem[] | null>(null)
  const [mode, setMode] = useState<CompareMode>('public')
  const [error, setError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)

  // 动作请求（验证轮询/价格保存/抓取）统一挂取消句柄：卸载即掐断，各 setState 先判 aborted
  const actionSignal = useActionAbortSignal()
  // 刷新验证（P2-1）：逐站 loading / 结果文案 / robots 禁抓本机记忆
  const [verifyingIds, setVerifyingIds] = useState<Record<string, boolean>>({})
  const [verifyMessages, setVerifyMessages] = useState<Record<string, string>>({})
  const [robotsBlockedIds, setRobotsBlockedIds] = useState<string[]>([])

  // 价格数值（P2-2）：内联编辑表单 + 抓取候选 + robots 禁抓本机记忆
  const [priceRobotsBlockedIds, setPriceRobotsBlockedIds] = useState<string[]>([])
  const [editingPriceSiteId, setEditingPriceSiteId] = useState<string | null>(null)
  const [priceForm, setPriceForm] = useState({ amount: '', currency: 'CNY', period: 'month', freeTierLimit: '', sourceUrl: '' })
  // 抓取确认凭证（P2-2 NIT 2）：点选候选时带上的服务端一次性凭证；
  // 写库来源只由它决定——客户端自称的 sourceType 后端一律不认，
  // 无凭证的提交按手工填写写库。凭证单次使用，保存成功后即清空。
  const [priceConfirmToken, setPriceConfirmToken] = useState<string | null>(null)
  const [priceMessages, setPriceMessages] = useState<Record<string, string>>({})
  const [savingPriceIds, setSavingPriceIds] = useState<Record<string, boolean>>({})
  const [scrapingPriceIds, setScrapingPriceIds] = useState<Record<string, boolean>>({})
  const [priceCandidates, setPriceCandidates] = useState<Record<string, PriceScrapeCandidate[]>>({})

  useEffect(() => { setRobotsBlockedIds(readRobotsDisallowedSiteIds()); setPriceRobotsBlockedIds(readPriceRobotsDisallowedSiteIds()) }, [])

  // 分流结论：场景 + 被选站点 + 依据格子（全部只取对照表内的值）
  const [scenario, setScenario] = useState<CompareScenarioKey>('budget')
  const [chosenSiteId, setChosenSiteId] = useState('')
  const [basisKeys, setBasisKeys] = useState<CompareDimensionKey[]>(['pricing', 'maintenance'])
  const [conclusionError, setConclusionError] = useState<string | null>(null)
  const [savedNotes, setSavedNotes] = useState<SavedCompareNote[]>([])
  const [shortlistMessage, setShortlistMessage] = useState<string | null>(null)

  useEffect(() => {
    setSavedNotes(readCompareNotes())
  }, [])

  useEffect(() => {
    const ctrl = new AbortController()
    setItems(null)
    setError(null)
    void fetchCompareItems(siteIds, ctrl.signal)
      .then(({ items: loaded, mode: loadedMode }) => {
        if (ctrl.signal.aborted) return
        if (loaded.length === 0) {
          setError('对照接口没有返回任何站点，请重新勾选 2–4 个站点。')
          return
        }
        setItems(loaded)
        setMode(loadedMode)
        onModeChange?.(loadedMode)
        setChosenSiteId((prev) => (prev && loaded.some((item) => item.siteId === prev) ? prev : loaded[0]?.siteId ?? ''))
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return
        // 只有服务端诚实错误（CompareFetchError）才透出原文；其余一律映射
        // 为中文网络错误，不把 `Failed to fetch` 之类英文贴给用户。
        setError(err instanceof CompareFetchError ? err.message : '网络出了问题，请检查连接后重试。')
      })
    return () => ctrl.abort()
  }, [JSON.stringify(siteIds), reloadToken])

  const siteTitles = useMemo(() => {
    const map: Record<string, string> = {}
    for (const item of items ?? []) setOwnRecordValue(map, item.siteId, item.title)
    return map
  }, [items])

  const chosenItem = useMemo(
    () => items?.find((item) => item.siteId === chosenSiteId) ?? null,
    [items, chosenSiteId],
  )

  // 被选站点在依据维度上的格子：预览与保存两条路径共用同一份依据，
  // 未验证的依据格在 buildCompareConclusion 里按严格规则 (a) 拒绝生成。
  const basisCells = useMemo(
    () => basisKeys.map((key) => chosenItem?.[key]),
    [basisKeys, chosenItem],
  )

  const conclusionResult = useMemo(() => {
    if (!items || !chosenSiteId) return null
    return buildCompareConclusion({
      scenario,
      siteId: chosenSiteId,
      basisKeys,
      basisCells,
      siteIds: items.map((item) => item.siteId),
      siteTitles,
    })
  }, [items, scenario, chosenSiteId, basisKeys, basisCells, siteTitles])

  const conclusionPreview = conclusionResult?.ok ? conclusionResult.text : null
  const conclusionPreviewError =
    conclusionResult && !conclusionResult.ok ? conclusionResult.error : null

  // 保存分流结论笔记：校验失败时只显示错误，不清空已有笔记
  const handleSaveConclusion = () => {
    if (!items) return
    const result = saveCompareNote({
      scenario,
      siteId: chosenSiteId,
      basisKeys,
      basisCells,
      siteIds: items.map((item) => item.siteId),
      siteTitles,
    })
    if (!result.ok) {
      setConclusionError(result.error)
      return
    }
    setConclusionError(null)
    setSavedNotes(result.notes)
  }

  // 候选清单导出与分享：复制 Markdown / 下载 .md / 复制分享链接。
  // 成功与否都如实回显（剪贴板走 copyText 的真实结果，不假报已复制）。
  // 接口只返回 1 站（所选一站已下线/未返回）时导出区禁用并说明，
  // handler 再兜底捕获，绝不抛未捕获异常让用户无回显。
  const shortlistReady = items !== null && items.length >= 2 && items.length <= 4
  const shortlistMarkdown = () => {
    if (!items) return null
    try {
      return buildCompareShortlistMarkdown(items, { origin: window.location.origin })
    } catch (error) {
      setShortlistMessage(error instanceof Error ? error.message : '候选清单生成失败，请重新勾选 2–4 个站点。')
      return null
    }
  }

  const handleCopyShortlist = async () => {
    const markdown = shortlistMarkdown()
    if (!markdown) return
    const result = await copyText(markdown)
    setShortlistMessage(result.ok ? 'Markdown 候选清单已复制，可粘贴到文档或聊天里。' : `复制失败：${result.reason}。可以改用「下载 .md」。`)
  }

  const handleDownloadShortlist = () => {
    const markdown = shortlistMarkdown()
    if (!markdown) return
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = '58q8-compare-shortlist.md'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    URL.revokeObjectURL(url)
    setShortlistMessage('候选清单已下载为 58q8-compare-shortlist.md。')
  }

  const handleCopyShareLink = async () => {
    if (!items) return
    let href: string
    try {
      href = buildCompareShareHref(
        items.map((item) => item.siteId),
        window.location.origin,
      )
    } catch (error) {
      setShortlistMessage(error instanceof Error ? error.message : '分享链接生成失败，请重新勾选 2–4 个站点。')
      return
    }
    const result = await copyText(href)
    setShortlistMessage(result.ok ? '分享链接已复制，打开即可还原这次对比（不用登录）。' : `复制失败：${result.reason}。链接是 ${href}`)
  }

  // 删除一条已保存的对比结论笔记
  const handleDeleteNote = (id: string) => {
    setSavedNotes(deleteCompareNote(id))
  }

  // 切换分流结论的依据维度勾选
  const toggleBasis = (key: CompareDimensionKey) => {
    setBasisKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))
  }

  /**
   * 刷新验证（P2-1）：POST /api/sites/:id/verify 只触发一次后台探活；
   * 202 后轮询 GET 状态（最多约 10 秒），状态翻成 done/robots_disallowed
   * 后重拉 /api/compare 回填格子（来源与日期同步更新）。
   * 未验证的结论（403/超时/服务端异常）不改健康字段：格子仍显示旧值或
   * “未验证”，文案只说“未能确认可用性”，绝不写“已停更”。
   */
  const handleVerify = async (item: ComparisonItem) => {
    const siteId = item.siteId
    if (ownGet(verifyingIds, siteId) || isRobotsDisallowedSite(siteId, null) || robotsBlockedIds.includes(siteId)) {
      return
    }
    setVerifyingIds((prev) => ({ ...prev, [siteId]: true }))
    setVerifyMessages((prev) => ({ ...prev, [siteId]: '' }))
    const signal = actionSignal()
    try {
      const token = getApiToken()
      const res = await fetch(hubUrl('/api/sites/' + encodeURIComponent(siteId) + '/verify'), {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        }, signal,
      })
      if (!res.ok) {
        let message = '验证触发失败，请稍后再试。'
        try {
          const body: unknown = await res.json()
          if (body && typeof body === 'object' && typeof (body as Record<string, unknown>).message === 'string') {
            message = (body as Record<string, unknown>).message as string
          }
        } catch {
          // 非 JSON 错误体：用兜底文案
        }
        setVerifyMessages((prev) => ({ ...prev, [siteId]: res.status === 429 ? '出站验证预算已耗尽，请稍后再试。' : message }))
        return
      }
      const posted: unknown = await res.json().catch(() => {
        /* 响应体不是合法 JSON：按无 robots 标记处理，下行条件为假即走正常流程 */
        return null
      })
      if (posted && typeof posted === 'object' && (posted as Record<string, unknown>).robots_disallowed === true) {
        // robots.txt 明确禁抓：服务端没发站点请求；本机记住，按钮从此置灰。
        setRobotsBlockedIds(rememberRobotsDisallowedSiteId(siteId))
        setVerifyMessages((prev) => ({
          ...prev,
          [siteId]: '该站点的 robots.txt 禁止抓取，刷新验证已置灰。',
        }))
        return
      }
      // 轮询后台任务状态：done 或 robots_disallowed 即停，最多约 10 秒。
      let finalStatus: VerifyStatusResult | null = null
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline && !signal.aborted) {
        await sleep(1000)
        const current = await fetchVerifyStatus(siteId, signal)
        if (current && (current.status === 'done' || current.status === 'robots_disallowed')) {
          finalStatus = current
          break
        }
      }
      if (signal.aborted) return
      if (finalStatus?.status === 'robots_disallowed' || finalStatus?.robots_disallowed) {
        setRobotsBlockedIds(rememberRobotsDisallowedSiteId(siteId))
        setVerifyMessages((prev) => ({
          ...prev,
          [siteId]: '该站点的 robots.txt 禁止抓取，刷新验证已置灰。',
        }))
        return
      }
      // 回填：重拉对照表，maintenance 格的来源与日期随健康字段同步更新。
      const reloaded = await fetchCompareItems(siteIds, signal)
      if (signal.aborted) return
      setItems(reloaded.items)
      setMode(reloaded.mode)
      if (!finalStatus) {
        setVerifyMessages((prev) => ({
          ...prev,
          [siteId]: '验证还在后台跑，格子仍显示上次验证时间；稍后刷新页面查看。',
        }))
        return
      }
      const kind = finalStatus.outcome?.kind
      const date = formatVerifiedDate(finalStatus.lastCheckedAt)
      setVerifyMessages((prev) => ({
        ...prev,
        [siteId]: verifyOutcomeMessage(kind) + (date ? `上次验证于 ${date}。` : ''),
      }))
    } catch {
      if (!signal.aborted) setVerifyMessages((prev) => ({ ...prev, [siteId]: '网络出了问题，验证没有完成，请稍后再试。' }))
    } finally {
      if (!signal.aborted) setVerifyingIds((prev) => ({ ...prev, [siteId]: false }))
    }
  }

  /**
   * 价格数值（P2-2）：内联编辑——未填 → “填写价格”，已填 → “修改 / 删除”；
   * 提交调 POST /api/sites/:id/price，成功后重拉 /api/compare 回填
   * （抄 handleVerify 的回填模式）。保存后核实日期记为此刻；超过 90 天
   * 会标“可能过期”，超过 180 天降级“未验证”并灰显。
   */
  const openPriceForm = (item: ComparisonItem) => {
    const cell = item.price
    setPriceForm({
      amount:
        typeof cell.amountMinor === 'number'
          ? priceMinorToAmount(cell.amountMinor, cell.currency ?? 'CNY')
          : '',
      currency: cell.currency ?? 'CNY',
      period: cell.period ?? 'month',
      freeTierLimit: cell.freeTierLimit ?? '',
      sourceUrl: cell.sourceUrl ?? '',
    })
    setPriceConfirmToken(null)
    setEditingPriceSiteId(item.siteId)
  }

  // 保存某站点的价格：货币必填、金额须大于 0，成功后重拉对照表并核销一次性凭证
  const handleSavePrice = async (item: ComparisonItem) => {
    const siteId = item.siteId
    if (ownGet(savingPriceIds, siteId)) return
    // 货币必填（P2-2 NIT 3）：裸 ¥ 候选 currency 为空时表单 currency 留空，
    // 绝不默认回旧值或 CNY；未选货币不许提交——后端 currency 必填，也不猜。
    if (!PRICE_CURRENCIES.some((c) => c.value === priceForm.currency)) {
      setPriceMessages((prev) => ({
        ...prev,
        [siteId]: '请先选择货币：该候选的货币未定（裸 ¥ 既可能是人民币也可能是日元），选定货币后才能保存。',
      }))
      return
    }
    const amountMinor = priceAmountToMinor(priceForm.amount, priceForm.currency)
    if (amountMinor === null) {
      setPriceMessages((prev) => ({ ...prev, [siteId]: '金额须为大于 0 的数字。' }))
      return
    }
    setSavingPriceIds((prev) => ({ ...prev, [siteId]: true }))
    const signal = actionSignal()
    try {
      const token = getApiToken()
      const res = await fetch(hubUrl('/api/sites/' + encodeURIComponent(siteId) + '/price'), {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        }, signal,
        body: JSON.stringify({
          amountMinor,
          currency: priceForm.currency,
          period: priceForm.period,
          freeTierLimit: priceForm.freeTierLimit.trim() ? priceForm.freeTierLimit.trim() : null,
          // 来源不由客户端自称：只带服务端签发的确认凭证（有则 official_scrape，
          // 无则 manual）；不发 sourceType，后端收到也会丢弃。
          ...(priceConfirmToken ? { confirmToken: priceConfirmToken } : {}),
          sourceUrl: priceForm.sourceUrl.trim() ? priceForm.sourceUrl.trim() : null,
        }),
      })
      if (!res.ok) {
        let message = '价格保存失败，请稍后再试。'
        try {
          const body: unknown = await res.json()
          if (body && typeof body === 'object' && typeof (body as Record<string, unknown>).message === 'string') {
            message = (body as Record<string, unknown>).message as string
          }
        } catch {
          // 非 JSON 错误体：用兜底文案
        }
        setPriceMessages((prev) => ({ ...prev, [siteId]: message }))
        return
      }
      // 回填：重拉对照表，价格格的值与核实日期同步更新（取消时 fetch 抛错走 catch 守卫）
      const reloaded = await fetchCompareItems(siteIds, signal)
      setItems(reloaded.items)
      setMode(reloaded.mode)
      setEditingPriceSiteId(null)
      // 凭证单次使用：保存成功即已核销，清空防重放。
      setPriceConfirmToken(null)
      setPriceCandidates((prev) => ({ ...prev, [siteId]: [] }))
      setPriceMessages((prev) => ({ ...prev, [siteId]: '价格已保存，核实日期记为此刻。' }))
    } catch {
      if (!signal.aborted) setPriceMessages((prev) => ({ ...prev, [siteId]: '网络出了问题，价格没有保存，请稍后再试。' }))
    } finally {
      if (!signal.aborted) setSavingPriceIds((prev) => ({ ...prev, [siteId]: false }))
    }
  }

  // 删除某站点的价格记录，成功后重拉对照表
  const handleDeletePrice = async (item: ComparisonItem) => {
    const siteId = item.siteId
    if (ownGet(savingPriceIds, siteId)) return
    setSavingPriceIds((prev) => ({ ...prev, [siteId]: true }))
    const signal = actionSignal()
    try {
      const token = getApiToken()
      const res = await fetch(hubUrl('/api/sites/' + encodeURIComponent(siteId) + '/price'), {
        method: 'DELETE',
        headers: {
          Accept: 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        }, signal,
      })
      if (!res.ok) {
        setPriceMessages((prev) => ({ ...prev, [siteId]: '价格删除失败，请稍后再试。' }))
        return
      }
      const reloaded = await fetchCompareItems(siteIds, signal)
      setItems(reloaded.items)
      setMode(reloaded.mode)
      setEditingPriceSiteId(null)
      setPriceCandidates((prev) => ({ ...prev, [siteId]: [] }))
      setPriceMessages((prev) => ({ ...prev, [siteId]: '已删除该站的价格记录。' }))
    } catch {
      if (!signal.aborted) setPriceMessages((prev) => ({ ...prev, [siteId]: '网络出了问题，价格没有删除，请稍后再试。' }))
    } finally {
      if (!signal.aborted) setSavingPriceIds((prev) => ({ ...prev, [siteId]: false }))
    }
  }

  /**
   * 从官方定价页抓取（P2-2）：只抓该站已存的 source_url，绝不猜路径；
   * POST /api/sites/:id/price/scrape 只回候选列表，不写库；用户点选一条
   * 候选 → 表单预填 → 再调 POST /api/sites/:id/price 写库，带上该候选的
   * confirmToken（服务端签发的一次性凭证，核对通过才写 official_scrape；
   * 无凭证的提交一律按手工填写，客户端自称来源无效）。
   */
  const handleScrapePrice = async (item: ComparisonItem) => {
    const siteId = item.siteId
    if (ownGet(scrapingPriceIds, siteId) || !item.price.sourceUrl || priceRobotsBlockedIds.includes(siteId)) {
      return
    }
    setScrapingPriceIds((prev) => ({ ...prev, [siteId]: true }))
    setPriceMessages((prev) => ({ ...prev, [siteId]: '' }))
    const signal = actionSignal()
    try {
      const token = getApiToken()
      const res = await fetch(hubUrl('/api/sites/' + encodeURIComponent(siteId) + '/price/scrape'), {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        }, signal,
      })
      if (!res.ok) {
        let message = '抓取失败，请稍后再试。'
        try {
          const body: unknown = await res.json()
          if (body && typeof body === 'object' && typeof (body as Record<string, unknown>).message === 'string') {
            message = (body as Record<string, unknown>).message as string
          }
        } catch {
          // 非 JSON 错误体：用兜底文案
        }
        setPriceMessages((prev) => ({ ...prev, [siteId]: res.status === 429 ? '出站抓取预算已耗尽，请稍后再试。' : message }))
        return
      }
      const data: unknown = await res.json().catch(() => {
        /* 响应体不是合法 JSON：按空体处理，下行按缺字段分支走错误文案 */
        return null
      })
      const body = (data ?? {}) as Record<string, unknown>
      if (body.robots_disallowed === true) {
        setPriceRobotsBlockedIds(rememberPriceRobotsDisallowedSiteId(siteId))
        setPriceMessages((prev) => ({
          ...prev,
          [siteId]: '该站点的 robots.txt 禁止抓取，抓取已置灰。',
        }))
        return
      }
      const candidates = Array.isArray(body.candidates) ? (body.candidates as PriceScrapeCandidate[]) : []
      setPriceCandidates((prev) => ({ ...prev, [siteId]: candidates }))
      setPriceMessages((prev) => ({
        ...prev,
        [siteId]:
          typeof body.message === 'string' && body.message
            ? body.message
            : candidates.length === 0
              ? '官方定价页上没有识别出价格候选，未写入任何值。'
              : '请点选一条候选确认后写入，抓取本身不写库。',
      }))
    } catch {
      if (!signal.aborted) setPriceMessages((prev) => ({ ...prev, [siteId]: '网络出了问题，抓取没有完成，请稍后再试。' }))
    } finally {
      if (!signal.aborted) setScrapingPriceIds((prev) => ({ ...prev, [siteId]: false }))
    }
  }

  /**
   * 点选抓取候选（P2-2 NIT 2/3）：只预填表单，不写库；确认凭证随表单
   * 保存时一起发，服务端核对通过才写 official_scrape。
   *   - amountMinor 为空时（裸 ¥ 候选货币未定，minor 算不出）用原文金额
   *     candidate.amount 预填本位金额，不再沿用表单旧值；选定货币后保存
   *     时再按该货币换算 minor（JPY/KRW 不乘 100）。
   *   - currency 为空时表单货币留空，强制用户选货币——不默认回旧值或 CNY。
   */
  const handlePickPriceCandidate = (item: ComparisonItem, candidate: PriceScrapeCandidate) => {
    const currencyKnown = typeof candidate.currency === 'string' && candidate.currency !== ''
    setPriceForm((prev) => ({
      ...prev,
      amount:
        typeof candidate.amountMinor === 'number' && currencyKnown
          ? priceMinorToAmount(candidate.amountMinor, candidate.currency as string)
          : typeof candidate.amount === 'number'
            ? String(candidate.amount)
            : '',
      currency: candidate.currency ?? '',
      period: candidate.period ?? prev.period,
    }))
    setPriceConfirmToken(candidate.confirmToken ?? null)
    setEditingPriceSiteId(item.siteId)
    setPriceMessages((prev) => ({
      ...prev,
      [item.siteId]: currencyKnown
        ? '已按候选预填表单，确认无误后点“保存价格”写入。'
        : '该候选的货币未定（裸 ¥ 既可能是人民币也可能是日元），请先选择货币再点“保存价格”。',
    }))
  }

  if (error) {
    return (
      <div className="rounded-xl border border-border/70 bg-card p-5 space-y-3">
        <p className="text-sm font-semibold text-foreground">对照加载失败</p>
        <p className="text-sm leading-relaxed text-muted-foreground">{error}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" className="min-h-11 text-xs" onClick={() => setReloadToken((n) => n + 1)}>
            重试
          </Button>
          <Button asChild size="sm" variant="outline" className="min-h-11 text-xs">
            <Link href="/sites">去目录重新勾选</Link>
          </Button>
          <Button asChild size="sm" variant="outline" className="min-h-11 text-xs">
            <Link href="/favorites">回到收藏夹重新勾选</Link>
          </Button>
        </div>
      </div>
    )
  }

  if (!items) {
    return (
      <div aria-busy="true" aria-live="polite" className="space-y-3">
        <span className="sr-only">正在加载对照表…</span>
        <div className="h-6 w-40 rounded bg-muted/60 animate-pulse" />
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          {[0, 1, 2].map((n) => (
            <div key={n} className="rounded-xl border border-border/70 bg-card/50 p-4 space-y-3 animate-pulse">
              <div className="h-5 w-2/3 rounded bg-muted/60" />
              <div className="h-4 w-full rounded bg-muted/60" />
              <div className="h-4 w-5/6 rounded bg-muted/60" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* 候选清单导出与分享：对比结果可带走（Markdown/下载/分享链接），免登录 */}
      <section aria-labelledby="compare-shortlist-heading" className="rounded-xl border border-border/70 bg-card p-4 space-y-3">
        <h2 id="compare-shortlist-heading" className="text-sm font-bold text-foreground">
          把这次对比带走
        </h2>
        <p className="text-xs leading-relaxed text-muted-foreground">
          复制或下载 Markdown 候选清单（含详情链接、真实字段与核验/巡检日期），或复制分享链接发给同事，打开即可还原这次对比，不用登录。
        </p>
        {!shortlistReady ? (
          <p role="status" className="text-xs leading-relaxed text-muted-foreground">
            当前只返回了 {items.length} 个站点（所选站点可能已下线），凑齐 2–4 个站点后才能导出候选清单与分享链接，请重新勾选。
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" className="min-h-11 text-xs" disabled={!shortlistReady} onClick={() => void handleCopyShortlist()}>
            复制 Markdown 清单
          </Button>
          <Button size="sm" variant="outline" className="min-h-11 text-xs" disabled={!shortlistReady} onClick={handleDownloadShortlist}>
            下载 .md
          </Button>
          <Button size="sm" variant="outline" className="min-h-11 text-xs" disabled={!shortlistReady} onClick={() => void handleCopyShareLink()}>
            复制分享链接
          </Button>
        </div>
        {shortlistMessage ? (
          <p role="status" className="text-xs leading-relaxed text-muted-foreground">
            {shortlistMessage}
          </p>
        ) : null}
      </section>

      {/* 并排对照：每站一张卡；桌面端 2–4 列并排（4 列只在 xl 展开），移动端卡片堆叠 */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
        {items.map((item) => (
          <article
            key={item.siteId}
            aria-label={`「${item.title}」的对照卡片`}
            className="rounded-xl border border-border/70 bg-card p-4 space-y-3 shadow-2xs"
          >
            <header className="min-w-0 border-b border-border/60 pb-2">
              <h2 className="text-sm font-semibold truncate" title={item.title}>
                {item.url ? (
                  <SiteOutboundLink siteId={item.siteId} title={item.title} href={safeHref(item.url)} className="hover:text-primary hover:underline" rel="noreferrer">
                    {item.title}
                  </SiteOutboundLink>
                ) : (
                  item.title
                )}
              </h2>
              <p className="text-[11px] text-muted-foreground truncate mt-0.5">{item.url}</p>
            </header>
            <dl className="space-y-2.5">
              {visibleCompareDimensions(mode).map((dim) => {
                const differs = compareRowDiffers(items, dim.key)
                const cell = item[dim.key]
                return (
                  <div
                    key={dim.key}
                    className={cn(
                      'rounded-lg px-2.5 py-2',
                      differs && 'border border-primary/40 bg-primary/5',
                    )}
                  >
                    <dt className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
                      {dim.label}
                      {differs && (
                        <span className="px-1.5 py-px rounded text-[10px] font-semibold bg-primary/10 text-primary border border-primary/30">
                          差异
                        </span>
                      )}
                    </dt>
                    <dd className="mt-1">
                      <CellValue cell={cell} dimensionKey={dim.key} mode={mode} />
                      {dim.key === 'price' && mode === 'favorites' && (
                        <div className="mt-1.5 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            {formatCellValue(cell) === '未验证' ? (
                              <Button
                                size="sm"
                                variant="outline"
                                className="min-h-11 px-2 text-xs"
                                onClick={() => openPriceForm(item)}
                                aria-label={`填写「${item.title}」的价格`}
                              >
                                填写价格
                              </Button>
                            ) : (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="min-h-11 px-2 text-xs"
                                  onClick={() => openPriceForm(item)}
                                  aria-label={`修改「${item.title}」的价格`}
                                >
                                  修改
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="min-h-11 px-2 text-xs text-muted-foreground"
                                  disabled={Boolean(ownGet(savingPriceIds, item.siteId))}
                                  onClick={() => void handleDeletePrice(item)}
                                  aria-label={`删除「${item.title}」的价格`}
                                >
                                  删除
                                </Button>
                              </>
                            )}
                            <Button
                              size="sm"
                              variant="outline"
                              className="min-h-11 px-2 text-xs"
                              disabled={
                                Boolean(ownGet(scrapingPriceIds, item.siteId)) ||
                                !cell.sourceUrl ||
                                priceRobotsBlockedIds.includes(item.siteId)
                              }
                              onClick={() => void handleScrapePrice(item)}
                              title={
                                priceRobotsBlockedIds.includes(item.siteId)
                                  ? '该站点的 robots.txt 禁止抓取，抓取已置灰'
                                  : !cell.sourceUrl
                                    ? '请先在价格表单里填写官方定价页 URL，再从官方定价页抓取'
                                    : '从已填的官方定价页抓一次价格候选（只列候选，不直接写库）'
                              }
                              aria-label={`从官方定价页抓取「${item.title}」的价格`}
                            >
                              {ownGet(scrapingPriceIds, item.siteId) ? '抓取中…' : '从官方定价页抓取'}
                            </Button>
                          </div>
                          {priceRobotsBlockedIds.includes(item.siteId) && (
                            <p className="text-[11px] leading-relaxed text-muted-foreground">
                              该站点的 robots.txt 禁止抓取，抓取已置灰。
                            </p>
                          )}
                          {ownGet(priceCandidates, item.siteId) && ownGet(priceCandidates, item.siteId)!.length > 0 && (
                            <ul className="space-y-1">
                              {ownGet(priceCandidates, item.siteId)!.map((candidate, index) => (
                                <li key={`${candidate.text}-${index}`}>
                                  <button
                                    type="button"
                                    className="w-full rounded-lg border border-border/70 bg-background px-2 py-1.5 text-left text-xs text-foreground hover:border-primary/40"
                                    onClick={() => handlePickPriceCandidate(item, candidate)}
                                    title="点选这条候选预填表单，确认后点“保存价格”写入"
                                  >
                                    {candidate.text}
                                  </button>
                                </li>
                              ))}
                            </ul>
                          )}
                          {editingPriceSiteId === item.siteId && (
                            <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-2.5">
                              <div className="flex flex-wrap gap-2">
                                <label className="flex min-w-28 flex-1 flex-col gap-1 text-[11px] text-muted-foreground">
                                  金额
                                  <input
                                    type="text"
                                    inputMode="decimal"
                                    value={priceForm.amount}
                                    onChange={(e) => setPriceForm((prev) => ({ ...prev, amount: e.target.value }))}
                                    placeholder="如 19.9"
                                    className="min-h-11 rounded-lg border border-border/70 bg-background px-2 text-xs text-foreground"
                                  />
                                </label>
                                <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                                  货币
                                  <select
                                    value={priceForm.currency}
                                    onChange={(e) => setPriceForm((prev) => ({ ...prev, currency: e.target.value }))}
                                    className="min-h-11 rounded-lg border border-border/70 bg-background px-2 text-xs text-foreground"
                                  >
                                    <option value="" disabled>
                                      请选择货币
                                    </option>
                                    {PRICE_CURRENCIES.map((c) => (
                                      <option key={c.value} value={c.value}>
                                        {c.label}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                                  周期
                                  <select
                                    value={priceForm.period}
                                    onChange={(e) => setPriceForm((prev) => ({ ...prev, period: e.target.value }))}
                                    className="min-h-11 rounded-lg border border-border/70 bg-background px-2 text-xs text-foreground"
                                  >
                                    {PRICE_PERIODS.map((p) => (
                                      <option key={p.value} value={p.value}>
                                        {p.label}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              </div>
                              {!priceForm.currency && (
                                <p className="text-[11px] leading-relaxed text-amber-700 dark:text-amber-400">
                                  该候选的货币未定：裸 ¥ 既可能是人民币也可能是日元，请先在上方选择货币，选定后才能保存。
                                </p>
                              )}
                              <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                                免费档上限（可选）
                                <input
                                  type="text"
                                  value={priceForm.freeTierLimit}
                                  onChange={(e) => setPriceForm((prev) => ({ ...prev, freeTierLimit: e.target.value }))}
                                  placeholder="如 100次/月"
                                  maxLength={120}
                                  className="min-h-11 rounded-lg border border-border/70 bg-background px-2 text-xs text-foreground"
                                />
                              </label>
                              <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                                官方定价页 URL（可选，须与该站同源）
                                <input
                                  type="url"
                                  value={priceForm.sourceUrl}
                                  onChange={(e) => setPriceForm((prev) => ({ ...prev, sourceUrl: e.target.value }))}
                                  placeholder="如 https://example.com/pricing"
                                  className="min-h-11 rounded-lg border border-border/70 bg-background px-2 text-xs text-foreground"
                                />
                              </label>
                              <p className="text-[11px] leading-relaxed text-muted-foreground">
                                保存后核实日期记为此刻；超过 90 天会标“可能过期”，超过 180 天降级“未验证”。
                              </p>
                              <div className="flex flex-wrap gap-2">
                                <Button
                                  size="sm"
                                  className="min-h-11 px-2 text-xs"
                                  disabled={Boolean(ownGet(savingPriceIds, item.siteId)) || !priceForm.currency}
                                  title={!priceForm.currency ? '请先选择货币' : undefined}
                                  onClick={() => void handleSavePrice(item)}
                                >
                                  {ownGet(savingPriceIds, item.siteId) ? '保存中…' : '保存价格'}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="min-h-11 px-2 text-xs text-muted-foreground"
                                  onClick={() => {
                                    setPriceConfirmToken(null)
                                    setEditingPriceSiteId(null)
                                  }}
                                >
                                  取消
                                </Button>
                              </div>
                            </div>
                          )}
                          {ownGet(priceMessages, item.siteId) && (
                            <p role="status" className="text-[11px] leading-relaxed text-muted-foreground">
                              {ownGet(priceMessages, item.siteId)}
                            </p>
                          )}
                        </div>
                      )}
                      {dim.key === 'maintenance' && mode === 'favorites' && (
                        <div className="mt-1.5 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              size="sm"
                              variant="outline"
                              className="min-h-11 px-2 text-xs"
                              disabled={Boolean(ownGet(verifyingIds, item.siteId)) || robotsBlockedIds.includes(item.siteId)}
                              onClick={() => void handleVerify(item)}
                              title={
                                robotsBlockedIds.includes(item.siteId)
                                  ? '该站点的 robots.txt 禁止抓取，刷新验证已置灰'
                                  : '手动触发一次探活，核实该站现在是否可达'
                              }
                              aria-label={`刷新验证「${item.title}」`}
                            >
                              {ownGet(verifyingIds, item.siteId) ? '验证中…' : '刷新验证'}
                            </Button>
                            <span className="text-[11px] text-muted-foreground">
                              {cell.lastCheckedAt ?? cell.verifiedAt
                                ? `上次验证于 ${formatVerifiedDate(cell.lastCheckedAt ?? cell.verifiedAt) ?? ''}`
                                : '尚未验证过'}
                            </span>
                          </div>
                          {robotsBlockedIds.includes(item.siteId) && (
                            <p className="text-[11px] leading-relaxed text-muted-foreground">
                              该站点的 robots.txt 禁止抓取，刷新验证已置灰。
                            </p>
                          )}
                          {ownGet(verifyMessages, item.siteId) && (
                            <p role="status" className="text-[11px] leading-relaxed text-muted-foreground">
                              {ownGet(verifyMessages, item.siteId)}
                            </p>
                          )}
                        </div>
                      )}
                    </dd>
                  </div>
                )
              })}
            </dl>
          </article>
        ))}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        差异行只表示各站的值不同，不表示谁更好；
        {mode === 'public'
          ? '“暂无”表示该维度没有公开数据，不代表站点已停更或不可用。名次按热度分（近 7 天点击与收藏）在分类内计算。'
          : '“未验证”表示该格没有可验证的来源与日期，不代表站点已停更或不可用。'}
      </p>

      {/* 分流结论：按场景分流一句话，注明依据是哪几个格子 */}
      <section aria-labelledby="compare-conclusion-heading" className="rounded-xl border border-border/70 bg-card p-4 space-y-3">
        <h2 id="compare-conclusion-heading" className="text-sm font-bold text-foreground">
          分流结论
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="compare-scenario" className="text-xs text-muted-foreground">
            场景
          </label>
          <select
            id="compare-scenario"
            value={scenario}
            onChange={(e) => setScenario(e.target.value as CompareScenarioKey)}
            className="min-h-11 rounded-lg border border-border/70 bg-background px-2 text-xs text-foreground"
          >
            {COMPARE_SCENARIOS.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
          <label htmlFor="compare-site" className="text-xs text-muted-foreground">
            选
          </label>
          <select
            id="compare-site"
            value={chosenSiteId}
            onChange={(e) => setChosenSiteId(e.target.value)}
            title={chosenItem?.title}
            className="min-h-11 rounded-lg border border-border/70 bg-background px-2 text-xs text-foreground max-w-55"
          >
            {items.map((item) => (
              <option key={item.siteId} value={item.siteId}>
                {item.title}
              </option>
            ))}
          </select>
        </div>
        <fieldset>
          <legend className="text-xs text-muted-foreground">分流依据（勾选对照表里的格子）</legend>
          <div className="mt-1.5 flex flex-wrap gap-2">
            {visibleCompareDimensions(mode).map((dim) => (
              <label
                key={dim.key}
                className={cn(
                  'inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs',
                  basisKeys.includes(dim.key)
                    ? 'border-primary/40 bg-primary/5 text-primary'
                    : 'border-border/70 text-muted-foreground',
                )}
              >
                <input
                  type="checkbox"
                  checked={basisKeys.includes(dim.key)}
                  onChange={() => toggleBasis(dim.key)}
                  className="sr-only"
                />
                {dim.label}
              </label>
            ))}
          </div>
        </fieldset>
        {conclusionPreview ? (
          <p className="text-sm leading-relaxed text-foreground">结论：{conclusionPreview}</p>
        ) : conclusionPreviewError ? (
          <p className="text-sm text-muted-foreground">{conclusionPreviewError}</p>
        ) : (
          <p className="text-sm text-muted-foreground">请先选一个站点并至少勾选一个依据格子。</p>
        )}
        {conclusionError && (
          <p role="alert" className="text-xs text-destructive-text">
            {conclusionError}
          </p>
        )}
        <div>
          <Button
            size="sm"
            variant="outline"
            className="min-h-11 text-xs"
            disabled={!conclusionPreview}
            onClick={handleSaveConclusion}
            title="把这条结论保存到本机（只保存在这台设备上，不写进任何站点的备注）"
          >
            保存结论到本机
          </Button>
        </div>
      </section>

      {/* 已保存的对照结论：本机可见，可查看、可删除 */}
      <section aria-labelledby="compare-saved-notes-heading" className="rounded-xl border border-border/70 bg-card p-4 space-y-3">
        <h2 id="compare-saved-notes-heading" className="text-sm font-bold text-foreground">
          已保存的对照结论
        </h2>
        {savedNotes.length === 0 ? (
          <p className="text-xs leading-relaxed text-muted-foreground">
            还没有保存的结论。上面生成分流结论后点“保存结论到本机”，会立刻出现在这里；只保存在这台设备上。
          </p>
        ) : (
          <ul className="space-y-2.5">
            {savedNotes.map((note) => (
              <li key={note.id} className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2.5">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm leading-relaxed text-foreground min-w-0">{note.text}</p>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs text-muted-foreground shrink-0"
                    onClick={() => handleDeleteNote(note.id)}
                    title="删除这条已保存的结论"
                  >
                    删除
                  </Button>
                </div>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  对照站点：{note.siteIds.map((id) => (Object.hasOwn(note.siteTitles, id) ? note.siteTitles[id] : undefined) ?? id).join('、')}
                  {note.createdAt ? ` · ${formatVerifiedDate(note.createdAt) ?? ''}` : ''}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
