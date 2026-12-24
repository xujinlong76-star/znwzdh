import { revalidateTag } from 'next/cache'
import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { commitFile, invalidateContentCache, readStorageFresh } from '@/lib/github'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { StorageError } from '@/lib/storage-adapter'
import {
  DEFAULT_ICP,
  SITE_CONTENT_PATH,
  hasPatchContent,
  mergeSettings,
  normalizeSettings,
  type SiteSettingsPatch,
} from '@/lib/site-settings'
// schema 单独成模块：它依赖 zod，而 @/lib/site-settings 要保持客户端可安全引入。
import { siteSettingsPatchSchema } from '@/lib/site-settings.schema'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

/**
 * 站点设置的读写口。
 *
 * 与改造前的三处不同，每处都是实测缺陷的直接回应：
 * - GET 不再在中枢不可达时伪造一份空配置（旧实现返回全空串，管理员看不见差别，
 *   一次保存就把真实配置覆盖掉）。现在把「连不上」「还没配过」「有真实值」三种状态分开报。
 * - POST 是**部分更新**语义：先实时读现值再深合并。中枢的 writeSiteConfig 是整坨覆盖，
 *   而本页分 tab 保存；取缓存值做基准会让第二次保存把第一次的字段抹掉（实测丢过
 *   分享图与页脚备案），所以合并基准必须走 readStorageFresh。
 * - POST 只校验本次提交的字段。旧实现三个 tab 共用一份全量 schema，
 *   外观字段为空时「保存导航」会静默失败，错误信息渲染在看不见的 tab 里。
 */

const NO_STORE = { 'cache-control': 'no-store' }

/** 有记录但一个可用字段都没有 = 新部署还没配过 */
function isEmptySettings(s: ReturnType<typeof normalizeSettings>): boolean {
  return (
    !s.basic.title &&
    !s.basic.description &&
    !s.basic.ogImage &&
    !s.appearance.logo &&
    !s.appearance.favicon &&
    !s.appearance.appleTouchIcon &&
    !s.appearance.pwaIcon192 &&
    !s.appearance.pwaIcon512 &&
    !s.appearance.pwaMaskable512 &&
    !s.appearance.themeColor &&
    !s.footer?.text &&
    // 备案号有代码默认值兜底，等于默认值不算「配过」
    (!s.footer?.icp || s.footer.icp === DEFAULT_ICP) &&
    !s.basic.tagline &&
    !s.announcement.text &&
    // 功能全开是缺省态：任一被关都说明有人配过，不能再判「未配置」
    Object.values(s.features).every(Boolean)
  )
}

/**
 * 后台读取一律绕过缓存，直连中枢（见 github.ts 的 readStorageFresh 注释）。
 *
 * 三个状态必须分开，否则新部署会被自己的保护锁死：
 * - `unreachable`：中枢连不上 → 页面显示基线并**禁止保存**（旧版正是在这里用基线覆盖了真实配置）。
 * - `missing`：中枢可达但没有配置记录 → 表单是空的，保存即创建。
 *   早期实现把它和 unreachable 混成同一个 `degraded`，结果全新环境第一次保存就被禁用。
 * - 两者都不是：中枢返回真实值。
 */
/**
 * GET /api/site：公开读（无鉴权）。
 *
 * 公开口径规则（R08）：GET 公开当且仅当数据已在公开端点可读——本站点配置
 * （品牌、页脚、公告、功能开关）本就随首页公开渲染，无密钥类字段；
 * 写方法（POST）仍须 verifyAdminSession。后续往 settings 里加字段时，
 * 先过这条规则：含密钥/内部信息的字段不得进 GET 响应，须另开鉴权端点。
 */
export async function GET() {
  try {
    const data = await readStorageFresh<unknown>(SITE_CONTENT_PATH)
    const settings = normalizeSettings(data)
    const missing = data === null || data === undefined || isEmptySettings(settings)
    return NextResponse.json(
      { settings: missing ? normalizeSettings(null) : settings, degraded: false, missing },
      { headers: NO_STORE },
    )
  } catch (error) {
    // R30：同 BFF 其余路由——5xx 只回通用文案 + requestId，内部错误文案
    //（可能含中枢路径/内网细节）只进服务端日志。注意这是 200 降级响应
    //（degraded: true），不是错误状态码，文案同样不得带内部细节。
    const requestId = globalThis.crypto.randomUUID()
    console.error(`Failed to fetch site settings [${requestId}]:`, error)
    return NextResponse.json(
      { settings: normalizeSettings(null), degraded: true, missing: false, message: '读取站点配置失败', requestId },
      { headers: NO_STORE },
    )
  }
}

