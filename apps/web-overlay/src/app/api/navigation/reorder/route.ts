import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { commitFile, getFileContent } from '@/lib/github'
import {
  formatZodIssues,
  navigationReorderSchema,
} from '@/lib/navigation-write.schema'
import type { NavigationData } from '@/types/navigation'

export const runtime = 'nodejs'

export async function POST(request: Request) {
  try {
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return new Response(authCheck.error, { status: authCheck.status })
    }

    // W4-06：下标先过 zod（非整数/负数直接 400），再进越界检查。
    // `itemId` 是管理端拖拽回调自带的冗余字段，schema 收下但忽略。
    const rawBody: unknown = await request.json().catch(() => undefined)
    const parsed = navigationReorderSchema.safeParse(rawBody)
    if (!parsed.success) {
      return NextResponse.json(
        { error: '请求体校验失败', details: formatZodIssues(parsed.error) },
        { status: 400 }
      )
    }
    const { sourceIndex, destinationIndex } = parsed.data

    // 获取当前导航数据
    const data = await getFileContent('src/navsphere/content/navigation.json') as NavigationData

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
    await commitFile(
      'src/navsphere/content/navigation.json',
      JSON.stringify(data, null, 2),
      `重新排序导航项 - ${new Date().toISOString()}`,
      authCheck.githubToken || undefined
    )

    return NextResponse.json(data.navigationItems, { status: 200 })
  } catch (error) {
    console.error('重新排序导航项错误:', error)
    return NextResponse.json({
      error: '重新排序导航项失败',
      details: (error as Error).message
    }, { status: 500 })
  }
}
