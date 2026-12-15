/**
 * 服务端专用的 /similar 降级解析辅助函数（绝不打包进浏览器客户端 JS）。
 */
import type { HubSimilarAppliedConstraints, HubSimilarDecisionAttributes, HubSimilarPricingTier, HubSimilarScenarioGroup } from '@/lib/navhub-api/similar';
import type { HubSite } from '@/lib/navhub-api/types';
import { stripHtmlTags } from '../html-text';

const GENERIC_ROOT_PATH_RE =
  /^\/(?:(?:zh|en|cn|jp|ja|ko|tw|hk|zh-cn|zh-hans|zh-hant|en-us|home|index(?:\.html?)?)?\/?)?$/i

/**
 * 把目标站链接规范化为「去 www 的主机 + 去后缀/尾斜杠的小写路径」作相似推荐匹配键。
 * @param rawUrl 原始链接（可缺协议）
 * @returns 规范化后的主机+路径键；空值或通用根路径只返回主机
 */
export function normalizeTargetPathKey(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim()
  if (!trimmed) return ''
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    const u = new URL(withProto)
    const host = u.hostname.toLowerCase().replace(/^www\./, '')
    const path = (u.pathname || '/')
      .toLowerCase()
      .replace(/\.(html?|php|aspx?)$/i, '')
      .replace(/\/+$/, '')
    if (!path || GENERIC_ROOT_PATH_RE.test(`${path}/`)) return host
    return `${host}${path}`
  } catch {
    return trimmed.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[?#]/)[0] || ''
  }
}

const OVERSEAS_RESTRICTED_DOMAINS = new Set([
  'chatgpt.com', 'openai.com', 'claude.ai', 'anthropic.com', 'x.ai', 'grok.com',
  'google.com', 'youtube.com', 'twitter.com', 'x.com', 'facebook.com', 'instagram.com',
  'reddit.com', 'medium.com', 'discord.com', 'telegram.org', 't.me', 'perplexity.ai',
  'midjourney.com', 'poe.com', 'vimeo.com', 'twitch.tv', 'wikipedia.org', 'nytimes.com',
  'pinterest.com', 'whatsapp.com', 'line.me', 'quora.com', 'substack.com',
  'huggingface.co', 'colab.research.google.com', 'notebooklm.google.com',
])

const CN_DIRECT_DOMAINS = new Set([
  'baidu.com', 'aliyun.com', 'alibabagroup.com', 'taobao.com', 'tmall.com', '1688.com',
  'qq.com', 'tencent.com', 'weixin.qq.com', 'feishu.cn', 'bytedance.com', 'doubao.com',
  'volcengine.com', 'zhihu.com', 'bilibili.com', 'douban.com', 'weibo.com', 'xiaohongshu.com',
  '163.com', '126.com', 'jd.com', 'huawei.com', 'huaweicloud.com', 'xiaomi.com',
  'gitee.com', 'juejin.cn', 'csdn.net', 'cnblogs.com', 'oschina.net', 'segmentfault.com',
  'deepseek.com', 'moonshot.cn', 'zhipuai.cn', 'bigmodel.cn', 'minimax.chat', 'hailuoai.com',
  'wps.cn', 'wps.com', 'dingtalk.com', 'yuque.com', 'shimo.im', 'wolai.com', 'flowus.cn',
  'trae.cn', 'siliconflow.cn', 'modelscope.cn', 'baichuan-ai.com', 'stepfun.com',
  'xfyun.cn', 'iflytek.com', 'youdao.com', 'kdocs.cn', 'processon.com', 'modao.cc',
  'mastergo.com', 'js.design', 'pixso.cn', 'gaoding.com', 'chuangkit.com', 'zcool.com.cn',
  'huaban.com', 'meitu.com', 'iqiyi.com', 'youku.com', 'mgtv.com', 'cctv.com',
  'kaoyan.com', 'icourse163.org', 'xuetangx.com', 'cnki.net', 'wanfangdata.com.cn',
])

