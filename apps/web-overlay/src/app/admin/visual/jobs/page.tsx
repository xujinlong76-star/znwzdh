import type { Metadata } from 'next'
import { JobsPanel } from './components/jobs-panel'

export const metadata: Metadata = { title: '任务流水线' }
export default function JobsPage() { return <JobsPanel /> }
