import type { Metadata } from 'next'
import Link from 'next/link'
import { cacheLife } from 'next/cache'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { JsonLd } from '@/components/json-ld'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { absUrl } from '@/lib/seo/json-ld'
import { pageShareMetadata } from '@/lib/seo/metadata'
import {
  CN_DIRECT_PATH,
  COMMERCIAL_USE_LABELS,
  cnDirectDescription,
  cnDirectDirectAnswer,
  cnDirectTitle,
  selectCnDirect,
  startingPriceLabel,
  verifiedText,
  type CnDirectSelection,
} from '@/lib/cn-direct'
import {
  CN_AVAILABILITY_TTL_DAYS,
  CN_FACT_TTL_DAYS,
  type CnDirectSnapshotEntry,
} from '@/lib/cn-direct-snapshot'

/**
 * 「国内直连 / 国内可用」承接页（/cn-direct，服务端渲染，SEO B 线）。
 *
 * 价值门（2026-12-17 拍板留痕见 docs/strategy/seo-cn-direct-landing-20261217.md）：
 * tool-facts 30 条中 10 条 cnAvailability=direct 且证据齐全（官网一手来源 +
 * 核验日期 + 证据范围 note），另有价格/免费额度/商用等已核验字段可撑
 * 独有内容，不是把目录换个标题的薄页。旧部署的 /topic 国内直连页在
 * main 无此路由，本页不照抄旧页，数据只认 tool-facts 快照。
 *
 * 红线：
 * - 只列证据齐全且未过 TTL 的 direct 条目，逐条标核验日期与证据范围；
 * - pending（官网未声明）单独成区明示口径，绝不写成「不能用」；
 * - 新鲜 direct 低于收录门槛自动 noindex（lib/cn-direct.ts），
 *   sitemap 同步摘除，证据过期不硬撑收录；
 * - 结构化数据只写 ItemList，不写评分（站内无评价体系）。
 */

// Cache Components：选择结果按小时缓存，TTL 过期降级最迟 1 小时内生效，
// 不把构建时刻的「新鲜」结论钉死到下次部署。判定时刻 now 必须在缓存内
// 取并透传呈现层：缓存外读 new Date() 会触发预渲染 unstable value 构建失败。
async function loadSelection(): Promise<{ selection: CnDirectSelection; nowIso: string }> {
  'use cache'
  cacheLife({ stale: 3600, revalidate: 3600, expire: 86400 })
  const now = new Date()
  return { selection: selectCnDirect(undefined, now), nowIso: now.toISOString() }
}

export async function generateMetadata(): Promise<Metadata> {
  const { selection } = await loadSelection()
  const title = cnDirectTitle(selection)
  const description = cnDirectDescription(selection)
  return {
    title,
    description,
    alternates: { canonical: CN_DIRECT_PATH },
    ...(selection.indexable
      ? await pageShareMetadata({ url: CN_DIRECT_PATH, title, description })
      : { robots: { index: false, follow: true } }),
  }
}

function FactRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2 text-sm leading-relaxed">
      <dt className="shrink-0 font-medium text-foreground">{label}</dt>
      <dd className="min-w-0 text-muted-foreground">{children}</dd>
    </div>
  )
}