// 安全取链接的主机部分（去 www、小写）；解析失败返回空串
function safeHostOnly(rawUrl: string): string {
  try {
    return new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`).hostname
      .toLowerCase()
      .replace(/^www\./, '')
  } catch {
    return ''
  }
}

// 取注册域名：一般取最后两段，com.cn 等双段后缀国家域取最后三段
function safeRegDomain(host: string): string {
  const parts = host.split('.').filter(Boolean)
  if (parts.length <= 2) return host
  const lastTwo = parts.slice(-2).join('.')
  if (/^(com|org|net|gov|edu|ac)\.(cn|uk|jp|au|hk|tw)$/i.test(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.')
  }
  return lastTwo
}

/**
 * 从站点元数据推导相似推荐的决策属性：国内直连、价格档、免登录、原生中文与是否热门。
 * @param site 目标站点（含链接、标题、描述、标签、价格面与健康指标）
 * @param isOpenSourceHint 调用方给定的开源提示
 * @returns 决策属性（国内直连、价格档、免登录、原生中文、热门）
 */
export function deriveServerDecisionAttributes(site: HubSite, isOpenSourceHint?: boolean): HubSimilarDecisionAttributes {
  const host = safeHostOnly(site.url)
  const regDomain = safeRegDomain(host)
  const tagsLower = (site.tags ?? []).map((t) => t.trim().toLowerCase())
  const textBlob = `${site.title ?? ''} ${site.description ?? ''} ${(site.tags ?? []).join(' ')}`
  const pricingFacets = (site.facets?.pricing ?? []).map((v) => String(v).toLowerCase())
  const isOs =
    Boolean(isOpenSourceHint) ||
    Boolean(site.liveMetrics?.openSource) ||
    pricingFacets.some((v) => v.includes('open')) ||
    tagsLower.some((t) => t === '开源' || t === 'open-source' || t === 'self-hosted' || t === '自托管')

  let pricing: HubSimilarPricingTier = 'unknown'
  if (isOs) pricing = 'open-source'
  else if (pricingFacets.includes('free') || /(完全免费|纯免费|永久免费|免费工具|免费使用)/.test(textBlob) || tagsLower.includes('免费')) {
    pricing = 'free'
  } else if (pricingFacets.includes('freemium') || /(免费增值|免费额度|免费版|分层|按量计费)/.test(textBlob)) {
    pricing = 'freemium'
  } else if (pricingFacets.includes('paid') || /(付费|订阅制|收费|按年付|企业版)/.test(textBlob)) {
    pricing = 'paid'
  }

  const isOverseasBlocked = OVERSEAS_RESTRICTED_DOMAINS.has(host) || OVERSEAS_RESTRICTED_DOMAINS.has(regDomain)
  const isCnTld = /\.(cn|com\.cn|org\.cn|net\.cn|gov\.cn|edu\.cn)$/i.test(host)
  const isKnownCn = CN_DIRECT_DOMAINS.has(host) || CN_DIRECT_DOMAINS.has(regDomain)
  const hasCnDirectCue = /(国内直连|国内可用|国产|中国大陆|国内镜像|直连)/.test(textBlob)
  const hasOverseasCue = /(需海外|需要代理|科学上网|仅限海外|国内无法直连)/.test(textBlob)
  const cnDirect =
    !isOverseasBlocked &&
    !hasOverseasCue &&
    (isCnTld ||
      isKnownCn ||
      hasCnDirectCue ||
      (site.health?.ok === true && typeof site.health.latencyMs === 'number' && site.health.latencyMs > 0 && site.health.latencyMs <= 900))

  const noLogin =
    /(免登录|无需登录|无需注册|免注册|即开即用|开箱即用|打开即用|零门槛)/.test(textBlob) ||
    tagsLower.some((t) => t === '免登录' || t === '即开即用')

  const zhNative =
    isCnTld ||
    isKnownCn ||
    /[\u4e00-\u9fa5]/.test(site.title ?? '') ||
    /(原生中文|中文界面|中文支持|国产|简体中文)/.test(textBlob)

  const isTrending = Number(site.trendScore ?? 0) >= 1.5
  return { cnDirect, pricing, noLogin, zhNative, isTrending }
}

/**
 * 按类目与站点文本把相似推荐场景分到电商、影音、云与企业服务、AI 与开发、效率工具五组。
 * @param site 目标站点
 * @param categoryName 类目名
 * @param parentCategoryName 父类目名
 * @returns 场景分组（不含 featured 组）
 */
export function classifyServerScenario(
  site: HubSite,
  categoryName: string | null,
  parentCategoryName: string | null,
): Exclude<HubSimilarScenarioGroup, 'featured'> {
  const hay = `${parentCategoryName ?? ''} ${categoryName ?? ''} ${site.title ?? ''} ${(site.tags ?? []).join(' ')}`.toLowerCase()
  if (/(电商|跨境|购物|amazon|shopify|temu|ebay|aliexpress|淘宝|京东|拼多多|选品|外贸|独立站|零售)/.test(hay)) {
    return 'commerce'
  }
  if (/(影音|视频|影视|电影|剧集|音乐|播客|动漫|游戏|短剧|直播|流媒体|apple tv|netflix|youtube|bilibili|douban|娱乐)/.test(hay)) {
    return 'media'
  }
  if (/(云计算|云与运维|后端云|商业智能|bi|数据分析|金融|财经|企业服务|crm|erp|saas|服务器|devops|aws|aliyun|cloud\.baidu|sugar bi)/.test(hay)) {
    return 'cloud-biz'
  }
  if (/(ai|人工智能|大模型|编程|开发|前端|代码|ide|github|cursor|chatgpt|claude|开源|算法|机器学习|开发者)/.test(hay)) {
    return 'ai-dev'
  }
  return 'productivity'
}

/**
 * 解析「类似 X 的免费/开源/国内直连平替」这类带约束的查询：抽出基准词与约束标签。
 * @param rawQuery 原始查询
 * @returns 约束集合（基准词与各约束开关）；太短、纯链接或无约束词返回 null
 */
export function parseServerConstrainedQuery(rawQuery: string): HubSimilarAppliedConstraints | null {
  const raw = (rawQuery || '').trim()
  if (!raw || raw.length < 4) return null
  if (/^(https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}(\/\S*)?$/i.test(raw)) return null
  if (!/(类似|像|平替|替代|代替|代替品|替代品|仿|对标|但|不过|而且)/.test(raw)) return null

  let cnDirectOnly = false
  let openSourceOnly = false
  let freeOnly = false
  let noLoginOnly = false
  let zhNativeOnly = false
  const labels: string[] = []

  if (/(国产|国内直连|国内可用|国内能用|国内访问|国内)/.test(raw)) {
    cnDirectOnly = true
    labels.push('国内直连')
  }
  if (/(开源|自托管|open.?source|foss)/i.test(raw)) {
    openSourceOnly = true
    labels.push('开源')
  }
  if (/(免费|白嫖|零成本|不收费|免费版)/.test(raw)) {
    freeOnly = true
    labels.push('免费')
  }
  if (/(免登录|无需登录|不用登录|无需注册|免注册|即开即用)/.test(raw)) {
    noLoginOnly = true
    labels.push('免登录')
  }
  if (/(中文|国产|本土|汉化)/.test(raw)) {
    zhNativeOnly = true
    labels.push('原生中文')
  }
  if (labels.length === 0) return null

  let base = raw
  const likeMatch = raw.match(/(?:类似|像|对标)\s*([^\s，,。、的但]+(?:\s+[A-Za-z0-9+.#-]+)?)/i)
  if (likeMatch?.[1]) {
    base = likeMatch[1]
  } else {
    base = raw
      .replace(/(?:的)?(?:免费|完全免费|开源|自托管|国产|国内直连|国内可用|国内|免登录|无需登录|不用登录|原生中文|中文|更轻量|轻量|支持本地|本地|类似|像|对标|平替|替代品|替代工具|替代|网站|工具|软件|但是|但|且|和|与|、|，|,)/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  }
  base = base.replace(/(?:的|但|平替|替代品|替代|工具|网站)$/g, '').trim()
  if (!base || base.length < 2) return null

  return {
    rawQuery: raw,
    baseQuery: base,
    ...(cnDirectOnly ? { cnDirectOnly } : {}),
    ...(openSourceOnly ? { openSourceOnly } : {}),
    ...(freeOnly ? { freeOnly } : {}),
    ...(noLoginOnly ? { noLoginOnly } : {}),
    ...(zhNativeOnly ? { zhNativeOnly } : {}),
    labels: [...new Set(labels)],
  }
}

/**
 * 判断查询串是否像一个站外域名：无空白、主机含点、顶级域为 2–24 位纯字母，排除本机与纯 IP。
 * @param rawQuery 原始查询串
 * @returns 像域名时返回规范化后的完整 URL，否则返回 null
 */
export function looksLikeExternalDomain(rawQuery: string): string | null {
  const q = (rawQuery || '').trim()
  if (!q || /\s/.test(q)) return null
  const candidate = /^https?:\/\//i.test(q) ? q : `https://${q}`
  try {
    const u = new URL(candidate)
    const host = u.hostname.toLowerCase()
    if (!host.includes('.')) return null
    if (/^(localhost|\d+\.\d+\.\d+\.\d+)$/i.test(host)) return null
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host)) return null
    const tld = host.split('.').pop() ?? ''
    if (tld.length < 2 || tld.length > 24 || !/^[a-z]+$/.test(tld)) return null
    return u.toString()
  } catch {
    return null
  }
}

