import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { commitFile, getFileContent } from '@/lib/github'
import {
  formatZodIssues,
  navigationDataSchema,
} from '@/lib/navigation-write.schema'
import type { NavigationData, NavigationItem } from '@/types/navigation'

export const runtime = 'nodejs'

/** 整包导航文档的存储路径（后台「保存」与站点目录写回共用） */
const NAVIGATION_FILE_PATH = 'src/navsphere/content/navigation.json'

/** 出错时一行日志最多列几个 id —— 再多不属于日志，属于附件 */
const MAX_REPORTED_IDS = 20

/**
 * zod 拒收时的错误日志：沿用 `validateAndSaveNavigationData` 的旧口径——只报
 * 「N 个类目结构不合法（前 20 个可疑项 id …）」，标题/描述/URL 等内容一律不进
 * 日志（`navigation-save-log.test.ts` 钉住这条线）。响应状态是 400 而不是旧
 * 的 500：结构不合法是调用方错误，不是服务端错误。
 */
function logInvalidNavigationItems(
  rawBody: unknown,
  // zod 的 $ZodIssue.path 是 PropertyKey[]（可能含 symbol），不要收窄成 (string | number)[]。
  issues: Array<{ path: Array<PropertyKey> }>,
): void {
  const items = (rawBody as { navigationItems?: Array<{ id?: unknown }> } | null)
    ?.navigationItems
  const badIdx = new Set<number>()
  for (const issue of issues) {
    if (issue.path[0] === 'navigationItems' && typeof issue.path[1] === 'number') {
      badIdx.add(issue.path[1])
    }
  }
  const reported = [...badIdx].slice(0, MAX_REPORTED_IDS).map((i) => {
    const id = Array.isArray(items) ? items[i]?.id : undefined
    return typeof id === 'string' && id ? id : '(无 id)'
  })
  console.error(
    `Invalid navigation items: ${badIdx.size} 个类目结构不合法` +
      `（${reported.join(', ')}${badIdx.size > reported.length ? ' …' : ''}）`,
  )
}

export async function GET() {
  try {
    const data = await getFileContent(NAVIGATION_FILE_PATH)
    return NextResponse.json(data)
  } catch (error) {
    console.error('Failed to fetch navigation data:', error)
    // 返回默认数据结构
    return NextResponse.json({
      navigationItems: []
    })
  }
}

/**
 * 一次保存的体量摘要：只有计数与字节数，不含任何条目内容。
 * 站点条数按「顶层 items + 子分类 items」统计，与中枢那份缩水保护的计数口径一致。
 */
function summarizeNavigation(data: NavigationData) {
  let subCategories = 0
  let items = 0
  for (const category of data.navigationItems ?? []) {
    items += category.items?.length || 0
    for (const sub of category.subCategories ?? []) {
      subCategories++
      items += sub.items?.length || 0
    }
  }
  return {
    categories: data.navigationItems?.length || 0,
    subCategories,
    items,
    bytes: JSON.stringify(data).length,
  }
}

