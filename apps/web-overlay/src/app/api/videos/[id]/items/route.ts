import { apiInternalError } from '@/lib/api-error'
import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { getFileContent } from '@/lib/github'
import { mutateVideoLibrary } from '@/lib/video-library-store'
import { routeVideoToSubcategory } from '@/lib/video-subcategory-router'
import { signIcon } from '@/lib/media-proxy'
import type { NavigationData, NavigationSubItem } from '@/types/navigation'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。
// Cache Components：段级 dynamic 已移除，未缓存数据本就于请求时运行。

const VIDEOS_FILE_PATH = 'src/navsphere/content/videos.json'

/**
 * GET /api/videos/[id]/items：返回指定分类的视频列表（可按 subCategoryId 筛选）。
 * 图标带签名。
 */
export async function GET(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await params
        const data = (await getFileContent(VIDEOS_FILE_PATH)) as NavigationData
        const category = data.navigationItems.find(item => item.id === id)

        if (!category) {
            return NextResponse.json({ error: 'Navigation not found' }, { status: 404 })
        }

        const { searchParams } = new URL(request.url)
        const subCategoryId = searchParams.get('subCategoryId')

        if (subCategoryId) {
            const sub = category.subCategories?.find(s => s.id === subCategoryId)
            return NextResponse.json((sub?.items || []).map(signIcon))
        }

        return NextResponse.json((category.items || []).map(signIcon))
    } catch (error) {
        return NextResponse.json({ error: 'Failed to fetch items' }, { status: 500 })
    }
}

/**
 * POST /api/videos/[id]/items：向指定分类新增视频（自动路由到子分类）。
 * 须管理员身份。
 */
export async function POST(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await params
        const authCheck = await verifyAdminSession()
        if (!authCheck.ok) {
            return NextResponse.json({ success: false, error: authCheck.error, message: authCheck.status === 401 ? '请先登录管理员账号' : '无权执行该操作' }, { status: authCheck.status })
        }

        const parsed: unknown = await request.json().catch(() => null)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return NextResponse.json({ error: '请求体必须是 JSON 对象' }, { status: 400 })
        }
        const body = parsed as { item?: NavigationSubItem; subCategoryId?: string }
        const newItem: NavigationSubItem = body.item || (body as unknown as NavigationSubItem)
        const subCategoryId: string | undefined = body.subCategoryId
        if (!newItem || typeof newItem !== 'object' || Array.isArray(newItem) || typeof newItem.id !== 'string' || !newItem.id.trim() || typeof newItem.title !== 'string' || !newItem.title.trim()) {
          return NextResponse.json({ error: 'item 必须是非空对象且包含非空 id 与 title' }, { status: 400 })
        }

        const outcome = await mutateVideoLibrary<{ kind: 'ok' } | { kind: 'not-found' }>(
            (data) => {
                const navIndex = data.navigationItems.findIndex(item => item.id === id)
                if (navIndex === -1) {
                    return { next: data, result: { kind: 'not-found' as const }, skip: true }
                }

                const category = data.navigationItems[navIndex]
                const updatedCategory = { ...category }

                if (subCategoryId) {
                    const subCategories = (category.subCategories || []).map(sub => {
                        if (sub.id === subCategoryId) {
                            return {
                                ...sub,
                                items: [newItem, ...(sub.items || [])]
                            }
                        }
                        return sub
                    })
                    updatedCategory.subCategories = subCategories
                } else if (category.subCategories && category.subCategories.length > 0) {
                    const match = routeVideoToSubcategory(
                        {
                            title: newItem.title,
                            description: newItem.description,
                            tags: newItem.tags,
                            trendKeyword: newItem.videoConfig?.trendKeyword,
                        },
                        category.subCategories
                    )
                    const targetSubId = match.targetSub.id
                    if (newItem.videoConfig) {
                        newItem.videoConfig.subCategoryId = targetSubId
                        newItem.videoConfig.subCategoryTitle = match.targetSub.title
                    }
                    updatedCategory.subCategories = category.subCategories.map(sub => {
                        if (sub.id === targetSubId) {
                            return {
                                ...sub,
                                items: [newItem, ...(sub.items || [])]
                            }
                        }
                        return sub
                    })
                } else {
                    updatedCategory.items = [newItem, ...(category.items || [])]
                }

                const updatedNavigations = data.navigationItems.map((c, i) =>
                    i === navIndex ? updatedCategory : c
                )

                return {
                    next: { ...data, navigationItems: updatedNavigations },
                    result: { kind: 'ok' as const }
                }
            },
            'Add video item',
            { token: authCheck.githubToken || undefined }
        )

        if (!outcome.ok) {
            return NextResponse.json({ error: 'Conflict' }, { status: 409 })
        }
        if (outcome.result.kind === 'not-found') {
            return NextResponse.json({ error: 'Category not found' }, { status: 404 })
        }

        return NextResponse.json({ success: true })
    } catch (error) {
        return apiInternalError('videos/[id]/items/route.ts', error, 'Failed to add item')
    }
}

/**
 * PUT /api/videos/[id]/items：更新指定下标的视频。
 * 须管理员身份。
 */
