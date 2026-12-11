import { Bookmark, Globe, Layers } from 'lucide-react'
import type { CategoryNode, Confidence, ImportMode, StagingItem, StagingStatus } from '@/lib/import-workbench'
import {

  activeVariantForKept,
  type DedupReport,
  type DedupVerdict,
  type DedupVerdictItem,
  type ExecutionPlan,
} from '@/lib/import-dedup-report'

/** __proto__ 等键普通赋值会触发原型 setter 丢数据：恒建 own 属性 */
function setOwnRecordValue<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true })
}

export const SOCIAL_FAILURES_FILENAME = 'social-import-failures.txt'

/** 「暂不分类」在 select 里的值：提交时直接省略 categoryId */
export const UNCLASSIFIED = ''

export interface BookmarkImporterProps {
  /** 由服务端从实时导航树派生的规范化 URL 指纹 */
  publicIndex: string[]
  /** 公共库里的真实 URL，用于生成「已收录」示例 */
  publicSampleUrls: string[]
  /** 公共库站点总数（实时派生，禁止写死） */
  publicSiteCount: number
  categories: CategoryNode[]
  /** 中枢取数失败时为 false：UI 必须明说「去重未生效」 */
  indexReady: boolean
}

export type InputTab = 'file' | 'paste'
export type StatusFilter = 'all' | StagingStatus

export interface ParseMeta {
  format: string
  skipped: number
  duplicates: number
  folders: number
  dedupeUnavailable: boolean
  truncated: boolean
  totalMatched?: number
}

/** 单个失败文件的点名条（多文件其中一个失败时成功文件保留） */
export interface FileError {
  name: string
  reason: string
}

export type WizardStep = 1 | 2 | 3 | 4

export const WIZARD_STEPS: Array<{ step: WizardStep; title: string; hint: string }> = [
  { step: 1, title: '选择来源', hint: '文件 / 粘贴 / 示例' },
  { step: 2, title: '解析预览', hint: '解析结果一览' },
  { step: 3, title: '去重与选择', hint: '去重报告与改判' },
  { step: 4, title: '加密上锁', hint: '口令 + 恢复密钥，信封进云端金库' },
]