async function validateAndSaveNavigationData(data: NavigationData, accessToken?: string) {
  // 严格验证数据结构
  if (!data || typeof data !== 'object') {
    console.error('Invalid navigation data: not an object')
    throw new Error('Invalid navigation data: not an object')
  }

  if (!('navigationItems' in data)) {
    console.error('Missing navigationItems key')
    throw new Error('Invalid navigation data: missing navigationItems')
  }

  if (!Array.isArray(data.navigationItems)) {
    console.error('navigationItems is not an array', typeof data.navigationItems)
    throw new Error('Invalid navigation data: navigationItems must be an array')
  }

  // 额外的数据验证
  const invalidItems = data.navigationItems.filter((item: NavigationItem) =>
    !item.id ||
    !item.title ||
    (item.items && !Array.isArray(item.items)) ||
    (item.subCategories && !Array.isArray(item.subCategories))
  )

  if (invalidItems.length > 0) {
    // 只列可疑项的 id，不打整包：这几个对象可能各自挂着上千条站点
    const reported = invalidItems.slice(0, MAX_REPORTED_IDS).map((item: NavigationItem) => item.id || '(无 id)')
    console.error(
      `Invalid navigation items: ${invalidItems.length} 个类目结构不合法` +
        `（${reported.join(', ')}${invalidItems.length > reported.length ? ' …' : ''}）`,
    )
    throw new Error('Invalid navigation data: some items are malformed')
  }

  // 日志只记「这次到底写了多大一坨」，不记内容：
  // 原来是把整份 navigation.json 逐字节 JSON.stringify 打到 stdout——一次保存几 MB，
  // 后台多点几次保存就把容器日志盘撑满，而这份文档里全是用户可见的标题与描述。
  // 计数与字节数足够回答运维真正会问的问题（是不是空包？比上一版瘦了多少？）。
  const summary = summarizeNavigation(data)
  // 成功路径的运维摘要走 console.log（navigation-save-log.test.ts 逐字钉住通道与格式）；
  // 错误路径仍走 console.error。2026-11-24 订正：log→error 的清扫把这行一起改了，
  // 导致「摘要一行」三件套失守——成功日志不是错误日志，改回来。
  console.log(
    `Navigation save: ${summary.categories} 类目 / ${summary.subCategories} 子类 / ` +
      `${summary.items} 条站点, ${summary.bytes} bytes`,
  )

  await commitFile(
    NAVIGATION_FILE_PATH,
    JSON.stringify(data, null, 2),
    'Update navigation data',
    accessToken
  )
}

export async function POST(request: Request) {
  try {
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return new Response(authCheck.error, { status: authCheck.status })
    }

    // W4-06：整包先过 zod 白名单再进原有的结构校验。非法 JSON / 未知顶层键 /
    // 缺标题的子项都在这里 400，不再走到 commitFile；校验通过后仍走
    // validateAndSaveNavigationData 的逐项检查与体量摘要日志。
    const rawBody: unknown = await request.json().catch(() => undefined)
    const parsed = navigationDataSchema.safeParse(rawBody)
    if (!parsed.success) {
      logInvalidNavigationItems(rawBody, parsed.error.issues)
      return NextResponse.json(
        { error: '请求体校验失败', details: formatZodIssues(parsed.error) },
        { status: 400 }
      )
    }
    const data = parsed.data
    // 桥接：zod 输出与 `NavigationData` 的唯一类型差是子项 `enabled` 在写侧可选，
    // 运行时形状已由 schema 钉死（见 [id] PUT 同款注释）。
    await validateAndSaveNavigationData(data as unknown as NavigationData, authCheck.githubToken || undefined)

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Failed to save navigation data:', error)
    return NextResponse.json(
      {
        error: 'Failed to save navigation data',
        details: (error as Error).message
      },
      { status: 500 }
    )
  }
}

export async function PUT(request: Request) {
  try {
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return new Response(authCheck.error, { status: authCheck.status })
    }

    const rawBody: unknown = await request.json().catch(() => undefined)
    const parsed = navigationDataSchema.safeParse(rawBody)
    if (!parsed.success) {
      logInvalidNavigationItems(rawBody, parsed.error.issues)
      return NextResponse.json(
        { error: '请求体校验失败', details: formatZodIssues(parsed.error) },
        { status: 400 }
      )
    }
    const data = parsed.data
    // 桥接：同 POST（zod 输出与 `NavigationData` 的类型差只在子项 `enabled` 可选）。
    await validateAndSaveNavigationData(data as unknown as NavigationData, authCheck.githubToken || undefined)

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Failed to update navigation data:', error)
    return NextResponse.json(
      {
        error: 'Failed to update navigation data',
        details: (error as Error).message
      },
      { status: 500 }
    )
  }
}