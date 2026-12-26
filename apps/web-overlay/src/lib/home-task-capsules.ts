/**
 * 首页任务胶囊纯数据与查询模块（长期 C · 阶段 1）。
 *
 * 演进路径：
 *   - 阶段 1（本文件）：精选 + 10 个高频生活/办公/开发任务胶囊，全部引用已核验的
 *     站内 /site/<id>、真实 SCENE_PACKS 场景包与真实垂直路由，所有 /brand-icons/*
 *     图标均经磁盘实存校验，零广告、零虚假评分、零硬编码站点数；
 *   - 阶段 2（后续）：按数据扩充任务覆盖面与自动健康巡检；
 *   - 阶段 3（后续）：接入用户偏好与个性化场景包排序。
 */

export type HomeTaskCapsuleIconKey =
  | 'sparkles'
  | 'express'
  | 'drama'
  | 'ai'
  | 'gov'
  | 'cutout'
  | 'paper'
  | 'ppt'
  | 'translate'
  | 'weather'
  | 'code'
  | 'scenes'
  | 'videos'
  | 'direct'
  | 'similar'
  | 'compare'
  | 'marketplace'

export interface HomeTaskEntry {
  id: string
  title: string
  subtitle: string
  /** 一律走站内相对路径：/site/<id>、/scenes/<id> 或垂直频道页 */
  href: string
  /** 仅用于已核验的本地品牌图标路径（/brand-icons/*） */
  icon?: string
  /** SiteFavicon 兜底域名提示（站内图标加载异常时用） */
  siteUrl?: string
  /** 无本地品牌图时，垂直频道入口使用的语义图标键 */
  hubIcon?: HomeTaskCapsuleIconKey
  /** 简短事实标签：如「站内详情」「场景包」「频道」「官方入口」 */
  tag?: string
}

export interface HomeTaskCapsule {
  id: string
  label: string
  description: string
  iconKey: HomeTaskCapsuleIconKey
  /** 关联站内检索词，用于「站内搜全部」与多引擎快捷外搜 */
  searchQuery: string
  /** 「查看全部」站内目标（/search?q=... 或垂直页） */
  moreHref: string
  moreLabel: string
  /** 可选：关联真实存在的 SCENE_PACKS 场景包详情页 */
  sceneHref?: string
  sceneLabel?: string
  entries: HomeTaskEntry[]
}

export interface HomeFeaturedHubLink {
  id: string
  label: string
  href: string
  iconKey: HomeTaskCapsuleIconKey
  desc: string
}

export const DEFAULT_TASK_CAPSULE_ID = 'featured'
/** 同页切换任务胶囊事件（Spotlight / 快捷入口在首页直接切换，不依赖重新挂载）。 */
export const HOME_TASK_SELECT_EVENT = 'navhub:task-select'

