/**
 * 首页与速览通用的客户端决策属性推导与 4 维避坑筛选纯函数（P0-B）。
 *
 * 零外部依赖、零服务端额外载荷：直接复用 NavigationSubItem 上已有的
 * href / title / description / tags / health / liveMetrics，
 * 结合阿里云国内实测探活信号（health.ok）提供 4 项真实决策维度：
 *   - cnDirect: 国内直连可达
 *   - freeOrOpen: 开源或免费可用
 *   - noLogin: 免登录 / 即开即用
 *   - zhNative: 原生中文
 */
import type { NavigationSubItem } from '@/types/navigation'
import { isProxyRequiredSite } from '@/lib/proxy-site-rules'

export type DecisionFilterKey = 'cnDirect' | 'freeOrOpen' | 'noLogin' | 'zhNative'

export interface DecisionFilterState {
  cnDirect: boolean
  freeOrOpen: boolean
  noLogin: boolean
  zhNative: boolean
}

export const EMPTY_DECISION_FILTERS: DecisionFilterState = {
  cnDirect: false,
  freeOrOpen: false,
  noLogin: false,
  zhNative: false,
}

/** 首页内容区快筛胶囊（国内直连已升级为顶栏全局开关 NetworkModeToggle，此处仅保留 3 颗内容筛选不重复） */
export const DECISION_FILTER_OPTIONS: ReadonlyArray<{
  key: DecisionFilterKey
  label: string
  shortLabel: string
  hint: string
}> = [
  { key: 'freeOrOpen', label: '开源/免费', shortLabel: '开源/免费', hint: '开源项目或提供免费可用的核心功能' },
  { key: 'noLogin', label: '免登录即用', shortLabel: '免登录', hint: '打开即可直接使用，无需强制注册账号' },
  { key: 'zhNative', label: '原生中文', shortLabel: '中文', hint: '原生中文界面或提供完整中文文档' },
]

export interface SiteDecisionProfile {
  cnDirect: boolean
  isOpenSource: boolean
  freeOrOpen: boolean
  noLogin: boolean
  zhNative: boolean
  pricingLabel: '开源' | '免费' | '免费版' | '付费' | null
}

const OVERSEAS_BLOCKED = new Set([
  'openai.com', 'chatgpt.com', 'claude.ai', 'anthropic.com', 'gemini.google.com', 'google.com',
  'youtube.com', 'youtu.be', 'x.com', 'twitter.com', 'reddit.com', 'facebook.com', 'instagram.com',
  'discord.com', 'telegram.org', 't.me', 'midjourney.com', 'perplexity.ai', 'poe.com',
  'huggingface.co', 'medium.com', 'wikipedia.org', 'notion.so', 'vimeo.com', 'twitch.tv',
  'pinterest.com', 'dropbox.com', 'whatsapp.com', 'quora.com', 'tiktok.com', 'soundcloud.com',
])

const KNOWN_CN_DIRECT = new Set([
  'baidu.com', 'aliyun.com', 'alibabacloud.com', 'tencent.com', 'cloud.tencent.com', 'qq.com',
  'bilibili.com', 'zhihu.com', 'juejin.cn', 'csdn.net', 'gitee.com', 'oschina.net', 'cnblogs.com',
  'deepseek.com', 'moonshot.cn', 'kimi.moonshot.cn', 'doubao.com', 'tongyi.aliyun.com', 'qwen.ai',
  'bigmodel.cn', 'chatglm.cn', 'zhipuai.cn', 'coze.cn', 'feishu.cn', 'dingtalk.com', 'wps.cn',
  'kdocs.cn', 'modelscope.cn', 'siliconflow.cn', 'volcengine.com', 'huaweicloud.com', 'jd.com',
  'taobao.com', '163.com', 'sina.com.cn', 'sohu.com', 'weibo.com', 'xiaohongshu.com', 'douyin.com',
  'yuque.com', 'processon.com', 'lanhuapp.com', 'mastergo.com', 'js.design', 'gaoding.com',
])

function extractHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '').toLowerCase()
  } catch {
    return ''
  }
}

function registrableDomain(host: string): string {
  const parts = host.split('.').filter(Boolean)
  if (parts.length <= 2) return host
  const tail = parts.slice(-2).join('.')
  if (/^(com|org|net|gov|edu|co)\.(cn|uk|jp|hk|tw|au|sg)$/i.test(tail) && parts.length >= 3) {
    return parts.slice(-3).join('.')
  }
  return tail
}

type SiteDecisionInput = Pick<NavigationSubItem, 'title' | 'href' | 'description' | 'tags' | 'health' | 'liveMetrics'>

