#!/usr/bin/env node
/** W1063 百度网盘跨批重复描述修订核验：W1056 快照口径模拟替换后 FAIL=0 EXIT=0，不写回原稿。纯 Node + node:sqlite readOnly。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dir, '../..');
const dbPath = process.env.NAVHUB_DB || [path.join(root, 'data/navhub.db'), path.resolve(root, '../源码镜像/data/navhub.db')].find(p => fs.existsSync(p));
if (!dbPath) { console.error('DB_NOT_FOUND'); process.exit(2); }
const SRC = {
  "batch1": {
    "sha256": "52d877bd1c60e166a3bc914561ee992aae7b5b2b35e7b89af6937f586e7a3929",
    "bytes": 9555,
    "branch": "feat/dsh-sublink-copy-1225",
    "file": "wt-dsh-sublink-copy-1225/deliverables/content/sublink-copy-batch1-1225.json"
  },
  "batch2": {
    "sha256": "2a32db1dfdf6902e93f5f516b636e55c5fa74b75b1418f683a992d2bbabf6620",
    "bytes": 6299,
    "branch": "feat/dsh-top30-copy-batch2-1225",
    "file": "wt-dsh-top30-copy-batch2-1225/deliverables/content/top30-copy-batch2-1225.json"
  },
  "batch3": {
    "sha256": "d262ded0e5d3259b15237527c2dd335eb14093a20f9a4f2922990be215edbd24",
    "bytes": 6500,
    "branch": "feat/dsh-top30-copy-batch3-1225",
    "file": "wt-dsh-top30-copy-batch3-1225/deliverables/content/top30-copy-batch3-1225.json"
  },
  "dedup": {
    "sha256": "1d501daf2f6266ce221b2d18c7aa71bd2fd7f9786b41bb9eb8871284b48da070",
    "bytes": 29770,
    "branch": "feat/dsh-desc-dedup-1225",
    "file": "wt-dsh-desc-dedup-1225/deliverables/content/desc-dedup-batch-1225.json"
  }
};
const DATA = {
  "batch1": [
    {
      "id": "tieba-baidu-com",
      "label": "百度贴吧",
      "purpose": "兴趣主题社区与论坛",
      "detail": "按兴趣关键词进入主题吧，浏览帖子、攻略与讨论，也可发帖回帖并关注吧内动态。部分吧的发帖、私信与签到需登录百度账号；吧规与置顶说明以各吧页面为准。"
    },
    {
      "id": "zhidao-baidu-com",
      "label": "百度知道",
      "purpose": "问答社区",
      "detail": "检索生活常识、办公软件与专业问题的历史问答，也可提交新问题等待回答。查看已采纳回复与追问记录时留意发布时间，答案质量与适用范围以原文及评论反馈为准。"
    },
    {
      "id": "baike-baidu-com",
      "label": "百度百科",
      "purpose": "中文百科全书",
      "detail": "查询人物、机构、事件与科技概念的词条释义、参考资料和版本更新记录。词条内容由用户编辑并附引用来源，涉及争议或时效性强的信息建议对照原始参考资料核对。"
    },
    {
      "id": "pan-baidu-com",
      "label": "百度网盘",
      "purpose": "文件云存储与分享",
      "detail": "上传备份文档、照片与视频，按文件夹整理并生成提取码分享链接，支持多端同步与在线预览。免费空间与传输速率受账号权益限制，具体额度以账户页面显示为准。"
    },
    {
      "id": "map-baidu-com",
      "label": "百度地图",
      "purpose": "地图导航与本地服务",
      "detail": "查询地点位置、驾车与公交步行路线、实时路况及周边餐饮、加油与充电设施。路线耗时随路况变化，离线地图与语音包需按提示下载，数据更新以客户端显示为准。"
    },
    {
      "id": "fanyi-baidu-com",
      "label": "百度翻译",
      "purpose": "多语言翻译",
      "detail": "支持中英等多语种文本互译、词典释义、文档上传与网页翻译，并提供例句与发音参考。机器翻译适合快速理解大意，正式文书建议人工复核专业术语与格式。"
    },
    {
      "id": "wenku-baidu-com",
      "label": "百度文库",
      "purpose": "文档资料分享",
      "detail": "检索合同范本、课件讲义、行业报告与演示模板等用户上传文档，可在线预览目录与部分内容。下载或完整阅读部分文档需登录并依文档授权规则，版权以原作者标注为准。"
    },
    {
      "id": "baijiahao-baidu-com",
      "label": "百家号",
      "purpose": "创作者内容发布平台",
      "detail": "内容创作者与机构可在此发布图文、短视频并管理作品，查看审核状态、分发数据与收益明细。开通与提现需实名认证并遵守平台规范，规则以百家号后台公告为准。"
    },
    {
      "id": "yiyan-baidu-com",
      "label": "文心一言",
      "purpose": "百度AI助手",
      "detail": "通过对话完成问答、文稿润色、摘要提炼与代码辅助，也可上传文件辅助总结。生成内容需自行核对事实与时效，模型能力与可用功能以产品页面实际展示为准。"
    },
    {
      "id": "xueshu-baidu-com",
      "label": "百度学术",
      "purpose": "学术文献检索",
      "detail": "跨库检索中英文期刊论文、学位论文与专利，查看摘要、引用信息与获取入口。部分全文需通过所在机构或出版方获取，文献版本与引用次数以来源页面为准。"
    },
    {
      "id": "news-baidu-com",
      "label": "百度新闻",
      "purpose": "新闻聚合搜索",
      "detail": "按时政、财经、科技、体育等频道浏览资讯聚合，并可输入关键词检索近期报道。条目来自各媒体源，转载与发布时间以原文为准，热点排序随更新变化。"
    },
    {
      "id": "image-baidu-com",
      "label": "百度图片",
      "purpose": "图片搜索",
      "detail": "按关键词或上传图片检索相似画面，支持按尺寸、颜色、清晰度与格式筛选。图片版权归原发布方所有，商用前需自行核实授权范围与来源页面说明。"
    },
    {
      "id": "cloud-baidu-com",
      "label": "百度智能云",
      "purpose": "云计算与AI平台",
      "detail": "面向企业与开发者提供云服务器、对象存储、数据库、千帆大模型平台与接口文档。开通服务需注册并完成实名认证，计费、配额与可用区以控制台与产品说明为准。"
    },
    {
      "id": "cart-taobao-com",
      "label": "淘宝购物车",
      "purpose": "购物车管理",
      "detail": "集中查看已加入购物车的商品、规格与数量，勾选后可批量修改数量、凑单或进入结算。价格与库存随商家调整，优惠叠加与失效商品提示以结算页实时展示为准。"
    },
    {
      "id": "i-taobao-com",
      "label": "我的淘宝",
      "purpose": "订单与账号中心",
      "detail": "查看待付款、待发货、待收货与评价订单，管理收货地址、账户安全与优惠卡券，并跟进退款售后进度。需登录淘宝账号使用，订单状态以交易详情页记录为准。"
    },
    {
      "id": "s-taobao-com",
      "label": "淘宝搜索",
      "purpose": "商品搜索",
      "detail": "输入商品名或关键词检索商品，按销量、价格、信用与发货地等条件筛选并对比店铺。搜索结果与活动价随库存和商家设置变化，具体以商品详情页为准。"
    },
    {
      "id": "world-taobao-com",
      "label": "淘宝全球",
      "purpose": "海外购物入口",
      "detail": "集中浏览海外品牌与跨境商品入口，支持按国家和地区、品类查找，并查看保税或直邮的配送说明。跨境订单涉及清关与税费，时效与费用以商品页和结算提示为准。"
    },
    {
      "id": "myseller-taobao-com",
      "label": "千牛卖家中心",
      "purpose": "淘宝卖家经营后台",
      "detail": "淘宝商家用于管理在售商品、订单发货、售后处理、客服消息与店铺数据的经营后台。需使用已开店的卖家账号登录，功能权限与规则以千牛工作台及商家中心公告为准。"
    },
    {
      "id": "live-taobao-com",
      "label": "淘宝直播",
      "purpose": "电商直播",
      "detail": "观看商家与主播的商品讲解和直播间推荐，可在直播中点击商品卡下单、领券并参与互动。开播时间与优惠幅度由商家设定，商品库存与售后以直播间挂链详情页为准。"
    },
    {
      "id": "list-tmall-com",
      "label": "天猫搜索",
      "purpose": "商品类目搜索",
      "detail": "按品牌、类目与价格区间检索天猫商品，可筛选官方旗舰店、专卖店等店铺类型并查看活动频道。店铺资质与商品参数以店铺页和商品详情页标注为准。"
    },
    {
      "id": "myseller-tmall-com",
      "label": "天猫商家中心",
      "purpose": "商家经营后台",
      "detail": "天猫商家用于维护店铺商品、处理订单与售后、报名营销活动及查看经营数据的后台入口。需天猫店铺账号登录，可操作模块与活动报名条件以商家后台规则为准。"
    },
    {
      "id": "xinpin-tmall-com",
      "label": "天猫新品",
      "purpose": "新品首发频道",
      "detail": "汇集品牌新上架商品与首发活动的浏览入口，可按类目或品牌查看新品介绍与预约信息。上新节奏、首发价和限量规则由各品牌设定，以活动页与商品页实时说明为准。"
    }
  ],
  "batch2": [
    {
      "id": "b5fedf03-dd73-4698-822a-6f6fcf877fbd",
      "label": "Amazon",
      "purpose": "综合网购与数字服务入口",
      "detail": "亚马逊官网提供图书、数码、家居等商品选购，以及会员配送与数字内容入口；商品详情、运费和售后规则以各站点页面展示为准，部分服务需注册账号后使用。"
    },
    {
      "id": "ded3eb04-e888-40de-bef1-6b76e8fc8268",
      "label": "GitHub",
      "purpose": "代码托管与开源协作平台",
      "detail": "GitHub 以 Git 仓库托管为核心，提供代码评审、议题跟踪、项目看板与自动化工作流，个人与团队可据此协作开发；公开仓库可直接浏览，私有仓库与团队功能需注册并依套餐权限使用。"
    },
    {
      "id": "65edbb7c-f08f-4fbb-8339-7a336c4665d1",
      "label": "GitHub Codespaces",
      "purpose": "云端编码环境",
      "detail": "GitHub Codespaces 在浏览器或编辑器中提供预配置的云端开发环境，可直接打开仓库、运行代码与调试，并按需调整计算规格；可用时长与计费方式按账号套餐和仓库所属计划执行。"
    },
    {
      "id": "1d7b6e1e-b548-4e31-9ad3-c23c43c99acd",
      "label": "淘宝",
      "purpose": "综合网购与商品比价平台",
      "detail": "淘宝覆盖服饰、数码、家居与食品等日常消费类目，个人店铺与品牌店铺并存，支持购物车结算、物流查询与售后服务；浏览商品无需登录，下单和退款需登录账号并按交易页面规则办理。"
    },
    {
      "id": "a4a3a7d0-7ccc-4494-83dc-863e0d2f3029",
      "label": "Google 日历",
      "purpose": "日程安排与会议提醒",
      "detail": "Google 日历用于创建日程、设置提醒与发送会议邀请，可与邮箱联系人和视频会议入口联动，并支持按日、周、月视图查看安排；共享与多端同步需登录 Google 账号后使用。"
    },
    {
      "id": "d860991c-af9c-4590-bbbe-1b73c7352b5f",
      "label": "百度百科",
      "purpose": "中文百科词条检索",
      "detail": "百度百科收录人物、机构、地点与科技概念等中文词条，可查看释义、参考资料与编辑历史；条目由用户协作编写并标注引用来源，涉及时效或争议内容建议对照原始资料核实。"
    },
    {
      "id": "f4fc135c-b6a8-4082-a198-f1f40f9196a2",
      "label": "Internet Archive",
      "purpose": "网页快照与数字资料档案",
      "detail": "Internet Archive 保存网页历史快照、图书、音视频与软件等公开数字资料，支持按关键词和时间范围检索；部分资料受版权或借阅规则限制，下载与在线阅览权限以条目页说明为准。"
    },
    {
      "id": "a900e8d9-436c-4d4b-86ac-a9105f7aa025",
      "label": "Hugging Face",
      "purpose": "开源模型与数据集社区",
      "detail": "Hugging Face 提供开源模型权重、数据集与演示空间的托管和检索，支持在线体验、版本管理与接口调用；部分模型与数据集附带许可条件，商用前需查看仓库内的许可证与使用说明。"
    },
    {
      "id": "c99d86dd-36e6-4556-b335-fd3f8c13fc8b",
      "label": "OpenAI Sora",
      "purpose": "视频生成服务停用说明入口",
      "detail": "OpenAI Sora 条目当前指向官方停用说明页，提供内容导出与退款等相关信息；如需了解视频生成服务的最新状态或后续安排，请以 OpenAI 官网公告为准，本页不再提供在线生成功能。"
    },
    {
      "id": "94a84e15-df52-40f6-af8e-238a2ea7caa3",
      "label": "维基百科",
      "purpose": "自由内容百科全书",
      "detail": "维基百科是由志愿者协作编写的自由内容百科，中文版按主题、分类与词条检索知识条目，并展示编辑历史与来源引用；条目质量和时效性随编辑状态变化，引用时建议核对文末参考资料。"
    }
  ],
  "batch3": [
    {
      "id": "a21c79df-9804-443f-ae3d-8050363ca0f6",
      "label": "世界卫生组织",
      "purpose": "国际公共卫生信息与指南",
      "detail": "世界卫生组织官网发布全球传染病监测、健康统计、诊疗与防控指南及成员国的公共卫生公告，资料多以英文为主并附部分中文页面；具体建议与疫情数据以官方最新公告与数据集为准。"
    },
    {
      "id": "b1de2507-4567-408f-a4f2-773ad60dc6f4",
      "label": "W3C",
      "purpose": "万维网技术标准与规范",
      "detail": "W3C 制定并公开 HTML、CSS、无障碍等 Web 技术标准，提供工作组动态、规范草案、候选推荐标准与实施资料；开发者查阅时请留意文档版本状态，正式推荐标准与工作草案的适用阶段不同。"
    },
    {
      "id": "b3379969-6864-4849-8f72-0aff0b3f738d",
      "label": "百度网盘",
      "purpose": "文件云存储与分享",
      "detail": "百度网盘用于上传备份文档、照片与视频，整理文件夹并生成提取码分享链接，支持在线预览与多端同步；免费空间、传输速率与会员权益依账号套餐变化，具体额度以账户页面显示为准。"
    },
    {
      "id": "a2d5c334-e475-42ba-8bcc-4adfc2f4f85e",
      "label": "Python",
      "purpose": "Python 官方语言与文档门户",
      "detail": "Python 官网提供解释器下载、语言参考、标准库文档、教程与版本发布说明，是脚本开发、数据处理与服务端开发的入口；安装时请按操作系统选择受支持的版本，旧版本停止维护后不再接收安全更新。"
    },
    {
      "id": "aa5048ba-8b90-42e8-94e8-f307d7aa5344",
      "label": "Google Analytics",
      "purpose": "网站流量与事件分析",
      "detail": "Google Analytics 用于统计访问量、用户来源、页面停留与转化事件，支持按维度拆分报表并配置目标追踪；部署需按隐私法规取得相应同意并配置数据流，数据延迟与采样规则以后台说明为准。"
    },
    {
      "id": "af831077-67a2-41c0-ab27-b75748911d3f",
      "label": "Azure 云设计模式",
      "purpose": "云端架构模式参考目录",
      "detail": "该目录整理缓存、重试、熔断、队列与分区等分布式系统常见设计模式，逐条说明适用场景、取舍与 Azure 实现参考；内容属于架构方法论资料，具体服务限额与计费需另查对应产品文档。"
    },
    {
      "id": "f7a63a6c-cf42-4a3c-8d07-1af57a5a14b4",
      "label": "Google Workspace",
      "purpose": "协同办公与云盘套件",
      "detail": "Google Workspace 将邮箱、在线文档、表格、幻灯片与云盘整合在同一账号体系下，支持多人实时协作、权限分享与会议联动；个人版与企业版的存储配额和管理功能不同，以所选套餐为准。"
    },
    {
      "id": "62cb71b8-08b6-4a28-b85a-f2b04f26bc11",
      "label": "支付宝",
      "purpose": "支付与生活服务入口",
      "detail": "支付宝提供转账付款、水电缴费、出行乘车与理财等生活服务入口，也承载各类小程序与政务民生服务；使用付款与理财功能需完成实名认证，活动规则与手续费以页面实时提示为准。"
    },
    {
      "id": "db299c51-b683-4699-b400-8e38df4bcca9",
      "label": "企鹅号",
      "purpose": "腾讯内容创作与分发平台",
      "detail": "企鹅号面向创作者与机构提供图文、视频内容的发布、审核与多端分发管理，并展示阅读数据与收益结算入口；开通权益和分成规则以平台后台公告为准，发布内容需遵守版权与社区规范。"
    },
    {
      "id": "e252644d-f5b3-4831-b85b-2eb127c57174",
      "label": "NOAA",
      "purpose": "气象海洋与气候数据机构",
      "detail": "美国国家海洋和大气管理局官网发布天气预报、飓风追踪、海洋观测与气候数据集，并提供渔政与航海相关公告；观测资料以英文为主，数据更新时间与下载许可按各数据集页面标注执行。"
    }
  ],
  "dedup": [
    {
      "id": "nav-500b43048836",
      "label": "触手AI绘画",
      "purpose": "触手AI绘画的文生图入口",
      "detail": "触手AI绘画围绕文字描述生成图片，提供绘画风格与画面参数调节，适合创意构思与素材草图；生成结果的清晰度与可用范围以页面提示与账号权益为准。"
    },
    {
      "id": "nav-1d622282114e",
      "label": "飞影数字人",
      "purpose": "飞影数字人形象生成入口",
      "detail": "飞影数字人提供虚拟形象与视频内容生成相关能力，可按模板配置人物外观与播报场景；具体输出规格、时长限制与素材授权以站内说明为准。"
    },
    {
      "id": "nav-a8e7b5ce71be",
      "label": "妙呀",
      "purpose": "妙呀在线视觉设计工具",
      "detail": "妙呀面向常用视觉物料提供在线设计入口，可围绕海报、图标与社媒配图调整版式和文字；模板与素材授权范围以作品页及账号套餐说明为准。"
    },
    {
      "id": "nav-fc56f13a81eb",
      "label": "摩笔马良",
      "purpose": "摩笔马良的AI绘画服务",
      "detail": "摩笔马良以文字描述驱动插画与图片创作，用于灵感草图和创意视觉尝试；不同风格模型与导出权限随产品版本调整，以页面实际开放项为准。"
    },
    {
      "id": "nav-0d76250b4704",
      "label": "神笔马良",
      "purpose": "神笔马良视频创作入口",
      "detail": "神笔马良提供文字或图片转视频的创作能力，方便制作短片与宣传片段；生成时长、排队规则与水印策略以猫眼站内页面提示为准。"
    },
    {
      "id": "nav-dcb063139c06",
      "label": "腾讯混元AI视频",
      "purpose": "腾讯混元视频生成入口",
      "detail": "腾讯混元AI视频入口用于体验文生视频与图生视频能力，可查看官方发布的模型功能与申请方式；开放范围与调用条件以腾讯混元官网公告为准。"
    },
    {
      "id": "nav-b280809555f9",
      "label": "天谱乐",
      "purpose": "天谱乐AI音乐创作",
      "detail": "天谱乐支持按文字描述或风格设定生成旋律与配乐，服务于短视频与内容配乐需求；导出格式、商用许可与积分消耗以站内规则为准。"
    },
    {
      "id": "nav-a9742ca34565",
      "label": "像素蛋糕PixCake",
      "purpose": "像素蛋糕人像修图工具",
      "detail": "像素蛋糕PixCake面向人像摄影后期提供批量修图与画质增强功能，便于统一肤色、光影与细节处理；功能权限与导出规格以软件版本和订阅为准。"
    },
    {
      "id": "nav-cf9587f9c9de",
      "label": "智绘设计",
      "purpose": "智绘设计模板体验页",
      "detail": "智绘设计入口展示在线设计模板与视觉素材的编辑方式，适合快速尝试海报和营销图排版；页面为演示入口，实际可用功能以腾讯官方发布为准。"
    },
    {
      "id": "dcf1cf50-a826-4819-8ae1-1a6317bb95fb",
      "label": "智谱清影 (Ying)",
      "purpose": "智谱清影视频生成入口",
      "detail": "智谱清影入口面向视频生成能力，提供官方功能说明与体验方式；具体模型版本、生成时长和开放条件以智谱官网实时页面为准。"
    },
    {
      "id": "nav-589f59229e78",
      "label": "AgentMore",
      "purpose": "AgentMore 智能体协作入口",
      "detail": "AgentMore 提供智谱清言体系下的多智能体协作入口，便于配置不同角色共同处理任务；可用角色与调用额度以产品页面和账号权益为准。"
    },
    {
      "id": "nav-f6d7965f4a11",
      "label": "AI设计神器",
      "purpose": "AI设计神器在线设计页",
      "detail": "AI设计神器提供海报与视觉物料的在线编辑入口，便于从模板出发调整文字与配色；模板来源、导出权限与水印规则以站内提示为准。"
    },
    {
      "id": "nav-8a65b18ac5a9",
      "label": "ARC",
      "purpose": "腾讯ARC图像创作工具",
      "detail": "腾讯ARC 提供图像生成与视觉创意相关能力，可用于插画和概念图尝试；开放功能、是否需要申请及使用限制以腾讯官方页面为准。"
    },
    {
      "id": "nav-4c3a76821394",
      "label": "Ardot",
      "purpose": "Ardot 界面设计与原型工具",
      "detail": "Ardot 面向产品设计与原型协作，支持界面稿编辑与团队评审流程；在线协作权限与文件保存策略以腾讯官方说明和登录账号为准。"
    },
    {
      "id": "nav-bc1fb752f71e",
      "label": "Bg Eraser",
      "purpose": "Bg Eraser 背景移除服务",
      "detail": "Bg Eraser 提供图片背景擦除与主体分离功能，常用于电商图和头像处理；免费额度、输出分辨率与批量权限以网站当期说明为准。"
    },
    {
      "id": "nav-59ea78a6cb46",
      "label": "Boba",
      "purpose": "Boba 视频生成工具",
      "detail": "Boba 提供基于文字或图片的短视频制作入口，便于快速尝试动态画面效果；导出规格、排队时间和账号额度以站点页面提示为准。"
    },
    {
      "id": "nav-f75f377eed4d",
      "label": "Booltool",
      "purpose": "Booltool 图片生成工具",
      "detail": "Booltool 围绕创意图片生成与编辑提供在线入口，可配合其他图像工具处理素材；具体功能开放范围与订阅条件以官网说明为准。"
    },
    {
      "id": "nav-995a9c4c7f7d",
      "label": "Cliclic AI",
      "purpose": "Cliclic AI 图像创作入口",
      "detail": "Cliclic AI 提供文字生图与风格化视觉输出能力，适合概念图和配图草稿；生成次数、分辨率与商用条款以产品页面为准。"
    },
    {
      "id": "nav-2a905ab683ab",
      "label": "ColorMagic",
      "purpose": "ColorMagic 配色方案工具",
      "detail": "ColorMagic 根据主题或参考生成配色组合，并展示色值与搭配预览，便于网页与平面设计选色；导出与保存功能以站点实际开放项为准。"
    },
    {
      "id": "nav-0dfd0ff121c0",
      "label": "Craiyon",
      "purpose": "Craiyon 文字生图服务",
      "detail": "Craiyon 以输入文字生成图片为主，可用于快速获得创意草图与灵感参考；免费生成队列、画质选项与商用许可以官网说明为准。"
    },
    {
      "id": "nav-7e075a138cf4",
      "label": "Dream Machine",
      "purpose": "Dream Machine 视频生成工具",
      "detail": "Dream Machine 提供文字与图片转视频的创作体验，可预览镜头运动与画面风格；可用时长、清晰度与收费方案以产品页面为准。"
    },
    {
      "id": "nav-5931c0fbb2fd",
      "label": "DreamUp",
      "purpose": "DreamUp 绘画创作入口",
      "detail": "DreamUp 位于 DeviantArt 体系内，围绕提示词生成插画与数字艺术作品，便于社区创作与分享；生成权益与社区规则以 DeviantArt 页面为准。"
    },
    {
      "id": "nav-d91600a9d50d",
      "label": "Fable Prism",
      "purpose": "Fable Prism 视觉生成入口",
      "detail": "Fable Prism 提供图像与创意视觉生成功能，适合围绕故事设定制作概念画面；导出格式与授权范围以 Fable 官方页面说明为准。"
    },
    {
      "id": "nav-e387409c392b",
      "label": "Fabrie AI",
      "purpose": "Fabrie AI 设计协作工具",
      "detail": "Fabrie AI 面向设计流程与团队协作，提供素材整理、版式编辑与AI辅助出图能力；团队席位与导出权限以产品订阅说明为准。"
    },
    {
      "id": "nav-45772cfb06e3",
      "label": "Holopix AI",
      "purpose": "Holopix AI 图像创作工具",
      "detail": "Holopix AI 围绕文字描述生成插画与风格化图片，适用于角色设定与内容配图；具体模型与授权条款以站内说明为准。"
    },
    {
      "id": "nav-5a823965bad9",
      "label": "Illustroke",
      "purpose": "Illustroke 矢量插画工具",
      "detail": "Illustroke 将文字描述转为可编辑的矢量风格插画，适合社媒配图与轻量视觉素材；导出格式与商用条件以官网页面为准。"
    },
    {
      "id": "nav-bc85248f8983",
      "label": "Interiorize",
      "purpose": "Interiorize 室内效果设计",
      "detail": "Interiorize 面向室内空间视觉构思，可围绕房间与家具风格生成参考画面；生成结果与施工落地无直接对应，以设计说明为准。"
    },
    {
      "id": "nav-7b63162d40cf",
      "label": "jpgHD",
      "purpose": "jpgHD 老照片画质增强",
      "detail": "jpgHD 提供旧照片与低分辨率图片的清晰化放大处理，常用于照片修复与打印前整理；处理效果与水印规则以站点说明为准。"
    },
    {
      "id": "nav-b024c336a10e",
      "label": "Kira",
      "purpose": "Kira 合同审阅能力入口",
      "detail": "Kira 属于 Litera 文档审阅能力体系，面向法律合同与海量文档的条款检索、核查与批量审阅；具体模块与试用方式以 Litera 官网为准。"
    },
    {
      "id": "nav-24e60a9ba234",
      "label": "Kittl",
      "purpose": "Kittl 在线平面设计工具",
      "detail": "Kittl 提供海报、徽标与商品图的模板化编辑环境，并融入图形与排版辅助功能；免费额度与商业授权以账户套餐说明为准。"
    },
    {
      "id": "nav-c9a7be1261b2",
      "label": "KreadoAI",
      "purpose": "KreadoAI 视频创作平台",
      "detail": "KreadoAI 提供数字人与视频内容生成入口，可制作营销讲解与短片；音色、模板和导出权限以平台当期套餐为准。"
    },
    {
      "id": "nav-d90cd8e42aae",
      "label": "Looka",
      "purpose": "Looka 品牌标识设计工具",
      "detail": "Looka 围绕品牌名称与行业偏好生成标志方案和配套视觉素材，便于初创项目建立基础识别；文件授权与下载条件以套餐说明为准。"
    },
    {
      "id": "nav-e6d70b009a74",
      "label": "Magic Eraser",
      "purpose": "Magic Eraser 元素擦除工具",
      "detail": "Magic Eraser 用于移除图片中的水印、杂物或指定对象，并提供基础修图流程；免费次数与输出质量以 MagicStudio 页面提示为准。"
    },
    {
      "id": "nav-b0eb19c2daeb",
      "label": "MagicStudio",
      "purpose": "MagicStudio 图像生成入口",
      "detail": "MagicStudio 聚合图片生成与编辑工具，可在同一账号下尝试创意配图和素材处理；各子功能的额度与授权以站内页面为准。"
    },
    {
      "id": "nav-46b5371fffe3",
      "label": "MetaVoice",
      "purpose": "MetaVoice 语音合成工具",
      "detail": "MetaVoice 提供文本转语音与音色模拟能力，适合配音草稿与语音内容试验；声音使用边界与商用许可以官方条款为准。"
    },
    {
      "id": "nav-a2f6414380e2",
      "label": "NightCafe",
      "purpose": "NightCafe 社区绘画工具",
      "detail": "NightCafe 提供多种风格模型的文字生图与社区作品浏览，便于创作和互相参考；每日额度、风格权限与商用规则以站内说明为准。"
    },
    {
      "id": "nav-68df043da475",
      "label": "niji・journey",
      "purpose": "niji・journey 动漫风绘画",
      "detail": "niji・journey 侧重动漫与插画风格的提示词生图，适合角色与二次元视觉创作；订阅计划与生成规则以官方页面为准。"
    },
    {
      "id": "nav-969e6f5c3829",
      "label": "Open Design",
      "purpose": "Open Design 在线设计入口",
      "detail": "Open Design 提供视觉设计与图片编辑的在线工具入口，可用于海报与社媒素材制作；开放功能和导出限制以站点页面为准。"
    },
    {
      "id": "nav-b9a7255d1ca4",
      "label": "OptimizerAI",
      "purpose": "OptimizerAI 语音配音工具",
      "detail": "OptimizerAI 提供配音生成与音色选择能力，服务于音频内容制作；可用音色、字符额度与授权范围以官网说明为准。"
    },
    {
      "id": "nav-5160e3860c32",
      "label": "Pavo",
      "purpose": "Pavo 短剧创作工具",
      "detail": "Pavo 面向短剧与剧情视频制作流程，提供脚本到画面的辅助能力；素材版权与导出规格以平台页面说明为准。"
    },
    {
      "id": "nav-ec655dc479f9",
      "label": "Pixmax",
      "purpose": "Pixmax 漫剧视觉创作",
      "detail": "Pixmax 面向漫剧与剧情分镜的视觉生成，便于制作角色与场景参考；生成权益和下载条件以站内说明为准。"
    },
    {
      "id": "nav-1a1fbf2327f7",
      "label": "Pollo AI",
      "purpose": "Pollo AI 视频生成入口",
      "detail": "Pollo AI 提供文字生视频与图片生视频能力，并附带多模型选择入口；排队时长、分辨率与积分消耗以官网为准。"
    },
    {
      "id": "bd595d40-3a11-456b-ad0a-c5bc026e879d",
      "label": "PostgreSQL MCP Server",
      "purpose": "PostgreSQL MCP 归档服务源码",
      "detail": "该仓库是 modelcontextprotocol/servers-archived 中的 PostgreSQL MCP 服务存档，曾用于将数据库查询能力接入模型上下文协议；官方已归档，不再维护。"
    },
    {
      "id": "nav-564a01f90309",
      "label": "Reecho睿声",
      "purpose": "Reecho睿声配音平台",
      "detail": "Reecho睿声提供中文语音合成与音色定制服务，适合有声内容和视频配音；声音授权、并发限制与计费方式以官网条款为准。"
    },
    {
      "id": "nav-8d3dffe5499f",
      "label": "SekoTalk",
      "purpose": "SekoTalk 图像生成入口",
      "detail": "SekoTalk 提供文字到图片的生成能力，可用于创意配图与视觉草稿；站点状态、可用模型与导出限制以实际打开页面为准。"
    },
    {
      "id": "nav-867b92447f5a",
      "label": "ShutterStock AI图片生成",
      "purpose": "ShutterStock AI 图片生成",
      "detail": "ShutterStock AI 图片生成器结合素材库与文字生图能力，便于制作商业配图并查找相关版权素材；授权范围需按下载许可单独核对。"
    },
    {
      "id": "7f8526fd-d150-4d2e-a4b4-9817be23a5f8",
      "label": "SQLite MCP Server",
      "purpose": "SQLite MCP 归档服务源码",
      "detail": "该仓库是 modelcontextprotocol/servers-archived 中的 SQLite MCP 服务存档，曾用于向模型上下文协议暴露本地数据库能力；官方已归档，不再维护。"
    },
    {
      "id": "nav-40c1102a8bf0",
      "label": "Stable Audio",
      "purpose": "Stable Audio 音乐生成",
      "detail": "Stable Audio 支持通过文字描述生成音乐片段与音效，供视频配乐与声音设计参考；导出格式与商用授权以 Stability 官方条款为准。"
    },
    {
      "id": "180ccf91-1937-4fea-9127-3c44df1a044c",
      "label": "Surfer SEO",
      "purpose": "Surfer SEO 内容优化平台",
      "detail": "Surfer SEO 提供关键词研究、内容结构建议与页面优化分析，帮助团队按搜索意图整理文章；数据覆盖与套餐额度以 surferseo.com 为准。"
    },
    {
      "id": "nav-fca2e30e2335",
      "label": "SurferSEO",
      "purpose": "SurferSEO 搜索可见度入口",
      "detail": "SurferSEO 入口聚焦 AI 搜索场景下的品牌提及与内容可见度分析，便于跟踪内容在生成式搜索中的引用情况；功能开放以 surfer.ai 页面为准。"
    },
    {
      "id": "nav-09245f72abe8",
      "label": "TapVid",
      "purpose": "TapVid 短视频生成工具",
      "detail": "TapVid 提供文字与图片转视频的创作入口，适合制作社交平台短片；输出比例、水印与生成额度以站内账号权益为准。"
    },
    {
      "id": "nav-7801255411a1",
      "label": "Tiamat",
      "purpose": "Tiamat 文字生图社区",
      "detail": "Tiamat 围绕文字描述生成图片并支持社区作品浏览，可用于创意灵感与风格尝试；生成规则和商用权限以站点页面为准。"
    },
    {
      "id": "nav-e0a72ca6d87b",
      "label": "TTSMaker",
      "purpose": "TTSMaker 在线文字转语音",
      "detail": "TTSMaker 提供多语种文本转语音与音频下载，适合配音草稿与课件朗读；音色范围、字符限制与商用许可以官网说明为准。"
    },
    {
      "id": "nav-bb672a541fb5",
      "label": "Vimi",
      "purpose": "Vimi 视频生成工具",
      "detail": "Vimi 提供基于文字或素材的动态视频生成能力，便于快速产出创意短片；生成时长与导出权限以产品页面为准。"
    },
    {
      "id": "nav-94d172ee1670",
      "label": "YOCO智能制课",
      "purpose": "YOCO智能制课视频工具",
      "detail": "YOCO智能制课面向课程与教学内容制作，提供文字到视频的辅助生成能力；课时额度与导出规格以站内说明为准。"
    }
  ]
};
const EXPECT = { batch1: 22, batch2: 10, batch3: 10, dedup: 55 };
const revision = JSON.parse(fs.readFileSync(path.join(dir, 'baidu-netdisk-dedup-revision-1225.json'), 'utf8')).revision;
const ban = /最好|最佳|最强|必备|第一|排名|评分|顶级|唯一|最大|首选|绝对|权威|领先/;
const db = new DatabaseSync(dbPath, { readOnly: true });
const sites = db.prepare('select id,title,url,description from sites where deleted_at is null').all();
const existing = new Set(sites.map(s => (s.description || '').trim()).filter(Boolean));
const freq = new Map(); for (const s of sites) { const d = (s.description || '').trim(); if (d) freq.set(d, (freq.get(d) || 0) + 1); }
const dupGroups = new Set([...freq.entries()].filter(([, c]) => c >= 2).map(([d]) => d));

let fail = 0;
console.log('DB=' + dbPath + ' ACTIVE=' + sites.length + ' EXISTING_DESC=' + existing.size + ' DUP_DESC_GROUPS=' + dupGroups.size);
// 1) 修订条目自身校验
const pl = [...revision.purpose].length, dl = [...revision.detail].length;
const revOk = pl <= 30 && dl >= 30 && !/^是/.test(revision.purpose) && !/^是/.test(revision.detail) && !ban.test(revision.purpose) && !ban.test(revision.detail) && !existing.has(revision.purpose) && !existing.has(revision.detail) && !dupGroups.has(revision.purpose) && !dupGroups.has(revision.detail);
console.log('REVISION ' + revision.siteId + ' purpose=' + pl + ' detail=' + dl + ' subjectOk=' + (!/^是/.test(revision.purpose) && !/^是/.test(revision.detail)) + ' banOk=' + (!ban.test(revision.purpose + revision.detail)) + ' dbCollide=' + (existing.has(revision.purpose) || existing.has(revision.detail)) + ' ' + (revOk ? 'PASS' : 'FAIL'));
if (!revOk) fail++;
// 2) 模拟替换（仅内存，不写回原稿）
const target = DATA[revision.batch].find(x => x.id === revision.siteId);
if (!target || target.purpose !== revision.oldPurpose || target.detail !== revision.oldDetail) { console.log('FAIL TARGET_MISMATCH'); fail++; }
else { target.purpose = revision.purpose; target.detail = revision.detail; }
// 3) 复用 W1056 快照口径全量复核
const allRows = [];
for (const [batch, items] of Object.entries(DATA)) {
  const n = items.length, want = EXPECT[batch];
  if (n !== want) { console.log('COUNT_FAIL ' + batch + ' ' + n + '/' + want); fail++; }
  console.log('BATCH ' + batch + ' count=' + n + ' expect=' + want + ' sha256=' + SRC[batch].sha256.slice(0, 16) + ' (' + SRC[batch].branch + ')');
  for (const it of items) {
    const p = [...it.purpose].length, d = [...it.detail].length;
    if (!(p <= 30 && d >= 30 && !/^是/.test(it.purpose) && !/^是/.test(it.detail) && !ban.test(it.purpose + it.detail))) { console.log('FAIL ' + batch + ' ' + it.id + ' ' + it.label + ' purpose=' + p + ' detail=' + d); fail++; }
    allRows.push({ batch, id: it.id, label: it.label, purpose: it.purpose.trim(), detail: it.detail.trim() });
  }
}
const bySite = new Map(), byText = new Map();
for (const r of allRows) {
  if (!bySite.has(r.id)) bySite.set(r.id, []); bySite.get(r.id).push(r);
  for (const [kind, text] of [['purpose', r.purpose], ['detail', r.detail]]) { if (!byText.has(text)) byText.set(text, []); byText.get(text).push({ ...r, kind }); }
}
const crossSites = [...bySite.entries()].filter(([, v]) => new Set(v.map(x => x.batch)).size > 1);
const dupTexts = [...byText.entries()].filter(([, v]) => v.length > 1);
console.log('CROSS_BATCH_DUP_SITES=' + crossSites.length);
console.log('CROSS_BATCH_DUP_TEXTS=' + dupTexts.length);
for (const [id, v] of crossSites) { console.log('FAIL DUP_SITE ' + id + ' ' + [...new Set(v.map(x => x.batch))].join(',')); fail++; }
for (const [text, v] of dupTexts) { console.log('FAIL DUP_TEXT ' + JSON.stringify(text) + ' from=' + v.map(x => x.batch + ':' + x.id + ':' + x.kind).join(' | ')); fail++; }
const hitExisting = allRows.filter(r => existing.has(r.purpose) || existing.has(r.detail) || dupGroups.has(r.purpose) || dupGroups.has(r.detail));
console.log('EQUALS_EXISTING_DB_DESC=' + hitExisting.length);
for (const r of hitExisting) { console.log('FAIL DB_DESC_COLLISION ' + r.batch + ' ' + r.id); fail++; }
console.log('TOTAL_ROWS=' + allRows.length + ' UNIQUE_TEXTS=' + byText.size + ' FAIL=' + fail);
db.close();
process.exit(fail === 0 ? 0 : 1);