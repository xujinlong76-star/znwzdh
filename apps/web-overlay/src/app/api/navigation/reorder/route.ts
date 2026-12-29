import { apiInternalError } from '@/lib/api-error'
import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { getFileContentWithStatus } from '@/lib/github'
import {
  isVersionConflict,
  loadNavigationForWrite,
  navigationConflictResponse,
  navigationDegradedResponse,
  saveNavigation,
} from '@/lib/navigation-write'
import type { NavigationData } from '@/types/navigation'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

/**
 * POST /api/navigation/reorder：按下标重排导航项。
 * 须管理员身份，索引越界返回 400。
 */
export async function POST(request: Request) {
  try {
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return new Response(authCheck.error, { status: authCheck.status })
    }

    const parsed: unknown = await request.json().catch(() => null)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ error: '请求体必须是 JSON 对象' }, { status: 400 })
    }
    const { sourceIndex, destinationIndex } = parsed as { sourceIndex: number; destinationIndex: number }

    // 获取当前导航数据
    const loaded = await loadNavigationForWrite()
    if (!loaded) return navigationDegradedResponse()
    const data = loaded.data

    // 确保导航项存在
    if (!data.navigationItems || !Array.isArray(data.navigationItems)) {
      throw new Error('无效的导航数据')
    }

    const len = data.navigationItems.length
    if (
      !Number.isInteger(sourceIndex) ||
      !Number.isInteger(destinationIndex) ||
      sourceIndex < 0 ||
      sourceIndex >= len ||
      destinationIndex < 0 ||
      destinationIndex >= len
    ) {
      return NextResponse.json(
        { error: '排序索引越界或格式无效' },
        { status: 400 }
      )
    }

    // 创建新的导航项数组副本
    const updatedItems = [...data.navigationItems]

    // 找到要移动的项目
    const [movedItem] = updatedItems.splice(sourceIndex, 1)
    if (!movedItem) {
      return NextResponse.json({ error: '未找到要移动的导航项' }, { status: 400 })
    }

    // 将项目插入到新位置
    updatedItems.splice(destinationIndex, 0, movedItem)

    // 更新数据
    data.navigationItems = updatedItems

    // 提交更改到存储层
    await saveNavigation(data, loaded.version, authCheck.githubToken || undefined)

    return NextResponse.json(data.navigationItems, { status: 200 })
  } catch (error) {
    if (isVersionConflict(error)) return navigationConflictResponse()
    console.error('重新排序导航项错误:', error)
    return apiInternalError('navigation/reorder/route.ts', error, '重新排序导航项失败')
  }
}
