/**
 * `/import` 四步向导的管道状态机（commit 1）：纯函数 + 类型，无 React / 无 DOM，
 * 与 import-dedup-report.ts 同层，可在 node 里直接单测。
 *
 * 归属：
 * - 本文件只拥有向导运行态（ImportPipelineState）与步骤守卫、体检汇总、
 *   加密状态、断点续跑快照（sessionStorage，IMPORT_WIZARD_RESUME_KEY）。
 * - 步骤机 WizardStep / WIZARD_STEPS 的事实源仍在
 *   components/bookmark-importer.tsx:120-126（原样不动）；这里的同名
 *   定义是 commit 1 的类型层镜像（组件尚未改成从这里 import，接线是
 *   后续 commit 的事），两者一致性由 import-pipeline-state.test.ts 的
 *   源码级守卫钉住，改一边不改另一边测试即红。
 * - 去重 / 冻结复用 import-dedup-report.ts：DedupReport、ExecutionPlan、
 *   buildDedupReport、applyOverride、freezeExecutionPlan 原样 import，
 *   本文件不重写判定。
 * - 条目转换复用 import-workbench.ts：ParsedUniversalItem →
 *   ImportBookmarkItem（toImportBookmarkItems）→ StagingItem / VaultItem。
 *
 * 铁律（William 2026-11-29 定）：原始文件纯本地解析、隐私链接不出端、
 * 落库前必打回滚快照。本文件不发任何网络请求、不读文件原文；续跑快照
 * 只存指纹/标题/URL 级摘要（与 bookmark-importer.tsx 的 sessionStorage
 * 逻辑同一口径），不存文件原文。
 */

import { generateBookmarkId, type ParsedUniversalItem } from './favorites-export-import'
import {
  IMPORT_WIZARD_RESUME_KEY,
  freezeExecutionPlan,
  type DedupReport,
  type ExecutionPlan,
} from './import-dedup-report'
import {
  toImportBookmarkItems,
  type CategoryNode,
  type ImportBookmarkHealth,
  type ImportBookmarkItem,
  type ImportHealthState,
  type ImportMode,
  type ToImportBookmarkItemsOptions,
} from './import-workbench'

/* ------------------------------------------------------------------ *
 * 1. 步骤机（镜像 bookmark-importer.tsx:120-126，原样不动）           *
 * ------------------------------------------------------------------ */

/** 向导步骤：1 选择来源 / 2 解析预览 / 3 去重与选择 / 4 加密上锁 */
export type WizardStep = 1 | 2 | 3 | 4

export const WIZARD_STEPS: Array<{ step: WizardStep; title: string; hint: string }> = [
  { step: 1, title: '选择来源', hint: '文件 / 粘贴 / 示例' },
  { step: 2, title: '解析预览', hint: '解析结果一览' },
  { step: 3, title: '去重与选择', hint: '去重报告与改判' },
  { step: 4, title: '加密上锁', hint: '口令 + 恢复密钥，信封进云端金库' },
]

/** 步骤总数（步骤条 / 守卫共用，不许在别处再写死 4） */
export const WIZARD_STEP_COUNT = 4

/* ------------------------------------------------------------------ *
 * 2. 体检汇总（commit 2 填 health 时用）                               *
 * ------------------------------------------------------------------ */

export interface ImportHealthSummary {
  /** 管道内条目总数 */
  total: number
  /** 已完成探针（checkedAt 有值）的条数 */
  checked: number
  /** 未检（state 'unchecked'）的条数 */
  unchecked: number
  /** 可访问（state 'accessible'） */
  accessible: number
  /** 疑似类（state 以 'suspect-' 开头：反爬/停放/软 404/内容过薄/未找到/服务端错误） */
  suspect: number
  /** 已失效（state 'dead'） */
  dead: number
  /** 检测异常（state 'anomaly'，含无状态码的探针失败） */
  anomaly: number
  /**
   * 隐私拦截条数：隐私链接不出端，跳过服务端探针（commit 2 标注
   * 「未检·私密」），不计入 checked/unchecked 之外的探针口径。
   */
  privateSkipped: number
}

