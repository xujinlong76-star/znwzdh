import { Metadata } from 'next/types'
import { Suspense } from 'react'
import { Container } from '@/components/ui/container'
import { SubmissionForm } from '@/components/submission-form'
import { SubmissionReceiptLookup } from '@/components/submission-receipt-lookup'
import { getFileContent } from '@/lib/github'
import { ClipboardList } from 'lucide-react'
import type { NavigationData } from '@/types/navigation'
import { projectSubmitCategories } from '@/lib/submit-category-options'
import { Footer } from '@/components/footer'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { GlobalTopBar } from '@/components/global-top-bar'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { parseSubmitPrefill } from '@/lib/submit-prefill'

/**
 * NavHub 改动：
 *  1. 数据改为从中枢异步读取（原为 import 构建期静态 JSON），
 *     因此投稿表单里的类目下拉反映的是数据库中的真实类目。
 *  2. 页面标题只写页面名，站点名由根 layout 的 title.template 统一追加（单一来源）。
 */
const NAVIGATION_PATH = 'src/navsphere/content/navigation.json'

// Cache Components：段级 dynamic 已移除，未缓存数据本就于请求时运行。

// 取投稿页数据：只取导航分类骨架传给客户端表单，不序列化整棵导航树。
async function getData() {
    // 注意：这里只需要导航数据。站点名由根 layout 的 title.template 统一追加，
    // 所以子页面标题里**不要**再拼站点名，否则会出现"X - NavHub 导航 - NavHub 导航"。
    const navigationData = await getFileContent<NavigationData>(NAVIGATION_PATH)
    // 只把分类骨架传给客户端表单：站点条目一次都不用，别让 RSC 把整棵导航树
    // 序列化进 HTML（/submit wire 从 ~572KB 的主要来源）。
    return { categoryOptions: projectSubmitCategories(navigationData) }
}

// 网站投稿页元信息：title 与 H1「投稿收录优质网站」同口径，description 写清
// 真实审核流程（提交→审核队列→通过收录），承接「网站投稿/工具收录」词簇；
// 不承诺收录、不编造审核时长。canonical 固定 /submit，?title=/?url= 预填
// 变体不另开索引面。
const SUBMIT_TITLE = '网站投稿收录'
const SUBMIT_DESCRIPTION =
    '把优质网站、AI 工具与开发者工具投稿到58q8导航：填写完整网址、核心特色与所属分类，管理员审核通过后收录进站，未通过不公开展示。'

export async function generateMetadata(): Promise<Metadata> {
    return {
        title: SUBMIT_TITLE,
        description: SUBMIT_DESCRIPTION,
        alternates: { canonical: '/submit' },
        ...(await pageShareMetadata({
            url: '/submit',
            title: SUBMIT_TITLE,
            description: SUBMIT_DESCRIPTION,
        })),
    }
}

/**
 * 网站投稿服务端页：投稿表单，支持 ?title=/?url= 预填。
 *
 * 数据来源：getData（分类骨架）+ parseSubmitPrefill（预填参数）。
 */
export default function SubmitPage({
    searchParams,
}: {
    // Next 16：searchParams 是 Promise；A11 零结果导流用 ?title= / ?url= 预填表单
    searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
    return (
        <Suspense fallback={null}>
            <SubmitBody searchParams={searchParams} />
        </Suspense>
    )
}

async function SubmitBody({
    searchParams,
}: {
    searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
    const { categoryOptions } = await getData()
    const prefill = parseSubmitPrefill(await searchParams)

    return (
        <>
        <GlobalTopBar />
        <Container as="main" id="main-content">
            <div className="py-4 pb-[calc(4.5rem+env(safe-area-inset-bottom,0px))] sm:py-8 lg:pb-8 space-y-5 sm:space-y-6 max-w-3xl mx-auto">
                {/* 顶部面包屑与标题展板 */}
                <div className="relative overflow-hidden rounded-2xl border border-border/70 glass-surface subtle-mesh p-4 sm:p-7 shadow-xs">
                    {/* 可见面包屑 + BreadcrumbList JSON-LD 同源（Breadcrumbs 组件），
                        不再手写「返回首页 / 社区收录提案」无结构化数据的旧口径。 */}
                    <div className="mb-3">
                        <Breadcrumbs
                            items={[
                                { label: '首页', path: '/' },
                                { label: '网站投稿收录', path: '/submit' },
                            ]}
                        />
                    </div>
                    <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-foreground">
                        投稿收录优质网站
                    </h1>
                    <p className="text-xs sm:text-sm text-muted-foreground mt-1.5 leading-relaxed">
                        发掘并推荐卓越的开发者工具、AI 实验项目或设计灵感站点，审核通过后收录进站。
                    </p>
                </div>

                {/* 投稿表单（A11：从搜索零结果带词跳来时，标题/网址按预填规则带入） */}
                <SubmissionForm
                    categoryOptions={categoryOptions}
                    initialTitle={prefill.initialTitle}
                    initialUrl={prefill.initialUrl}
                />

                {/* 回执查询入口：匿名投稿人凭保存的查询凭据查状态 */}
                <SubmissionReceiptLookup />

                {/* 投稿说明 */}
                <div className="p-4 sm:p-6 rounded-2xl border border-border/60 bg-muted/20 space-y-3.5 text-xs shadow-2xs">
                    <h3 className="font-bold text-sm text-foreground flex items-center gap-2">
                        <ClipboardList className="w-4 h-4" aria-hidden="true" />
                        <span>投稿与审核规范</span>
                    </h3>
                    <ul className="space-y-2 text-muted-foreground leading-relaxed">
                        <li className="flex gap-2">
                            <span className="text-primary font-bold">•</span>
                            <span>请确保提交的网站内容合法、健康、有清晰的工程或实用价值</span>
                        </li>
                        <li className="flex gap-2">
                            <span className="text-primary font-bold">•</span>
                            <span>网站地址请填写完整的 URL（须包含 <code>https://</code> 协议前缀）</span>
                        </li>
                        <li className="flex gap-2">
                            <span className="text-primary font-bold">•</span>
                            <span>网站描述请简洁突出核心特色，避免堆砌无关营销词</span>
                        </li>
                        <li className="flex gap-2">
                            <span className="text-primary font-bold">•</span>
                            <span>投稿提交后进入审核队列，管理员审核通过后收录进站；未通过的不会公开展示</span>
                        </li>
                    </ul>
                </div>
            </div>
            <Footer />
        </Container>
        </>
    )
}