export const HOME_TASK_CAPSULES: readonly HomeTaskCapsule[] = [
  {
    id: 'featured',
    label: '精选',
    description: '跨任务直达常用工具与官方入口，点上方胶囊按办事场景筛选。',
    iconKey: 'sparkles',
    searchQuery: 'AI 工具',
    moreHref: '/sites',
    moreLabel: '浏览站点总览',
    sceneHref: '/scenes/make-ppt',
    sceneLabel: '热门场景包',
    entries: [
      {
        id: 'feat-gov',
        title: '国家政务服务平台',
        subtitle: '全国一体化官方政务办事入口',
        href: '/site/nav-d50d05676f74',
        icon: '/brand-icons/gjzwfw-gov.png',
        siteUrl: 'https://gjzwfw.www.gov.cn',
        tag: '官方入口',
      },
      {
        id: 'feat-deepseek',
        title: 'DeepSeek Harness',
        subtitle: '开源 AI 智能体与开发协作工具',
        href: '/site/nav-bbcdb118d8b3',
        icon: '/brand-icons/deepseek-ai-deepseek-harness.png',
        siteUrl: 'https://github.com/deepseek-ai/deepseek-harness',
        tag: '站内详情',
      },
      {
        id: 'feat-kimi-ppt',
        title: 'Kimi PPT助手',
        subtitle: '一句话或文档快速生成演示文稿',
        href: '/site/nav-1a3d3fffa479',
        icon: '/brand-icons/kimi-2.png',
        siteUrl: 'https://www.kimi.com/slides',
        tag: '站内详情',
      },
      {
        id: 'feat-photoroom',
        title: 'Photoroom',
        subtitle: '在线智能抠图、换背景与商品图制作',
        href: '/site/nav-1a13a4784907',
        icon: '/brand-icons/photoroom.png',
        siteUrl: 'https://www.photoroom.com/',
        tag: '站内详情',
      },
      {
        id: 'feat-scholar',
        title: 'Google Scholar',
        subtitle: '学术论文、专利与引用关系检索',
        href: '/site/nav-8cc857bd66f6',
        icon: '/brand-icons/scholar-google.png',
        siteUrl: 'https://scholar.google.com',
        tag: '站内详情',
      },
      {
        id: 'feat-deepl',
        title: 'DeepL',
        subtitle: '多语言文本与文档高质量互译',
        href: '/site/nav-304c54b2f987',
        icon: '/brand-icons/deepl.png',
        siteUrl: 'https://www.deepl.com/zh',
        tag: '站内详情',
      },
      {
        id: 'feat-moji',
        title: '墨迹天气',
        subtitle: '本地天气预报、预警与空气质量',
        href: '/site/nav-585fa0c618e7',
        icon: '/brand-icons/moji.png',
        siteUrl: 'https://www.moji.com/zh-CN',
        tag: '站内详情',
      },
      {
        id: 'feat-bolt',
        title: 'Bolt.new',
        subtitle: '浏览器内用提示词生成并部署全栈应用',
        href: '/site/nav-2a10bfd014f5',
        icon: '/brand-icons/bolt.png',
        siteUrl: 'https://bolt.new/',
        tag: '站内详情',
      },
    ],
  },
  {
    id: 'express',
    label: '查快递',
    description: '直达快递官网查单寄件，也可直接用下方多引擎搜索具体单号。',
    iconKey: 'express',
    searchQuery: '查快递单号',
    moreHref: '/search?q=%E5%BF%AB%E9%80%92',
    moreLabel: '站内搜快递',
    entries: [
      {
        id: 'exp-sf',
        title: '顺丰速运',
        subtitle: '运单追踪、寄件预约与时效运费查询',
        href: '/site/nav-fd71b93480c0',
        icon: '/brand-icons/sf-express.png',
        siteUrl: 'https://www.sf-express.com',
        tag: '官方入口',
      },
      {
        id: 'exp-yto',
        title: '圆通速递',
        subtitle: '国内快递查询、网点查找与在线下单',
        href: '/site/nav-cfff99198322',
        icon: '/brand-icons/yto.png',
        siteUrl: 'https://www.yto.net.cn',
        tag: '官方入口',
      },
      {
        id: 'exp-search',
        title: '站内搜索快递与物流',
        subtitle: '按关键词查看全部相关收录与平替入口',
        href: '/search?q=%E5%BF%AB%E9%80%92',
        hubIcon: 'express',
        tag: '站内检索',
      },
    ],
  },
  {
    id: 'drama',
    label: '看剧',
    description: '追短剧、看长剧与技术视频入口集中直达，料金以各平台页面为准。',
    iconKey: 'drama',
    searchQuery: '看剧 短剧',
    moreHref: '/drama',
    moreLabel: '进入短剧频道',
    sceneHref: '/scenes/watch-drama',
    sceneLabel: '追短剧场景包',
    entries: [
      {
        id: 'drama-hongguo',
        title: '红果短剧',
        subtitle: '竖屏短剧合集与连载追更入口',
        href: '/site/nav-557388e01d50',
        icon: '/brand-icons/hongguo.jpg',
        siteUrl: 'https://hongguoduanju.com/',
        tag: '站内详情',
      },
      {
        id: 'drama-qq',
        title: '腾讯视频',
        subtitle: '微短剧专区、影视与综艺正片平台',
        href: '/site/nav-8652182b18e7',
        icon: '/brand-icons/v-qq-com.png',
        siteUrl: 'https://v.qq.com',
        tag: '站内详情',
      },
      {
        id: 'drama-iqiyi',
        title: '爱奇艺',
        subtitle: '高清剧集、电影与短剧专区',
        href: '/site/nav-675c7a57840e',
        icon: '/brand-icons/iqiyi.png',
        siteUrl: 'https://www.iqiyi.com',
        tag: '站内详情',
      },
      {
        id: 'drama-youku',
        title: '优酷',
        subtitle: '热播影视与短剧更新入口',
        href: '/site/nav-9d3e930967bf',
        icon: '/brand-icons/youku.png',
        siteUrl: 'https://www.youku.com',
        tag: '站内详情',
      },
      {
        id: 'drama-mgtv',
        title: '芒果TV',
        subtitle: '综艺节目与青春题材短剧',
        href: '/site/nav-193880f6c388',
        icon: '/brand-icons/mgtv.png',
        siteUrl: 'https://www.mgtv.com',
        tag: '站内详情',
      },
      {
        id: 'drama-bili',
        title: '哔哩哔哩',
        subtitle: '纪录片、影视解说与学习视频社区',
        href: '/site/nav-851b8e2cbc38',
        icon: '/brand-icons/out-w3-bilibili-com.png',
        siteUrl: 'https://www.bilibili.com',
        tag: '站内详情',
      },
      {
        id: 'drama-hub',
        title: '站内短剧频道',
        subtitle: '浏览收录短剧榜单、分类与追更工具',
        href: '/drama',
        hubIcon: 'drama',
        tag: '频道',
      },
      {
        id: 'drama-scene',
        title: '追短剧场景包',
        subtitle: '按找短剧平台到长剧影视逐步直达',
        href: '/scenes/watch-drama',
        hubIcon: 'scenes',
        tag: '场景包',
      },
    ],
  },
  {
    id: 'free-ai',
    label: '找免费AI',
    description: '汇总开源、国产直连与办公 AI 入口，付费与免费额度以详情页核验及官网为准。',
    iconKey: 'ai',
    searchQuery: '免费 AI',
    moreHref: '/search?q=%E5%85%8D%E8%B4%B9AI',
    moreLabel: '站内搜免费 AI',
    sceneHref: '/scenes/build-agent',
    sceneLabel: '智能体场景包',
    entries: [
      {
        id: 'ai-deepseek',
        title: 'DeepSeek Harness',
        subtitle: '开源 AI 智能体框架与自动化工具',
        href: '/site/nav-bbcdb118d8b3',
        icon: '/brand-icons/deepseek-ai-deepseek-harness.png',
        siteUrl: 'https://github.com/deepseek-ai/deepseek-harness',
        tag: '开源',
      },
      {
        id: 'ai-chatglm',
        title: '智谱清影',
        subtitle: '文生视频与图生视频创作入口',
        href: '/site/nav-a08dc2c1f85f',
        icon: '/brand-icons/chatglm.png',
        siteUrl: 'https://chatglm.cn/video',
        tag: '站内详情',
      },
      {
        id: 'ai-wenxiaobai',
        title: '问小白',
        subtitle: '日常问答、资料检索与写作助手',
        href: '/site/nav-93189f510c16',
        icon: '/brand-icons/wenxiaobai.png',
        siteUrl: 'https://www.wenxiaobai.com/',
        tag: '站内详情',
      },
      {
        id: 'ai-kimi',
        title: 'Kimi PPT助手',
        subtitle: '文档总结与演示文稿辅助生成',
        href: '/site/nav-1a3d3fffa479',
        icon: '/brand-icons/kimi-2.png',
        siteUrl: 'https://www.kimi.com/slides',
        tag: '站内详情',
      },
      {
        id: 'ai-baidu-agent',
        title: '文心智能体平台',
        subtitle: '创建与发布自定义 AI 智能体应用',
        href: '/site/nav-6342b8bd905d',
        icon: '/brand-icons/agents-baidu.png',
        siteUrl: 'https://agents.baidu.com/',
        tag: '站内详情',
      },
      {
        id: 'ai-nano-work',
        title: '纳米Work',
        subtitle: '面向办公任务的智能体与流程工具',
        href: '/site/nav-8687fcade4bb',
        icon: '/brand-icons/work-n.png',
        siteUrl: 'https://work.n.cn/',
        tag: '站内详情',
      },
      {
        id: 'ai-qingliu',
        title: '智谱清流',
        subtitle: '可视化画布编排智能体工作流',
        href: '/site/nav-260400ef9a0b',
        icon: '/brand-icons/qingliu-zhipuai.png',
        siteUrl: 'https://qingliu.zhipuai.cn/',
        tag: '站内详情',
      },
      {
        id: 'ai-direct',
        title: '国内直连专题',
        subtitle: '查看已核验官网证据的国内可用清单',
        href: '/cn-direct',
        hubIcon: 'direct',
        tag: '专题',
      },
    ],
  },
  {
    id: 'gov',
    label: '办政务',
    description: '集中收录官方政务、税务、铁路购票与公安部等权威服务门户。',
    iconKey: 'gov',
    searchQuery: '政务 服务',
    moreHref: '/search?q=%E6%94%BF%E5%8A%A1',
    moreLabel: '站内搜政务服务',
    entries: [
      {
        id: 'gov-zwfw',
        title: '国家政务服务平台',
        subtitle: '全国一体化政务事项查询与办理',
        href: '/site/nav-d50d05676f74',
        icon: '/brand-icons/gjzwfw-gov.png',
        siteUrl: 'https://gjzwfw.www.gov.cn',
        tag: '官方入口',
      },
      {
        id: 'gov-cn',
        title: '中国政府网',
        subtitle: '国家与地方政务信息权威发布门户',
        href: '/site/nav-9091518d1b44',
        icon: '/brand-icons/gov-cn.png',
        siteUrl: 'https://www.gov.cn',
        tag: '官方入口',
      },
      {
        id: 'gov-tax',
        title: '国家税务局',
        subtitle: '税务政策查询与发票相关服务入口',
        href: '/site/nav-7260145fc032',
        icon: '/brand-icons/out-w3-inv-veri-chinatax-gov-cn.png',
        siteUrl: 'https://www.chinatax.gov.cn',
        tag: '官方入口',
      },
      {
        id: 'gov-12306',
        title: '铁路 12306',
        subtitle: '火车票与高铁票官方查询购票平台',
        href: '/site/nav-d9f255845165',
        icon: '/brand-icons/out-w1-12306-cn.png',
        siteUrl: 'https://www.12306.cn',
        tag: '官方入口',
      },
      {
        id: 'gov-mps',
        title: '公安部',
        subtitle: '公安部官方门户与政务资讯发布',
        href: '/site/nav-84cb66fcdde7',
        icon: '/brand-icons/mps-gov-cn.png',
        siteUrl: 'https://www.mps.gov.cn',
        tag: '官方入口',
      },
      {
        id: 'gov-search',
        title: '站内更多政务入口',
        subtitle: '检索考公、人社与地方服务页面',
        href: '/search?q=%E6%94%BF%E5%8A%A1',
        hubIcon: 'gov',
        tag: '站内检索',
      },
    ],
  },
  {
    id: 'cutout',
    label: '抠图',
    description: '一键去背景、商品图精修与透明 PNG 导出工具，均配真实本地品牌图标。',
    iconKey: 'cutout',
    searchQuery: '抠图 去背景',
    moreHref: '/search?q=%E6%8A%A0%E5%9B%BE',
    moreLabel: '站内搜抠图工具',
    sceneHref: '/scenes/photo-retouch',
    sceneLabel: '修图场景包',
    entries: [
      {
        id: 'cut-photoroom',
        title: 'Photoroom',
        subtitle: '商品图自动抠图、换背景与电商排版',
        href: '/site/nav-1a13a4784907',
        icon: '/brand-icons/photoroom.png',
        siteUrl: 'https://www.photoroom.com/',
        tag: '站内详情',
      },
      {
        id: 'cut-pixelcut',
        title: 'Pixelcut.ai',
        subtitle: '快速识别人物或商品主体并移除背景',
        href: '/site/nav-6027efacf673',
        icon: '/brand-icons/pixelcut.png',
        siteUrl: 'https://www.pixelcut.ai/',
        tag: '站内详情',
      },
      {
        id: 'cut-picwish',
        title: 'PicWish',
        subtitle: '智能抠图、换底色与电商图片处理',
        href: '/site/nav-11dd187804ec',
        icon: '/brand-icons/picwish.png',
        siteUrl: 'https://picwish.com/',
        tag: '站内详情',
      },
      {
        id: 'cut-icons8',
        title: 'Icons8 去背景',
        subtitle: '在线自动识别图片主体并去除背景',
        href: '/site/nav-72d5af2c79e4',
        icon: '/brand-icons/icons8-2.png',
        siteUrl: 'https://icons8.com/bgremover',
        tag: '站内详情',
      },
      {
        id: 'cut-koukoutu',
        title: '抠抠图',
        subtitle: '支持批量去背景并生成透明底图片',
        href: '/site/nav-f735050af66d',
        icon: '/brand-icons/koukoutu.png',
        siteUrl: 'https://www.koukoutu.com/',
        tag: '站内详情',
      },
      {
        id: 'cut-58pic',
        title: '千图设计室AI助手',
        subtitle: 'AI 智能抠图与海报设计配套',
        href: '/site/nav-d94a251fcba0',
        icon: '/brand-icons/58pic.png',
        siteUrl: 'https://www.58pic.com/',
        tag: '站内详情',
      },
    ],
  },
  {
    id: 'paper',
    label: '写论文',
    description: '覆盖查文献、读英文论文、学术检索与期刊数据库常用入口。',
    iconKey: 'paper',
    searchQuery: '论文 文献',
    moreHref: '/search?q=%E8%AE%BA%E6%96%87',
    moreLabel: '站内搜论文工具',
    sceneHref: '/scenes/write-paper',
    sceneLabel: '写论文场景包',
    entries: [
      {
        id: 'paper-scholar',
        title: 'Google Scholar',
        subtitle: '论文、专利与学术引用关系检索',
        href: '/site/nav-8cc857bd66f6',
        icon: '/brand-icons/scholar-google.png',
        siteUrl: 'https://scholar.google.com',
        tag: '站内详情',
      },
      {
        id: 'paper-cnki',
        title: '中国知网',
        subtitle: '中文期刊、学位论文与文献数据库',
        href: '/site/nav-3328def7415c',
        icon: '/brand-icons/out-w3-cnki-net.png',
        siteUrl: 'https://www.cnki.net',
        tag: '站内详情',
      },
      {
        id: 'paper-arxiv',
        title: 'arXiv',
        subtitle: '计算机、AI 与基础学科预印本论文库',
        href: '/site/nav-bd7aa388347c',
        icon: '/brand-icons/out-w3-arxiv-org.svg',
        siteUrl: 'https://arxiv.org',
        tag: '站内详情',
      },
      {
        id: 'paper-xlj',
        title: '小绿鲸',
        subtitle: '英文文献阅读、翻译与笔记整理',
        href: '/site/nav-41565f2dcced',
        icon: '/brand-icons/xljsci.png',
        siteUrl: 'https://www.xljsci.com/',
        tag: '站内详情',
      },
      {
        id: 'paper-qinyan',
        title: '沁言学术',
        subtitle: '科研写作辅助与文献管理工具',
        href: '/site/nav-b24050e17e31',
        icon: '/brand-icons/app-qinyanai.png',
        siteUrl: 'https://app.qinyanai.com/',
        tag: '站内详情',
      },
      {
        id: 'paper-cqvip',
        title: '维普',
        subtitle: '中文期刊检索与学术文献下载',
        href: '/site/nav-f5cd763016e6',
        icon: '/brand-icons/cqvip.png',
        siteUrl: 'https://www.cqvip.com/',
        tag: '站内详情',
      },
    ],
  },
  {
    id: 'ppt',
    label: '做PPT',
    description: '从大纲转幻灯片到模板美化，快速完成汇报与课程演示稿。',
    iconKey: 'ppt',
    searchQuery: 'PPT 演示文稿',
    moreHref: '/search?q=PPT',
    moreLabel: '站内搜 PPT 工具',
    sceneHref: '/scenes/make-ppt',
    sceneLabel: '做 PPT 场景包',
    entries: [
      {
        id: 'ppt-gamma',
        title: 'Gamma',
        subtitle: '文本一键生成演示文稿与图文页面',
        href: '/site/nav-e8c1d7818ad0',
        icon: '/brand-icons/gamma.png',
        siteUrl: 'https://gamma.app/',
        tag: '站内详情',
      },
      {
        id: 'ppt-kimi',
        title: 'Kimi PPT助手',
        subtitle: '上传文档或输入主题生成演示大纲',
        href: '/site/nav-1a3d3fffa479',
        icon: '/brand-icons/kimi-2.png',
        siteUrl: 'https://www.kimi.com/slides',
        tag: '站内详情',
      },
      {
        id: 'ppt-aippt',
        title: 'AiPPT',
        subtitle: '中文主题与文档一键转 PPT 工具',
        href: '/site/nav-71896a37d382',
        icon: '/brand-icons/aippt.png',
        siteUrl: 'https://www.aippt.cn/',
        tag: '站内详情',
      },
      {
        id: 'ppt-islide',
        title: 'iSlide AIPPT',
        subtitle: '大纲自动排版为结构化幻灯片',
        href: '/site/nav-f0b4ca4288c6',
        icon: '/brand-icons/islide.png',
        siteUrl: 'https://www.islide.cc/',
        tag: '站内详情',
      },
      {
        id: 'ppt-quark',
        title: '夸克PPT',
        subtitle: '网页与桌面端快速生成演示稿',
        href: '/site/nav-82afbba116e2',
        icon: '/brand-icons/ppt-quark.png',
        siteUrl: 'https://ppt.quark.cn/',
        tag: '站内详情',
      },
      {
        id: 'ppt-meitu',
        title: '美图AI PPT',
        subtitle: '带视觉模板风格的演示稿生成工具',
        href: '/site/nav-98feb90a0add',
        icon: '/brand-icons/designkit-2.png',
        siteUrl: 'https://www.designkit.cn/ppt',
        tag: '站内详情',
      },
    ],
  },
  {
    id: 'translate',
    label: '翻译',
    description: '覆盖文本、文档、图片与网页的多语言互译常用入口。',
    iconKey: 'translate',
    searchQuery: '翻译 文档',
    moreHref: '/search?q=%E7%BF%BB%E8%AF%91',
    moreLabel: '站内搜翻译工具',
    sceneHref: '/scenes/translate-doc',
    sceneLabel: '翻译场景包',
    entries: [
      {
        id: 'tr-deepl',
        title: 'DeepL',
        subtitle: '自然度高的多语言文本与文档互译',
        href: '/site/nav-304c54b2f987',
        icon: '/brand-icons/deepl.png',
        siteUrl: 'https://www.deepl.com/zh',
        tag: '站内详情',
      },
      {
        id: 'tr-google',
        title: 'Google翻译',
        subtitle: '支持多语种文本、文档与网页翻译',
        href: '/site/nav-e91bb97a1de5',
        icon: '/brand-icons/translate-google.png',
        siteUrl: 'https://translate.google.com/',
        tag: '站内详情',
      },
      {
        id: 'tr-bing',
        title: '必应翻译',
        subtitle: '微软在线翻译，覆盖百余种语言',
        href: '/site/nav-0b0ccc442f6b',
        icon: '/brand-icons/bing-3.png',
        siteUrl: 'https://www.bing.com/translator',
        tag: '站内详情',
      },
      {
        id: 'tr-baidu',
        title: '百度翻译',
        subtitle: '中文语境友好的文本与图片翻译',
        href: '/site/nav-d11f69acc4d3',
        icon: '/brand-icons/fanyi-baidu.png',
        siteUrl: 'https://fanyi.baidu.com/mtpe-individual/multimodal',
        tag: '站内详情',
      },
      {
        id: 'tr-ali',
        title: '阿里翻译',
        subtitle: '多语种与电商领域术语翻译服务',
        href: '/site/nav-bbeb84fb65ae',
        icon: '/brand-icons/translate-alibaba.png',
        siteUrl: 'https://translate.alibaba.com/',
        tag: '站内详情',
      },
      {
        id: 'tr-caiyun',
        title: '彩云小译',
        subtitle: '网页双语对照与文档辅助翻译',
        href: '/site/nav-0efb6f6dfb3f',
        icon: '/brand-icons/fanyi-caiyunapp.png',
        siteUrl: 'https://fanyi.caiyunapp.com/',
        tag: '站内详情',
      },
    ],
  },
  {
    id: 'weather',
    label: '查天气',
    description: '实时天气预报、降水预警与空气质量查询入口。',
    iconKey: 'weather',
    searchQuery: '天气预报',
    moreHref: '/weather',
    moreLabel: '进入天气页',
    entries: [
      {
        id: 'wx-moji',
        title: '墨迹天气',
        subtitle: '天气预报、气象预警与空气质量',
        href: '/site/nav-585fa0c618e7',
        icon: '/brand-icons/moji.png',
        siteUrl: 'https://www.moji.com/zh-CN',
        tag: '站内详情',
      },
      {
        id: 'wx-cma',
        title: '中国天气网',
        subtitle: '全国天气预报与灾害预警查询',
        href: '/site/nav-60bb52f1114d',
        icon: '/brand-icons/weather-com-cn.png',
        siteUrl: 'https://www.weather.com.cn/',
        tag: '官方入口',
      },
      {
        id: 'wx-hub',
        title: '站内天气工具',
        subtitle: '不授权定位也可手动查看城市预报',
        href: '/weather',
        hubIcon: 'weather',
        tag: '频道',
      },
    ],
  },
  {
    id: 'code',
    label: '写代码',
    description: '开源代码托管、AI 编程助手与浏览器全栈生成入口。',
    iconKey: 'code',
    searchQuery: '代码 开源',
    moreHref: '/search?q=%E4%BB%A3%E7%A0%81',
    moreLabel: '站内搜开发工具',
    sceneHref: '/scenes/write-code',
    sceneLabel: '写代码场景包',
    entries: [
      {
        id: 'code-github',
        title: 'GitHub',
        subtitle: '全球开源代码托管与项目协作平台',
        href: '/site/nav-6b7a84a89e85',
        icon: '/brand-icons/github.svg',
        siteUrl: 'https://github.com',
        tag: '站内详情',
      },
      {
        id: 'code-bolt',
        title: 'Bolt.new',
        subtitle: '浏览器内提示词生成并部署全栈应用',
        href: '/site/nav-2a10bfd014f5',
        icon: '/brand-icons/bolt.png',
        siteUrl: 'https://bolt.new/',
        tag: '站内详情',
      },
      {
        id: 'code-v0',
        title: 'v0',
        subtitle: '描述需求快速生成 React 界面代码',
        href: '/site/nav-bceb81c965d6',
        icon: '/brand-icons/v0.png',
        siteUrl: 'https://v0.app/',
        tag: '站内详情',
      },
      {
        id: 'code-claude',
        title: 'Claude Code',
        subtitle: '面向工程开发的 AI 编程协作工具',
        href: '/site/nav-7b3bfbfab573',
        icon: '/brand-icons/claude-2.png',
        siteUrl: 'https://claude.com/product/claude-code',
        tag: '站内详情',
      },
      {
        id: 'code-kimi',
        title: 'Kimi Code',
        subtitle: '代码理解、生成与研发辅助入口',
        href: '/site/nav-30302753d3bd',
        icon: '/brand-icons/kimi-3.png',
        siteUrl: 'https://www.kimi.com/code',
        tag: '站内详情',
      },
      {
        id: 'code-scene',
        title: '写代码场景包',
        subtitle: '按需求梳理到编码调试查看步骤清单',
        href: '/scenes/write-code',
        hubIcon: 'scenes',
        tag: '场景包',
      },
    ],
  },
] as const