export function emptyHealthSummary(): ImportHealthSummary {
  return {
    total: 0,
    checked: 0,
    unchecked: 0,
    accessible: 0,
    suspect: 0,
    dead: 0,
    anomaly: 0,
    privateSkipped: 0,
  }
}

/** 按条目 health.state 汇总；suspect 按前缀归组，不逐个枚举状态名 */
export function summarizeHealth(items: ReadonlyArray<ImportBookmarkItem>): ImportHealthSummary {
  const summary = emptyHealthSummary()
  summary.total = items.length
  for (const item of items) {
    const state: ImportHealthState = item.health.state
    if (item.health.checkedAt !== null && item.health.checkedAt !== undefined) summary.checked++
    if (state === 'unchecked') summary.unchecked++
    else if (state === 'accessible') summary.accessible++
    else if (state === 'dead') summary.dead++
    else if (state === 'anomaly') summary.anomaly++
    else if (state.startsWith('suspect-')) summary.suspect++
    if (item.privacy.blocked) summary.privateSkipped++
  }
  return summary
}

/* ------------------------------------------------------------------ *
 * 3. 加密状态与落库结果（commit 6 填 envelopeId 时用）                 *
 * ------------------------------------------------------------------ */

export interface ImportEncryptionState {
  /** 是否已上锁（信封已生成；落库前置条件由 commit 6 定） */
  locked: boolean
  /** 所属信封 id；未上锁时为 null */
  envelopeId: string | null
  /** 口令已设、信封生成中（Step 4 进行态） */
  passphraseSet: boolean
}

export function createUnlockedEncryptionState(): ImportEncryptionState {
  return { locked: false, envelopeId: null, passphraseSet: false }
}

/** 改判更新过的已存条目旧值（撤销用；字段与 useFavorites 的 LocalFavorite 对齐的子集） */
export interface ImportUpdatedSnapshotEntry {
  siteId: string
  title: string
  href: string
  folderId?: string | null
  tags?: string[]
}

/**
 * writePrivate 返回形状（bookmark-importer.tsx 的 writePrivate 原样）：
 * imported / updated / alreadyExisted / skippedInvalid /
 * addedSiteIds / updatedSnapshot。汇总页的跳过数不从这里拿（见
 * collectSkippedItems），这里只记录执行结果本身。
 */
export interface ImportWriteResult {
  imported: number
  updated: number
  alreadyExisted: number
  skippedInvalid: number
  addedSiteIds: string[]
  updatedSnapshot: ReadonlyMap<string, ImportUpdatedSnapshotEntry>
}

/* ------------------------------------------------------------------ *
 * 4. 管道状态                                                          *
 * ------------------------------------------------------------------ */

export interface ImportPipelineState {
  step: WizardStep
  mode: ImportMode
  /** 管道内规范条目（入口转换后唯一事实源） */
  items: ImportBookmarkItem[]
  /** 去重报告（Step 3 的事实源）；未建报告时为 null */
  report: DedupReport | null
  /** 冻结的执行清单（Step 4 确认时由 freezeExecutionPlan 生成） */
  plan: ExecutionPlan | null
  /** 体检汇总（由 items.health 派生，不手写数字） */
  healthSummary: ImportHealthSummary
  /** 加密上锁状态（Step 4 用） */
  encryption: ImportEncryptionState
  /** 落库执行结果；未执行时为 null */
  result: ImportWriteResult | null
}

export function createInitialPipelineState(mode: ImportMode = 'split'): ImportPipelineState {
  return {
    step: 1,
    mode,
    items: [],
    report: null,
    plan: null,
    healthSummary: emptyHealthSummary(),
    encryption: createUnlockedEncryptionState(),
    result: null,
  }
}