/** 单次扫描解码常见实体；&amp;lt; 只变成字面量 &lt;，不进行二次解码。 */
function decodeHtmlMetadataEntities(value: string): string {
  const entities: Record<string, string> = {
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'",
  };
  return value.replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/gi, (match, name: string) =>
    entities[name.toLowerCase()] ?? match,
  );
}

type HtmlMetadataTag = {
  name: string;
  closing: boolean;
  end: number;
  attrs: Record<string, string>;
};

/** 只在标签边界扫描；属性值内的 > 不会结束标签，重复属性遵循 HTML first-wins。 */
function readHtmlMetadataTag(source: string, start: number): HtmlMetadataTag | null {
  if (source[start] !== "<" || source[start + 1] === "!" || source[start + 1] === "?") return null;
  let cursor = start + 1;
  let closing = false;
  if (source[cursor] === "/") {
    closing = true;
    cursor += 1;
  }
  const nameStart = cursor;
  while (cursor < source.length && /[A-Za-z0-9:-]/.test(source[cursor]!)) cursor += 1;
  if (cursor === nameStart) return null;
  const name = source.slice(nameStart, cursor).toLowerCase();
  const attrs = Object.create(null) as Record<string, string>;
  if (closing) {
    while (cursor < source.length && /\s/.test(source[cursor]!)) cursor += 1;
    return source[cursor] === ">" ? { name, closing, end: cursor, attrs } : null;
  }

  while (cursor < source.length) {
    while (cursor < source.length && /\s/.test(source[cursor]!)) cursor += 1;
    if (source[cursor] === ">") return { name, closing, end: cursor, attrs };
    if (source[cursor] === "/" && source[cursor + 1] === ">") {
      return { name, closing, end: cursor + 1, attrs };
    }
    if (source[cursor] === "<") return null;
    const attrStart = cursor;
    while (
      cursor < source.length &&
      !/[\s=/>]/.test(source[cursor]!) &&
      source[cursor] !== "<"
    ) cursor += 1;
    if (cursor === attrStart) return null;
    const attrName = source.slice(attrStart, cursor).toLowerCase();
    while (cursor < source.length && /\s/.test(source[cursor]!)) cursor += 1;
    let value = "";
    if (source[cursor] === "=") {
      cursor += 1;
      while (cursor < source.length && /\s/.test(source[cursor]!)) cursor += 1;
      const quote = source[cursor];
      if (quote === '"' || quote === "'") {
        cursor += 1;
        const valueStart = cursor;
        while (cursor < source.length && source[cursor] !== quote) cursor += 1;
        if (cursor >= source.length) return null;
        value = source.slice(valueStart, cursor);
        cursor += 1;
      } else {
        const valueStart = cursor;
        while (
          cursor < source.length &&
          !/[\s>]/.test(source[cursor]!) &&
          !(source[cursor] === "/" && source[cursor + 1] === ">")
        ) {
          if (source[cursor] === "<") return null;
          cursor += 1;
        }
        value = source.slice(valueStart, cursor);
      }
    }
    if (!Object.prototype.hasOwnProperty.call(attrs, attrName)) attrs[attrName] = value;
  }
  return null;
}

