import { NextResponse } from 'next/server'
import { safeFetch } from '@/lib/ssrf-guard'
import { verifyAdminSession } from '@/lib/auth'
import { findResourceReferences } from '@/lib/resource-references';
import { commitFile, getFileContent } from '@/lib/github'
import type { ResourceMetadata } from '@/types/resource-metadata'
import { uint8ArrayToBase64 } from '@/lib/buffer-utils'
import { resolveAdapterKind } from '@/lib/storage-adapter'
import { normalizeUploadImage, SiteAssetValidationError } from '@/lib/site-assets'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

const MAX_IMAGE_BASE64_LEN = 7 * 1024 * 1024 // ~5MB binary
const SAFE_DATA_IMAGE_HEADER_RE = /^data:image\/(png|jpeg|jpg|gif|webp|x-icon|vnd\.microsoft\.icon|avif);base64$/i

// 判断字节头是否图片（拒绝 SVG/HTML/XML 负载）
function isSafeImageBytes(bytes: Uint8Array): boolean {
    if (bytes.length === 0) return false
    const headText = new TextDecoder('utf-8', { fatal: false })
        .decode(bytes.subarray(0, Math.min(bytes.length, 256)))
        .trimStart()
    return !/^<\s*(\?xml|!doctype|svg|html|script)/i.test(headText)
}

// 清洗仓库路径段：只留字母数字/_/-，去 . 与 ..
function sanitizeRepoPathSegment(input: unknown, fallback: string): string {
    if (typeof input !== 'string') return fallback
    const cleaned = input
        .trim()
        .replace(/\\/g, '/')
        .split('/')
        .map((seg) => seg.replace(/[^a-zA-Z0-9_-]/g, ''))
        .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
        .join('/')
    return cleaned || fallback
}

// 清洗文件名前缀：只留字母数字/_/-，最多 32 字符
function sanitizeFilePrefix(input: unknown, fallback: string): string {
    if (typeof input !== 'string') return fallback
    const cleaned = input.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32)
    return cleaned || fallback
}

/**
 * GET /api/resource：返回本地资源元数据。
 * 须管理员身份。
 */
export async function GET() {
    try {
        const authCheck = await verifyAdminSession()
        if (!authCheck.ok) {
            return new Response(authCheck.error, { status: authCheck.status })
        }

        const data = await getFileContent('src/navsphere/content/resource-metadata.json') as ResourceMetadata
        // 空资源库是合法状态：中枢上的 resource-metadata.json 若还没有任何登记，
        // 拿到的是 `{}`（实测 200/2 字节）。此前把「没有 metadata 数组」当成数据
        // 结构损坏抛 500，后台资源管理页因此永远报错，而它真正该显示的是「还没有资源」。
        if (!data || !Array.isArray(data?.metadata)) {
            console.warn('[resource] resource-metadata.json 为空或缺少 metadata 数组，按空资源库返回')
            const empty: ResourceMetadata = {
                commit: typeof data?.commit === 'string' ? data.commit : '',
                generated: typeof data?.generated === 'string' ? data.generated : '',
                metadata: [],
            }
            return NextResponse.json(empty)
        }
        return NextResponse.json(data)
    } catch (error) {
        console.error('Failed to fetch resource metadata:', error)
        return NextResponse.json({ error: 'Failed to fetch resource metadata' }, { status: 500 })
    }
}

/**
 * POST /api/resource：上传 base64 图片到仓库并登记元数据。
 * 仅位图格式、5MB 以内，须管理员身份。
 */
