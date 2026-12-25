import { fetchWithTimeout, readJsonLimited } from '@/lib/outbound-fetch'
import { hubBaseUrl } from '@/lib/hub-base-url'
import { NextRequest, NextResponse } from 'next/server'
import { getServerGithubToken } from '@/lib/auth'
import { readServerSession } from '@/lib/auth-server-session'
import { requireAdmin } from '@/lib/admin-guard'
import { SUBMISSION_LABELS, parseSubmissionFromIssueBody } from '@/types/submission'
import { getFileContent, commitFile } from '@/lib/github'
import { guardedFetch, hubGuardOptions, SsrfBlockedError } from '@/lib/ssrf-guard'
import { decodeBody, readResponseLimited, UpstreamBodyTooLargeError } from '@/lib/hub-proxy'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

const GITHUB_API = 'https://api.github.com'
const GITHUB_OWNER = process.env.GITHUB_OWNER!
const GITHUB_REPO = process.env.GITHUB_REPO!
const GITHUB_PAT = process.env.GITHUB_PAT!

const HUB_BASE = hubBaseUrl()

// 取中枢服务 Token（依次试三个环境变量）
function hubServiceToken(): string | undefined {
  return (
    process.env.NAVHUB_ADMIN_TOKEN ||
    process.env.NAVHUB_BOOTSTRAP_TOKEN ||
    process.env.NAVHUB_STORAGE_TOKEN ||
    undefined
  )
}

// 判断是否配齐 GitHub 投稿通道（owner/repo/PAT）
function hasGithubChannel(): boolean {
    return Boolean(GITHUB_OWNER && GITHUB_REPO && GITHUB_PAT)
}

interface RouteParams {
    params: Promise<{ number: string }>
}

