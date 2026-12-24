import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { commitSiteAsset, invalidateContentCache } from '@/lib/github'
import { prepareSiteAsset, SiteAssetValidationError, validateSiteAssetUpload } from '@/lib/site-assets'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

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
 * POST /api/site/asset：上传站点资产（Logo/图标等），按内容哈希命名写仓库。
 * 须管理员身份。
 */
export async function POST(request: Request) {
  try {
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) return new Response(authCheck.error, { status: authCheck.status })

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

    // R11：资产文档只经中枢 POST /api/site/asset 写入（服务端复验并拼名），
    // 通用 PUT /api/storage 对资产目录恒 403；返回的 name/url 以中枢为准。
    const written = await commitSiteAsset({
      kind,
      mime,
      ext: asset.ext,
      bytes,
      sha256,
      width,
      height,
      data: buffer.toString('base64'),
    })
    const name = written.name
    const path = ASSET_DIR + '/' + name + '.json'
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
    // R30：5xx 一律只回通用文案 + requestId；err.message 只进服务端日志
    //（内部异常文案可能携带文件路径、上游细节，不得原样出站）。
    const requestId = globalThis.crypto.randomUUID()
    console.error(`Failed to upload site asset [${requestId}]:`, error)
    return NextResponse.json(
      { error: '上传失败，请稍后重试', requestId },
      { status: 500, headers: NO_STORE },
    )
  }
}
