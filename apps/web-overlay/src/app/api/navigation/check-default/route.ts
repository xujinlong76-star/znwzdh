import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { getFileContent } from '@/lib/github'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

/**
 * GET /api/navigation/check-default：检查默认导航文件是否存在与格式是否合法。
 * 须管理员身份。
 */
export async function GET() {
  try {
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return new Response(authCheck.error, { status: authCheck.status })
    }

    try {
      const defaultData = await getFileContent('src/navsphere/content/navigation-default.json')

      // 验证文件格式
      const isValid = defaultData &&
        typeof defaultData === 'object' &&
        Array.isArray((defaultData as { navigationItems?: unknown[] }).navigationItems)

      return NextResponse.json({
        exists: true,
        valid: isValid,
        itemCount: isValid ? (defaultData as { navigationItems: unknown[] }).navigationItems.length : 0
      })
    } catch (error) {
      // 文件不存在
      if ((error as Error).message.includes('404') || (error as Error).message.includes('not found')) {
        return NextResponse.json({
          exists: false,
          valid: false,
          itemCount: 0
        })
      }
      throw error
    }
  } catch (error) {
    console.error('Failed to check default file:', error)
    return NextResponse.json(
      {
        error: 'Failed to check default file',
        details: (error as Error).message
      },
      { status: 500 }
    )
  }
}