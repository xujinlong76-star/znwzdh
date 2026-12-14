/**
 * 三层防误杀「需海外网络」纯规则引擎（跨端 RSC + 客户端共用，无 'use client' 边界）。
 *
 * 宁可漏藏极少数冷门外站，绝不误杀国内政企/403反爬/开源代码托管站点。
 */
import type { NavigationSubItem } from '@/types/navigation'

/** 绝对国内直连白名单（永不隐藏） */
export const KNOWN_CN_DIRECT_DOMAINS = new Set<string>([
  'baidu.com', 'aliyun.com', 'alibabacloud.com', 'tencent.com', 'cloud.tencent.com', 'qq.com',
  'bilibili.com', 'zhihu.com', 'juejin.cn', 'csdn.net', 'gitee.com', 'oschina.net', 'cnblogs.com',
  'deepseek.com', 'moonshot.cn', 'kimi.moonshot.cn', 'doubao.com', 'tongyi.aliyun.com', 'qwen.ai',
  'bigmodel.cn', 'chatglm.cn', 'zhipuai.cn', 'coze.cn', 'feishu.cn', 'dingtalk.com', 'wps.cn',
  'kdocs.cn', 'modelscope.cn', 'siliconflow.cn', 'volcengine.com', 'huaweicloud.com', 'jd.com',
  'taobao.com', 'tmall.com', '163.com', 'sina.com.cn', 'sohu.com', 'weibo.com', 'xiaohongshu.com',
  'douyin.com', 'yuque.com', 'processon.com', 'lanhuapp.com', 'mastergo.com', 'js.design',
  'gaoding.com', 'liblib.art', 'klingai.com', 'jimeng.jianying.com', 'jianying.com', 'hailuoai.com',
  'minimaxi.com', 'baichuan-ai.com', 'lingyiwanwu.com', 'tiangong.cn', 'xfyun.cn', 'sensetime.com',
  'metaso.cn', 'n.cn', 'ima.qq.com', 'yuanbao.tencent.com', 'maimemo.com', 'qyer.com', 'ch.com',
  'kdniao.com', 'cheshi.com', 'swhysc.com', 'foundersc.com', '95579.com', 'cltt.org', 'xiangha.com',
  'jianke.com', 'xue8nav.com', 'pixabay.com', 'namecheap.com', 'ebay.com', 'sciencedirect.com',
  'ncbi.nlm.nih.gov', '58q8.com', 'shanyanghu.com',
])

