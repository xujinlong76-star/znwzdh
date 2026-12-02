/**
 * /exam「只看进行中」筛选谓词（2026-12-02 进化轮）：
 *  - 消费层谓词，不改 exam-calendar.ts 的状态机（examNodeStatus /
 *    examStatus / isNodeActionable 全部原样复用；fix/exam-score-published
 *    在改同一状态机，本轮避让）；
 *  - 主口径 = 可办级 hasActionableNodes（2026-12-02 W2 实测裁决）：
 *    考试级 ongoing/today 当天为 0 场、不可用；节点级 active/today 会漏
 *    军队文职、考研（准考证节点尚未开始）；可办级恰好筛出 8/12 场，
 *    滤掉 4 场彻底办完的（国考、成考、江苏自考、广东自考），并保留
 *    上海自考（统考已结束、成绩查询仍可办，R1 前例）。
 *  - 口径写死在注释里：开关文案沿用「只看进行中」，谓语是可办级，
 *    不要与考试级 examStatus === 'ongoing' 的字面意思混淆。
 *  - 2026-12-02 10:22 轮删 nextActionableNode / formatMonthDay（F1/F2）：
 *    hasActionableNodes 就是 nextExamNode !== undefined，所以进行中为空时
 *    下一个节点恒为 undefined，「下一个节点预告」分支不可达；空态只留
 *    「已全部结束」一行，预告函数与日期格式化函数随分支一并删除。
 */
import {
  EXAMS,
  hasActionableNodes,
  type ExamInfo,
} from './exam-calendar'

export type ExamFilter = 'active' | 'all'

/**
 * ?filter= 解析：只认 'active' / 'all'；缺省、非法值、数组一律回落
 * 'active'（默认只看进行中）。URL 参数可分享：/exam 与 /exam?filter=all。
 */
export function parseExamFilter(
  value: string | string[] | undefined,
): ExamFilter {
  return value === 'all' ? 'all' : 'active'
}

/** 可办级「进行中」：仍有可办节点的考试，按 EXAMS 原顺序返回。 */
export function activeExams(
  exams: readonly ExamInfo[] = EXAMS,
  nowMs: number = Date.now(),
): ExamInfo[] {
  return exams.filter((exam) => hasActionableNodes(exam, nowMs))
}

/** 按筛选态取要渲染的考试列表：'all' 全量 12 场，'active' 只取可办级。 */
export function filterExams(
  exams: readonly ExamInfo[] = EXAMS,
  filter: ExamFilter = 'active',
  nowMs: number = Date.now(),
): ExamInfo[] {
  return filter === 'all' ? [...exams] : activeExams(exams, nowMs)
}
