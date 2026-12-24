'use client'

/**
 * 全网热榜源列本国优先客户端小岛（272 派单包定版 A：CSS order）。
 *
 * SSR 恒按载荷原序渲染（GLOBAL/SEO 序，公共载荷不随地区漂移），
 * 每列带 data-region-* 登记事实；本岛挂载后读国家偏好（INT-06
 * 子集：手选 localStorage > Cookie > GLOBAL，见 lib/brief-region-rank），
 * 按档位给每列设 style.order=tier*100+原序。DOM 节点不移动：
 * 223 stale <details> 展开态/状态徽标/min-h-11 零扰动，无 hydration
 * mismatch（首帧恒原序）。已知取舍：视觉序≠DOM/读屏/Tab 序——
 * 源列为并列信息块、无跨列操作流，可接受（272 §2.1）。
 *
 * GLOBAL/非法/读取失败/region 全缺席 → 不设任何 order，零闪动。
 * 不 IP 定位、不用语言推断、不发请求。无选择器 UI 前普通用户
 * 无处设置偏好，恒原序（可见性待 INT-07）。
 */
import { useEffect } from 'react'
import {
  BRIEF_COUNTRY_CHANGED_EVENT,
  BRIEF_COUNTRY_MANUAL_KEY,
  briefRegionOrders,
  parseBriefCountryCookie,
  parseBriefRegionDataset,
  resolveBriefCountryPreference,
} from '@/lib/brief-region-rank'

export default function BriefRegionOrder({ containerId }: { containerId: string }) {
  useEffect(() => {
    const container = document.getElementById(containerId)
    if (!container) return
    const columns = Array.from(
      container.querySelectorAll<HTMLElement>('[data-brief-source-column]'),
    )
    if (columns.length === 0) return

    const apply = () => {
      let manual: string | null = null
      let cookie: string | null = null
      try {
        manual = window.localStorage.getItem(BRIEF_COUNTRY_MANUAL_KEY)
      } catch {
        manual = null
      }
      try {
        cookie = parseBriefCountryCookie(document.cookie)
      } catch {
        cookie = null
      }
      const { country } = resolveBriefCountryPreference({ manual, cookie })
      const regions = columns.map((col) =>
        parseBriefRegionDataset(col.dataset.regionScope, col.dataset.regionCountries),
      )
      const orders = briefRegionOrders(regions, country)
      columns.forEach((col, index) => {
        if (orders === null) {
          col.style.removeProperty('order')
        } else {
          col.style.order = String(orders[index])
        }
      })
    }

    apply()
    window.addEventListener(BRIEF_COUNTRY_CHANGED_EVENT, apply)
    window.addEventListener('storage', apply)
    return () => {
      window.removeEventListener(BRIEF_COUNTRY_CHANGED_EVENT, apply)
      window.removeEventListener('storage', apply)
      columns.forEach((col) => col.style.removeProperty('order'))
    }
  }, [containerId])
  return null
}