/**
 * 从解析产物建管道初始态：入口处一次转换 ParsedUniversalItem →
 * ImportBookmarkItem，体检汇总随即派生。sourceRef 透传给
 * toImportBookmarkItems（文件名/行号，见 ToImportBookmarkItemsOptions）。
 */
export function createPipelineStateFromParsed(
  parsed: ParsedUniversalItem[],
  categories: CategoryNode[] = [],
  mode: ImportMode = 'split',
  options: ToImportBookmarkItemsOptions = {},
): ImportPipelineState {
  const items = toImportBookmarkItems(parsed, categories, options)
  return {
    ...createInitialPipelineState(mode),
    items,
    healthSummary: summarizeHealth(items),
  }
}

/* ------------------------------------------------------------------ *
 * 5. 步骤守卫：只能逐级前进、任意回退                                *
 *                                                                     *
 * 前进前置（commit 1 的最小集，不发明产品策略）：                       *
 * - 进 Step 2：管道内有条目；                                          *
 * - 进 Step 3：去重报告已建（report != null）；                        *
 * - 进 Step 4：去重报告已建。                                          *
 * 体检（commit 2）与上锁（commit 6）是否设为前进门，由那两个 commit
 * 定并在这里收紧守卫；commit 1 不许以“未体检/未上锁”拦路，否则
 * 现有向导流程先被本 commit 挡住。                                     *
 * ------------------------------------------------------------------ */

/** 是否允许从当前步跳到目标步（同级不算跳步，返回 true） */
export function canAdvanceTo(state: ImportPipelineState, target: WizardStep): boolean {
  if (target === state.step) return true
  // 回退：只能点已完成步骤（目标步 < 当前步），与步骤条口径一致
  if (target < state.step) return true
  // 前进：一次只进一步
  if (target !== state.step + 1) return false
  if (target === 2) return state.items.length > 0
  if (target === 3) return state.report !== null
  if (target === 4) return state.report !== null
  return false
}

/** 跳步：允许则返回新状态（step 更新），不允许则原样返回同一对象 */
export function advancePipelineStep(
  state: ImportPipelineState,
  target: WizardStep,
): ImportPipelineState {
  if (!canAdvanceTo(state, target)) return state
  return { ...state, step: target }
}

/* ------------------------------------------------------------------ *
 * 6. 状态转移（纯函数：每次返回新对象，不 mutate 入参）                *
 * ------------------------------------------------------------------ */

/** 置入去重报告：新报告使已冻结的 plan 失效（须重新冻结），故 plan 清空 */
export function setPipelineReport(
  state: ImportPipelineState,
  report: DedupReport,
): ImportPipelineState {
  return { ...state, report, plan: null }
}

/** 冻结执行清单：无报告时原样返回（不许凭空编一份 plan） */
export function freezePipelinePlan(state: ImportPipelineState): ImportPipelineState {
  if (!state.report) return state
  return { ...state, plan: freezeExecutionPlan(state.report) }
}

/** 探针结果（commit 2）：按指纹合并进条目 health，未命中指纹的结果丢弃 */
export function applyHealthResults(
  state: ImportPipelineState,
  results: ReadonlyArray<{ fingerprint: string; health: ImportBookmarkHealth }>,
): ImportPipelineState {
  if (results.length === 0) return state
  const byFingerprint = new Map(results.map((r) => [r.fingerprint, r.health]))
  let changed = false
  const items = state.items.map((item) => {
    const health = item.fingerprint ? byFingerprint.get(item.fingerprint) : undefined
    if (!health || health === item.health) return item
    changed = true
    return { ...item, health: { ...health } }
  })
  if (!changed) return state
  return { ...state, items, healthSummary: summarizeHealth(items) }
}

/** 口令已设、信封生成中（Step 4 进行态） */
export function markEncryptionPending(state: ImportPipelineState): ImportPipelineState {
  return {
    ...state,
    encryption: { ...state.encryption, passphraseSet: true },
  }
}

