import { apiInternalError } from '@/lib/api-error'
import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { getFileContent } from '@/lib/github'
import { mutateVideoLibrary } from '@/lib/video-library-store'
import { signCategory } from '@/lib/media-proxy'
import type { NavigationItem, NavigationData } from '@/types/navigation'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。
// Cache Components：段级 dynamic 已移除，未缓存数据本就于请求时运行。

const VIDEOS_FILE_PATH = 'src/navsphere/content/videos.json'


/**
 * GET /api/videos/[id]：返回单个视频分类。
 */
export async function GET(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await params
        const data = (await getFileContent(VIDEOS_FILE_PATH)) as NavigationData
        const item = data.navigationItems.find((item: NavigationItem) => item.id === id)

        if (!item) {
            return NextResponse.json({ error: 'Item not found' }, { status: 404 })
        }

        return NextResponse.json(signCategory(item))
    } catch (error) {
        console.error('Failed to fetch videos data:', error)
        return NextResponse.json(
            {
                error: 'Failed to fetch videos data',
            },
            { status: 500 }
        )
    }
}

/**
 * PUT /api/videos/[id]：更新视频分类（读-改-写带版本号防并发覆盖）。
 * 须管理员身份。
 */
export async function PUT(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authCheck = await verifyAdminSession()
        if (!authCheck.ok) {
            return NextResponse.json({ success: false, error: authCheck.error, message: authCheck.status === 401 ? '请先登录管理员账号' : '无权执行该操作' }, { status: authCheck.status })
        }

        const { id } = await params
        const parsed: unknown = await request.json().catch(() => null)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return NextResponse.json({ error: '请求体必须是 JSON 对象' }, { status: 400 })
        }
        const updatedItem = parsed as Partial<NavigationItem>

        // 读-改-写走统一入口：带 ifVersion + 冲突重放。此前的整包覆盖写会
        // 把「打开编辑框之后」发生的采集结果整批抹掉（last-write-wins）。
        const outcome = await mutateVideoLibrary<{ kind: 'not-found' } | { kind: 'updated' }>(
            (data) => {
                const index = data.navigationItems.findIndex((item: NavigationItem) => item.id === id)
                if (index === -1) {
                    return { next: data, result: { kind: 'not-found' as const }, skip: true }
                }
                // 不可变更新 + 锁定原有 id 不被覆盖
                const next = {
                    ...data,
                    navigationItems: data.navigationItems.map((item, i) =>
                        i === index ? { ...item, ...updatedItem, id } : item
                    ),
                }
                return { next, result: { kind: 'updated' as const } }
            },
            'Update videos data',
            { token: authCheck.githubToken || undefined }
        )

        if (!outcome.ok) {
            return NextResponse.json(
                { error: 'Conflict', message: '视频库正在被并发修改，请刷新后重试', retryable: true },
                { status: 409 }
            )
        }
        if (outcome.result.kind === 'not-found') {
            return NextResponse.json({ error: 'Item not found' }, { status: 404 })
        }

        return NextResponse.json({ success: true })
    } catch (error) {
        console.error('Failed to update videos data:', error)
        return apiInternalError('videos/[id]/route.ts', error, 'Failed to update videos data')
    }
}

/**
 * DELETE /api/videos/[id]：删除视频分类。
 * 须管理员身份。
 */
export async function DELETE(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authCheck = await verifyAdminSession()
        if (!authCheck.ok) {
            return NextResponse.json({ success: false, error: authCheck.error, message: authCheck.status === 401 ? '请先登录管理员账号' : '无权执行该操作' }, { status: authCheck.status })
        }

        const { id } = await params

        const outcome = await mutateVideoLibrary<{ kind: 'not-found' } | { kind: 'deleted' }>(
            (data) => {
                const exists = data.navigationItems.some((item: NavigationItem) => item.id === id)
                if (!exists) {
                    return { next: data, result: { kind: 'not-found' as const }, skip: true }
                }
                const next = {
                    ...data,
                    navigationItems: data.navigationItems.filter((item: NavigationItem) => item.id !== id),
                }
                return { next, result: { kind: 'deleted' as const } }
            },
            'Update videos data',
            { token: authCheck.githubToken || undefined }
        )

        if (!outcome.ok) {
            return NextResponse.json(
                { error: 'Conflict', message: '视频库正在被并发修改，请刷新后重试', retryable: true },
                { status: 409 }
            )
        }
        if (outcome.result.kind === 'not-found') {
            return NextResponse.json({ error: 'Item not found' }, { status: 404 })
        }

        return NextResponse.json({ success: true })
    } catch (error) {
        console.error('Failed to delete videos data:', error)
        return apiInternalError('videos/[id]/route.ts', error, 'Failed to delete videos data')
    }
}