function DirectCard({ entry, now }: { entry: CnDirectSnapshotEntry; now: Date }) {
  const cn = entry.cnAvailability
  const pricing = verifiedText(entry.pricingModel, CN_FACT_TTL_DAYS.pricingModel, now)
  const free = verifiedText(entry.freeQuota, CN_FACT_TTL_DAYS.freeQuota, now)
  const price = startingPriceLabel(entry, now)
  const commercial = verifiedText(entry.commercialUse, CN_FACT_TTL_DAYS.commercialUse, now)
  const chinese = verifiedText(entry.chineseSupport, CN_FACT_TTL_DAYS.chineseSupport, now)
  return (
    <article className="rounded-2xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="text-lg font-bold text-foreground">{entry.name}</h3>
        <span className="text-sm text-muted-foreground">{entry.key}</span>
        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary">
          国内可用（已核验）
        </span>
      </div>
      <dl className="mt-3 space-y-1.5">
        <FactRow label="证据范围">{cn.note}</FactRow>
        <FactRow label="核验日期">
          {cn.verifiedAt}
          {cn.sourceUrl ? (
            <>
              {' · '}
              <a
                href={cn.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline"
              >
                官网证据原文
              </a>
            </>
          ) : null}
        </FactRow>
        {pricing ? <FactRow label="付费模式">{pricing.value}</FactRow> : null}
        {free ? <FactRow label="免费额度">{free.value}</FactRow> : null}
        {price ? <FactRow label="起步价">{price}</FactRow> : null}
        {commercial ? (
          <FactRow label="商用">
            {COMMERCIAL_USE_LABELS[commercial.value] ?? commercial.value}
            {commercial.note ? `。${commercial.note}` : ''}
          </FactRow>
        ) : null}
        {chinese ? <FactRow label="中文支持">{chinese.value}</FactRow> : null}
      </dl>
      <div className="mt-4 flex flex-wrap gap-2 text-sm">
        <Link
          href={`/search?q=${encodeURIComponent(entry.name)}`}
          className="inline-flex min-h-9 items-center rounded-xl border border-border px-3 font-medium text-foreground transition-colors hover:bg-muted"
        >
          站内查看 {entry.name}
        </Link>
        <Link
          href="/compare"
          className="inline-flex min-h-9 items-center rounded-xl border border-border px-3 font-medium text-foreground transition-colors hover:bg-muted"
        >
          和其他工具对比
        </Link>
      </div>
    </article>
  )
}

export default async function CnDirectPage() {
  const { selection, nowIso } = await loadSelection()
  const now = new Date(nowIso)
  const origin = configuredSiteOrigin()

  return (
    <Container as="main" id="main-content">
      <div className="space-y-8 py-4 sm:py-8">
        <Breadcrumbs
          jsonLd={selection.indexable}
          items={[
            { label: '首页', path: '/' },
            { label: '国内直连 AI 工具', path: CN_DIRECT_PATH },
          ]}
        />
        {origin && selection.indexable ? (
          <JsonLd
            data={{
              '@context': 'https://schema.org',
              '@type': 'ItemList',
              name: cnDirectTitle(selection),
              description: cnDirectDescription(selection),
              url: absUrl(origin, CN_DIRECT_PATH),
              numberOfItems: selection.direct.length,
              itemListElement: selection.direct.map((entry, i) => ({
                '@type': 'ListItem',
                position: i + 1,
                name: entry.name,
                url: `https://${entry.key}`,
              })),
            }}
          />
        ) : null}

        <header className="space-y-3">
          <h1 className="text-2xl font-bold text-foreground sm:text-3xl">
            国内直连 AI 工具：已核验清单
          </h1>
          {/* 首段直答：结论、名单与口径边界同段，SSR 直出 */}
          <p className="max-w-3xl text-base leading-relaxed text-muted-foreground">
            {cnDirectDirectAnswer(selection)}
          </p>
        </header>

        {selection.indexable ? (
          <section aria-label="已核验国内可用工具" className="space-y-4">
            <h2 className="text-xl font-bold text-foreground">
              已确认国内可用的 {selection.direct.length} 款
            </h2>
            <div className="grid gap-4 lg:grid-cols-2">
              {selection.direct.map((entry) => (
                <DirectCard key={entry.key} entry={entry} now={now} />
              ))}
            </div>
          </section>
        ) : null}

        <section aria-label="判定方法" className="max-w-3xl space-y-3">
          <h2 className="text-xl font-bold text-foreground">我们怎么判定「国内可用」</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            只认官网一手证据，且证据要能指回原文：其一，中国区应用商店可下载（提供者为国内主体、
            人民币标价或内购）；其二，国内站以人民币销售会员或积分；其三，服务协议写明国内主体、
            适用中国法律或素材许可限中国大陆；其四，官网定价页点名国内地域（如 China (Beijing)）。
            每条结论都标注核验日期与证据范围，范围之外的事不推导——比如应用商店可下载，
            不等于网页版功能完整；协议适用中国法律，不等于大陆以外也能用。
          </p>
          <p className="text-sm leading-relaxed text-muted-foreground">
            以下都不算证据：网页在境外能打开、界面有中文、第三方榜单说「国内可用」、
            境外单点探活成功。首页可达不等于可注册、可支付。国际站与国内站是两个入口时
            分开核验、分开标注，账号与价格口径不混用——例如海螺 AI 国际站与国内版、
            CapCut 国际版与剪映国内版，在本站都是不同条目。
          </p>
          <p className="text-sm leading-relaxed text-muted-foreground">
            核验结论有保鲜期：国内可用性字段 {CN_AVAILABILITY_TTL_DAYS} 天过期，
            过期条目自动从清单降级为待复核，不拿旧结论撑页面。
            {selection.staleDirect.length > 0
              ? `当前有 ${selection.staleDirect.length} 条已过期等待复核，未列入上方清单。`
              : ''}
          </p>
        </section>

        {selection.pending.length > 0 ? (
          <section aria-label="官网未声明可用地区的工具" className="max-w-3xl space-y-3">
            <h2 className="text-xl font-bold text-foreground">
              官网未声明可用地区的 {selection.pending.length} 款（不推断）
            </h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              下面这些工具在已核验样本内，但官网没有声明可用地区清单。
              「未声明」只代表证据不足，不代表国内不能用，也不代表能直连——
              使用前请以官网注册与支付页面实际结果为准。本站不会为了凑清单
              把它们写成「国内可用」，也不会为了吓人写成「国内不可用」。
            </p>
            <ul className="flex flex-wrap gap-2">
              {selection.pending.map((entry) => (
                <li
                  key={entry.key}
                  className="rounded-full border border-border px-3 py-1 text-sm text-muted-foreground"
                  title={entry.cnAvailability.note ?? undefined}
                >
                  {entry.name}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section aria-label="常见问题" className="max-w-3xl space-y-4">
          <h2 className="text-xl font-bold text-foreground">常见问题</h2>
          <div className="space-y-3 text-sm leading-relaxed text-muted-foreground">
            <div>
              <h3 className="font-semibold text-foreground">「国内可用」和「国内直连」是一回事吗？</h3>
              <p>
                本页用「国内可用（已核验）」指有官网证据证明国内用户可通过官方渠道获取与使用，
                证据范围逐条标注。它不承诺任何网络环境下都畅通，也不等同于所有功能、
                所有端都可用——具体以每条的证据范围为准。
              </p>
            </div>
            <div>
              <h3 className="font-semibold text-foreground">为什么清单只有这几款？</h3>
              <p>
                因为只列逐条核验过官网证据的。当前核验样本是 {selection.total} 款 AI 创作工具，
                样本外还有很多工具未核验，未列入不等于不可用。核验扩容后本页会自动更新，
                过期条目会自动降级。
              </p>
            </div>
            <div>
              <h3 className="font-semibold text-foreground">价格和免费额度准吗？</h3>
              <p>
                卡片上的付费模式、免费额度与起步价同样来自官网核验并标注口径
                （活动价会明示），但价格随时会变，下单前请以官网结算页为准。
              </p>
            </div>
          </div>
        </section>

        <nav aria-label="相关入口" className="flex flex-wrap gap-2 text-sm">
          <Link
            href="/scenes"
            className="inline-flex min-h-9 items-center rounded-xl border border-border px-3 font-medium text-foreground transition-colors hover:bg-muted"
          >
            按场景找工具流程
          </Link>
          <Link
            href="/compare"
            className="inline-flex min-h-9 items-center rounded-xl border border-border px-3 font-medium text-foreground transition-colors hover:bg-muted"
          >
            工具对比
          </Link>
          <Link
            href="/sites"
            className="inline-flex min-h-9 items-center rounded-xl border border-border px-3 font-medium text-foreground transition-colors hover:bg-muted"
          >
            站点目录
          </Link>
          <Link
            href="/"
            className="inline-flex min-h-9 items-center rounded-xl border border-border px-3 font-medium text-foreground transition-colors hover:bg-muted"
          >
            回首页 AI 找站
          </Link>
        </nav>
      </div>
      <Footer />
    </Container>
  )
}
