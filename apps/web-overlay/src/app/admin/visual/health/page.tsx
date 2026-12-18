import type { Metadata } from 'next'
import { HealthPanel } from './components/health-panel'

export const metadata: Metadata = { title: '系统健康拓扑' }
export default function HealthPage() { return <HealthPanel /> }
