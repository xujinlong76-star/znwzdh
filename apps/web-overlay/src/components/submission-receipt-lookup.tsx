'use client'

import { useState } from 'react'
import { Button } from '@/registry/new-york/ui/button'
import { Input } from '@/registry/new-york/ui/input'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/registry/new-york/ui/card'
import { Loader2, Search } from 'lucide-react'

interface Receipt {
    number: number
    siteId: string
    title?: string
    url?: string
    status: 'pending' | 'approved' | 'rejected'
    reason?: string | null
    reasonCode?: string | null
    reasonCodeLabel?: string | null
    detailPath?: string | null
    submittedAt: number
    reviewedAt?: number | null
}

const STATUS_LABEL: Record<Receipt['status'], string> = {
    pending: '等待审核',
    approved: '已通过收录',
    rejected: '未通过',
}

/** 凭回执查询凭据（siteId）查投稿状态：匿名投稿人保存凭据后在此查询。 */
export function SubmissionReceiptLookup() {
    const [siteId, setSiteId] = useState('')
    const [loading, setLoading] = useState(false)
    const [receipt, setReceipt] = useState<Receipt | null>(null)
    const [error, setError] = useState<string | null>(null)

    async function lookup() {
        const id = siteId.trim()
        if (!id) return
        setLoading(true)
        setError(null)
        setReceipt(null)
        try {
            const res = await fetch('/api/submissions/receipt/' + encodeURIComponent(id), { cache: 'no-store' })
            const body = (await res.json().catch(() => { /* 非 JSON 响应按查询失败处理，理由见下方 setError */ return null })) as { receipt?: Receipt; message?: string } | null
            if (!res.ok || !body?.receipt) {
                setError(res.status === 404 ? '回执不存在，请确认查询凭据完整无误' : (body?.message || '查询失败，请稍后重试'))
                return
            }
            setReceipt(body.receipt)
        } catch {
            setError('查询失败，请稍后重试')
        } finally {
            setLoading(false)
        }
    }

    return (
        <Card>
            <CardHeader>
                <CardTitle>凭回执查投稿状态</CardTitle>
                <CardDescription>粘贴投稿成功时保存的查询凭据，即可查看审核状态与原因。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
                <div className="flex gap-2">
                    <Input
                        value={siteId}
                        onChange={(e) => setSiteId(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') void lookup() }}
                        placeholder="粘贴查询凭据"
                        aria-label="投稿回执查询凭据"
                    />
                    <Button type="button" onClick={() => void lookup()} disabled={loading || !siteId.trim()}>
                        {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                        查询
                    </Button>
                </div>
                {error && <p className="text-sm text-destructive-text">{error}</p>}
                {receipt && (
                    <div className="text-sm space-y-1">
                        <p>回执编号：<strong>#{receipt.number}</strong>{receipt.title ? `《${receipt.title}》` : ''}</p>
                        <p>状态：<strong>{STATUS_LABEL[receipt.status]}</strong>（{new Date(receipt.submittedAt).toLocaleString('zh-CN')} 提交）</p>
                        {receipt.status === 'rejected' && receipt.reasonCodeLabel && <p>未通过类别：{receipt.reasonCodeLabel}</p>}
                        {receipt.status === 'rejected' && receipt.reason && <p>未通过原因：{receipt.reason}</p>}
                        {receipt.status === 'approved' && receipt.reason && <p>审核说明：{receipt.reason}</p>}
                        {receipt.status === 'approved' && receipt.detailPath && (
                            <p><a href={receipt.detailPath} className="text-primary hover:underline">查看收录详情 →</a></p>
                        )}
                    </div>
                )}
            </CardContent>
        </Card>
    )
}
