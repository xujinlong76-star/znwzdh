/**
 * 「我的考试」关注 + 考前清单的纯规则层（/exam 第二轮）。
 *
 * 产品口径（与追剧清单同款诚实纪律）：
 *  - 关注 = 「在备考」：把一场考试放进「我的考试」，只为这场考试逐项
 *    勾选考前清单；不关注的考试只看时间轴，不开放勾选。
 *  - 清单的每一项就是事实源 exam-calendar.ts 里该考试的节点（准考证
 *    打印、笔试等），不另编任务、不编日期；勾选状态只由用户手动改。
 *  - 未登录只保存在本机 localStorage（navhub.my-exams.v1），不逼登录；
 *    登录后走云端同步（POST /api/me/exams/sync，与追剧清单同一套
 *    批量 ops + 版本游标 + 墓碑协议，见 useMyExams.syncMyExamsToCloud）。
 *    同步失败时本地仍可用，本机就是离线事实源。
 */

import {
  EXAMS,
  examStatus,
  firstExamDay,
  hasActionableNodes,
  isNodeActionable,
  type ExamInfo,
  type ExamNode,
} from './exam-calendar'
/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

/** 本地存储键。改键 = 老用户的关注与勾选凭空消失，不许改。 */


export const MY_EXAMS_STORAGE_KEY = 'navhub.my-exams.v1'

export interface MyExamsState {
  /** 已关注的考试 id（EXAMS 的子集，按关注顺序） */
  followed: string[]
  /** 每场考试已勾选的节点 label（只记已关注考试的） */
  checked: Record<string, string[]>
}

export const EMPTY_MY_EXAMS: MyExamsState = { followed: [], checked: {} }

/**
 * 把一个不可信对象收敛成合法状态；形状不对就丢弃对应部分，不猜、不崩。
 * 未知的考试 id 与不属于该考试的节点 label 一律丢掉（事实源改了也不留脏数据）。
 */
export function parseMyExams(raw: unknown): MyExamsState {
  if (!raw || typeof raw !== 'object') return { followed: [], checked: {} }
  const r = raw as Record<string, unknown>
  const knownIds = new Set(EXAMS.map((e) => e.id))
  const followedRaw = Array.isArray(r.followed) ? r.followed : []
  const followed = [
    ...new Set(
      followedRaw.filter((id): id is string => typeof id === 'string' && knownIds.has(id)),
    ),
  ]
  const checkedRaw =
    r.checked && typeof r.checked === 'object' ? (r.checked as Record<string, unknown>) : {}
  const checked: Record<string, string[]> = {}
  for (const exam of EXAMS) {
    const labels = checkedRaw[exam.id]
    if (!Array.isArray(labels)) continue
    const knownLabels = new Set(exam.nodes.map((n) => n.label))
    const kept = [
      ...new Set(
        labels.filter((l): l is string => typeof l === 'string' && knownLabels.has(l)),
      ),
    ]
    if (kept.length > 0) setOwnRecordValue(checked, exam.id, kept)
  }
  return { followed, checked }
}

// 判断考试是否已被关注
export function isFollowed(state: MyExamsState, examId: string): boolean {
  return state.followed.includes(examId)
}

/**
 * 关注 / 取消关注。未知考试 id 是 no-op；取消关注保留勾选（再关注回来还在）。
 * 已结束且无可办节点的考试不再接受新关注（岛层按钮已禁用，这里是纵深防御：
 * 任何未来调用方都写不进死关注）；U-106：统考已过但节点仍可办时（成考 11-18
 * 的成绩查询/复核窗口）仍接受新关注，口径与岛层按钮一致（ended &&
 * !hasPendingNodes 才禁用）；已关注的仍可取消关注，保留清理出口，不删用户数据。
 */
export function toggleFollow(
  state: MyExamsState,
  examId: string,
  nowMs: number = Date.now(),
): MyExamsState {
  const exam = EXAMS.find((e) => e.id === examId)
  if (!exam) return state
  if (
    examStatus(exam, nowMs) === 'ended' &&
    !hasActionableNodes(exam, nowMs) &&
    !isFollowed(state, examId)
  )
    return state
  return {
    ...state,
    followed: isFollowed(state, examId)
      ? state.followed.filter((id) => id !== examId)
      : [...state.followed, examId],
  }
}

/**
 * 勾选 / 取消勾选一个节点。只对已关注的考试生效，未关注、未知考试、
 * 不属于该考试的节点一律 no-op（调用方不需先判，状态层兜底）。
 * 已结束且无可办节点的考试勾选与取消勾选都是 no-op（岛层复选框已禁用，
 * 这里是纵深防御）；U-106：统考已过但节点仍可办时（成考查分/复核窗口）
 * 勾选放行，口径与岛层复选框一致（ended && !hasPendingNodes 才禁用）。
 */
export function toggleNodeCheck(
  state: MyExamsState,
  examId: string,
  nodeLabel: string,
  nowMs: number = Date.now(),
): MyExamsState {
  const exam = EXAMS.find((e) => e.id === examId)
  if (!exam || !isFollowed(state, examId)) return state
  if (examStatus(exam, nowMs) === 'ended' && !hasActionableNodes(exam, nowMs)) return state
  if (!exam.nodes.some((n) => n.label === nodeLabel)) return state
  const current = (Object.hasOwn(state.checked, examId) ? state.checked[examId] : undefined) ?? []
  const next = current.includes(nodeLabel)
    ? current.filter((l) => l !== nodeLabel)
    : [...current, nodeLabel]
  const checked = { ...state.checked }
  if (next.length === 0) delete checked[examId]
  else setOwnRecordValue(checked, examId, next)
  return { ...state, checked }
}

