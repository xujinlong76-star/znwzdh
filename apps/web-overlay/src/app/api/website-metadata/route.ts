import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { uint8ArrayToBase64 } from '@/lib/buffer-utils'
import { normalizeUploadImage, SiteAssetValidationError } from '@/lib/site-assets'
import { guardedFetch, isProbablySafeUrl, readBodyLimited, readTextLimited, safeFetch, SsrfBlockedError } from '@/lib/ssrf-guard'

// nodejs：SSRF 防护需要 node:dns 做解析后 IP 校验，edge runtime 不具备该能力
export const runtime = 'nodejs'

interface VideoConfig {
    type: 'bilibili' | 'youtube'
    videoId?: string
    bvid?: string
    aid?: string
    cid?: string
    p?: number
}

interface WebsiteMetadata {
    title: string
    description: string
    icon: string
    image?: string
    videoConfig?: VideoConfig
}

// 位图安全上传扩展名与 MIME 白名单（严禁上传 svg，防止通过 <link rel="icon" href="/evil.svg"> 向 public/assets/ 投递同源存储型 XSS）
// R98：'avif' 必须在列——normalizeUploadImage 判出的实际类型可能是 avif，
// uploadImageToGitHub 的 cleanExt 白名单若缺它会静默回落 png，造成内容-扩展名失配。
const SAFE_BITMAP_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'ico', 'webp', 'avif'] as const
const SAFE_BITMAP_MIME_REGEX = /^image\/(png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|avif)$/i

// R98：本函数只是第二道防线（前 256 字节文本扫描，防 <svg/<html 伪装）。
// 第一道是 lib/site-assets.normalizeUploadImage 的 magic bytes 校验 +
// sharp 重编码：声明 MIME 必须与实际 magic bytes 一致，扩展名按实际类型定。
// 三处同款检查的收敛程度（见安全修复笔记）：website-metadata 已调同一共享函数；
// U2（resource/route.ts 的 isSafeImageBytes）属 R59 项，本轮不动，待 R59 修复时接同一函数；
// 图标代理（apps/api/src/routes/assets.ts）是另一运行时，R60 用同款 magic 口径的独立实现。
function isSafeBitmapPayload(contentTypeHeader: string | null, bytes: Uint8Array): boolean {
    const rawType = (contentTypeHeader || '').split(';')[0]?.trim().toLowerCase() || ''
    if (!SAFE_BITMAP_MIME_REGEX.test(rawType)) {
        return false
    }
    // 嗅探前 256 字节，防止上游伪造 image/png 头但实际返回 <svg / <html / <?xml 文本负载
    const headText = new TextDecoder('utf-8', { fatal: false })
        .decode(bytes.subarray(0, Math.min(bytes.length, 256)))
        .trimStart()
    if (/^<\s*(\?xml|!doctype|svg|html|script)/i.test(headText)) {
        return false
    }
    return true
}

function isDomainOrSubdomain(hostname: string, rootDomain: string): boolean {
    const h = hostname.toLowerCase()
    const r = rootDomain.toLowerCase()
    return h === r || h.endsWith(`.${r}`)
}

function sanitizeRepoPathSegment(input: string, fallback: string): string {
    const cleaned = input
        .trim()
        .replace(/\\/g, '/')
        .split('/')
        .map((seg) => seg.replace(/[^a-zA-Z0-9_-]/g, ''))
        .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
        .join('/')
    return cleaned || fallback
}

function sanitizeTokenSegment(input: string, fallback: string): string {
    const cleaned = input.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32)
    return cleaned || fallback
}