export async function PUT(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await params
        const authCheck = await verifyAdminSession()
        if (!authCheck.ok) {
            return NextResponse.json({ success: false, error: authCheck.error, message: authCheck.status === 401 ? '请先登录管理员账号' : '无权执行该操作' }, { status: authCheck.status })
        }

        const parsed: unknown = await request.json().catch(() => null)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return NextResponse.json({ error: '请求体必须是 JSON 对象' }, { status: 400 })
        }
        const { index, item, subCategoryId } = parsed as { index: number; item: NavigationSubItem; subCategoryId?: string }
        // item:null 会污染落盘且使下游 GET signIcon 读 item.icon 500，须在 mutate 前拦截。
        if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.id !== 'string' || !item.id.trim() || typeof item.title !== 'string' || !item.title.trim()) {
          return NextResponse.json({ error: 'item 必须是非空对象且包含非空 id 与 title' }, { status: 400 })
        }

        const outcome = await mutateVideoLibrary<{ kind: 'ok' } | { kind: 'not-found' } | { kind: 'invalid-index' }>(
            (data) => {
                const navIndex = data.navigationItems.findIndex(item => item.id === id)
                if (navIndex === -1) {
                    return { next: data, result: { kind: 'not-found' as const }, skip: true }
                }

                const category = data.navigationItems[navIndex]
                const updatedCategory = { ...category }

                if (subCategoryId) {
                    const subIndex = (category.subCategories || []).findIndex(s => s.id === subCategoryId)
                    if (subIndex === -1) {
                        return { next: data, result: { kind: 'not-found' as const }, skip: true }
                    }
                    const targetSub = category.subCategories![subIndex]
                    const targetItems = [...(targetSub.items || [])]
                    if (!Number.isInteger(index) || index < 0 || index >= targetItems.length) {
                        return { next: data, result: { kind: 'invalid-index' as const }, skip: true }
                    }
                    targetItems[index] = item
                    const updatedSubs = [...category.subCategories!]
                    updatedSubs[subIndex] = { ...targetSub, items: targetItems }
                    updatedCategory.subCategories = updatedSubs
                } else {
                    const targetItems = [...(category.items || [])]
                    if (!Number.isInteger(index) || index < 0 || index >= targetItems.length) {
                        return { next: data, result: { kind: 'invalid-index' as const }, skip: true }
                    }
                    targetItems[index] = item
                    updatedCategory.items = targetItems
                }

                const updatedNavigations = data.navigationItems.map((c, i) =>
                    i === navIndex ? updatedCategory : c
                )

                return {
                    next: { ...data, navigationItems: updatedNavigations },
                    result: { kind: 'ok' as const }
                }
            },
            'Update video item',
            { token: authCheck.githubToken || undefined }
        )

        if (!outcome.ok) {
            return NextResponse.json({ error: 'Conflict' }, { status: 409 })
        }
        if (outcome.result.kind === 'not-found') {
            return NextResponse.json({ error: 'Target not found' }, { status: 404 })
        }
        if (outcome.result.kind === 'invalid-index') {
            return NextResponse.json({ error: 'Invalid item index' }, { status: 400 })
        }

        return NextResponse.json({ success: true })
    } catch (error) {
        return apiInternalError('videos/[id]/items/route.ts', error, 'Failed to update item')
    }
}

/**
 * DELETE /api/videos/[id]/items：删除指定下标的视频。
 * 须管理员身份。
 */
export async function DELETE(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await params
        const authCheck = await verifyAdminSession()
        if (!authCheck.ok) {
            return NextResponse.json({ success: false, error: authCheck.error, message: authCheck.status === 401 ? '请先登录管理员账号' : '无权执行该操作' }, { status: authCheck.status })
        }

        const parsed: unknown = await request.json().catch(() => null)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return NextResponse.json({ error: '请求体必须是 JSON 对象' }, { status: 400 })
        }
        const { index, subCategoryId } = parsed as { index: number; subCategoryId?: string }

        const outcome = await mutateVideoLibrary<{ kind: 'ok' } | { kind: 'not-found' } | { kind: 'invalid-index' }>(
            (data) => {
                const navIndex = data.navigationItems.findIndex(item => item.id === id)
                if (navIndex === -1) {
                    return { next: data, result: { kind: 'not-found' as const }, skip: true }
                }

                const category = data.navigationItems[navIndex]
                const updatedCategory = { ...category }

                if (subCategoryId) {
                    const subIndex = (category.subCategories || []).findIndex(s => s.id === subCategoryId)
                    if (subIndex === -1) {
                        return { next: data, result: { kind: 'not-found' as const }, skip: true }
                    }
                    const targetSub = category.subCategories![subIndex]
                    const targetItems = [...(targetSub.items || [])]
                    if (!Number.isInteger(index) || index < 0 || index >= targetItems.length) {
                        return { next: data, result: { kind: 'invalid-index' as const }, skip: true }
                    }
                    const filtered = targetItems.filter((_, i) => i !== index)
                    const updatedSubs = [...category.subCategories!]
                    updatedSubs[subIndex] = { ...targetSub, items: filtered }
                    updatedCategory.subCategories = updatedSubs
                } else {
                    const targetItems = [...(category.items || [])]
                    if (!Number.isInteger(index) || index < 0 || index >= targetItems.length) {
                        return { next: data, result: { kind: 'invalid-index' as const }, skip: true }
                    }
                    updatedCategory.items = targetItems.filter((_, i) => i !== index)
                }

                const updatedNavigations = data.navigationItems.map((c, i) =>
                    i === navIndex ? updatedCategory : c
                )

                return {
                    next: { ...data, navigationItems: updatedNavigations },
                    result: { kind: 'ok' as const }
                }
            },
            'Delete video item',
            { token: authCheck.githubToken || undefined }
        )

        if (!outcome.ok) {
            return NextResponse.json({ error: 'Conflict' }, { status: 409 })
        }
        if (outcome.result.kind === 'not-found') {
            return NextResponse.json({ error: 'Target not found' }, { status: 404 })
        }
        if (outcome.result.kind === 'invalid-index') {
            return NextResponse.json({ error: 'Invalid item index' }, { status: 400 })
        }

        return NextResponse.json({ success: true })
    } catch (error) {
        return apiInternalError('videos/[id]/items/route.ts', error, 'Failed to delete item')
    }
}