/** 在一个有界窗口内单向扫描 title/meta；不对标签边界使用正则。 */
function scanHtmlMetadataTags(source: string): {
  titleRaw: string | null;
  meta: Array<Record<string, string>>;
} {
  let cursor = 0;
  let titleRaw: string | null = null;
  const meta: Array<Record<string, string>> = [];
  while (cursor < source.length) {
    const open = source.indexOf("<", cursor);
    if (open < 0) break;
    if (source.startsWith("<!--", open)) {
      const commentEnd = source.indexOf("-->", open + 4);
      if (commentEnd < 0) break;
      cursor = commentEnd + 3;
      continue;
    }
    const tag = readHtmlMetadataTag(source, open);
    if (!tag) {
      // 标签起始符后紧跟名称却无法闭合，视为损坏标签并停止，避免扫描引号内伪造的后续标签。
      if (/[A-Za-z]/.test(source[open + 1] ?? "") || source[open + 1] === "/") break;
      cursor = open + 1;
      continue;
    }
    if (!tag.closing && tag.name === "meta") meta.push(tag.attrs);
    if (!tag.closing && tag.name === "title" && titleRaw === null) {
      const contentStart = tag.end + 1;
      let inner = contentStart;
      let closed = false;
      while (inner < source.length) {
        const candidate = source.indexOf("<", inner);
        if (candidate < 0) break;
        const nested = readHtmlMetadataTag(source, candidate);
        if (nested?.closing && nested.name === "title") {
          titleRaw = source.slice(contentStart, candidate);
          cursor = nested.end + 1;
          closed = true;
          break;
        }
        // 忽略普通文本中的 a < b；只有完整、未跨越另一个 < 的标签才会前进。
        inner = candidate + 1;
        if (nested) inner = nested.end + 1;
      }
      if (!closed) break;
      continue;
    }
    cursor = tag.end + 1;
  }
  return { titleRaw, meta };
}

/**
 * 从页面 HTML 里抽标题与描述：只看前 64KB，解码常见 HTML 实体。
 * @param html 页面 HTML 文本
 * @returns 标题（限 120 字）与描述（限 260 字），取不到为 null
 */
export function extractServerHtmlMetadata(html: string): {
  title: string | null
  description: string | null
} {
  const slice = (html || '').slice(0, 65536)
  const scanned = scanHtmlMetadataTags(slice)
  const title = scanned.titleRaw
    ? stripHtmlTags(decodeHtmlMetadataEntities(scanned.titleRaw)).slice(0, 120)
    : null
  let description: string | null = null
  for (const attrs of scanned.meta) {
    const name = (attrs.name ?? '').toLowerCase()
    const property = (attrs.property ?? '').toLowerCase()
    if (!['description', 'og:description', 'twitter:description'].includes(name) &&
        property !== 'og:description') continue
    const value = stripHtmlTags(decodeHtmlMetadataEntities(attrs.content ?? '')).slice(0, 260)
    if (value) {
      description = value
      break
    }
  }
  return { title, description }
}