/** 某场考试已勾选的节点数（进度「已完成 x / y」的分子）。 */
export function checkedCount(state: MyExamsState, exam: ExamInfo): number {
  return ((Object.hasOwn(state.checked, exam.id) ? state.checked[exam.id] : undefined) ?? []).length
}

/** 某场考试按开始日排序的第一个未勾选节点；全部勾完则 undefined。 */
export function nextUncheckedNode(state: MyExamsState, exam: ExamInfo): ExamNode | undefined {
  const done = new Set((Object.hasOwn(state.checked, exam.id) ? state.checked[exam.id] : undefined) ?? [])
  return [...exam.nodes]
    .sort((a, b) => a.startISO.localeCompare(b.startISO))
    .find((n) => !done.has(n.label))
}

/* ------------------------------ 云端合并 ------------------------------ */

/** 云端关注行形状：与服务端 ExamFollowRecord 的客户端视图（+ 墓碑） */
export interface HubExamFollow {
  examId: string
  checked: string[]
  createdAt: number
  updatedAt: number
  deletedAt?: number | null
}

/**
 * 全量合并（since=0）：**以云端成员集合为准**，与 mergeCloudWatchlist 同口径。
 * 本地独有的关注若没在本次同步里先推上去，就不该在合并后存活——否则另一台
 * 设备取消的关注会被本机缓存复活。关注顺序：本地已有的按本地顺序，云端独
 * 有的按 createdAt 追加；勾选组一律以云端为准。未知考试 id 与非法 label
 * 由 parseMyExams 收敛掉，不进界面。
 */
export function mergeCloudMyExams(local: MyExamsState, cloud: HubExamFollow[]): MyExamsState {
  const alive = cloud.filter((row) => row.deletedAt == null)
  const cloudChecked: Record<string, string[]> = {}
  for (const row of alive) {
    if (row.checked.length > 0) setOwnRecordValue(cloudChecked, row.examId, [...row.checked])
  }
  const cloudIds = new Set(alive.map((row) => row.examId))
  const localOrder = local.followed.filter((id) => cloudIds.has(id))
  const cloudOnly = alive
    .filter((row) => !local.followed.includes(row.examId))
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((row) => row.examId)
  return parseMyExams({ followed: [...localOrder, ...cloudOnly], checked: cloudChecked })
}

/**
 * 增量应用（since>0）：只按 examId upsert / 删墓碑，绝不整体替换——
 * 本地尚未推送的关注不在增量里，整体替换会把它们误删（与 applyWatchDelta 同理）。
 */
export function applyMyExamsDelta(local: MyExamsState, delta: HubExamFollow[]): MyExamsState {
  const followed = [...local.followed]
  const checked: Record<string, string[]> = { ...local.checked }
  for (const row of delta) {
    if (row.deletedAt != null) {
      const idx = followed.indexOf(row.examId)
      if (idx >= 0) followed.splice(idx, 1)
      delete checked[row.examId]
      continue
    }
    if (!followed.includes(row.examId)) followed.push(row.examId)
    if (row.checked.length > 0) setOwnRecordValue(checked, row.examId, [...row.checked])
    else delete checked[row.examId]
  }
  return parseMyExams({ followed, checked })
}

/**
 * 已关注考试里首考日最早且未结束的一场；没有符合的返回 undefined。
 *
 * 供首页考试季条带挂载后优先显示：关注了考研的用户打开首页应先看到考研，
 * 而不是全局最近的国考。只在「未结束」的集合内重排——已结束的关注场
 * 绝不顶上来（调用方回退全局最近场；十二场全过时条带整条不渲染）。
 * 结束与否按 endISO 判（examStatus）：考研 12-19–20 在 12-20 当天仍算有效。
 * 排序按首考日（firstExamDay），与 nearestExam 同口径（2026-11-16 0922
 * C 线）：有加试的考试按考生实际最早开考日排；exams 参数只为测试注入
 * 合成数据，调用方不传。节点排序（nextUncheckedNode / nextTodoNode）
 * 不动——节点没有首考日，按节点 startISO 排。
 */
export function nearestFollowedExam(
  state: MyExamsState,
  nowMs: number = Date.now(),
  exams: ExamInfo[] = EXAMS,
): ExamInfo | undefined {
  const followed = new Set(state.followed)
  return [...exams]
    .filter((exam) => followed.has(exam.id) && examStatus(exam, nowMs) !== 'ended')
    .sort((a, b) => firstExamDay(a).localeCompare(firstExamDay(b)))[0]
}

/**
 * 某场考试的「下一步待办」：按开始日排序，第一个未勾选且未结束的节点。
 *
 * 与 nextUncheckedNode 的区别：已结束但未勾的节点不再算待办（例如四六级
 * 口试已过、用户没勾，条带不应再把它当「下一步」）；预计节点（estimated）
 * 开考前照常可作下一步，开考后不再算（见 isNodeActionable：准考证下载
 * 开考后已无意义）。全部未结束节点都已勾选则返回 undefined，
 * 调用方直接不渲染「下一步」行，不编假待办。
 */
export function nextTodoNode(
  state: MyExamsState,
  exam: ExamInfo,
  nowMs: number = Date.now(),
): ExamNode | undefined {
  const done = new Set((Object.hasOwn(state.checked, exam.id) ? state.checked[exam.id] : undefined) ?? [])
  return [...exam.nodes]
    .sort((a, b) => a.startISO.localeCompare(b.startISO))
    .find((n) => !done.has(n.label) && isNodeActionable(n, exam, nowMs))
}