export function deriveSiteDecision(item: SiteDecisionInput): SiteDecisionProfile {
  const host = extractHost(item.href || '')
  const reg = registrableDomain(host)
  const tags = item.tags ?? []
  const tagsLower = new Set(tags.map((t) => t.trim().toLowerCase()))
  const blob = `${item.title || ''} ${item.description || ''} ${tags.join(' ')}`

  const isGithubLike =
    reg === 'github.com' || reg === 'gitlab.com' || reg === 'gitee.com' || reg === 'codeberg.org' || reg === 'huggingface.co'
  const isOpenSource =
    Boolean(item.liveMetrics?.openSource) ||
    isGithubLike ||
    tagsLower.has('开源') ||
    tagsLower.has('open-source') ||
    /(开源|open[\s-]?source|mit\s*协议|apache[\s-]?2|自托管|self[\s-]?host|本地部署)/i.test(blob)

  let pricingLabel: SiteDecisionProfile['pricingLabel'] = null
  if (isOpenSource) {
    pricingLabel = '开源'
  } else if (
    tagsLower.has('免费') ||
    /(完全免费|纯免费|永久免费|免费在线|免费工具|免费使用|免费生成|公益|零成本)/.test(blob) ||
    /\.(gov|edu)\.cn$/i.test(host)
  ) {
    pricingLabel = '免费'
  } else if (/(freemium|免费增值|免费额度|免费版|免费试用|按量计费)/i.test(blob)) {
    pricingLabel = '免费版'
  } else if (/(付费|收费|订阅制|企业版|按年付|买断)/i.test(blob)) {
    pricingLabel = '付费'
  }

  const freeOrOpen = isOpenSource || pricingLabel === '免费'

  const isCnTld = /\.(cn|com\.cn|org\.cn|net\.cn|gov\.cn|edu\.cn)$/i.test(host)
  const isKnownCn = KNOWN_CN_DIRECT.has(host) || KNOWN_CN_DIRECT.has(reg)
  // 统一复用三层防误杀引擎：不把 403/SSL/政企 WAF 站误判为海外受限
  const cnDirect = !isProxyRequiredSite({ id: '', title: item.title, href: item.href, description: item.description, tags: item.tags })

  const noLogin =
    tagsLower.has('免登录') ||
    tagsLower.has('即开即用') ||
    /(免登录|无需登录|无需注册|免注册|即开即用|开箱即用|打开即用|格式化|转换器|计算器|在线压缩)/.test(blob)

  const zhNative =
    isCnTld ||
    isKnownCn ||
    /[\u4e00-\u9fa5]/.test(item.title || '') ||
    /(原生中文|中文界面|中文支持|国产|简体中文|中文文档)/.test(blob)

  return { cnDirect, isOpenSource, freeOrOpen, noLogin, zhNative, pricingLabel }
}

export function hasActiveDecisionFilter(filters: DecisionFilterState): boolean {
  return filters.cnDirect || filters.freeOrOpen || filters.noLogin || filters.zhNative
}

export function matchesDecisionFilters(item: SiteDecisionInput, filters: DecisionFilterState): boolean {
  if (!hasActiveDecisionFilter(filters)) return true
  const d = deriveSiteDecision(item)
  if (filters.cnDirect && !d.cnDirect) return false
  if (filters.freeOrOpen && !d.freeOrOpen) return false
  if (filters.noLogin && !d.noLogin) return false
  if (filters.zhNative && !d.zhNative) return false
  return true
}

/**
 * 供卡片展示的单枚精简决策徽标（克制不堆叠，最多 1 枚高价值真相标）。
 */
export function compactDecisionBadge(item: SiteDecisionInput): {
  label: string
  title: string
  tone: 'success' | 'info' | 'muted'
} | null {
  const d = deriveSiteDecision(item)
  if (d.isOpenSource && d.cnDirect) {
    return { label: '开源·直连', title: '开源项目，且国内可直连访问', tone: 'success' }
  }
  if (d.isOpenSource) {
    return { label: '开源', title: '开源项目 / 可自托管', tone: 'success' }
  }
  if (d.noLogin && d.cnDirect) {
    return { label: '直连·免登', title: '国内直连且免登录即开即用', tone: 'info' }
  }
  if (d.pricingLabel === '免费' && d.cnDirect) {
    return { label: '直连·免费', title: '国内直连且免费可用', tone: 'success' }
  }
  if (d.pricingLabel === '付费' && !d.cnDirect) {
    return { label: '需海外·付费', title: '需海外网络访问，付费产品', tone: 'muted' }
  }
  if (!d.cnDirect) {
    return { label: '需海外', title: '需海外网络访问，可在顶栏「筛选」切换仅国内直连自动隐藏', tone: 'muted' }
  }
  return null
}
