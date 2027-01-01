'use client'

/**
 * 对照页壳（Batch 4 Phase 1 第 2 项；U-7 对比去门槛）。
 *
 * 只做三件事：读 `searchParams.siteIds`、校验 2–4 个、懒加载对照表。
 * 对照表组件用 `next/dynamic` + `{ ssr: false }`（照抄
 * `app/favorites/page.tsx:124-150` 的范式），不进 `/compare` 首屏 chunk。
 * 取数与渲染全在 `components/compare-view.tsx`；元信息（noindex）在
 * `app/compare/layout.tsx`（客户端组件无法导出 metadata）。
 *
 * U-7：匿名不再进登录墙——任意访客勾选 2–4 个公开站点即可对比
 * （public 模式）；全部在本人收藏时接口回 favorites 模式，备注/迁移/
 * 价格数值与快照面板随之出现。快照面板只在 favorites 模式渲染
 * （模式由 CompareView 取数后回传），公开模式给一条登录引导说明
 * 登录后多什么，不拦路。
 */

import { Suspense, useState } from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import { useSearchParams } from 'next/navigation'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { Button } from '@/components/ui/button'
import { buildCompareHref, parseCompareSiteIdParams, validateCompareSiteIds, type CompareMode } from '@/lib/compare'
import { decodeCompareShareParam } from '@/lib/compare-shortlist'
import { CompareTray } from '@/components/compare-tray'

const CompareView = dynamic(
  () => import('@/components/compare-view').then((m) => m.CompareView),
  {
    ssr: false,
    loading: () => <p className="text-sm text-muted-foreground">正在加载对照表…</p>,
  },
)

/** 快照面板同款懒加载（Batch 4 Phase 2 P2-3）：保存/历史/diff，不进首屏 chunk。 */
const SnapshotPanel = dynamic(
  () => import('@/components/snapshot-panel').then((m) => m.SnapshotPanel),
  {
    ssr: false,
    loading: () => <p className="text-sm text-muted-foreground">正在加载快照面板…</p>,
  },
)

function CompareHeader() {
  return (
    <header className="space-y-1">
      <h1 className="text-xl sm:text-2xl font-bold text-foreground">横向对比</h1>
      <p className="text-xs sm:text-sm leading-relaxed text-muted-foreground">
        并排对照 2–4 个站点：只比能验证的真实字段，每个格子带来源与日期，缺失写“暂无”；不排名、不打分。登录并收藏后还能对照备注、迁移成本与价格数值。
      </p>
    </header>
  )
}

function ComparePageBody() {
  const searchParams = useSearchParams()
  // 分享链接走 ?list=v1.<编码>（打开还原对比）；损坏/超限诚实报错，
  // 重复/空白清洗带 warnings 明示。旧 ?siteIds= 链接继续兼容。
  const listParam = searchParams.get('list')
  const decodedShare = listParam !== null ? decodeCompareShareParam(listParam) : null
  const siteIds = decodedShare?.ok
    ? decodedShare.siteIds
    : parseCompareSiteIdParams(searchParams.getAll('siteIds'))
  const validated =
    decodedShare && !decodedShare.ok
      ? { ok: false as const, error: decodedShare.error }
      : validateCompareSiteIds(siteIds)
  const shareWarnings = decodedShare?.ok ? decodedShare.warnings : []
  // U-7：模式由接口决定（全部在本人收藏 → favorites），取数后回传；
  // 快照面板与登录引导按模式二选一渲染。
  const [mode, setMode] = useState<CompareMode | null>(null)

  if (!validated.ok) {
    return (
      <Container as="main" id="main-content">
        <div className="py-6 sm:py-10 max-w-6xl mx-auto space-y-6">
          <CompareHeader />

          <div className="rounded-xl border border-border/70 bg-card p-5 space-y-3">
            <p className="text-sm font-semibold text-foreground">还不能开始对比</p>
            <p className="text-sm leading-relaxed text-muted-foreground">{validated.error}</p>
            <p className="text-sm leading-relaxed text-muted-foreground">
              在目录或站点详情页点「对比」勾选 2–4 个站点即可开始，不用登录；勾选会保存在本机，跨页不丢。
            </p>
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm" className="min-h-11 text-xs">
                <Link href="/sites">去目录勾选 2–4 个站点</Link>
              </Button>
              <Button asChild size="sm" variant="outline" className="min-h-11 text-xs">
                <Link href="/favorites">去收藏夹勾选 2–4 个站点</Link>
              </Button>
            </div>
            {/* 空态枢纽出口（#844）：还没勾选时先去平替/场景找候选，
                再回来对比；此前空态只有目录/收藏夹两按钮。 */}
            <nav aria-label="对比候选发现" className="border-t border-border/60 pt-3">
              <ul className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
                <li><Link href="/similar" className="text-primary underline-offset-4 hover:underline">先找平替候选，再回来对比</Link></li>
                <li><Link href="/scenes" className="text-primary underline-offset-4 hover:underline">按场景选工具，再回来对比</Link></li>
              </ul>
            </nav>
          </div>
        </div>
        <CompareTray />
        <Footer />
      </Container>
    )
  }

  const callbackUrl = encodeURIComponent(buildCompareHref(validated.siteIds))

  return (
    <Container as="main" id="main-content">
      <div className="py-6 sm:py-10 max-w-6xl mx-auto space-y-6">
        <CompareHeader />

        {shareWarnings.length > 0 ? (
          <div role="status" className="rounded-xl border border-border/70 bg-card p-4 space-y-1">
            {shareWarnings.map((warning, index) => (
              <p key={`${index}-${warning}`} className="text-xs leading-relaxed text-muted-foreground">
                {warning}
              </p>
            ))}
          </div>
        ) : null}

        <CompareView siteIds={validated.siteIds} onModeChange={setMode} />
        {mode === 'favorites' ? (
          <SnapshotPanel siteIds={validated.siteIds} />
        ) : mode === 'public' ? (
          <div className="rounded-xl border border-border/70 bg-card p-5 space-y-3">
            <p className="text-sm font-semibold text-foreground">登录后还能多看三样</p>
            <p className="text-sm leading-relaxed text-muted-foreground">
              把这些站点加入收藏后，对比表会多出你的备注与迁移成本、可以填写价格数值，并能把这次对比保存成快照。公开对比不用登录，刚才看到的都是真实公开数据。
            </p>
            <div>
              <Button asChild size="sm" variant="outline" className="min-h-11 text-xs">
                <Link href={`/auth/signin?callbackUrl=${callbackUrl}`} rel="nofollow">去登录</Link>
              </Button>
            </div>
          </div>
        ) : null}
      </div>
      <CompareTray />
      <Footer />
    </Container>
  )
}

export default function ComparePage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted-foreground px-4 py-6">正在加载对照页…</p>}>
      <ComparePageBody />
    </Suspense>
  )
}