// 审核投稿 (PATCH) - 通过或拒绝
export async function PATCH(request: NextRequest, { params }: RouteParams) {
    try {
        // 验证登录
        const session = await readServerSession()
        if (!session?.user) {
            return NextResponse.json(
                { success: false, message: '请先登录' },
                { status: 401 }
            )
        }

        // 审核动作（通过 / 拒绝）一律要求管理员：此前只有「通过」分支调了 requireAdmin，
        // 「拒绝」分支只校验登录 → 任何登录用户都能拒绝他人投稿并以机器人身份留言。
        const adminCheck = await requireAdmin()
        if (!adminCheck.ok) {
            return NextResponse.json(
                { success: false, message: adminCheck.status === 403 ? '无管理员权限' : '请先登录' },
                { status: adminCheck.status ?? 401 }
            )
        }

        const { number } = await params
        const issueNumber = (number || '').trim()
        // 按通道分流校验：GitHub 通道只认 Issue 纯数字编号；中枢通道
        // 优先认真实 siteId（管理台改传 siteId 后非纯数字，旧入口
        // /^\d+$/ 把它 400 挡死、撞号投稿 UI 无路可走），同时兼容旧
        // 客户端的 djb2 哈希 number（可短于 8 位，单独放行纯数字）。
        // siteId 形态与 receipt 路由同口径 /^[A-Za-z0-9_-]{8,64}$/，
        // 不含 / . 等路径字符，拼上游 URL 前仍 encodeURIComponent。
        const idValid = hasGithubChannel()
            ? /^\d+$/.test(issueNumber) && Number(issueNumber) > 0
            : (/^\d+$/.test(issueNumber) && Number(issueNumber) > 0) ||
              /^[A-Za-z0-9_-]{8,64}$/.test(issueNumber)
        if (!idValid) {
            return NextResponse.json(
                { success: false, message: '无效的投稿编号' },
                { status: 400 }
            )
        }
        const { action, reason } = await request.json()

        if (!action || !['approve', 'reject'].includes(action)) {
            return NextResponse.json(
                { success: false, message: '无效的操作' },
                { status: 400 }
            )
        }

        // NavHub 部署（无 GitHub 配置）走中枢直接审核。
        // 注意：:number 优先是真实 siteId（管理台现行传法，中枢直查）；
        // 旧客户端传的 djb2 hash number 中枢仍兼容反查，撞号回 409+siteIds。
        // 此前直接拿 number 调 /api/sites/:id 必然 404（审核按钮静默失效）。
        if (!hasGithubChannel()) {
            const token = hubServiceToken()
            const headers: Record<string, string> = {
                'Content-Type': 'application/json',
                Accept: 'application/json',
            }
            if (token) {
                headers['Authorization'] = `Bearer ${token}`
            }
            // SSRF 2026-11-25：中枢回退走 guardedFetch，host 钉死到 HUB_BASE，
            // 重定向逃离即拦（issueNumber 已在入口按通道校验，这里再编码一次纵深防御）。
            let patchRes: Response
            try {
                patchRes = (
                    await guardedFetch(
                        `${HUB_BASE}/api/submissions/${encodeURIComponent(issueNumber)}`,
                        { ...hubGuardOptions(HUB_BASE), timeoutMs: 10_000, maxBytes: 16 * 1024 * 1024 },
                        {
                            method: 'PATCH',
                            headers,
                            body: JSON.stringify({ action, reason }),
                        },
                    )
                ).response
            } catch (err) {
                if (err instanceof SsrfBlockedError) {
                    return NextResponse.json(
                        { success: false, message: '上游重定向目标不在允许范围内' },
                        { status: 403 }
                    )
                }
                throw err
            }
            const body = await patchRes.json().catch(() => ({} as Record<string, unknown>))
            if (!patchRes.ok || body.ok === false) {
                // 撞号 409 的 siteIds 必须透传：此前只透 message，调用方
                // 拿不到可选 siteId、没有精确重试入口。
                const siteIds = (body as { siteIds?: unknown }).siteIds
                return NextResponse.json(
                    {
                        success: false,
                        message: (body as { message?: string }).message || '操作失败',
                        ...(Array.isArray(siteIds) ? { siteIds } : {}),
                    },
                    { status: patchRes.ok ? 502 : patchRes.status }
                )
            }
            // 形状归一：中枢回 { ok:true, message, siteId }，管理页只认
            // success——此前裸透传导致审核成功被当失败（不刷新、不关弹窗）。
            return NextResponse.json({ ...body, success: true })
        }

        // 获取 Issue 详情
        // SSRF-26：单个 Issue 很小，10s 超时 + 1MB 上限；超限按上游故障 502。
        const issueResponse = await fetchWithTimeout(
            `${GITHUB_API}/repos/${GITHUB_OWNER}/${GITHUB_REPO}/issues/${issueNumber}`,
            {
                headers: {
                    'Authorization': `Bearer ${GITHUB_PAT}`,
                    'Accept': 'application/vnd.github+json',
                    'X-GitHub-Api-Version': '2022-11-28'
                },
                signal: AbortSignal.timeout(10_000),
            }
        )

        if (!issueResponse.ok) {
            return NextResponse.json(
                { success: false, message: 'Issue 不存在' },
                { status: 404 }
            )
        }

        let issue: { body: string }
        try {
            issue = JSON.parse(decodeBody(await readResponseLimited(issueResponse, 1 * 1024 * 1024))) as { body: string }
        } catch (err) {
            if (err instanceof UpstreamBodyTooLargeError) {
                return NextResponse.json(
                    { success: false, message: '上游响应过大' },
                    { status: 502 }
                )
            }
            throw err
        }
        const submissionData = parseSubmissionFromIssueBody(issue.body)

        if (!submissionData) {
            return NextResponse.json(
                { success: false, message: '无法解析投稿数据' },
                { status: 400 }
            )
        }

        // 审核入库前再次校验 URL 协议，防止 Issue 正文被篡改为 javascript:/data: 等伪协议入库
        try {
            const parsedSubmissionUrl = new URL(submissionData.url)
            if (parsedSubmissionUrl.protocol !== 'http:' && parsedSubmissionUrl.protocol !== 'https:') {
                return NextResponse.json(
                    { success: false, message: '投稿地址协议不合法（仅允许 http/https）' },
                    { status: 400 }
                )
            }
        } catch {
            return NextResponse.json(
                { success: false, message: '投稿地址不是有效的 URL' },
                { status: 400 }
            )
        }

        if (action === 'approve') {
            // 管理员校验：口径与 admin-guard 一致（未登录 401 / 非白名单 403）
            const admin = await requireAdmin()
            if (!admin.ok) {
                return NextResponse.json(
                    { success: false, message: admin.status === 403 ? '无管理员权限' : '请先登录' },
                    { status: admin.status ?? 401 }
                )
            }
            // 服务端 token 保管：accessToken 不再下发到 session（防 XSS 窃取 repo scope），
            // 按用户 sub 从服务端内存取，取不到说明需要重新登录（JWT 回调未命中/进程重启）。
            const serverToken = getServerGithubToken((session.user as unknown as { id?: string })?.id)
            if (!serverToken) {
                return NextResponse.json(
                    { success: false, message: '缺少服务端访问令牌，请重新登录' },
                    { status: 401 }
                )
            }

            const filePath = 'src/navsphere/content/navigation.json'

            // 1. 使用 getFileContent 获取当前导航数据
             
            const navigationData: any = await getFileContent(filePath)

            if (!navigationData || !navigationData.navigationItems) {
                return NextResponse.json(
                    { success: false, message: '无法读取导航数据文件' },
                    { status: 500 }
                )
            }

            // 2. 查找目标分类并添加新项
            const categoryId = submissionData.category
            const subcategoryId = submissionData.subcategory

             
            let targetCategory = navigationData.navigationItems.find(
                (item: any) => item.id === categoryId || item.title === categoryId
            )

            if (!targetCategory) {
                targetCategory = navigationData.navigationItems[0]
            }

            const newItem = {
                id: `${Date.now()}`,
                title: submissionData.title,
                href: submissionData.url,
                description: submissionData.description,
                // 不写 icon：旧默认图 /assets/images/default-website-icon.png
                // 从未进过仓库（死路径，58q8 ④ 同族）；留空由 SiteFavicon
                // 按 href 推导站点真实 favicon。
                enabled: true
            }

            if (subcategoryId && targetCategory.subCategories) {
                 
                const targetSubCategory = targetCategory.subCategories.find(
                    (sub: any) => sub.id === subcategoryId || sub.title === subcategoryId
                )
                if (targetSubCategory) {
                    if (!targetSubCategory.items) {
                        targetSubCategory.items = []
                    }
                    targetSubCategory.items.push(newItem)
                } else {
                    if (!targetCategory.items) {
                        targetCategory.items = []
                    }
                    targetCategory.items.push(newItem)
                }
            } else {
                if (!targetCategory.items) {
                    targetCategory.items = []
                }
                targetCategory.items.push(newItem)
            }

            // 3. 使用 commitFile 将更新后的数据提交回 GitHub（使用管理员的 OAuth token）
            try {
                await commitFile(
                    filePath,
                    JSON.stringify(navigationData, null, 2),
                    `✅ Add submission: ${submissionData.title}`,
                    serverToken
                )
            } catch (commitError) {
                console.error('GitHub file commit error:', commitError)
                const errMsg = commitError instanceof Error ? commitError.message : String(commitError)
                return NextResponse.json(
                    { success: false, message: `更新导航文件失败: ${errMsg}` },
                    { status: 500 }
                )
            }

            // 更新 Issue 标签
            await updateIssueLabels(issueNumber, SUBMISSION_LABELS.APPROVED, SUBMISSION_LABELS.PENDING)

            // 添加评论
            await addIssueComment(
                issueNumber,
                `✅ **投稿已通过**\n\n该网站已成功添加到导航列表。\n\n审核人: @${session.user.name || 'admin'}`
            )

            // 关闭 Issue
            await closeIssue(issueNumber)

            return NextResponse.json({
                success: true,
                message: '投稿已通过，网站已添加到导航列表'
            })

        } else {
            // 拒绝投稿
            await updateIssueLabels(issueNumber, SUBMISSION_LABELS.REJECTED, SUBMISSION_LABELS.PENDING)

            await addIssueComment(
                issueNumber,
                `❌ **投稿已拒绝**\n\n${reason ? `拒绝原因: ${reason}` : '感谢您的投稿，但该网站暂不符合我们的收录标准。'}\n\n审核人: @${session.user.name || 'admin'}`
            )

            await closeIssue(issueNumber)

            return NextResponse.json({
                success: true,
                message: '投稿已拒绝'
            })
        }

    } catch (error) {
        console.error('Review submission error:', error)
        const errorMsg = error instanceof Error ? error.message : String(error)
        return NextResponse.json(
            { success: false, message: `审核失败: ${errorMsg}` },
            { status: 500 }
        )
    }
}

