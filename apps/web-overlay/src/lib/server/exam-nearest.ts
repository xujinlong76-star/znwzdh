import { cacheLife } from 'next/cache'
import {
  activeExamReminders,
  nearestExam,
  nextExamNode,
  type ExamInfo,
  type ExamNode,
  type ExamReminder,
} from '@/lib/exam-calendar'

/**
 * 最近考试的缓存读（Cache Components）：'use cache' 300s 一档，时钟只在
 * 填充时读。exam-calendar 本体被客户端组件共用（纯函数），缓存读必须
 * 放服务端模块，否则客户端图会带上 cacheLife。
 */
export async function loadNearestExam(): Promise<{
  exam: ExamInfo | undefined
  nextNode: ExamNode | undefined
  reminders: ExamReminder[]
}> {
  'use cache'
  cacheLife({ stale: 60, revalidate: 300, expire: 3600 })
  const now = Date.now()
  const exam = nearestExam(now)
  return {
    exam,
    nextNode: exam ? nextExamNode(exam, now) : undefined,
    reminders: activeExamReminders(now),
  }
}
