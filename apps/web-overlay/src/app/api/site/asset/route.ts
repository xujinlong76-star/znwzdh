import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { commitFile, invalidateContentCache } from '@/lib/github'
import { prepareSiteAsset, SiteAssetValidationError, validateSiteAssetUpload } from '@/lib/site-assets'

export const runtime = 'nodejs'

/**
 * 站点图片上传（logo / favicon / 分享大图）。
 *
 * 为什么必须自建这条口：中枢只有 `PUT /api/storage`，且写任何路径前都会
 * `JSON.parse(content)`（apps/api/src/storage.ts 的 writeStoragePath）——二进制进不去。
 * 于是这里把图片以 base64 存进一个独立的 KV 文档，再由同目录的 GET 路由还原成图片。
 *
 * 三条硬约束：
 * 1. **只收位图**，明确拒绝 svg：同域渲染的 svg 是脚本容器，等于把后台变成 XSS 入口。
 * 2. **体积上限**：base64 会膨胀约 33%，而这份数据每次首页渲染都跟着站点配置走，
 *    不设上限就是把站点配置变成图床。
 * 3. **内容寻址命名**：文件名含内容哈希，因此可以给浏览器 `immutable`，
 *    换图即换 URL，不存在「缓存了旧 logo 洗不掉」的问题。
 */

const ASSET_DIR = 'src/navsphere/content/assets'

const NO_STORE = { 'cache-control': 'no-store' }

/**
 * R97：multipart 请求体解析前置上限（2026-12-05 二轮审计）。
 *
 * `request.formData()` 会先把整个 multipart 体解析完才返回——分 kind
 * 128KB–1MB 的 `validateSiteAssetUpload` 413 只在解析完成后才触发，超大
 * 文件（数 GB）进内存才被拒，有内存 spike / OOM 窗口。
 * 做法：解析前先读 `Content-Length` 预检，超限直接 413、不调 `formData()`。
 * 上限 2MB：最大 kind 为 1MB，余量留给 multipart 边界与字段开销。
 * 局限（诚实标注）：
 *  - 分块传输（无 Content-Length）时无法预检，仍走 formData 解析，
 *    解析后由 validateSiteAssetUpload 按 kind 上限兜底 413；
 *  - Content-Length 是客户端声明值，只防“诚实超限”与误传，不防故意谎报
 *    （谎报小值仍会在解析后被 kind 上限拦下，只是解析期内存窗口仍在）；
 *  - `request.formData()` 在当前 Next.js 版本下是纯内存缓冲还是落盘溢出，
 *    需运行时实测才能确认——本机无法确证，标待验证，不把本项标已确认。
 * 网关层建议（部署说明，不改网关配置）：反向代理给 `/api/site/asset`
 * 加 2MB 请求体上限，与本处口径一致。
 */
export const MAX_SITE_ASSET_REQUEST_BYTES = 2 * 1024 * 1024

/** Content-Length 声明值是否超过解析前上限（无该头时返回 false，交由解析后校验兜底）。 */
export function isSiteAssetRequestTooLarge(request: Request): boolean {
  const raw = request.headers.get('content-length')
  if (raw === null) return false
  const declared = Number(raw)
  return !Number.isSafeInteger(declared) || declared < 0 || declared > MAX_SITE_ASSET_REQUEST_BYTES
}

export async function POST(request: Request) {
  try {
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) return new Response(authCheck.error, { status: authCheck.status })

    // R97：先预检、后解析——超限直接 413，不把超大体读进内存。
    if (isSiteAssetRequestTooLarge(request)) {
      return NextResponse.json({ error: '请求体过大（上限 2 MB）' }, { status: 413, headers: NO_STORE })
    }

    const form = await request.formData().catch(() => {
      // 非 multipart 请求体解析必然失败，下面统一回 400，无需记录
      return null
    })
    if (!form) {
      return NextResponse.json({ error: '需要 multipart 表单' }, { status: 400, headers: NO_STORE })
    }
    const kind = String(form.get('kind') ?? '')
    const file = form.get('file')
    if (!(file instanceof File)) {
      return NextResponse.json({ error: '缺少 file 字段' }, { status: 400, headers: NO_STORE })
    }
    validateSiteAssetUpload(kind, file.type, file.size)
    const asset = await prepareSiteAsset(kind, file.type, Buffer.from(await file.arrayBuffer()))
    const { buffer, mime, bytes, sha256, width, height } = asset
    const name = kind + '-' + sha256.slice(0, 10) + '.' + asset.ext
    const path = ASSET_DIR + '/' + name + '.json'

    await commitFile(
      path,
      JSON.stringify({ encoding: 'base64', kind, mime, bytes, sha256, width, height, data: buffer.toString('base64') }),
      'Upload site asset: ' + name,
      authCheck.githubToken || undefined,
    )
    // 刚写入的文档不能命中 2.5s 微缓存，否则首次 GET 会读到「不存在」
    invalidateContentCache(path)

    return NextResponse.json(
      { success: true, url: '/api/site/asset/' + name, bytes, mime, kind, sha256, width, height },
      { headers: NO_STORE },
    )
  } catch (error) {
    if (error instanceof SiteAssetValidationError) {
      return NextResponse.json({ error: error.message }, { status: error.status, headers: NO_STORE })
    }
    console.error('Failed to upload site asset:', error)
    return NextResponse.json(
      { error: '上传失败：' + (error instanceof Error ? error.message : String(error)) },
      { status: 500, headers: NO_STORE },
    )
  }
}
