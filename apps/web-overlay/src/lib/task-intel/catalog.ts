/**
 * A1 任务智能 2.0 · 真实证据快照目录（生成自 navigation.json + pricing-overrides.json）。
 *
 * 铁律：
 *   - 全部 id 均来自 apps/web-overlay/src/navsphere/content/navigation.json；
 *   - 计费口径取自 packages/core/src/pricing-overrides.json，无条目诚实标 unknown；
 *   - 免注册/免登录仅在站点描述明示时标 no_login，其余一律 unknown（「未核验」）；
 *   - 全部 /brand-icons/* 经磁盘实存与非空校验；零广告、零虚假评分；
 *   - 自包含于 overlay（不运行时 import @navhub/core，满足 Docker web 镜像约束）。
 */
import type { TaskDomain, TaskPlatform, TaskRegionSlot } from './slots'

export type EvidencePricing = 'free' | 'open_source' | 'freemium' | 'paid' | 'unknown'
export type EvidenceNoLogin = 'no_login' | 'login_required' | 'unknown'
export type EvidenceChinese = 'zh' | 'en' | 'unknown'
export type EvidenceAlive = 'active' | 'unverified'

export interface TaskCatalogEvidence {
  pricing: EvidencePricing
  pricingNote: string
  noLogin: EvidenceNoLogin
  noLoginNote: string
  chinese: EvidenceChinese
  region: TaskRegionSlot | 'unknown'
  alive: EvidenceAlive
  verifiedAt: string | null
}

export interface TaskCatalogSite {
  id: string
  title: string
  domain: TaskDomain
  secondaryDomains?: TaskDomain[]
  href: string
  host: string
  icon?: string
  summary: string
  keywords: string[]
  platforms: TaskPlatform[]
  evidence: TaskCatalogEvidence
}