/** 上锁完成：信封 id 落盘，条目 encryption 随之进信封（commit 6 落库时读） */
export function markEncryptionLocked(
  state: ImportPipelineState,
  envelopeId: string,
): ImportPipelineState {
  return {
    ...state,
    encryption: { locked: true, envelopeId, passphraseSet: true },
    items: state.items.map((item) => ({
      ...item,
      encryption: { encrypted: true, envelopeId, status: 'locked' as const },
    })),
  }
}

/** 置入落库执行结果（writePrivate 返回形状） */
export function setPipelineWriteResult(
  state: ImportPipelineState,
  result: ImportWriteResult,
): ImportPipelineState {
  return { ...state, result }
}

/* ------------------------------------------------------------------ *
 * 7. 断点续跑快照（sessionStorage，IMPORT_WIZARD_RESUME_KEY）         *
 *                                                                     *
 * 与 bookmark-importer.tsx :321-361 同一口径：只存指纹/标题/URL 级
 * 摘要，不存文件原文；version 恒为 1。写盘失败由调用方 try/catch
 * 降级（sessionStorage 约 5MB 上限 / 隐私模式抛错），本文件不抛。    *
 * ------------------------------------------------------------------ */

export interface ImportResumeSnapshotItem {
  title: string
  url: string
  folder?: string
  tags?: string[]
  description?: string
}

export interface ImportResumeSnapshot {
  version: 1
  mode: ImportMode
  items: ImportResumeSnapshotItem[]
}

/** 续跑快照键（复用 import-dedup-report.ts 的常量，不另起键名） */
export const PIPELINE_RESUME_KEY = IMPORT_WIZARD_RESUME_KEY

/**
 * 建续跑快照：批内同指纹只留首条（与组件写盘时滤掉 intra-file-dup
 * 同口径；恢复时去重报告会重建，dup 条不丢语义）。
 */
export function buildResumeSnapshot(state: ImportPipelineState): ImportResumeSnapshot {
  const seen = new Set<string>()
  const items: ImportResumeSnapshotItem[] = []
  for (const item of state.items) {
    const key = item.fingerprint || item.url
    if (seen.has(key)) continue
    seen.add(key)
    items.push({
      title: item.title,
      url: item.url,
      folder: item.folder,
      tags: item.tags,
      description: item.description,
    })
  }
  return { version: 1, mode: state.mode, items }
}

/**
 * 解析续跑快照（恢复用）：与 bookmark-importer.tsx 挂载恢复的校验
 * 同口径——version 必须为 1、items 必须是非空数组、每条必须有 title
 * 与 url 字符串；任一不满足返回 null（调用方当无快照，从第 1 步开始）。
 * 恢复出的 ParsedUniversalItem 可直接喂给 createPipelineStateFromParsed。
 */
export function parseResumeSnapshot(
  raw: unknown,
): { mode: ImportMode; items: ParsedUniversalItem[] } | null {
  if (!raw || typeof raw !== 'object') return null
  const snap = raw as { version?: unknown; mode?: unknown; items?: unknown }
  if (snap.version !== 1 || !Array.isArray(snap.items) || snap.items.length === 0) return null
  const mode: ImportMode = snap.mode === 'private' || snap.mode === 'public' ? snap.mode : 'split'
  const items: ParsedUniversalItem[] = []
  for (const entry of snap.items) {
    if (!entry || typeof entry !== 'object') return null
    const it = entry as { title?: unknown; url?: unknown; folder?: unknown; tags?: unknown; description?: unknown }
    if (typeof it.title !== 'string' || typeof it.url !== 'string' || !it.url) return null
    items.push({
      siteId: generateBookmarkId(it.url),
      title: it.title,
      href: it.url,
      folderName: typeof it.folder === 'string' ? it.folder : undefined,
      tags: Array.isArray(it.tags) ? it.tags.filter((t): t is string => typeof t === 'string') : undefined,
      description: typeof it.description === 'string' ? it.description : undefined,
      createdAt: Date.now(),
    })
  }
  return { mode, items }
}
