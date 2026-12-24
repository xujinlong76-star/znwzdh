import { hubBaseUrl } from '@/lib/hub-base-url'
import { NextRequest, NextResponse } from 'next/server'
import { readServerSession } from '@/lib/auth-server-session'
import { requireAdmin } from '@/lib/admin-guard'
import { guardedFetch, hubGuardOptions, SsrfBlockedError } from '@/lib/ssrf-guard'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

const HUB_BASE = hubBaseUrl()

// 取中枢服务 Token（依次试三个环境变量）
function hubServiceToken(): string | undefined {
  return (
    process.env.NAVHUB_ADMIN_TOKEN ||
    process.env.NAVHUB_BOOTSTRAP_TOKEN ||
    process.env.NAVHUB_STORAGE_TOKEN ||
    undefined
  )
}

interface RouteParams {
    params: Promise<{ number: string }>
}

// 审核投稿 (PATCH) - 通过或拒绝
export async function PATCH(request: NextRequest, { params }: RouteParams) {
    try {
        // 验证登录
        const session = await readServerSession()
        if (!session?.user) {
            return NextResponse.json(
                { success: false, message: '请先登录' },
                { status: 401 }
            )
        }

        // 审核动作（通过 / 拒绝）一律要求管理员：此前只有「通过」分支调了 requireAdmin，
        // 「拒绝」分支只校验登录 → 任何登录用户都能拒绝他人投稿并以机器人身份留言。
        const adminCheck = await requireAdmin()
        if (!adminCheck.ok) {
            return NextResponse.json(
                { success: false, message: adminCheck.status === 403 ? '无管理员权限' : '请先登录' },
                { status: adminCheck.status ?? 401 }
            )
        }

        const { number } = await params
        const issueNumber = (number || '').trim()
        if (!/^\d+$/.test(issueNumber) || Number(issueNumber) <= 0) {
            return NextResponse.json(
                { success: false, message: '无效的投稿编号' },
                { status: 400 }
            )
        }
        const { action, reason } = await request.json()

        if (!action || !['approve', 'reject'].includes(action)) {
            return NextResponse.json(
                { success: false, message: '无效的操作' },
                { status: 400 }
            )
        }

        // 中枢为唯一审核队列（GITHUB_* 三变量只供存储/资源功能，不控制投稿审核）。
        // 注意：:number 是前端算的 hash number，不是真实 site id ——
        // 中枢 /api/submissions/:number 会自己反查回 site id；
        // 此前直接拿 number 调 /api/sites/:id 必然 404（审核按钮静默失效）。
        const token = hubServiceToken()
        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            Accept: 'application/json',
        }
        if (token) {
            headers['Authorization'] = `Bearer ${token}`
        }
        // SSRF 2026-11-25：中枢转发走 guardedFetch，host 钉死到 HUB_BASE，
        // 重定向逃离即拦（issueNumber 已在入口过 /^\d+$/，这里再编码一次纵深防御）。
        let patchRes: Response
        try {
            patchRes = (
                await guardedFetch(
                    `${HUB_BASE}/api/submissions/${encodeURIComponent(issueNumber)}`,
                    { ...hubGuardOptions(HUB_BASE), timeoutMs: 10_000, maxBytes: 16 * 1024 * 1024 },
                    {
                        method: 'PATCH',
                        headers,
                        body: JSON.stringify({ action, reason }),
                    },
                )
            ).response
        } catch (err) {
            if (err instanceof SsrfBlockedError) {
                return NextResponse.json(
                    { success: false, message: '上游重定向目标不在允许范围内' },
                    { status: 403 }
                )
            }
            throw err
        }
        const body = await patchRes.json().catch(() => ({} as Record<string, unknown>))
        if (!patchRes.ok || body.ok === false) {
            return NextResponse.json(
                { success: false, message: (body as { message?: string }).message || '操作失败' },
                { status: patchRes.ok ? 502 : patchRes.status }
            )
        }
        // 形状归一：中枢回 { ok:true, message, siteId }，管理页只认
        // success——此前裸透传导致审核成功被当失败（不刷新、不关弹窗）。
        return NextResponse.json({ ...body, success: true })
    } catch (error) {
        console.error('Review submission error:', error)
        const errorMsg = error instanceof Error ? error.message : String(error)
        return NextResponse.json(
            { success: false, message: `审核失败: ${errorMsg}` },
            { status: 500 }
        )
    }
}