export async function POST(request: Request) {
    try {
        const authCheck = await verifyAdminSession();
        if (!authCheck.ok) {
            return new Response(authCheck.error, { status: authCheck.status });
        }

        const { image, folder = 'assets', prefix = 'img' } = await request.json();
        if (typeof image !== 'string' || !image.includes(',')) {
            return NextResponse.json({ error: '无效的图片数据格式' }, { status: 400 });
        }
        const [dataHeader = '', base64Data = ''] = image.split(',', 2);
        if (!SAFE_DATA_IMAGE_HEADER_RE.test(dataHeader.trim())) {
            return NextResponse.json({ error: '仅支持上传 PNG/JPEG/GIF/WebP/ICO/AVIF 位图格式（禁止 SVG）' }, { status: 415 });
        }
        if (!base64Data || base64Data.length > MAX_IMAGE_BASE64_LEN) {
            return NextResponse.json({ error: '图片内容为空或超出 5MB 大小限制' }, { status: 413 });
        }

        const safeFolder = sanitizeRepoPathSegment(folder, 'assets');
        const safePrefix = sanitizeFilePrefix(prefix, 'img');
        const binaryData = new Uint8Array(Buffer.from(base64Data, 'base64'));
        if (!isSafeImageBytes(binaryData)) {
            return NextResponse.json({ error: '检测到非法文本或 SVG/HTML 负载，已拒绝上传' }, { status: 415 });
        }

        // R59：复用 U1 的 magic bytes + sharp 重编码管线（lib/site-assets.normalizeUploadImage）：
        // 声明 MIME 必须与实际 magic bytes 一致，png/jpeg/webp 经 sharp 全解码重编码，
        // 扩展名按实际类型定（不再一律 .png，见 R63 同批的 ICO 截断）。
        // isSafeImageBytes 的前 256 字节文本扫描保留作第二道防线。
        const declaredMime = dataHeader.trim().split(';')[0]!.split(':')[1] ?? '';
        let normalized;
        try {
            normalized = await normalizeUploadImage(Buffer.from(binaryData), declaredMime);
        } catch (err) {
            if (err instanceof SiteAssetValidationError) {
                return NextResponse.json({ error: err.message }, { status: err.status });
            }
            throw err;
        }

        // P0-7（2026-12-09 全站扫描）：资源图片上传当前只支持 GitHub 存储模式。
        // 默认 http 模式下没有对应的写入通道（http adapter 只读、API assets 只有 GET），
        // 此前硬走 GitHub Contents API 必报 400/500 —— 静默失败。改为显式拒绝并给出
        // 可操作指引：要么切 STORAGE_ADAPTER=github，要么改用站点资产通道（/api/site/asset）。
        if (resolveAdapterKind(process.env) !== 'github') {
            return NextResponse.json(
                { error: '资源图片上传仅在 GitHub 存储模式（STORAGE_ADAPTER=github）可用；默认 http 模式请改用站点资产通道 /api/site/asset' },
                { status: 503 },
            );
        }
        const token = authCheck.githubToken || process.env.GITHUB_PAT || '';
        if (!token) {
            return NextResponse.json({ error: '未配置 GitHub 仓库访问 Token，无法上传资源' }, { status: 400 });
        }

        // 获取上传结果，包含路径和 commit hash
        const { path: imageUrl, commitHash } = await uploadImageToGitHub(normalized.buffer, token, safeFolder, safePrefix, normalized.ext);

        // Handle metadata
        const metadata = await getFileContent('src/navsphere/content/resource-metadata.json') as ResourceMetadata;
        metadata.metadata.unshift({
            commit: commitHash,  // 使用实际的 commit hash
            hash: commitHash,    // 使用相同的 hash 作为资源标识
            path: imageUrl
        });

        await commitFile(
            'src/navsphere/content/resource-metadata.json',
            JSON.stringify(metadata, null, 2),
            'Update resource metadata',
            authCheck.githubToken || undefined
        );

        return NextResponse.json({ success: true, imageUrl });
    } catch (error) {
        console.error('Failed to save resource metadata:', error);
        // R30：5xx 只回通用文案 + requestId，err.message 只进服务端日志。
        return NextResponse.json(
            { error: '保存资源失败，请稍后重试', requestId: globalThis.crypto.randomUUID() },
            { status: 500 }
        );
    }
}