export async function POST(request: Request) {
    try {
        const authCheck = await verifyAdminSession()
        if (!authCheck.ok) {
            return new Response(authCheck.error, { status: authCheck.status })
        }

        const { url } = await request.json()

        if (!url || !isValidUrl(url)) {
            return NextResponse.json({ error: '请提供有效的网站链接' }, { status: 400 })
        }

        const metadata = await fetchWebsiteMetadata(url)

        // 确保 metadata 对象包含所有必需的属性
        if (!metadata || typeof metadata !== 'object') {
            throw new Error('Failed to fetch valid metadata')
        }

        const token = authCheck.githubToken

        // 处理封面/OG图片（若有 GitHub Token 则上传，否则保留原始 URL）
        if (metadata.image && token) {
            try {
                // 使用页面 URL 作为 Referer，并将文件前缀设为 'cover'，存储到 assets/cover 目录
                const imageUrl = await downloadAndUploadIcon(
                    metadata.image,
                    token,
                    url,
                    'cover',
                    'assets/cover'
                )
                metadata.image = imageUrl
            } catch (error) {
                console.warn('Failed to download image:', error)
                // 失败保留原URL
            }
        }

        // 如果获取到了 favicon，且有 GitHub Token 则下载并上传
        // 对于视频链接（如 Bilibili），如果已有封面图片，则不需要处理 favicon
        const isVideoUrl = extractBilibiliVideoId(url) !== null
        const skipFavicon = isVideoUrl && metadata.image

        if (metadata.icon && !skipFavicon && token) {
            try {
                // 使用页面 URL 作为 Referer
                const iconUrl = await downloadAndUploadIcon(metadata.icon, token, url, 'favicon')
                metadata.icon = iconUrl

            } catch (error) {
                console.warn('Failed to download icon:', error)
                // 如果图标下载失败，尝试使用 Google favicon 服务
                try {
                    const domain = new URL(url).hostname
                    const fallbackIconUrl = await downloadGoogleFavicon(domain, token)
                    metadata.icon = fallbackIconUrl
                } catch (fallbackError) {
                    console.warn('Failed to download Google favicon:', fallbackError)
                    // 保持原始 URL
                }
            }
        }

        return NextResponse.json(metadata)
    } catch (error) {
        console.error('Failed to fetch website metadata:', error)
        return NextResponse.json(
            { error: error instanceof Error ? error.message : '获取网站信息失败' },
            { status: 500 }
        )
    }
}

function isValidUrl(string: string): boolean {
    // 旧实现只做 `new URL()`，会放行 file://、gopher://、javascript: 与内网地址。
    // 这里先做协议白名单预检；真正的 IP/重定向校验在 guardedFetch 里完成。
    return isProbablySafeUrl(string)
}

// 从 Bilibili 链接中提取 BV 或 AV 号
function extractBilibiliVideoId(url: string): { bvid?: string; aid?: string } | null {
    try {
        const urlObj = new URL(url)
        if (!isDomainOrSubdomain(urlObj.hostname, 'bilibili.com')) {
            return null
        }

        // 匹配 BV 号: /video/BVxxxxxxx 或 /video/BV1xxxxx
        const bvidMatch = urlObj.pathname.match(/\/video\/(BV[a-zA-Z0-9]+)/)
        if (bvidMatch) {
            return { bvid: bvidMatch[1] }
        }

        // 匹配 AV 号: /video/avxxxxxxx
        const avidMatch = urlObj.pathname.match(/\/video\/av(\d+)/)
        if (avidMatch) {
            return { aid: avidMatch[1] }
        }

        return null
    } catch {
        return null
    }
}

