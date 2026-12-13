import type { Metadata } from 'next'
import { WeatherPage } from './weather-page'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { HUB_KEYWORDS } from '@/lib/seo/keywords'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { breadcrumbLd } from '@/lib/seo/json-ld'
import { JsonLd } from '@/components/json-ld'

/**
 * 独立天气页（`/weather`）。
 *
 * 挂件放不下 24 小时逐小时与 7 日详情，这一页承载它们：城市搜索、实况大卡、
 * 逐小时 24 小时横向条、7 日预报列表、空气质量卡、数据来源与预警免责文字。
 * 数据由客户端调服务端 /api/weather 取（服务端代理 Open-Meteo），首屏骨架先出。
 */
export async function generateMetadata(): Promise<Metadata> {
  const title = '实时天气与 7 日预报'
  const description = '实时天气、24 小时逐小时预报、7 日预报与空气质量查询，数据来自 Open-Meteo。'
  return {
    title: title,
    description: description,
    keywords: HUB_KEYWORDS.weather,
    alternates: { canonical: '/weather' },
    ...(await pageShareMetadata({ url: '/weather', title, description })),
  }
}

// 天气路由页：渲染天气视图与面包屑结构化数据。
export default function WeatherRoutePage() {
  const origin = configuredSiteOrigin()
  return (
    <>
      {origin ? (
        <JsonLd
          data={breadcrumbLd(origin, [
            { label: '首页', path: '/' },
            { label: '天气', path: '/weather' },
          ])}
        />
      ) : null}
      <WeatherPage />
    </>
  )
}