// Function to upload image to GitHub
async function uploadImageToGitHub(binaryData: Uint8Array, token: string, folder: string, prefix: string, ext = 'png'): Promise<{ path: string, commitHash: string }> {
    const owner = process.env.GITHUB_OWNER!;
    const repo = process.env.GITHUB_REPO!;
    const branch = process.env.GITHUB_BRANCH || 'main'

    const cleanFolder = sanitizeRepoPathSegment(folder, 'assets');
    const cleanPrefix = sanitizeFilePrefix(prefix, 'img');
    // R59：扩展名按 magic bytes 判定的实际类型定，不再一律 .png（内容-扩展名失配）
    const cleanExt = /^[a-z0-9]+$/.test(ext) ? ext : 'png';
    const path = `/${cleanFolder}/${cleanPrefix}_${Date.now()}.${cleanExt}`;
    const githubPath = 'public' + path;

    // Convert Uint8Array to Base64
    const base64String = uint8ArrayToBase64(binaryData);
    const currentFileUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${githubPath}?ref=${branch}`
    /**
     * 2026-11-21：改用统一出口 safeFetch + 严格域名白名单。
     *
     * 旧实现直接 fetch 这个拼出来的 URL——虽然 owner/repo/branch 都来自
     * 环境变量，但 CodeQL 仍按「字符串拼接进 fetch」判为 SSRF 污点流。
     * 加 allowedHosts 后，即便将来有人把 owner/repo 接到用户输入上，
     * 连接目标也锁死在 api.github.com，静态数据流层面污点被切断。
     */
    const response = await safeFetch(currentFileUrl, {
      method: 'PUT',
      allowedHosts: ['api.github.com'],
      headers: {
        'Authorization': `token ${token}`,
        'Accept': 'application/vnd.github.v3+json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: `Upload ${githubPath}`,
        content: base64String,
        branch: branch,
      }),
      timeoutMs: 15000,
      maxBytes: 2 * 1024 * 1024,
    });
    const bodyText = new TextDecoder().decode(response.body);
    if (!response.ok) {
        let errorData: { message?: string } = {};
        try { errorData = JSON.parse(bodyText) } catch { /* 非 JSON 响应，用原文 */ }
        console.error('Failed to upload image to GitHub:', errorData);
        throw new Error(`Failed to upload image to GitHub: ${errorData.message || bodyText.slice(0, 200) || 'Unknown error'}`);
    }

    const responseData = JSON.parse(bodyText);
    const commitHash = responseData.commit.sha;

    return { path, commitHash };
}

/**
 * R62：删除 GitHub 上 public/ 里的实际文件（与 uploadImageToGitHub 配对）。
 * 先 GET 取 sha（Contents API 删除必需），再 DELETE；文件已不在（404）
 * 视为已删，不报错；其它失败直接抛错，调用方据此中止元数据改动。
 */
async function deleteImageFromGitHub(path: string, token: string): Promise<boolean> {
    const owner = process.env.GITHUB_OWNER!;
    const repo = process.env.GITHUB_REPO!;
    const branch = process.env.GITHUB_BRANCH || 'main'

    // path 是元数据里记的公开路径（/assets/img_….png）；仓库内路径恒为 public + path，
    // 且 path 只来自服务端生成的元数据（非请求直传），不拼用户输入。
    const githubPath = 'public' + path;
    const contentsUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${githubPath}?ref=${branch}`;
    const current = await safeFetch(contentsUrl, {
        method: 'GET',
        allowedHosts: ['api.github.com'],
        headers: {
            'Authorization': `token ${token}`,
            'Accept': 'application/vnd.github.v3+json',
        },
        timeoutMs: 15000,
        maxBytes: 2 * 1024 * 1024,
    });
    if (current.status === 404) return false;
    if (!current.ok) {
        throw new Error(`Failed to read image from GitHub before delete: HTTP ${current.status}`);
    }
    let sha: unknown;
    try {
        sha = (JSON.parse(new TextDecoder().decode(current.body)) as { sha?: unknown }).sha;
    } catch {
        sha = undefined;
    }
    if (typeof sha !== 'string' || !sha) {
        throw new Error('Failed to read image sha from GitHub before delete');
    }
    const response = await safeFetch(contentsUrl, {
        method: 'DELETE',
        allowedHosts: ['api.github.com'],
        headers: {
            'Authorization': `token ${token}`,
            'Accept': 'application/vnd.github.v3+json',
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            message: `Delete ${githubPath}`,
            sha,
            branch,
        }),
        timeoutMs: 15000,
        maxBytes: 2 * 1024 * 1024,
    });
    if (response.status === 404) return false;
    if (!response.ok) {
        throw new Error(`Failed to delete image from GitHub: HTTP ${response.status}`);
    }
    return true;
}

/**
 * DELETE /api/resource：按 hash 删除资源；被引用时无 force 拒绝删除。
 * 须管理员身份。
 */