export const TASK_INTEL_CATALOG: readonly TaskCatalogSite[] = [
  {
    "id": "nav-d6478f183ab9",
    "title": "吐司AI抠图",
    "domain": "cutout",
    "href": "/site/nav-d6478f183ab9",
    "host": "tusi.cn",
    "icon": "/brand-icons/tusi.png",
    "summary": "是AI抠图工具，支持批量去背景并生成透明底图片",
    "keywords": [
      "抠图",
      "去背景",
      "批量",
      "透明底",
      "免费",
      "中文"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-913f742a0d26",
    "title": "Adobe Express",
    "domain": "cutout",
    "href": "/site/nav-913f742a0d26",
    "host": "adobe.com",
    "icon": "/brand-icons/adobe-2.png",
    "summary": "Adobe 免费在线去背景工具，一键抠图并导出透明 PNG；无需安装，首次使用免登录，多次使用后可能需登录 Adobe 账号",
    "keywords": [
      "抠图",
      "去背景",
      "透明底",
      "png",
      "免登录",
      "免注册",
      "免费"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "freemium",
      "pricingNote": "官网设免费计划与 Premium 付费档，背景移除免费可用（无需安装，首次免登录）",
      "noLogin": "no_login",
      "noLoginNote": "站点描述明示支持免登录/免注册",
      "chinese": "unknown",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-1a13a4784907",
    "title": "Photoroom",
    "domain": "cutout",
    "href": "/site/nav-1a13a4784907",
    "host": "photoroom.com",
    "icon": "/brand-icons/photoroom.png",
    "summary": "AI 商品图编辑，抠图、换背景与电商图制作",
    "keywords": [
      "抠图",
      "商品图",
      "白底图",
      "换背景",
      "电商",
      "去背景"
    ],
    "platforms": [
      "web",
      "ios",
      "android"
    ],
    "evidence": {
      "pricing": "unknown",
      "pricingNote": "尚未完成定价页核验",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "unknown",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-6027efacf673",
    "title": "Pixelcut.ai",
    "domain": "cutout",
    "href": "/site/nav-6027efacf673",
    "host": "pixelcut.ai",
    "icon": "/brand-icons/pixelcut.png",
    "summary": "用AI自动抠出人物或商品主体，几秒完成去背景",
    "keywords": [
      "抠图",
      "商品",
      "人物",
      "去背景",
      "电商"
    ],
    "platforms": [
      "web",
      "ios",
      "android"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网首页付费信号「pricing」（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "unknown",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-d94a251fcba0",
    "title": "千图设计室AI助手",
    "domain": "cutout",
    "secondaryDomains": [
      "design"
    ],
    "href": "/site/nav-d94a251fcba0",
    "host": "58pic.com",
    "icon": "/brand-icons/58pic.png",
    "summary": "提供AI智能抠图服务，自动识别主体并移除或更换图片背景",
    "keywords": [
      "抠图",
      "海报",
      "电商",
      "换背景",
      "中文",
      "去背景"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网首页付费信号「pricing」（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-f735050af66d",
    "title": "抠抠图",
    "domain": "cutout",
    "href": "/site/nav-f735050af66d",
    "host": "koukoutu.com",
    "icon": "/brand-icons/koukoutu.png",
    "summary": "是AI抠图工具，支持批量去背景并生成透明底图片",
    "keywords": [
      "抠图",
      "批量",
      "去背景",
      "透明底",
      "中文"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "unknown",
      "pricingNote": "尚未完成定价页核验",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-13c7322f7903",
    "title": "橙篇",
    "domain": "ai_write",
    "href": "/site/nav-13c7322f7903",
    "host": "cp.baidu.com",
    "icon": "/brand-icons/cp-baidu.png",
    "summary": "长文理解创作、百度，AI 写作与办公工具，文案生成与内容处理",
    "keywords": [
      "写作",
      "长文",
      "文案",
      "总结",
      "公文",
      "中文",
      "免费",
      "百度"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-14860b090eed",
    "title": "有道写作",
    "domain": "ai_write",
    "href": "/site/nav-14860b090eed",
    "host": "write.youdao.com",
    "icon": "/brand-icons/write-youdao.png",
    "summary": "英文写作修改、润色，AI 写作与办公工具，文案生成与内容处理",
    "keywords": [
      "写作",
      "英文",
      "润色",
      "邮件",
      "修改",
      "免费",
      "有道"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-8706ff8f3713",
    "title": "微信公众平台",
    "domain": "ai_write",
    "href": "/site/nav-8706ff8f3713",
    "host": "mp.weixin.qq.com",
    "icon": "/brand-icons/mp-weixin.png",
    "summary": "内容创作服务平台、腾讯，AI 写作与办公工具，文案生成与内容处理",
    "keywords": [
      "公众号",
      "文案",
      "创作",
      "中文",
      "免费",
      "微信"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-6b71edfb6474",
    "title": "百度作家平台",
    "domain": "ai_write",
    "href": "/site/nav-6b71edfb6474",
    "host": "zuojia.baidu.com",
    "icon": "/brand-icons/zuojia-baidu.png",
    "summary": "AI小说写作、百度，AI 写作与办公工具，文案生成与内容处理",
    "keywords": [
      "小说",
      "大纲",
      "写作",
      "中文"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网定价页 https://zuojia.baidu.com/pricing 存在且首页无免费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-f159dc1f19d7",
    "title": "NovelAI",
    "domain": "ai_write",
    "href": "/site/nav-f159dc1f19d7",
    "host": "novelai.net",
    "icon": "/brand-icons/novelai.png",
    "summary": "AI小说故事创作，AI 写作与办公工具，文案生成与内容处理",
    "keywords": [
      "小说",
      "故事",
      "writing"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网首页付费信号「Pricing」（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "en",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-f908d8dbe2fb",
    "title": "WisPaper",
    "domain": "paper",
    "href": "/site/nav-f908d8dbe2fb",
    "host": "wispaper.ai",
    "icon": "/brand-icons/wispaper.png",
    "summary": "用 AI 检索与归纳信息的搜索问答工具，学术搜索工具",
    "keywords": [
      "论文",
      "文献",
      "学术",
      "搜索",
      "免费"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "unknown",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-8cc857bd66f6",
    "title": "Google Scholar",
    "domain": "paper",
    "href": "/site/nav-8cc857bd66f6",
    "host": "scholar.google.com",
    "icon": "/brand-icons/scholar-google.png",
    "summary": "谷歌学术搜索引擎，论文、专利与引用关系检索",
    "keywords": [
      "论文",
      "文献",
      "学术",
      "引用",
      "英文",
      "scholar"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "unknown",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-bd7aa388347c",
    "title": "arXiv",
    "domain": "paper",
    "href": "/site/nav-bd7aa388347c",
    "host": "arxiv.org",
    "icon": "/brand-icons/out-w3-arxiv-org.svg",
    "summary": "预印本论文库，AI 与计算机科学前沿",
    "keywords": [
      "论文",
      "预印本",
      "英文",
      "计算机",
      "arxiv",
      "免费"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "预印本论文库免费开放",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "en",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-3328def7415c",
    "title": "中国知网",
    "domain": "paper",
    "href": "/site/nav-3328def7415c",
    "host": "cnki.net",
    "icon": "/brand-icons/out-w3-cnki-net.png",
    "summary": "国内最权威学术资源数据库",
    "keywords": [
      "论文",
      "知网",
      "期刊",
      "中文",
      "文献",
      "毕业"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "学术数据库以机构订阅/付费为主",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-f5cd763016e6",
    "title": "维普",
    "domain": "paper",
    "href": "/site/nav-f5cd763016e6",
    "host": "cqvip.com",
    "icon": "/brand-icons/cqvip.png",
    "summary": "中文期刊数据库，期刊检索与文献下载",
    "keywords": [
      "论文",
      "维普",
      "期刊",
      "下载",
      "中文",
      "文献"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-41565f2dcced",
    "title": "小绿鲸",
    "domain": "paper",
    "href": "/site/nav-41565f2dcced",
    "host": "xljsci.com",
    "icon": "/brand-icons/xljsci.png",
    "summary": "英文文献阅读工具，帮助快速理解英文论文并做笔记整理",
    "keywords": [
      "论文",
      "英文文献",
      "阅读",
      "pdf",
      "笔记",
      "学术"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网定价页 https://www.xljsci.com/pricing 存在且首页无免费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-b24050e17e31",
    "title": "沁言学术",
    "domain": "paper",
    "href": "/site/nav-b24050e17e31",
    "host": "app.qinyanai.com",
    "icon": "/brand-icons/app-qinyanai.png",
    "summary": "科研写作、文献管理，AI 写作与办公工具，文案生成与内容处理",
    "keywords": [
      "论文",
      "科研",
      "写作",
      "文献管理",
      "中文"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网定价页 https://app.qinyanai.com/pricing 存在且首页无免费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-fd71b93480c0",
    "title": "顺丰速运",
    "domain": "express",
    "href": "/site/nav-fd71b93480c0",
    "host": "sf-express.com",
    "icon": "/brand-icons/sf-express.png",
    "summary": "提供快速、安全的快递物流",
    "keywords": [
      "快递",
      "顺丰",
      "单号",
      "物流",
      "寄件",
      "免费"
    ],
    "platforms": [
      "web",
      "ios",
      "android"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网查询免费，寄件按单计费",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-cfff99198322",
    "title": "圆通速递",
    "domain": "express",
    "href": "/site/nav-cfff99198322",
    "host": "yto.net.cn",
    "icon": "/brand-icons/yto.png",
    "summary": "提供全国范围内的快递服务",
    "keywords": [
      "快递",
      "圆通",
      "网点",
      "电话",
      "物流",
      "寄件",
      "免费"
    ],
    "platforms": [
      "web",
      "ios",
      "android"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网查询免费，寄件按单计费",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-557388e01d50",
    "title": "红果短剧",
    "domain": "drama",
    "href": "/site/nav-557388e01d50",
    "host": "hongguoduanju.com",
    "icon": "/brand-icons/hongguo.jpg",
    "summary": "抖音旗下免费短剧平台，海量短剧看广告免费看全集",
    "keywords": [
      "短剧",
      "免费",
      "竖屏",
      "追剧",
      "看剧"
    ],
    "platforms": [
      "android",
      "ios"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "站点描述明示：抖音旗下免费短剧平台，看广告免费看全集",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-4d8f2a6c91e3",
    "title": "Melolo",
    "domain": "drama",
    "href": "/site/nav-4d8f2a6c91e3",
    "host": "melolo.com",
    "icon": "/brand-icons/hongguo.jpg",
    "summary": "海外短剧平台，竖屏短剧全集免费看，无需注册、多语言字幕",
    "keywords": [
      "短剧",
      "免费",
      "免注册",
      "免登录",
      "竖屏",
      "海外"
    ],
    "platforms": [
      "android",
      "ios"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "剧集页文案明示：Watch short dramas for free - no subscription or coins r",
      "noLogin": "no_login",
      "noLoginNote": "站点描述明示支持免登录/免注册",
      "chinese": "unknown",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-8652182b18e7",
    "title": "腾讯视频",
    "domain": "drama",
    "href": "/site/nav-8652182b18e7",
    "host": "v.qq.com",
    "icon": "/brand-icons/v-qq-com.png",
    "summary": "腾讯视频 App 内微短剧专区，前几集免费，会员解锁全集；短剧需在腾讯视频 App 内观看",
    "keywords": [
      "短剧",
      "电视剧",
      "影视",
      "综艺",
      "腾讯视频",
      "看剧"
    ],
    "platforms": [
      "web",
      "ios",
      "android"
    ],
    "evidence": {
      "pricing": "freemium",
      "pricingNote": "站点描述明示：前几集免费，会员解锁全集",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-675c7a57840e",
    "title": "爱奇艺",
    "domain": "drama",
    "href": "/site/nav-675c7a57840e",
    "host": "iqiyi.com",
    "icon": "/brand-icons/iqiyi.png",
    "summary": "爱奇艺 App 内短剧专区，专业制作的高画质短剧，部分免费；短剧需在爱奇艺 App 内观看",
    "keywords": [
      "短剧",
      "电视剧",
      "爱奇艺",
      "电影",
      "看剧"
    ],
    "platforms": [
      "web",
      "ios",
      "android"
    ],
    "evidence": {
      "pricing": "freemium",
      "pricingNote": "站点描述明示：部分免费，会员看更多",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-9d3e930967bf",
    "title": "优酷",
    "domain": "drama",
    "href": "/site/nav-9d3e930967bf",
    "host": "youku.com",
    "icon": "/brand-icons/youku.png",
    "summary": "优酷 App 内短剧专区，短剧库更新快，部分免费；短剧需在优酷 App 内观看",
    "keywords": [
      "短剧",
      "优酷",
      "电视剧",
      "看剧"
    ],
    "platforms": [
      "web",
      "ios",
      "android"
    ],
    "evidence": {
      "pricing": "freemium",
      "pricingNote": "站点描述明示：部分免费",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-193880f6c388",
    "title": "芒果TV",
    "domain": "drama",
    "href": "/site/nav-193880f6c388",
    "host": "mgtv.com",
    "icon": "/brand-icons/mgtv.png",
    "summary": "芒果TV App 内短剧专区，青春甜宠短剧与综艺，免费 + VIP；短剧需在芒果TV App 内观看",
    "keywords": [
      "短剧",
      "综艺",
      "芒果",
      "电视剧",
      "看剧"
    ],
    "platforms": [
      "web",
      "ios",
      "android"
    ],
    "evidence": {
      "pricing": "freemium",
      "pricingNote": "站点描述明示：免费 + VIP",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-851b8e2cbc38",
    "title": "哔哩哔哩",
    "domain": "drama",
    "href": "/site/nav-851b8e2cbc38",
    "host": "bilibili.com",
    "icon": "/brand-icons/out-w3-bilibili-com.png",
    "summary": "国内视频社区，技术课程与学习资源丰富，学习内容需站内搜索",
    "keywords": [
      "b站",
      "bilibili",
      "教程",
      "视频",
      "学习",
      "纪录片"
    ],
    "platforms": [
      "web",
      "ios",
      "android"
    ],
    "evidence": {
      "pricing": "freemium",
      "pricingNote": "视频免费 + 大会员付费档",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-d50d05676f74",
    "title": "国家政务服务平台",
    "domain": "gov",
    "secondaryDomains": [
      "social_security"
    ],
    "href": "/site/nav-d50d05676f74",
    "host": "gjzwfw.www.gov.cn",
    "icon": "/brand-icons/gjzwfw-gov.png",
    "summary": "全国一体化政务服务总入口，跨省通办与事项查询",
    "keywords": [
      "政务",
      "跨省",
      "社保",
      "医保",
      "家长",
      "入学",
      "长辈",
      "免费",
      "官方"
    ],
    "platforms": [
      "web",
      "ios",
      "android"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-9091518d1b44",
    "title": "中国政府网",
    "domain": "gov",
    "secondaryDomains": [
      "social_security"
    ],
    "href": "/site/nav-9091518d1b44",
    "host": "gov.cn",
    "icon": "/brand-icons/gov-emblem-cn.png",
    "summary": "国家及地方政务信息权威发布平台",
    "keywords": [
      "政务",
      "政府网",
      "政策",
      "社保",
      "官方",
      "免费"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "政府官方网站，免费",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-d9f255845165",
    "title": "铁路 12306",
    "domain": "gov",
    "href": "/site/nav-d9f255845165",
    "host": "12306.cn",
    "icon": "/brand-icons/out-w1-12306-cn.png",
    "summary": "火车票与高铁票官方购票平台",
    "keywords": [
      "12306",
      "铁路",
      "火车票",
      "高铁",
      "政务",
      "免费"
    ],
    "platforms": [
      "web",
      "ios",
      "android"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官方购票平台，免费使用",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-7260145fc032",
    "title": "国家税务局",
    "domain": "gov",
    "href": "/site/nav-7260145fc032",
    "host": "chinatax.gov.cn",
    "icon": "/brand-icons/out-w3-inv-veri-chinatax-gov-cn.png",
    "summary": "国家税务总局官网，税务政策查询",
    "keywords": [
      "税务",
      "个税",
      "发票",
      "政务",
      "免费"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "政府官方网站，免费",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-84cb66fcdde7",
    "title": "公安部",
    "domain": "gov",
    "href": "/site/nav-84cb66fcdde7",
    "host": "mps.gov.cn",
    "icon": "/brand-icons/mps-gov-cn.png",
    "summary": "公安部官方门户，发布公安资讯",
    "keywords": [
      "公安部",
      "政务",
      "官方",
      "资讯",
      "免费"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "政府官方门户，免费",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-7465492db41a",
    "title": "2027年国家公务员考试专题",
    "domain": "gov",
    "href": "/site/nav-7465492db41a",
    "host": "bm.scs.gov.cn",
    "icon": "/brand-icons/scs.png",
    "summary": "中央机关及其直属机构2027年度考试录用公务员专题网站：招考公告、报名入口、笔试安排与成绩查询",
    "keywords": [
      "公务员",
      "国考",
      "报名",
      "政务",
      "免费"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "国家公务员局官方专题站，公告/报名/准考证/成绩查询免费开放",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-e37f051563b4",
    "title": "12333 人社服务",
    "domain": "social_security",
    "href": "/site/nav-e37f051563b4",
    "host": "12333.gov.cn",
    "icon": "/brand-icons/12333.jpg",
    "summary": "人力资源社会保障部官方平台：社保查询、就业服务与人社业务办理",
    "keywords": [
      "社保",
      "12333",
      "人社",
      "养老金",
      "公积金",
      "长辈",
      "爸妈",
      "老人",
      "免费"
    ],
    "platforms": [
      "web",
      "ios",
      "android"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "人社部官方公共服务平台，社保/就业查询与业务办理免费，信息服务费免收",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-afd6d4d87e3a",
    "title": "国家医保局",
    "domain": "social_security",
    "href": "/site/nav-afd6d4d87e3a",
    "host": "nhsa.gov.cn",
    "icon": "/brand-icons/nhsa.jpg",
    "summary": "医疗保障局官网，医保政策服务",
    "keywords": [
      "医保",
      "医保局",
      "医保目录",
      "社保",
      "养老",
      "长辈",
      "免费"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "政府官方网站，免费",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-1a3d3fffa479",
    "title": "Kimi PPT助手",
    "domain": "ppt",
    "href": "/site/nav-1a3d3fffa479",
    "host": "kimi.com",
    "icon": "/brand-icons/kimi-2.png",
    "summary": "Kimi 提供的 PPT 生成入口，一句话或一份文档即可生成可编辑的演示文稿",
    "keywords": [
      "ppt",
      "演示",
      "大纲",
      "中文",
      "免费",
      "学生",
      "汇报"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-82afbba116e2",
    "title": "夸克PPT",
    "domain": "ppt",
    "href": "/site/nav-82afbba116e2",
    "host": "ppt.quark.cn",
    "icon": "/brand-icons/ppt-quark.png",
    "summary": "阿里夸克的 AI 演示生成工具，可在夸克应用与网页端一键生成 PPT",
    "keywords": [
      "ppt",
      "演示",
      "中文",
      "免费",
      "夸克",
      "网页"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-e8c1d7818ad0",
    "title": "Gamma",
    "domain": "ppt",
    "href": "/site/nav-e8c1d7818ad0",
    "host": "gamma.app",
    "icon": "/brand-icons/gamma.png",
    "summary": "AI 演示文稿生成，文本一键转成幻灯片与文档",
    "keywords": [
      "ppt",
      "演示",
      "幻灯片",
      "文本",
      "免费"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "unknown",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-f0b4ca4288c6",
    "title": "iSlide AIPPT",
    "domain": "ppt",
    "href": "/site/nav-f0b4ca4288c6",
    "host": "islide.cc",
    "icon": "/brand-icons/islide.png",
    "summary": "iSlide 的 AI 生成入口，一键把大纲变成设计好的 PPT，背靠其庞大的模板与素材",
    "keywords": [
      "ppt",
      "大纲",
      "排版",
      "中文",
      "汇报"
    ],
    "platforms": [
      "web",
      "windows",
      "macos"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网首页付费信号「pricing」（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-98feb90a0add",
    "title": "美图AI PPT",
    "domain": "ppt",
    "href": "/site/nav-98feb90a0add",
    "host": "designkit.cn",
    "icon": "/brand-icons/designkit-2.png",
    "summary": "美图设计室的 AI 演示生成工具，输入主题即可生成带设计感的 PPT",
    "keywords": [
      "ppt",
      "美图",
      "设计感",
      "模板",
      "中文"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网定价页 https://www.designkit.cn/pricing 存在且首页无免费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-0b0ccc442f6b",
    "title": "必应翻译",
    "domain": "translate",
    "href": "/site/nav-0b0ccc442f6b",
    "host": "bing.com",
    "icon": "/brand-icons/bing-3.png",
    "summary": "微软的在线翻译服务，支持 170 多种语言的文本翻译",
    "keywords": [
      "翻译",
      "互译",
      "免费",
      "中文",
      "必应"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-e91bb97a1de5",
    "title": "Google翻译",
    "domain": "translate",
    "href": "/site/nav-e91bb97a1de5",
    "host": "translate.google.com",
    "icon": "/brand-icons/translate-google.png",
    "summary": "谷歌的在线翻译服务，支持 200 多种语言的文本、文档与网页翻译",
    "keywords": [
      "翻译",
      "文档",
      "网页",
      "免费",
      "中英",
      "google"
    ],
    "platforms": [
      "web",
      "ios",
      "android"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-bbeb84fb65ae",
    "title": "阿里翻译",
    "domain": "translate",
    "href": "/site/nav-bbeb84fb65ae",
    "host": "translate.alibaba.com",
    "icon": "/brand-icons/translate-alibaba.png",
    "summary": "阿里达摩院的机器翻译服务，带电商领域专用引擎，支持 200 多种语言",
    "keywords": [
      "翻译",
      "电商",
      "免费",
      "中文",
      "阿里"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-0fe49d3e2a3f",
    "title": "有道翻译·AI写作",
    "domain": "translate",
    "href": "/site/nav-0fe49d3e2a3f",
    "host": "fanyi.youdao.com",
    "icon": "/brand-icons/fanyi-youdao.png",
    "summary": "多语言写作辅助、网易有道",
    "keywords": [
      "翻译",
      "润色",
      "写作",
      "免费",
      "有道",
      "中文"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-304c54b2f987",
    "title": "DeepL",
    "domain": "translate",
    "href": "/site/nav-304c54b2f987",
    "host": "deepl.com",
    "icon": "/brand-icons/deepl.png",
    "summary": "机器翻译平台，文档与文本的高质量互译",
    "keywords": [
      "翻译",
      "文档",
      "中英",
      "deepl",
      "论文"
    ],
    "platforms": [
      "web",
      "windows",
      "macos"
    ],
    "evidence": {
      "pricing": "unknown",
      "pricingNote": "尚未完成定价页核验",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-0efb6f6dfb3f",
    "title": "彩云小译",
    "domain": "translate",
    "href": "/site/nav-0efb6f6dfb3f",
    "host": "fanyi.caiyunapp.com",
    "icon": "/brand-icons/fanyi-caiyunapp.png",
    "summary": "北京彩云科技的翻译工具，支持文档、网页翻译与同声传译",
    "keywords": [
      "翻译",
      "双语",
      "网页",
      "文档",
      "对照",
      "彩云"
    ],
    "platforms": [
      "web",
      "extension"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网定价页 https://fanyi.caiyunapp.com/price 存在且首页无免费信号（2026-12-02 实测",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-0b18657857b7",
    "title": "会译",
    "domain": "translate",
    "href": "/site/nav-0b18657857b7",
    "host": "huiyiai.net",
    "icon": "/brand-icons/huiyiai.png",
    "summary": "沉浸式对照翻译扩展，基于 DeepL 与 DeepSeek 提供双语网页翻译",
    "keywords": [
      "翻译",
      "扩展",
      "插件",
      "chrome",
      "双语"
    ],
    "platforms": [
      "extension",
      "web"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网定价页 https://huiyiai.net/pricing 存在且首页无免费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-585fa0c618e7",
    "title": "墨迹天气",
    "domain": "weather",
    "href": "/site/nav-585fa0c618e7",
    "host": "moji.com",
    "icon": "/brand-icons/moji.png",
    "summary": "中文天气服务，预报、预警与空气质量查询",
    "keywords": [
      "天气",
      "空气质量",
      "预报",
      "预警",
      "免费",
      "中文"
    ],
    "platforms": [
      "web",
      "ios",
      "android"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-60bb52f1114d",
    "title": "中国天气网",
    "domain": "weather",
    "href": "/site/nav-60bb52f1114d",
    "host": "weather.com.cn",
    "icon": "/brand-icons/weather-com-cn.png",
    "summary": "全国天气预报与灾害预警查询",
    "keywords": [
      "天气",
      "灾害预警",
      "全国",
      "官方",
      "免费",
      "中文"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "天气预报官方站，免费",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-76a36b42b1daf644",
    "title": "彩云天气",
    "domain": "weather",
    "href": "/site/nav-76a36b42b1daf644",
    "host": "h5.caiyunapp.com",
    "icon": "/brand-icons/caiyun.png",
    "summary": "分钟级降水预报，精准到街道的天气查询",
    "keywords": [
      "天气",
      "分钟级",
      "降水",
      "预报"
    ],
    "platforms": [
      "web",
      "ios",
      "android"
    ],
    "evidence": {
      "pricing": "freemium",
      "pricingNote": "免费版可用；SVIP 连续包月 ¥9/月、包年 ¥90/年（App Store 说明），Pro 解锁专属降雨提醒与去广告",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-bbcdb118d8b3",
    "title": "DeepSeek Harness",
    "domain": "code",
    "href": "/site/nav-bbcdb118d8b3",
    "host": "github.com",
    "icon": "/brand-icons/deepseek-ai-deepseek-harness.png",
    "summary": "开源AI Agent产品",
    "keywords": [
      "开源",
      "智能体",
      "代码",
      "agent",
      "github",
      "deepseek"
    ],
    "platforms": [
      "linux",
      "macos",
      "windows",
      "cli"
    ],
    "evidence": {
      "pricing": "open_source",
      "pricingNote": "托管免费 + 付费档",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-703b40d00e31",
    "title": "CC Switch",
    "domain": "code",
    "href": "/site/nav-703b40d00e31",
    "host": "github.com",
    "icon": "/brand-icons/farion1231-cc-switch.png",
    "summary": "开源跨平台编程配置管理，AI 智能体与自动化工具，任务执行与流程编排",
    "keywords": [
      "开源",
      "代码",
      "配置",
      "跨平台",
      "cli"
    ],
    "platforms": [
      "linux",
      "macos",
      "windows",
      "cli"
    ],
    "evidence": {
      "pricing": "open_source",
      "pricingNote": "托管免费 + 付费档",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-5005c3abb8cb",
    "title": "Claude-Mem",
    "domain": "code",
    "href": "/site/nav-5005c3abb8cb",
    "host": "github.com",
    "icon": "/brand-icons/thedotmack-claude-mem.png",
    "summary": "编程助手持久化记忆插件，AI 智能体与自动化工具，任务执行与流程编排",
    "keywords": [
      "开源",
      "编程",
      "插件",
      "code",
      "claude"
    ],
    "platforms": [
      "linux",
      "macos",
      "windows",
      "cli"
    ],
    "evidence": {
      "pricing": "freemium",
      "pricingNote": "托管免费 + 付费档",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "en",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-2a10bfd014f5",
    "title": "Bolt.new",
    "domain": "code",
    "href": "/site/nav-2a10bfd014f5",
    "host": "bolt.new",
    "icon": "/brand-icons/bolt.png",
    "summary": "浏览器内 AI 全栈构建，提示词生成并部署应用",
    "keywords": [
      "全栈",
      "浏览器",
      "写代码",
      "bolt"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "unknown",
      "pricingNote": "尚未完成定价页核验",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "en",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-bceb81c965d6",
    "title": "v0",
    "domain": "code",
    "href": "/site/nav-bceb81c965d6",
    "host": "v0.app",
    "icon": "/brand-icons/v0.png",
    "summary": "Vercel 的 AI 前端生成工具，描述生成 React 界面",
    "keywords": [
      "react",
      "界面",
      "前端",
      "代码",
      "v0"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网首页付费信号「pricing」（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "en",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-6b7a84a89e85",
    "title": "GitHub",
    "domain": "code",
    "href": "/site/nav-6b7a84a89e85",
    "host": "github.com",
    "icon": "/brand-icons/github.svg",
    "summary": "全球最大的代码托管与开发者协作平台",
    "keywords": [
      "github",
      "开源",
      "代码",
      "仓库"
    ],
    "platforms": [
      "web",
      "cli"
    ],
    "evidence": {
      "pricing": "freemium",
      "pricingNote": "托管免费 + 付费档",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "en",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-0b76eb465501",
    "title": "小云雀AI",
    "domain": "video_edit",
    "href": "/site/nav-0b76eb465501",
    "host": "xiaoyunque.com",
    "icon": "/brand-icons/xiaoyunque-2.png",
    "summary": "字节跳动剪映团队的 AI 内容创作 Agent，短剧 Agent 能把长剧本自动拆分镜、锁定角色一致性并生成成片",
    "keywords": [
      "视频",
      "剪辑",
      "短剧",
      "配音",
      "中文",
      "免费",
      "剪映"
    ],
    "platforms": [
      "web",
      "ios",
      "android"
    ],
    "evidence": {
      "pricing": "freemium",
      "pricingNote": "剪映生态免费创作 + 付费额度",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-b65ebed2b9ad",
    "title": "即梦AI",
    "domain": "video_edit",
    "href": "/site/nav-b65ebed2b9ad",
    "host": "jimeng.jianying.com",
    "icon": "/brand-icons/chatglm.png",
    "summary": "字节跳动一站式 AI 创作平台，AI 生图与生视频",
    "keywords": [
      "视频生成",
      "文生视频",
      "图生视频",
      "免费额度",
      "即梦",
      "中文"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "freemium",
      "pricingNote": "官网设免费额度与付费档",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-a08dc2c1f85f",
    "title": "智谱清影",
    "domain": "video_edit",
    "href": "/site/nav-a08dc2c1f85f",
    "host": "chatglm.cn",
    "icon": "/brand-icons/chatglm.png",
    "summary": "提供文生视频与图生视频能力，快速产出创意短片",
    "keywords": [
      "视频生成",
      "文生视频",
      "图生视频",
      "国产",
      "智谱",
      "中文"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网定价页 https://chatglm.cn/pricing 存在且首页无免费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-0defade903e8",
    "title": "通义万相AI视频",
    "domain": "video_edit",
    "href": "/site/nav-0defade903e8",
    "host": "tongyi.aliyun.com",
    "icon": "/brand-icons/tongyi-aliyun.png",
    "summary": "用AI生成视频画面，适合广告、短视频与动画创作",
    "keywords": [
      "视频生成",
      "短视频",
      "国产",
      "通义",
      "中文"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "unknown",
      "pricingNote": "尚未完成定价页核验",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-38e1c9b57d54",
    "title": "即时设计",
    "domain": "design",
    "href": "/site/nav-38e1c9b57d54",
    "host": "js.design",
    "icon": "/brand-icons/js.png",
    "summary": "中文在线 UI 设计与协作工具，浏览器内完成界面稿",
    "keywords": [
      "ui",
      "设计",
      "协作",
      "界面",
      "原型",
      "中文",
      "设计师"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "unknown",
      "pricingNote": "尚未完成定价页核验",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-b25fffbb978e",
    "title": "稿定",
    "domain": "design",
    "href": "/site/nav-b25fffbb978e",
    "host": "gaoding.com",
    "icon": "/brand-icons/gaoding.png",
    "summary": "中文在线设计平台，电商图、短视频与办公模板",
    "keywords": [
      "海报",
      "电商",
      "模板",
      "设计",
      "中文"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网定价页 https://www.gaoding.com/pricing 存在且首页无免费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-5b9fc481f5f6",
    "title": "MasterGo AI",
    "domain": "design",
    "href": "/site/nav-5b9fc481f5f6",
    "host": "mastergo.com",
    "icon": "/brand-icons/mastergo.png",
    "summary": "提供智能UI设计能力，从想法到可交互原型一步到位",
    "keywords": [
      "ui",
      "原型",
      "设计",
      "中文"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网定价页 https://mastergo.com/pricing 存在且首页无免费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-26feafa0dc18",
    "title": "Locofy",
    "domain": "design",
    "href": "/site/nav-26feafa0dc18",
    "host": "locofy.ai",
    "icon": "/brand-icons/locofy.png",
    "summary": "设计转前端代码工具，可把 Figma 设计稿生成 React 等代码",
    "keywords": [
      "设计稿",
      "react",
      "figma",
      "代码"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网定价页 https://www.locofy.ai/pricing 存在且首页无免费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "en",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-05fcf6acd8b2",
    "title": "职徒简历",
    "domain": "resume",
    "href": "/site/nav-05fcf6acd8b2",
    "host": "52cv.com",
    "icon": "/brand-icons/52cv.png",
    "summary": "智能简历优化工具，可代写与润色简历，带 AI 模拟面试功能",
    "keywords": [
      "简历",
      "模拟面试",
      "润色",
      "免费",
      "学生",
      "中文"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-b0a16aea9278",
    "title": "Jobright",
    "domain": "resume",
    "href": "/site/nav-b0a16aea9278",
    "host": "jobright.ai",
    "icon": "/brand-icons/jobright.png",
    "summary": "AI 求职平台，可匹配岗位、定制简历并自动填充申请表单",
    "keywords": [
      "简历",
      "求职",
      "英文",
      "免费",
      "定制"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "en",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-9b3257868f01",
    "title": "职得简历",
    "domain": "resume",
    "href": "/site/nav-9b3257868f01",
    "host": "zdjianli.cn",
    "icon": "/brand-icons/zdjianli.png",
    "summary": "在线简历生成工具，用 STAR 结构梳理经历并提供模拟面试",
    "keywords": [
      "简历",
      "star",
      "模拟面试",
      "模板",
      "中文"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网定价页 https://www.zdjianli.cn/pricing 存在且首页无免费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-55a73c24ebb7",
    "title": "熊猫简历",
    "domain": "resume",
    "href": "/site/nav-55a73c24ebb7",
    "host": "pandaresume.cn",
    "icon": "/brand-icons/pandaresume.png",
    "summary": "AI 简历制作平台，可生成与优化简历，提供一次性付费方案",
    "keywords": [
      "简历",
      "模板",
      "中文",
      "求职"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "unknown",
      "pricingNote": "尚未完成定价页核验",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-31ed1f3761ac",
    "title": "Acrobat AI Assistant",
    "domain": "pdf",
    "href": "/site/nav-31ed1f3761ac",
    "host": "adobe.com",
    "icon": "/brand-icons/adobe-2.png",
    "summary": "Adobe Acrobat 的 AI 助手附加服务，可对 PDF 做问答、摘要与内容提取",
    "keywords": [
      "pdf",
      "问答",
      "免费",
      "adobe"
    ],
    "platforms": [
      "web",
      "windows",
      "macos"
    ],
    "evidence": {
      "pricing": "free",
      "pricingNote": "官网无定价页且首页无付费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "unknown",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-76a784a6efb6",
    "title": "iLovePDF",
    "domain": "pdf",
    "href": "/site/nav-76a784a6efb6",
    "host": "ilovepdf.com",
    "icon": "/brand-icons/ilovepdf.png",
    "summary": "在线 PDF 工具集，合并、压缩、转换与编辑",
    "keywords": [
      "pdf",
      "合并",
      "压缩",
      "转换",
      "编辑",
      "在线"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "unknown",
      "pricingNote": "尚未完成定价页核验",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-1ca0f89ce1ba",
    "title": "Doc2X",
    "domain": "pdf",
    "href": "/site/nav-1ca0f89ce1ba",
    "host": "doc2x.noedgeai.com",
    "icon": "/brand-icons/doc2x-noedgeai.png",
    "summary": "PDF 解析与翻译平台，可把文档转成结构化文本并保留版式信息",
    "keywords": [
      "pdf",
      "markdown",
      "解析",
      "结构化",
      "翻译"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网首页付费信号「pricing」（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-16e4b9f4eb92",
    "title": "PDF.ai",
    "domain": "pdf",
    "href": "/site/nav-16e4b9f4eb92",
    "host": "pdf.ai",
    "icon": "/brand-icons/pdf.png",
    "summary": "PDF 对话工具，上传 PDF 后可提问、总结并提取关键信息",
    "keywords": [
      "pdf",
      "提问",
      "总结",
      "对话"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网定价页 https://pdf.ai/pricing 存在且首页无免费信号（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "unknown",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-eba972ae6b88",
    "title": "TinyWow",
    "domain": "pdf",
    "href": "/site/nav-eba972ae6b88",
    "host": "tinywow.com",
    "icon": "/brand-icons/tinywow.png",
    "summary": "免费在线工具箱，提供 200 多个 PDF、图片、视频与 AI 写作小工具",
    "keywords": [
      "pdf",
      "免费",
      "工具箱",
      "压缩",
      "合并"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "unknown",
      "pricingNote": "尚未完成定价页核验",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "en",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-712277467261",
    "title": "TreeMind树图",
    "domain": "mindmap",
    "href": "/site/nav-712277467261",
    "host": "shutu.cn",
    "icon": "/brand-icons/shutu.png",
    "summary": "一句话生成思维导图的国产工具，支持多人协作与多端同步",
    "keywords": [
      "思维导图",
      "脑图",
      "协作",
      "中文",
      "国产"
    ],
    "platforms": [
      "web",
      "windows",
      "macos"
    ],
    "evidence": {
      "pricing": "unknown",
      "pricingNote": "尚未完成定价页核验",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-e79d7b0ce016",
    "title": "知犀AI",
    "domain": "mindmap",
    "href": "/site/nav-e79d7b0ce016",
    "host": "zhixi.com",
    "icon": "/brand-icons/zhixi.png",
    "summary": "AI 思维导图工具，一句话生成导图并支持大纲与导图互转，覆盖多端",
    "keywords": [
      "思维导图",
      "大纲",
      "互转",
      "中文",
      "脑图"
    ],
    "platforms": [
      "web",
      "windows",
      "macos"
    ],
    "evidence": {
      "pricing": "unknown",
      "pricingNote": "尚未完成定价页核验",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "cn_direct",
      "alive": "unverified",
      "verifiedAt": null
    }
  },
  {
    "id": "nav-54401b5bd249",
    "title": "Mapify",
    "domain": "mindmap",
    "href": "/site/nav-54401b5bd249",
    "host": "mapify.so",
    "icon": "/brand-icons/mapify.png",
    "summary": "XMIND 团队的 AI 导图工具，可把文章、视频与文档一键转成思维导图",
    "keywords": [
      "思维导图",
      "文章",
      "视频",
      "文档",
      "脑图"
    ],
    "platforms": [
      "web",
      "extension"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网首页付费信号「pricing」（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "zh",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  },
  {
    "id": "nav-a08f52468d2c",
    "title": "Whimsical",
    "domain": "mindmap",
    "href": "/site/nav-a08f52468d2c",
    "host": "whimsical.com",
    "icon": "/brand-icons/whimsical.png",
    "summary": "面向产品团队的在线白板与文档工具，可画思维导图、流程图并协作编辑",
    "keywords": [
      "思维导图",
      "流程图",
      "协作",
      "白板"
    ],
    "platforms": [
      "web"
    ],
    "evidence": {
      "pricing": "paid",
      "pricingNote": "官网首页付费信号「pricing」（2026-12-02 实测）",
      "noLogin": "unknown",
      "noLoginNote": "注册要求尚未核验",
      "chinese": "en",
      "region": "global",
      "alive": "unverified",
      "verifiedAt": "2026-12-02"
    }
  }
] as const
