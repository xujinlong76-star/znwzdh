/**
 * 热度数值展示（纯函数，客户端/服务端共用）。
 *
 * U-358：原在 `@/lib/server/brief`，与服务端取数（`lib/server/hub`，含内部凭据）
 * 同模块——客户端岛（今日中心简报条）直接 import 会把服务端取数层拖进首屏包。
 * 纯函数抽到这里，服务端页与客户端岛各自 import，行为逐字一致。
 */

/**
 * 热度数值展示：12345 → 1.2万；源站没给数值时返回 null（不编造）。
 *
 * 统一口径（58q8 ②）：
 *  - 空值：null/undefined/非有限/≤0 一律 null，与 API 侧 toHotValue
 *    「正数才有热度」同一口径，调用方据此不渲染热度位；
 *  - 万/亿两档同写法：一位小数、整数省小数点（1万 / 1.2万 / 1亿）；
 *  - 四舍五入跨档必须进位：9999.5 万写「1亿」而不是「10000万」，
 *    同量级永远同一种写法；
 *  - 万以下原样整数：小数截断（源站热度本就是整数，展示层不漏出
 *    源站没给过的小数位）。
 */
export function formatHotValue(value: number | null | undefined): string | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null
  const n = Math.trunc(value)
  if (n < 10_000) return String(n)
  // 整数十分位算术（不用浮点 toFixed）：万档十分位 = round(n/1000)，
  // 达到 100000（即 10000.0 万）时进位亿档，永不出现「10000万」。
  const wanTenths = Math.round(n / 1000)
  if (wanTenths < 100_000) return `${formatTenths(wanTenths)}万`
  return `${formatTenths(Math.round(n / 10_000_000))}亿`
}

/** 十分位整数 → 一位小数字符串（整数省小数点：20 → "2"，12 → "1.2"） */
function formatTenths(tenths: number): string {
  const whole = Math.trunc(tenths / 10)
  const frac = tenths % 10
  return frac === 0 ? String(whole) : `${whole}.${frac}`
}

/**
 * 热榜条目标签本地化（2026-12-18 人工测试 P2）：头条等源回英文枚举
 * （hot/new/refuteRumors），原样上屏用户看不懂。已知枚举映射中文；
 * 未知纯英文枚举不原样露出（宁可不标，不贴看不懂的机器词）；
 * 中文标签（沸/热/新）原样保留。
 */
const HOT_LABEL_ZH: Readonly<Record<string, string>> = {
  hot: '热',
  new: '新',
  boiling: '沸',
  explosive: '爆',
  recommend: '荐',
  refuterumors: '辟谣',
  refute_rumors: '辟谣',
  ad: '广告',
}

export function localizeHotLabel(label: string | null | undefined): string | null {
  const raw = (label ?? '').trim()
  if (!raw) return null
  const mapped = HOT_LABEL_ZH[raw.toLowerCase()]
  if (mapped) return mapped
  if (/^[A-Za-z][A-Za-z0-9_-]*$/.test(raw)) return null
  return raw
}