export async function DELETE(request: Request) {
    try {
        const authCheck = await verifyAdminSession();
        if (!authCheck.ok) {
            return new Response(authCheck.error, { status: authCheck.status });
        }

        // P0-7（2026-12-09 全站扫描）：与 POST 同口径——http 模式下资源删除通道
        // 不存在（GitHub Contents API 是唯一实现），显式拒绝而非静默 400/500。
        if (resolveAdapterKind(process.env) !== 'github') {
            return NextResponse.json(
                { error: '资源删除仅在 GitHub 存储模式（STORAGE_ADAPTER=github）可用' },
                { status: 503 },
            );
        }

        // force: 删除确认对话框在展示引用警告后由管理员确认时置 true（知情强删）；
        // 直连 API 不带 force 则被引用的资源一律拒绝（防误删/滥用绕过前端预检）。
        const { resourceHashes, force } = await request.json() as { resourceHashes?: unknown; force?: unknown };

        if (!Array.isArray(resourceHashes) || resourceHashes.length === 0) {
            return NextResponse.json({ error: 'Invalid resource hashes' }, { status: 400 });
        }

        // 获取当前的资源元数据
        const metadata = await getFileContent('src/navsphere/content/resource-metadata.json') as ResourceMetadata;

        // 服务端强制引用检查（纵深防御）：此前只靠前端删除前预检（check-references），
        // 直连 DELETE 可绕过、删出悬空引用（导航项 icon/站点 logo 指向已删除资源）。
        // 被引用的 hash 一律拒绝删除，返回 409 + 引用清单；UI 无「强制删除」语义。
        const candidates = metadata.metadata.filter(item => resourceHashes.includes(item.hash));
        const pathByHash = new Map(candidates.map(item => [item.hash, item.path ?? '']));
        const pathsToCheck = [...new Set([...pathByHash.values()].filter(Boolean))];
        if (pathsToCheck.length > 0) {
            const navigationData = (await getFileContent('src/navsphere/content/navigation.json')) as import('@/types/navigation').NavigationData;
            const siteData = (await getFileContent('src/navsphere/content/site.json')) as import('@/types/site').SiteConfig;
            const references = findResourceReferences(navigationData, siteData, pathsToCheck);
            const blocked = candidates
                .map(item => ({
                    hash: item.hash,
                    path: pathByHash.get(item.hash) ?? '',
                    refs: references[pathByHash.get(item.hash) ?? ''] ?? [],
                }))
                .filter(entry => entry.refs.length > 0);
            if (blocked.length > 0 && force !== true) {
                return NextResponse.json(
                    {
                        error: '部分资源仍被引用，已取消删除（确认强删请传 force: true）',
                        blocked,
                    },
                    { status: 409 },
                );
            }
        }

        // R62：先删 GitHub 上 public/ 里的实际文件，再改元数据。
        // 只删元数据会让文件仍以原 URL 公开可访问（且带长缓存），与管理员
        // 对「删除」的预期不符。若远端文件删失败（404 除外：已不在了），
        // 整个请求失败、元数据不动，避免「元数据没了、文件还在」或反向残留。
        const token = authCheck.githubToken || process.env.GITHUB_PAT || '';
        if (!token) {
            return NextResponse.json(
                { error: '未配置 GitHub 仓库访问 Token，无法删除远端文件（元数据未改动）' },
                { status: 500 },
            );
        }
        const deletedPaths: string[] = [];
        for (const item of candidates) {
            const filePath = item.path ?? '';
            if (!filePath) continue;
            const deleted = await deleteImageFromGitHub(filePath, token);
            if (deleted) deletedPaths.push(filePath);
        }

        // 过滤掉要删除的资源
        const originalCount = metadata.metadata.length;
        metadata.metadata = metadata.metadata.filter(item => !resourceHashes.includes(item.hash));
        const deletedCount = originalCount - metadata.metadata.length;

        // 更新资源元数据文件
        await commitFile(
            'src/navsphere/content/resource-metadata.json',
            JSON.stringify(metadata, null, 2),
            `Delete ${deletedCount} resource(s)`,
            authCheck.githubToken || undefined
        );

        return NextResponse.json({
            success: true,
            deletedCount,
            deletedFiles: deletedPaths.length,
            message: `成功删除 ${deletedCount} 个资源`
        });
    } catch (error) {
        console.error('Failed to delete resources:', error);
        // R30：5xx 只回通用文案 + requestId，err.message 只进服务端日志。
        return NextResponse.json(
            { error: '删除资源失败，请稍后重试', requestId: globalThis.crypto.randomUUID() },
            { status: 500 }
        );
    }
}
