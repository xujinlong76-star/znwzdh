import type { LongtailTopic } from './longtail-topics-types'

/**
 * 首批 5 个长尾任务专题（2026-12-25 长期C 阶段1）：
 * 免费在线抠图 / 免费AI写作 / 写论文常用网站 / 查快递 / 追剧推荐。
 * 所有 siteId 均经 scripts 逐一核对存在于 navigation.json（enabled !== false），
 * 零编造评分、零虚构免费/免注册承诺；不确定字段一律如实标 unknown。
 */
export const LONGTAIL_TOPICS_BATCH1: readonly LongtailTopic[] = [
  {
    slug: 'free-bg-remover',
    query: '免费在线抠图',
    group: '图片设计',
    verdict: '单张快速抠图优先选 Adobe Express 或 Pixlr Remove BG（网页直用）；电商白底与批量商品图可选 Photoroom、PicWish 或抠抠图，导出高清前建议留意各自免费分辨率限制。',
    entries: [
      { siteId: 'nav-913f742a0d26', pricing: 'freemium', chinese: 'yes', registration: 'no', bestFor: '单张人像/商品快速去背景导出透明 PNG', note: '首次网页可用，进阶模板需账号' },
      { siteId: 'nav-6f5f8bed5bfb', pricing: 'freemium', chinese: 'partial', registration: 'no', bestFor: '轻量网页即开即抠，无需安装', note: '复杂发丝边缘可再精修' },
      { siteId: 'nav-1a13a4784907', pricing: 'freemium', chinese: 'partial', registration: 'unknown', bestFor: '电商商品图换白底与场景图合成', note: '高清与批量导出按官方套餐计费' },
      { siteId: 'nav-11dd187804ec', pricing: 'freemium', chinese: 'yes', registration: 'unknown', bestFor: '国内直连、人像与电商图抠图换底' },
      { siteId: 'nav-f735050af66d', pricing: 'freemium', chinese: 'yes', registration: 'unknown', bestFor: '中文界面批量抠图生成透明底' },
      { siteId: 'nav-6027efacf673', pricing: 'freemium', chinese: 'no', registration: 'unknown', bestFor: '跨境商品主图去背景与尺寸调整' },
      { siteId: 'nav-d94a251fcba0', pricing: 'freemium', chinese: 'yes', registration: 'yes', bestFor: '抠图后顺便套用中文海报模板' },
      { siteId: 'nav-72d5af2c79e4', pricing: 'freemium', chinese: 'no', registration: 'unknown', bestFor: '图标与轻量插画素材背景移除' },
    ],
    faqs: [
      { q: '在线抠图工具哪些能免注册先试？', a: 'Adobe Express 与 Pixlr Remove BG 在网页端可直接上传单张图片体验去背景；批量导出、云端保存历史记录或套用模板通常需要登录账号，具体以各站当前提示为准。' },
      { q: '所谓「免费在线抠图」导出高清图收费吗？', a: '多数商业 AI 抠图采用「低清预览免费、高清原图或批量额度付费」模式。日常头像与小图一般够用，印刷或电商大尺寸主图建议导出前确认像素与额度限制。' },
      { q: '涉及证件照或敏感照片如何注意隐私？', a: '云端抠图需要上传原图到服务商服务器。建议优先查阅各站隐私删除政策，避免上传含身份证号、银行卡等敏感原件；对隐私要求极高时优先使用本地工具处理。' },
    ],
    relatedSlugs: ['online-image-compress', 'ai-image-generator', 'free-stock-photos'],
    categoryHint: '图片编辑与设计工具',
    disclaimer: '费用与导出分辨率限制随各官网政策变动，表格标注仅作初筛参考，最终以各官网当前说明为准。',
  },
  {
    slug: 'free-ai-writing',
    query: '免费AI写作',
    group: 'AI效率',
    verdict: '中文长文与公众号稿优先用 Kimi、豆包、DeepSeek 或文心一言；英文语法润色与语气调整优先用 Grammarly 与 DeepL Write，重要事实发布前需人工复核。',
    entries: [
      { siteId: 'nav-8a13a0d53f1b', pricing: 'freemium', chinese: 'yes', registration: 'yes', bestFor: '长文档阅读总结与中文内容初稿' },
      { siteId: 'nav-2685c645b208', pricing: 'freemium', chinese: 'yes', registration: 'yes', bestFor: '日常文案、邮件润色与提纲头脑风暴' },
      { siteId: 'nav-9336ef9971b1', pricing: 'freemium', chinese: 'yes', registration: 'yes', bestFor: '逻辑梳理、技术写作与结构化改写' },
      { siteId: 'nav-c9117d4ee05c', pricing: 'freemium', chinese: 'yes', registration: 'yes', bestFor: '中文办公文档与常用体裁辅助起草' },
      { siteId: 'nav-6599732737b8', pricing: 'freemium', chinese: 'yes', registration: 'yes', bestFor: '中文问答、大纲拓展与通用写作' },
      { siteId: 'nav-59d422f6f2b9', pricing: 'freemium', chinese: 'yes', registration: 'yes', bestFor: '中文校对、续写与营销文案辅助' },
      { siteId: 'nav-205506d136ca', pricing: 'freemium', chinese: 'no', registration: 'yes', bestFor: '英文拼写语法检查与职场邮件润色' },
      { siteId: 'nav-88ab02ac346e', pricing: 'freemium', chinese: 'partial', registration: 'unknown', bestFor: '英文/多语种句子自然度重写' },
    ],
    faqs: [
      { q: '中文日常写作先选哪几款？', a: 'Kimi、豆包、DeepSeek、文心一言和智谱清言均提供网页端中文对话与基础写作能力，国内访问顺畅。长资料提炼可优先尝试 Kimi，逻辑论证与技术稿可优先对照 DeepSeek。' },
      { q: 'AI 生成的文章可以直接发布或投稿吗？', a: '不建议未经复核直接发布。模型可能产生事实错误、过时数据或同质化句式，正式发表前应人工核实数据来源并按平台规范标注或改写。' },
      { q: '这些工具免费额度够用吗？', a: '以上产品大多提供基础免费网页版，高频调用、长上下文或高级模型额度可能受限或需订阅。具体用量限制请以各官网会员与定价页为准。' },
    ],
    relatedSlugs: ['paper-writing-sites', 'ppt-presentation-ai', 'online-translation'],
    categoryHint: 'AI 对话与写作工具',
  },
  {
    slug: 'paper-writing-sites',
    query: '写论文常用网站',
    group: '办公学术',
    verdict: '中文文献检索进中国知网与国家哲学社会科学文献中心，外文查引与预印本用 Google Scholar 与 arXiv，文献管理用 Zotero，精读笔记可搭配 Gemini Notebook。',
    entries: [
      { siteId: 'nav-3328def7415c', pricing: 'freemium', chinese: 'yes', registration: 'yes', bestFor: '中文期刊、硕博学位论文权威检索', note: '机构校园网或付费账号下载全文' },
      { siteId: 'nav-89bde19a0875', pricing: 'official', chinese: 'yes', registration: 'yes', bestFor: '哲学社科类中文开放免费学术文献' },
      { siteId: 'nav-8cc857bd66f6', pricing: 'free', chinese: 'yes', registration: 'no', bestFor: '全球学术论文与引用链检索', note: '国内直连受网络环境影响' },
      { siteId: 'nav-bd7aa388347c', pricing: 'free', chinese: 'no', registration: 'no', bestFor: '计算机、物理、数学等最新预印本' },
      { siteId: 'nav-0be23b0ec85c', pricing: 'freemium', chinese: 'yes', registration: 'no', bestFor: '开源跨平台文献收集、批注与引文排版', note: '本地免费，大云空间按需付费' },
      { siteId: 'nav-0ab4df3bab56', pricing: 'free', chinese: 'no', registration: 'no', bestFor: '追踪最新开源 AI 研究论文趋势' },
      { siteId: 'nav-9dcbc81296d5', pricing: 'freemium', chinese: 'partial', registration: 'yes', bestFor: '基于上传论文 PDF 做有出处的摘要问答' },
      { siteId: 'nav-b24050e17e31', pricing: 'freemium', chinese: 'yes', registration: 'yes', bestFor: '中文科研辅助写作与文献整理' },
    ],
    faqs: [
      { q: '哪些论文网站可以免费下载全文？', a: 'arXiv（理工与 AI 预印本）、国家哲学社会科学文献中心（中文社科）与 Hugging Face Papers 索引的公开论文可直接免费阅读或下载；中国知网等库通常依赖高校机构权限或按篇付费。' },
      { q: '毕业论文管理参考文献推荐用什么？', a: 'Zotero 是开源免费的桌面文献管理工具，支持浏览器一键抓取题录并自动生成 GB/T 7714 等引用格式，适合长期积累与论文返修。' },
      { q: '用 AI 辅助写论文有哪些合规边界？', a: 'AI 可用于梳理文献要点、润色语法和检查逻辑衔接，但严禁编造参考文献、实验数据或未核实结论；最终是否允许及需否声明请遵循所在高校与目标期刊规定。' },
    ],
    relatedSlugs: ['free-ai-writing', 'online-translation', 'pdf-online-tools'],
    categoryHint: '学术研究与效率工具',
  },
  {
    slug: 'track-express',
    query: '查快递',
    group: '生活查询',
    verdict: '单票直查推荐顺丰速运与圆通速递官网（输入运单号免注册可查）；电商包裹直接在淘宝、京东、天猫或拼多多订单页查看实时物流与售后。',
    entries: [
      { siteId: 'nav-fd71b93480c0', pricing: 'official', chinese: 'yes', registration: 'no', bestFor: '顺丰寄件下单与运单轨迹官方查询' },
      { siteId: 'nav-cfff99198322', pricing: 'official', chinese: 'yes', registration: 'no', bestFor: '圆通包裹物流单号与网点官方查询' },
      { siteId: 'nav-29bea3ce4550', pricing: 'official', chinese: 'yes', registration: 'yes', bestFor: '淘宝订单包裹物流跟踪（可联动菜鸟）' },
      { siteId: 'nav-8aca4a15bb97', pricing: 'official', chinese: 'yes', registration: 'yes', bestFor: '京东自营与第三方包裹实时轨迹查询' },
      { siteId: 'nav-2ad61b208d04', pricing: 'official', chinese: 'yes', registration: 'yes', bestFor: '天猫旗舰店订单物流与配送进度' },
      { siteId: 'nav-211fca1bfa4d', pricing: 'official', chinese: 'yes', registration: 'yes', bestFor: '拼多多已购订单快递与驿站取件跟踪' },
    ],
    faqs: [
      { q: '没有账号怎么直接查快递单号？', a: '打开顺丰速运或圆通速递官网，在运单查询框输入完整单号即可查看官网物流节点（部分敏感收寄信息会按隐私规则脱敏）。' },
      { q: '网购包裹不知道是哪家快递怎么查？', a: '直接登录下单的淘宝、京东、天猫或拼多多账号，在「我的订单」中即可看到承运商名称、运单号及实时轨迹；阿里系订单还可由站内子站直达菜鸟物流。' },
      { q: '58q8 会收集我的快递单号吗？', a: '不会。本页只提供各承运商与电商平台官网入口，不提供代查接口也不存储任何运单号或手机号，请认准官方域名防诈骗短信。' },
    ],
    relatedSlugs: ['official-gov-services', 'english-learning-exam'],
    categoryHint: '生活服务与电商入口',
    disclaimer: '本站不提供虚构的聚合查单接口；所有查询均跳转至承运商或下单平台官方网站完成。',
  },
  {
    slug: 'drama-recommendations',
    query: '追剧推荐',
    group: '生活查询',
    verdict: '先在豆瓣查真实口碑与分集短评，再按版权平台直达腾讯视频、爱奇艺、优酷、芒果TV 或 B站观看；竖屏短剧可看红果短剧与出海短剧入口。',
    entries: [
      { siteId: 'nav-b0ac61074c51', pricing: 'free', chinese: 'yes', registration: 'no', bestFor: '剧集检索、真实观众短评与片单筛选' },
      { siteId: 'nav-8652182b18e7', pricing: 'freemium', chinese: 'yes', registration: 'yes', bestFor: '热播国产剧、动漫、综艺与纪录片' },
      { siteId: 'nav-675c7a57840e', pricing: 'freemium', chinese: 'yes', registration: 'yes', bestFor: '迷雾剧场、独播剧集与电影片库' },
      { siteId: 'nav-9d3e930967bf', pricing: 'freemium', chinese: 'yes', registration: 'yes', bestFor: '经典剧集、悬疑网剧与综艺节目' },
      { siteId: 'nav-193880f6c388', pricing: 'freemium', chinese: 'yes', registration: 'yes', bestFor: '湖南系综艺、都市剧与自制内容' },
      { siteId: 'nav-851b8e2cbc38', pricing: 'freemium', chinese: 'yes', registration: 'no', bestFor: '纪录片、番剧、影评解说与弹幕追更' },
      { siteId: 'nav-557388e01d50', pricing: 'freemium', chinese: 'yes', registration: 'unknown', bestFor: '免费向竖屏短剧与爽剧内容入口' },
      { siteId: 'nav-33fd24586389', pricing: 'freemium', chinese: 'partial', registration: 'unknown', bestFor: '海外精品竖屏短剧正版平台' },
    ],
    faqs: [
      { q: '想避雷挑剧先去哪里看评价？', a: '建议先在豆瓣查看题材标签、演职员与近期长短评，再前往对应版权视频平台试看前两集；本站不自行编造剧集评分或排行榜。' },
      { q: '热播剧一般分布在哪几家正版平台？', a: '国产剧集与综艺主要集中在腾讯视频、爱奇艺、优酷与芒果TV；纪录片、动画及深度影评解说可优先去哔哩哔哩。部分剧集需要对应平台会员解锁全集。' },
      { q: '哪里可以合法看竖屏短剧？', a: '国内可查看红果短剧，海外英文/出海短剧可查看 ReelShort 等正版入口；付费解锁集数与免费观看规则以各平台端内说明为准。' },
    ],
    relatedSlugs: ['ai-video-generator', 'music-audio-ai'],
    categoryHint: '影音娱乐与短剧专区',
  },
]
