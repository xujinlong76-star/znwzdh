import { apiInternalError } from '@/lib/api-error'
import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { commitFile, getFileContentFreshWithStatus, getStorageVersionStrict } from '@/lib/github'
import {
  isVersionConflict,
  loadNavigationForWrite,
  navigationConflictResponse,
  navigationDegradedResponse,
} from '@/lib/navigation-write'
import type { NavigationData, NavigationItem } from '@/types/navigation'
import { validateNavigationElements } from '@/lib/navigation-payload-validation'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

/** 整包导航文档的存储路径（后台「保存」与站点目录写回共用） */
const NAVIGATION_FILE_PATH = 'src/navsphere/content/navigation.json'

/** 出错时一行日志最多列几个 id —— 再多不属于日志，属于附件 */
const MAX_REPORTED_IDS = 20

/** 整包写乐观并发版本头（管理端 load 时从 GET 响应头捕获） */
function parseIfVersion(request: Request): number | undefined {
  const raw = request.headers.get('x-navhub-if-version')
  if (raw === null) return undefined
  const parsed = Number(raw)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined
}

/**
 * GET /api/navigation：公开读（无鉴权）。返回全量导航数据（仓库 navigation.json）。
 *
 * 公开口径规则（R08）：GET 公开当且仅当数据已在公开端点可读——导航文档
 * 本就是首页公开渲染的内容；写方法仍须 verifyAdminSession。后续加字段
 * 时先过这条规则：含密钥/内部信息的字段不得进 GET 响应。
 * 存储降级时回 503（D-02：不让管理端拿基线做整树读-改-写）；
 * 成功响应带 x-navhub-storage-version 头供整包写做乐观并发。
 */
export async function GET() {
  try {
    // 管理端专用读：走新鲜读（绕 Data Cache），降级判定实时可信
    const version = await getStorageVersionStrict(NAVIGATION_FILE_PATH)
    const { data, degraded } = await getFileContentFreshWithStatus(NAVIGATION_FILE_PATH)
    if (degraded) {
      // D-02：降级读到的是构建期基线/兜底数据。管理端会拿它做整树
      // 读-改-写，回 200 基线等于邀请整包回滚；回 503 让管理端进错误态。
      return navigationDegradedResponse()
    }
    return NextResponse.json(data, {
      headers: version !== null ? { 'x-navhub-storage-version': String(version) } : undefined,
    })
  } catch (error) {
    console.error('Failed to fetch navigation data:', error)
    return NextResponse.json(
      { error: '导航数据读取失败，请稍后重试' },
      { status: 503 },
    )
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

// 严格校验导航数据结构后写回仓库（只记大小不记内容，防日志爆炸）
// 返回 'degraded' 表示存储降级拒绝写（调用方回 503）；版本冲突抛 StorageError(409)。
async function validateAndSaveNavigationData(
  data: NavigationData,
  accessToken?: string,
  ifVersion?: number,
): Promise<'ok' | 'degraded'> {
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
    // id 来自请求体，进日志前 encodeURIComponent 编码防伪造日志行
    // （CodeQL js/log-injection #252；[\r\n] 替换与 JSON.stringify 转义
    // 均未被扫描识别为净化，2026-12-23 main 扫描仍报，改百分号编码口径）
    const reported = invalidItems.slice(0, MAX_REPORTED_IDS).map((item: NavigationItem) => encodeURIComponent(String(item.id || '(无 id)')))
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

  // D-02：写前新鲜读确认存储未降级——降级期间任何整包写都可能把
  // 构建期基线覆盖到真实数据上，中枢缩水保护拦不住旧基线回滚。
  const current = await loadNavigationForWrite()
  if (!current) return 'degraded'

  await commitFile(
    NAVIGATION_FILE_PATH,
    JSON.stringify(data, null, 2),
    'Update navigation data',
    accessToken,
    3,
    ifVersion,
  )
  return 'ok'
}

/**
 * POST /api/navigation：整体保存导航数据。
 * 须管理员身份。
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
    const data = parsed as NavigationData
    const elementError = validateNavigationElements(data)
    if (elementError) {
      return NextResponse.json({ error: `整包数据不合法：${elementError}` }, { status: 400 })
    }
    const ifVersion = parseIfVersion(request)
    const result = await validateAndSaveNavigationData(data, authCheck.githubToken || undefined, ifVersion)
    if (result === 'degraded') return navigationDegradedResponse()

    return NextResponse.json({ success: true })
  } catch (error) {
    if (isVersionConflict(error)) return navigationConflictResponse()
    console.error('Failed to save navigation data:', error)
    return apiInternalError('navigation/route.ts', error, 'Failed to save navigation data')
  }
}

/**
 * PUT /api/navigation：整体更新导航数据。
 * 须管理员身份。
 */
export async function PUT(request: Request) {
  try {
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return new Response(authCheck.error, { status: authCheck.status })
    }

    const parsed: unknown = await request.json().catch(() => null)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ error: '请求体必须是 JSON 对象' }, { status: 400 })
    }
    const data = parsed as NavigationData
    const elementError = validateNavigationElements(data)
    if (elementError) {
      return NextResponse.json({ error: `整包数据不合法：${elementError}` }, { status: 400 })
    }
    const ifVersion = parseIfVersion(request)
    const result = await validateAndSaveNavigationData(data, authCheck.githubToken || undefined, ifVersion)
    if (result === 'degraded') return navigationDegradedResponse()

    return NextResponse.json({ success: true })
  } catch (error) {
    if (isVersionConflict(error)) return navigationConflictResponse()
    console.error('Failed to update navigation data:', error)
    return apiInternalError('navigation/route.ts', error, 'Failed to update navigation data')
  }
}