export const HOME_FEATURED_HUB_LINKS: readonly HomeFeaturedHubLink[] = [
  { id: 'hub-scenes', label: '场景包', href: '/scenes', iconKey: 'scenes', desc: '按任务步骤找工具' },
  { id: 'hub-drama', label: '短剧', href: '/drama', iconKey: 'drama', desc: '追短剧与榜单' },
  { id: 'hub-videos', label: '视频', href: '/videos', iconKey: 'videos', desc: '实战与教程导航' },
  { id: 'hub-direct', label: '国内直连', href: '/cn-direct', iconKey: 'direct', desc: '核验可用 AI' },
  { id: 'hub-similar', label: '平替选型', href: '/similar', iconKey: 'similar', desc: '同类替代方案' },
  { id: 'hub-compare', label: '对比', href: '/compare', iconKey: 'compare', desc: '多站并排比较' },
  { id: 'hub-market', label: '插件市场', href: '/marketplace', iconKey: 'marketplace', desc: '扩展与网址包' },
] as const

export function getTaskCapsuleById(id: string | null | undefined): HomeTaskCapsule {
  const normalized = (id ?? '').trim().toLowerCase()
  if (normalized) {
    const found = HOME_TASK_CAPSULES.find((capsule) => capsule.id === normalized)
    if (found) return found
  }
  return HOME_TASK_CAPSULES[0]!
}