// 通过 Bilibili API 获取视频信息
async function fetchBilibiliVideoInfo(videoId: { bvid?: string; aid?: string }): Promise<WebsiteMetadata | null> {
    try {
        let apiUrl: string
        if (videoId.bvid) {
            apiUrl = `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(videoId.bvid)}`
        } else if (videoId.aid) {
            apiUrl = `https://api.bilibili.com/x/web-interface/view?aid=${encodeURIComponent(videoId.aid)}`
        } else {
            return null
        }

        const response = await safeFetch(apiUrl, {
            allowedHosts: ['api.bilibili.com'],
            timeoutMs: 5000,
            maxBytes: 1024 * 1024,
            maxRedirects: 0,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
                'Referer': 'https://www.bilibili.com/'
            },
        })

        if (!response.ok) {
            console.warn('Bilibili API request failed:', response.status)
            return null
        }

        const data = JSON.parse(new TextDecoder('utf-8').decode(response.body))

        if (data.code !== 0 || !data.data) {
            console.warn('Bilibili API returned error:', data.message)
            return null
        }

        const videoData = data.data

        // 获取第一个分P的cid
        const firstPage = videoData.pages?.[0]
        const cid = firstPage?.cid?.toString() || videoData.cid?.toString()

        return {
            title: videoData.title || '',
            description: videoData.desc || '',
            icon: '/assets/icons/bilibili.svg', // 使用本地 Bilibili 图标
            image: videoData.pic || undefined, // Bilibili 视频封面
            videoConfig: {
                type: 'bilibili',
                bvid: videoData.bvid,
                aid: videoData.aid?.toString(),
                cid: cid,
                p: 1
            }
        }
    } catch (error) {
        console.warn('Failed to fetch Bilibili video info:', error)
        return null
    }
}

async function fetchWebsiteMetadata(url: string): Promise<WebsiteMetadata> {
    try {
        // 优先处理 Bilibili 视频链接
        const bilibiliVideoId = extractBilibiliVideoId(url)
        if (bilibiliVideoId) {
            const bilibiliInfo = await fetchBilibiliVideoInfo(bilibiliVideoId)
            if (bilibiliInfo) {
                return bilibiliInfo
            }
            // 如果 Bilibili API 失败，继续走通用逻辑
        }

        const headers = {
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
            'Accept-Encoding': 'gzip, deflate, br, zstd',
            'Cache-Control': 'max-age=0',
            'Sec-Ch-Ua': '"Not)A;Brand";v="8", "Chromium";v="138", "Google Chrome";v="138"',
            'Sec-Ch-Ua-Mobile': '?0',
            'Sec-Ch-Ua-Platform': '"macOS"',
            'Sec-Fetch-Dest': 'document',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-Site': 'none',
            'Sec-Fetch-User': '?1',
            'Upgrade-Insecure-Requests': '1'
        }

        // 带 SSRF 防护的请求：DNS 解析后校验 IP + 重定向逐跳校验。
        // 被拦截时返回兜底元数据（不回源），绝不把内网响应带回客户端。
        const { response } = await guardedFetch(url, { timeoutMs: 8000 }, { headers })

        if (response.ok) {
            // 按实际字节截断：分块传输可以不带 Content-Length，
            // 只看响应头等于允许对方把任意大小的响应塞进服务端内存。
            const { text: html } = await readTextLimited(response, 2 * 1024 * 1024)
            return parseMetadataFromHtml(html, url)
        } else if (response.status === 403) {
            console.warn(`网站拒绝访问 (403): 该网站可能阻止了自动化访问`)
            return getFallbackMetadata(url)
        } else if (response.status === 404) {
            return getFallbackMetadata(url)
        } else if (response.status >= 500) {
            return getFallbackMetadata(url)
        } else {
            console.warn(`无法访问网站: ${response.status}`)
            return getFallbackMetadata(url)
        }
    } catch (error) {
        // 被 SSRF 防护拦截：记录原因并返回兜底，绝不回源
        if (error instanceof SsrfBlockedError) {
            console.warn('[ssrf] 已拦截不安全的抓取目标:', error.reason)
            return getFallbackMetadata(url)
        }
        if (error instanceof Error && error.name === 'TimeoutError') {
            console.warn('请求超时，网站响应过慢')
        } else {
            console.warn('获取网站元数据失败:', error)
        }
        return getFallbackMetadata(url)
    }
}

function getFallbackMetadata(url: string): WebsiteMetadata {
    try {
        const urlObj = new URL(url)
        const hostname = urlObj.hostname

        // 生成基本的网站信息
        const title = hostname.replace(/^www\./, '').split('.')[0]
        const capitalizedTitle = title.charAt(0).toUpperCase() + title.slice(1)

        return {
            title: capitalizedTitle,
            description: `访问 ${hostname}`,
            icon: `https://www.google.com/s2/favicons?sz=128&domain=${hostname}`
        }
    } catch {
        return {
            title: '未知网站',
            description: '无法获取网站信息',
            icon: ''
        }
    }
}