/**
 * POST /api/site：校验并保存站点设置补丁（zod 校验，字段级报错）。
 * 须管理员身份。
 */
export async function POST(request: Request) {
  try {
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return new Response(authCheck.error, { status: authCheck.status })
    }

    const body: unknown = await request.json().catch(() => {
      // 非法 JSON 由下面统一回 400，调用方拿得到明确错误，无需记录
      return null
    })
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: '请求体必须是 JSON 对象' }, { status: 400, headers: NO_STORE })
    }

    const parsed = siteSettingsPatchSchema.safeParse(body)
    if (!parsed.success) {
      // 把「哪个字段、为什么不行」原样交给页面，页面才能把错误显示在正确的 tab 上
      return NextResponse.json(
        {
          error: '字段校验未通过',
          issues: parsed.error.issues.map((i) => ({
            path: i.path.join('.'),
            message: i.message,
          })),
        },
        { status: 400, headers: NO_STORE },
      )
    }
    const patch = parsed.data as SiteSettingsPatch
    if (!hasPatchContent(patch)) {
      return NextResponse.json({ error: '没有任何要保存的字段' }, { status: 400, headers: NO_STORE })
    }

    // 合并基准必须绕过缓存实时读中枢（见 github.ts 的 readStorageFresh 注释）：
    // 取缓存值会让连续两次 tab 保存互相抹字段。读到 null = 中枢确实还没有配置，
    // 从空值起算是正确的；读失败会抛 StorageError，落到 catch 里返回 500，不写。
    const current = await readStorageFresh<unknown>(SITE_CONTENT_PATH)

    const next = mergeSettings(current, patch)
    await commitFile(
      SITE_CONTENT_PATH,
      JSON.stringify(next, null, 2),
      'Update site configuration',
      authCheck.githubToken || undefined,
    )
    // 写成功后立刻丢掉进程内微缓存：否则「保存 → 重新读取」在 2.5 秒内拿到的还是旧值
    invalidateContentCache(SITE_CONTENT_PATH)
    // 前台品牌配置改走带标签的 Data Cache（见 site-config-source.ts），写后必须按标签
    // 失效，否则已静态化的页面要等 revalidate 窗口才换新品牌。
    // 这里必须是立即过期（expire: 0），不能用 'max'：Next 16 里带 profile 的
    // revalidateTag 是 stale-while-revalidate——下一次读仍拿到旧值，实测「保存 logo →
    // 刷新还是旧图，再刷才变」。站点设置的写很少，值得用一次回源换立刻生效。
    // 包 try：数据已写入，缓存层异常不能把成功谎报成失败（同 /api/hub 代理的做法）。
    try {
      revalidateTag(HUB_CACHE_TAG, { expire: 0 })
    } catch (err) {
      console.warn('[site] revalidateTag failed:', err)
    }

    return NextResponse.json(
      {
        success: true,
        settings: next,
        note: '已保存。前台重新加载时读取最新品牌配置；已打开的页面需刷新。',
      },
      { headers: NO_STORE },
    )
  } catch (error) {
    console.error('Failed to save site data:', error)
    // 中枢不可达与代码缺陷要分开报：前者管理员能自己处置（看状态页/重试），
    // 返回 503 也避免页面把「连不上」显示成一个看不懂的 500。
    // R30：500 只回通用文案 + requestId，err.message 只进服务端日志。
    const status = error instanceof StorageError
      ? error.unreachable ? 503 : error.status === 409 ? 409 : 500
      : 500
    const requestId = globalThis.crypto.randomUUID()
    return NextResponse.json(
      {
        error:
          status === 503
            ? '中枢当前不可达，本次未保存（现有配置未被改动）'
            : '保存失败，请稍后重试',
        requestId,
      },
      { status, headers: NO_STORE },
    )
  }
}