/** 中国大陆确定需海外网络访问的权威域名家族（匹配主域及全部子域） */
export const PROXY_REQUIRED_DOMAINS = new Set<string>([
  'openai.com', 'chatgpt.com', 'sora.com', 'claude.ai', 'anthropic.com',
  'gemini.google.com', 'aistudio.google.com', 'notebooklm.google.com', 'deepmind.google',
  'labs.google', 'grok.com', 'x.ai', 'perplexity.ai', 'poe.com', 'character.ai',
  'meta.ai', 'mistral.ai', 'cohere.com', 'inflection.ai', 'pi.ai', 'you.com',
  'midjourney.com', 'suno.com', 'suno.ai', 'udio.com', 'runwayml.com', 'pika.art',
  'luma.ai', 'lumalabs.ai', 'elevenlabs.io', 'heygen.com', 'synthesia.io', 'ideogram.ai',
  'leonardo.ai', 'civitai.com', 'lexica.art', 'playground.com', 'playgroundai.com',
  'krea.ai', 'magnific.ai', 'gamma.app', 'tome.app', 'napkin.ai', 'v0.dev', 'bolt.new',
  'lovable.dev', 'replit.com', 'huggingface.co', 'replicate.com', 'openrouter.ai',
  'groq.com', 'together.ai', 'fireworks.ai', 'fal.ai', 'coda.io', 'jasper.ai',
  'copy.ai', 'writesonic.com', 'descript.com', 'otter.ai', 'fathom.video', 'tldv.io',
  'granola.ai', 'notebooklm.google', 'manus.im',
  'google.com', 'google.co.jp', 'google.com.hk', 'googleapis.com', 'youtube.com', 'youtu.be',
  'gmail.com', 'blogger.com', 'blogspot.com', 'colab.research.google.com',
  'x.com', 'twitter.com', 't.co', 'facebook.com', 'fb.com', 'messenger.com',
  'instagram.com', 'threads.net', 'whatsapp.com', 'telegram.org', 't.me', 'discord.com',
  'discord.gg', 'reddit.com', 'redd.it', 'medium.com', 'substack.com', 'quora.com',
  'pinterest.com', 'vimeo.com', 'twitch.tv', 'soundcloud.com', 'spotify.com',
  'tiktok.com', 'tumblr.com', 'flickr.com', 'patreon.com', 'bsky.app', 'mastodon.social',
  'linkedin.com', 'snapchat.com',
  'wikipedia.org', 'wikimedia.org', 'wiktionary.org', 'wikidata.org',
  'archive.org', 'web.archive.org', 'archive.ph', 'archive.is',
  'notion.so', 'notion.site', 'dropbox.com', 'mega.nz', 'box.com',
  'nytimes.com', 'wsj.com', 'bloomberg.com', 'reuters.com', 'bbc.com', 'bbc.co.uk',
  'theguardian.com', 'economist.com', 'ft.com', 'washingtonpost.com', 'time.com',
  'techcrunch.com', 'theverge.com', 'wired.com', 'arstechnica.com', 'producthunt.com',
  'news.ycombinator.com', 'indiehackers.com', 'dev.to', 'hashnode.com',
  'duckduckgo.com', 'startpage.com', 'brave.com', 'proton.me', 'protonmail.com',
  'gumroad.com', 'ko-fi.com', 'buymeacoffee.com', 'figma.com', 'canva.com',
  'dribbble.com', 'behance.net', 'unsplash.com', 'pexels.com', 'imgur.com',
  'giphy.com', 'tenor.com', 'letterboxd.com', 'goodreads.com', 'imdb.com',
  'rottentomatoes.com', 'etsy.com', 'fandom.com', 'ao3.org', 'archiveofourown.org',
])

const EXPLICIT_PROXY_CUE_RE = /(需海外|需要海外|需代理|需要代理|科学上网|仅限海外|国内无法直连|无法直连|需魔法|翻墙|海外网络)/i
const EXPLICIT_CN_DIRECT_CUE_RE = /(国内直连|国内可用|中国大陆可用|国内镜像|中文官网|免魔法)/i

function extractHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '').toLowerCase()
  } catch {
    return ''
  }
}

function hostMatchesSet(host: string, domainSet: ReadonlySet<string>): boolean {
  if (!host) return false
  if (domainSet.has(host)) return true
  const parts = host.split('.')
  for (let i = 1; i < parts.length - 1; i++) {
    if (domainSet.has(parts.slice(i).join('.'))) return true
  }
  return false
}

export type ProxyCheckInput = Pick<NavigationSubItem, 'id' | 'title' | 'href' | 'description' | 'tags'> & {
  url?: string
}

export function isProxyRequiredSite(
  item: ProxyCheckInput,
  userBlockedIds?: ReadonlySet<string>,
): boolean {
  if (item.id && userBlockedIds?.has(item.id)) return true

  const rawUrl = item.href || item.url || ''
  const host = extractHost(rawUrl)
  const blob = `${item.title || ''} ${item.description || ''} ${(item.tags ?? []).join(' ')}`

  // L1：强直连白名单永不误杀
  if (/\.(cn|com\.cn|org\.cn|net\.cn|gov\.cn|edu\.cn)$/i.test(host)) return false
  if (hostMatchesSet(host, KNOWN_CN_DIRECT_DOMAINS)) return false
  if (EXPLICIT_CN_DIRECT_CUE_RE.test(blob) && !EXPLICIT_PROXY_CUE_RE.test(blob)) return false

  // L3：开源代码托管默认保留
  if (host === 'github.com' || host.endsWith('.github.io') || host === 'gitlab.com') {
    return false
  }

  // L2：确定需海外网络域名家族或显式声明
  if (hostMatchesSet(host, PROXY_REQUIRED_DOMAINS)) return true
  if (EXPLICIT_PROXY_CUE_RE.test(blob)) return true

  return false
}