function sanitizeExtractedAssetUrl(rawRef: string | null | undefined, baseUrl: string): string | undefined {
    if (!rawRef || !rawRef.trim()) return undefined
    try {
        const resolved = new URL(rawRef.trim(), baseUrl).toString()
        return isProbablySafeUrl(resolved) ? resolved : undefined
    } catch {
        return undefined
    }
}

function parseMetadataFromHtml(html: string, url: string): WebsiteMetadata {

    // 解析 HTML 获取元数据
    const title = extractMetaContent(html, 'title') ||
        extractMetaContent(html, 'og:title') ||
        extractMetaContent(html, 'twitter:title') ||
        new URL(url).hostname

    const description = extractMetaContent(html, 'description') ||
        extractMetaContent(html, 'og:description') ||
        extractMetaContent(html, 'twitter:description') ||
        ''

    // 解析 OG Image 并过滤伪协议与内网 URL
    const rawImage = extractMetaContent(html, 'og:image') ||
        extractMetaContent(html, 'twitter:image') ||
        extractMetaContent(html, 'image')
    const image = sanitizeExtractedAssetUrl(rawImage, url)

    // 获取 favicon
    const icon = extractFavicon(html, url)

    return {
        title: title.trim(),
        description: description.trim(),
        icon: icon || '',
        image: image || undefined
    }
}

function extractMetaContent(html: string, name: string): string | null {
    // 匹配 title 标签
    if (name === 'title') {
        const titleMatch = html.match(/<title[^>]*>([^<]*)<\/title>/i)
        return titleMatch ? titleMatch[1] : null
    }

    // 匹配 meta 标签
    const patterns = [
        new RegExp(`<meta[^>]*name=["']${name}["'][^>]*content=["']([^"']*)["']`, 'i'),
        new RegExp(`<meta[^>]*content=["']([^"']*)["'][^>]*name=["']${name}["']`, 'i'),
        new RegExp(`<meta[^>]*property=["']${name}["'][^>]*content=["']([^"']*)["']`, 'i'),
        new RegExp(`<meta[^>]*content=["']([^"']*)["'][^>]*property=["']${name}["']`, 'i'),
        new RegExp(`<meta[^>]*itemprop=["']${name}["'][^>]*content=["']([^"']*)["']`, 'i'),
        new RegExp(`<meta[^>]*content=["']([^"']*)["'][^>]*itemprop=["']${name}["']`, 'i')
    ]

    for (const pattern of patterns) {
        const match = html.match(pattern)
        if (match) {
            return match[1]
        }
    }

    return null
}