export const VERDICT_META: Record<DedupVerdict, { label: string; className: string }> = {
  new: { label: '新增', className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25' },
  'exists-local': { label: '已在收藏夹', className: 'bg-zinc-500/10 text-zinc-700 dark:text-zinc-300 border-zinc-500/25' },
  'exists-public': { label: '已在公共库', className: 'bg-sky-500/10 text-sky-700 dark:text-sky-400 border-sky-500/25' },
  'intra-file-dup': { label: '文件内重复', className: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25' },
  'title-conflict': { label: '标题冲突', className: 'bg-orange-500/10 text-orange-700 dark:text-orange-300 border-orange-500/25' },
  'folder-conflict': { label: '文件夹冲突', className: 'bg-orange-500/10 text-orange-700 dark:text-orange-300 border-orange-500/25' },
  'private-blocked': { label: '隐私拦截', className: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25' },
  invalid: { label: '无效', className: 'bg-red-500/10 text-red-700 dark:text-red-400 border-red-500/25' },
}

export interface ImportResult {
  success: number
  failed: number
  duplicate: number
  degraded: number
  /** 服务端返回 2xx 但正文读不出条数：既不能算成功也不能算失败 */
  unconfirmed: number
  privateImported: number
  privateUpdated: number
  privateAlreadyExisted: number
  privateSkippedInvalid: number
  privateError: string | null
  /** 本次新增的 siteId（撤销用）；公共库部分不可撤销，不进这里 */
  addedSiteIds: string[]
  /** 取消导入时为 true：汇总文案写“已取消，未导入”，不说“导入完成” */
  cancelled: boolean
  cancelledCount: number
  /** 执行失败 / 取消后未执行的私有条目（可重试 / 下载，报告行） */
  remainingPrivate: DedupVerdictItem[]
  /** 执行失败 / 取消后未提交的公共条目（可重试，报告行） */
  remainingPublic: DedupVerdictItem[]
  /** 执行计划快照（汇总数字与 Step 4 确认文案同源） */
  plan: ExecutionPlan | null
  /** 汇总“跳过”数：totalParsed - totalSelected，从冻结 plan / 报告派生，
   *  不许再拿 writePrivate 的 alreadyExisted（正常流程里它恒为 0） */
  skippedCount: number
  /** 跳过清单（已存在 / 重复 / 无效 / 用户取消勾选），汇总页给示例用 */
  skippedItems: DedupVerdictItem[]
  /** 匿名回退到投稿审核后的台账 */
  reviewSubmitted: number
  reviewDuplicate: number
  reviewRateLimited: number
  reviewSkippedNoCategory: number
  reviewFailed: number
  usedReviewFallback: boolean
  remaining: StagingItem[]
}

export const MODE_META: Array<{ key: ImportMode; label: string; hint: string; icon: typeof Layers }> = [
  { key: 'split', label: '双轨智能分流', hint: '一次解析，私有收藏与公共投稿同页勾选', icon: Layers },
  { key: 'private', label: '仅个人收藏夹', hint: '全部留在本地，隐私链接也一并保留', icon: Bookmark },
  { key: 'public', label: '仅贡献公共库', hint: '只提交公开且未收录的优质站点', icon: Globe },
]

export const STATUS_META: Record<StagingStatus, { label: string; className: string }> = {
  ready: { label: '可投稿', className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25' },
  duplicate: { label: '公共库已收录', className: 'bg-sky-500/10 text-sky-700 dark:text-sky-400 border-sky-500/25' },
  private: { label: '隐私内网已拦截', className: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25' },
}

export const CONFIDENCE_META: Record<Confidence, string> = {
  high: '高置信', medium: '中置信', low: '低置信', none: '待归类',
}

/**
 * 把 Staging Table 的勾选同步回 DedupReport（同一份报告是数字的唯一来源，
 * 表格只是它的视图；改判走 applyOverride，勾选走这里）。
 * 按条目 id 对应：表格行 id 就是报告里保留条的 id（stage 里对齐过）；
 * 同一指纹的保留条与 dup 条各有独立 id，绝不能再按指纹查——后出现的 dup
 * 会覆盖保留条，行徽标错显、勾选还把两者同时置选中。
 * 行勾选作用在“生效条目”上（有 dup 被改判选中时是 dup，否则是保留条），
 * 同一指纹的另一条同时清零：同一 URL 同时只能有一条生效。
 */
export function syncReportSelection(report: DedupReport, items: StagingItem[]): DedupReport {
  const groups = { ...report.groups } as Record<DedupVerdict, DedupReport['groups']['new']>
  for (const key of Object.keys(groups) as DedupVerdict[]) {
    setOwnRecordValue(groups, key, groups[key].map((item) => ({ ...item })))
  }
  const all = (Object.values(groups) as DedupVerdictItem[][]).flat()
  const byId = new Map(all.map((item) => [item.id, item]))
  for (const row of items) {
    const kept = byId.get(row.id)
    if (!kept) continue
    const active = activeVariantForKept(report, kept.id) ?? kept
    const activeCopy = byId.get(active.id)
    if (!activeCopy) continue
    activeCopy.selectedPrivate = row.toPrivate
    activeCopy.selectedPublic = row.toPublic
    // 同一指纹的另一条同时清零：行勾选只代表“这条 URL 选没选”，不许两条同时生效
    for (const other of all) {
      if (other.fingerprint !== kept.fingerprint || other.id === active.id) continue
      other.selectedPrivate = false
      other.selectedPublic = false
    }
  }
  return { ...report, groups }
}

/**
 * 把报告的选中态与生效条目同步回表格行（改判 / 模式切换 / 勾选后调用）。
 * 行勾选跟生效条目走；行标题/文件夹也跟生效条目走——改判“改用这一条”后，
 * 行上显示的就是将要导入的那条的标题/文件夹，而不是保留条的旧值。
 * 标签/描述不跟报告走：它们是表格侧的编辑态（AI 归类/批量改标签只改行）。
 */
export function syncStagingFromReport(report: DedupReport, items: StagingItem[]): StagingItem[] {
  return items.map((row) => {
    const active = activeVariantForKept(report, row.id)
    if (!active) return row
    return {
      ...row,
      toPrivate: active.selectedPrivate,
      toPublic: active.selectedPublic,
      title: active.title,
      folder: active.folder,
    }
  })
}

/** 切模式 / 追文件时保留已有改判：按条目 id + 指纹重放（指纹对不上就跳过，
 *  防止追加文件后位置 id 漂移、把旧改判错 apply 到新条目上） */
export function collectPreservedOverrides(report: DedupReport | null): Array<{ id: string; fingerprint: string; override: 'keep-existing' | 'use-imported' | 'move-folder' }> {
  if (!report) return []
  return (Object.values(report.groups) as DedupVerdictItem[][])
    .flat()
    .filter((item): item is DedupVerdictItem & { override: 'keep-existing' | 'use-imported' | 'move-folder' } => item.override != null)
    .map((item) => ({ id: item.id, fingerprint: item.fingerprint, override: item.override }))
}

/** Step 4 加密上锁的阶段机（原组件内类型，上锁面板与主组件共用）。 */
export type VaultLockPhase = 'idle' | 'encrypting' | 'awaiting-save' | 'syncing' | 'locked' | 'conflict' | 'tooLarge' | 'error' | 'skipped'
