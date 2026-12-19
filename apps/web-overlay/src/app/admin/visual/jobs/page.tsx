import type { Metadata } from 'next'
import { JobsPanel } from './components/jobs-panel'

export const metadata: Metadata = { title: '任务流水线', description: '后台任务队列状态泳道与最近执行耗时' }
export default function JobsPage() { return <JobsPanel /> }