function extractFavicon(html: string, baseUrl: string): string | null {
    const base = new URL(baseUrl)

    // 尝试从 HTML 中提取 favicon
    const faviconPatterns = [
        /<link[^>]*rel=["']icon["'][^>]*href=["']([^"']*)["']/i,
        /<link[^>]*href=["']([^"']*)["'][^>]*rel=["']icon["']/i,
        /<link[^>]*rel=["']shortcut icon["'][^>]*href=["']([^"']*)["']/i,
        /<link[^>]*href=["']([^"']*)["'][^>]*rel=["']shortcut icon["']/i,
        /<link[^>]*rel=["']apple-touch-icon["'][^>]*href=["']([^"']*)["']/i,
        /<link[^>]*href=["']([^"']*)["'][^>]*rel=["']apple-touch-icon["']/i
    ]

    for (const pattern of faviconPatterns) {
        const match = html.match(pattern)
        if (match) {
            const safeHref = sanitizeExtractedAssetUrl(match[1], baseUrl)
            if (safeHref) return safeHref
        }
    }

    // 如果没有找到，使用 Google 的 favicon 服务作为备用
    return `https://www.google.com/s2/favicons?sz=128&domain=${base.hostname}`
}

async function downloadGoogleFavicon(domain: string, token: string): Promise<string> {
    const googleFaviconUrl = `https://www.google.com/s2/favicons?sz=128&domain=${encodeURIComponent(domain)}`

    try {
        const response = await safeFetch(googleFaviconUrl, {
            allowedHosts: ['www.google.com'],
            timeoutMs: 10000,
            maxBytes: 2 * 1024 * 1024,
            maxRedirects: 2,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
                'Accept': 'image/png,image/jpeg,image/gif,image/webp,image/x-icon,*/*'
            },
        })

        if (response.ok) {
            const binaryData = new Uint8Array(response.body)
            if (!isSafeBitmapPayload(response.headers.get('content-type'), binaryData)) {
                throw new Error('Unsafe favicon payload type from upstream')
            }
            // R98：magic bytes + sharp 重编码（与 U1 同管线，见 lib/site-assets.normalizeUploadImage）：
            // 上游声明 image/png 但实为 GIF 的字节此前会以 .png 落盘；现在按实际类型处理/拒绝。
            const declaredMime = (response.headers.get('content-type') || '').split(';')[0]?.trim().toLowerCase() || ''
            let normalized
            try {
                normalized = await normalizeUploadImage(Buffer.from(binaryData), declaredMime)
            } catch (err) {
                if (err instanceof SiteAssetValidationError) throw new Error(err.message)
                throw err
            }
            const { path } = await uploadImageToGitHub(normalized.buffer, token, normalized.ext, 'favicon')
            return path
        } else {
            throw new Error(`Failed to download Google favicon: ${response.status}`)
        }
    } catch (error) {
        throw new Error(`Google favicon download failed: ${error instanceof Error ? error.message : 'Unknown error'}`)
    }
}

async function downloadAndUploadIcon(
    iconUrl: string,
    token: string,
    referer?: string,
    prefix: string = 'favicon',
    folder: string = 'assets'
): Promise<string> {
    // 严格校验是否为 Bilibili CDN 域名（避免 URL 子串欺骗）
    let isBilibiliCdn = false
    try {
        const parsedIcon = new URL(iconUrl)
        isBilibiliCdn =
            isDomainOrSubdomain(parsedIcon.hostname, 'hdslb.com') ||
            isDomainOrSubdomain(parsedIcon.hostname, 'bilibili.com')
    } catch {
        isBilibiliCdn = false
    }

    // 多种策略尝试下载图片
    const strategies: Array<{ headers: HeadersInit; delay?: number }> = []

    if (isBilibiliCdn) {
        // Bilibili CDN 专用策略
        strategies.push({
            headers: {
                'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
                'Accept': 'image/avif,image/webp,image/apng,image/png,image/jpeg,image/gif,image/x-icon,*/*;q=0.8',
                'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
                'Referer': 'https://www.bilibili.com/',
                'Origin': 'https://www.bilibili.com'
            }
        })
    }

    // 通用策略: 完整浏览器模拟
    let safeRefererFallback = ''
    try {
        const u = new URL(iconUrl)
        safeRefererFallback = (u.protocol === 'http:' || u.protocol === 'https:') ? u.origin + '/' : ''
    } catch { safeRefererFallback = '' }
    strategies.push({
        headers: {
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
            'Accept': 'image/avif,image/webp,image/apng,image/png,image/jpeg,image/gif,image/x-icon,*/*;q=0.8',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
            'Accept-Encoding': 'gzip, deflate, br, zstd',
            'Referer': referer || safeRefererFallback,
            'Sec-Ch-Ua': '"Not)A;Brand";v="8", "Chromium";v="138", "Google Chrome";v="138"',
            'Sec-Ch-Ua-Mobile': '?0',
            'Sec-Ch-Ua-Platform': '"macOS"',
            'Sec-Fetch-Dest': 'image',
            'Sec-Fetch-Mode': 'no-cors',
            'Sec-Fetch-Site': 'cross-site'
        },
        delay: 1000
    })

    let lastError: Error | null = null

    if (!isProbablySafeUrl(iconUrl)) {
        // overlay 的 SsrfBlockedError 只接受 message（独立实现，与 packages/ai 行为对齐由 parity 测试守）
        throw new SsrfBlockedError(`图标 URL 协议不允许: ${iconUrl.slice(0, 128)}`)
    }

    for (const strategy of strategies) {
        try {
            const { response } = await guardedFetch(
                iconUrl,
                { timeoutMs: 15_000, maxBytes: 5 * 1024 * 1024, maxRedirects: 3 },
                { headers: strategy.headers }
            )

            if (response.ok) {
                const { bytes: binaryData } = await readBodyLimited(response, 5 * 1024 * 1024)
                if (!isSafeBitmapPayload(response.headers.get('content-type'), binaryData)) {
                    throw new Error('Unsafe image content-type or SVG/HTML payload rejected')
                }

                // R98：同 Google favicon 分支——magic bytes 校验 + sharp 重编码，
                // 扩展名按实际类型定（不再按图标 URL 的后缀定，不再一律 .png）。
                const declaredMime = (response.headers.get('content-type') || '').split(';')[0]?.trim().toLowerCase() || ''
                let normalized
                try {
                    normalized = await normalizeUploadImage(Buffer.from(binaryData), declaredMime)
                } catch (err) {
                    if (err instanceof SiteAssetValidationError) throw new Error(err.message)
                    throw err
                }

                // 上传到 GitHub
                const { path } = await uploadImageToGitHub(
                    normalized.buffer,
                    token,
                    normalized.ext,
                    prefix,
                    folder
                )
                return path
            } else {
                lastError = new Error(`HTTP ${response.status}: ${response.statusText}`)
                console.warn(`Strategy failed with status ${response.status}, trying next strategy...`)
            }
        } catch (error) {
            if (error instanceof SsrfBlockedError) throw error
            lastError = error instanceof Error ? error : new Error('Unknown error')
            console.warn(`Strategy failed with error:`, error)
        }
    }

    throw lastError || new Error('All download strategies failed')
}

async function uploadImageToGitHub(
    binaryData: Uint8Array,
    token: string,
    extension: string = 'png',
    prefix: string = 'favicon',
    folder: string = 'assets'
): Promise<{ path: string, commitHash: string }> {
    const owner = process.env.GITHUB_OWNER!
    const repo = process.env.GITHUB_REPO!
    const branch = process.env.GITHUB_BRANCH || 'main'

    const cleanFolder = sanitizeRepoPathSegment(folder, 'assets')
    const cleanPrefix = sanitizeTokenSegment(prefix, 'favicon')
    const cleanExt = (SAFE_BITMAP_EXTENSIONS as readonly string[]).includes(extension) ? extension : 'png'
    const path = `/${cleanFolder}/${cleanPrefix}_${Date.now()}.${cleanExt}`
    const githubPath = 'public' + path

    const base64String = uint8ArrayToBase64(binaryData)
    const currentFileUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${githubPath}?ref=${branch}`

    const response = await safeFetch(currentFileUrl, {
        method: 'PUT',
        allowedHosts: ['api.github.com'],
        timeoutMs: 15000,
        maxBytes: 2 * 1024 * 1024,
        maxRedirects: 0,
        headers: {
            'Authorization': `token ${token}`,
            'Accept': 'application/vnd.github.v3+json',
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            message: `Upload ${cleanPrefix} ${githubPath}`,
            content: base64String,
            branch: branch,
        }),
    })

    const bodyText = new TextDecoder('utf-8').decode(response.body)
    if (!response.ok) {
        let errorData: { message?: string } = {}
        try { errorData = JSON.parse(bodyText) } catch { /* 非 JSON 响应，使用原文 */ }
        console.error('Failed to upload image to GitHub:', errorData)
        throw new Error(`Failed to upload image to GitHub: ${errorData.message || bodyText.slice(0, 200) || 'Unknown error'}`)
    }

    const responseData = JSON.parse(bodyText)
    const commitHash = responseData.commit.sha

    return { path, commitHash }
}