// 辅助函数：更新 Issue 标签
async function updateIssueLabels(issueNumber: string, addLabel: string, removeLabel: string) {
    // SSRF 2026-11-25：helper 入口各自校验——调用方（PATCH）虽已校验，但 helper
    // 是直接拼 URL 调 GitHub API（带服务端 PAT）的最后关口，不能只信上游已验过。
    if (!/^\d+$/.test(issueNumber)) {
        throw new Error('无效的投稿编号')
    }
    // 先获取当前标签
    const issueResponse = await fetchWithTimeout(
        `${GITHUB_API}/repos/${GITHUB_OWNER}/${GITHUB_REPO}/issues/${encodeURIComponent(issueNumber)}`,
        {
            headers: {
                'Authorization': `Bearer ${GITHUB_PAT}`,
                'Accept': 'application/vnd.github+json',
                'X-GitHub-Api-Version': '2022-11-28'
            }
        }
    )

    if (!issueResponse.ok) {
        throw new Error('获取投稿标签失败')
    }
    const issue = (await readJsonLimited(issueResponse)) as { labels?: Array<{ name: string }> } | null
    if (!issue || !Array.isArray(issue.labels)) {
        throw new Error('获取投稿标签失败')
    }

    const currentLabels = issue.labels.map((l) => l.name)

    // 移除旧标签，添加新标签
    const newLabels = currentLabels
        .filter((l: string) => l !== removeLabel)
        .concat(addLabel)

    await fetchWithTimeout(
        `${GITHUB_API}/repos/${GITHUB_OWNER}/${GITHUB_REPO}/issues/${encodeURIComponent(issueNumber)}`,
        {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${GITHUB_PAT}`,
                'Accept': 'application/vnd.github+json',
                'Content-Type': 'application/json',
                'X-GitHub-Api-Version': '2022-11-28'
            },
            body: JSON.stringify({ labels: newLabels })
        }
    )
}

// 辅助函数：添加评论
async function addIssueComment(issueNumber: string, body: string) {
    // SSRF 2026-11-25：helper 入口各自校验（见 updateIssueLabels 注释）。
    if (!/^\d+$/.test(issueNumber)) {
        throw new Error('无效的投稿编号')
    }
    await fetchWithTimeout(
        `${GITHUB_API}/repos/${GITHUB_OWNER}/${GITHUB_REPO}/issues/${encodeURIComponent(issueNumber)}/comments`,
        {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${GITHUB_PAT}`,
                'Accept': 'application/vnd.github+json',
                'Content-Type': 'application/json',
                'X-GitHub-Api-Version': '2022-11-28'
            },
            body: JSON.stringify({ body })
        }
    )
}

// 辅助函数：关闭 Issue
async function closeIssue(issueNumber: string) {
    // SSRF 2026-11-25：helper 入口各自校验（见 updateIssueLabels 注释）。
    if (!/^\d+$/.test(issueNumber)) {
        throw new Error('无效的投稿编号')
    }
    await fetchWithTimeout(
        `${GITHUB_API}/repos/${GITHUB_OWNER}/${GITHUB_REPO}/issues/${encodeURIComponent(issueNumber)}`,
        {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${GITHUB_PAT}`,
                'Accept': 'application/vnd.github+json',
                'Content-Type': 'application/json',
                'X-GitHub-Api-Version': '2022-11-28'
            },
            body: JSON.stringify({ state: 'closed' })
        }
    )
}
