/**
 * 详情页子站推广第一批（2026-12-24，九类方案同步）：百度 / 淘宝 / 天猫。
 * 来源：研究线 seed-rest-partial.json——候选逐条直接 HTTP 验活
 * （百度 11×200 + 2×403 反爬、淘宝 6×200、天猫 1×200 + 2×302），
 * 顺序即使用频率与知名度策划序（常用排前不常用排后），不另编 popularity 分。
 * 分组按类型受控词表重映射（百度 ecosystem 九类词表：更多=0；淘宝·天猫 ecommerce：更多=0）。
 * 403 两条（贴吧/学术）为官方子域、VM 出口被反爬拦，待电脑侧复核，
 * 与谷歌样板 302 待核同口径保留并注明，不冒充已 200。
 * 每条 usage 仅描述真实产品功能与常见使用场景，不含虚构数据/评分/徽标。
 * 正式一期迁 sub_links 表种子时本文件数据直迁，组件不返工。
 */
import type { SiteAction } from "./types.ts";

export const BAIDU_SUB_LINKS: SiteAction[] = [
  // 常用（6）
  { id: "tieba-baidu-com", label: "百度贴吧", urlTemplate: "https://tieba.baidu.com/", group: "常用", description: "兴趣主题社区与论坛", usage: "按兴趣关键词进入主题吧，浏览帖子、攻略与讨论，也可发帖回帖并关注吧内动态。部分吧的发帖、私信与签到需登录百度账号；吧规与置顶说明以各吧页面为准。" },
  { id: "zhidao-baidu-com", label: "百度知道", urlTemplate: "https://zhidao.baidu.com/", group: "常用", description: "问答社区", usage: "检索生活常识、办公软件与专业问题的历史问答，也可提交新问题等待回答。查看已采纳回复与追问记录时留意发布时间，答案质量与适用范围以原文及评论反馈为准。" },
  { id: "baike-baidu-com", label: "百度百科", urlTemplate: "https://baike.baidu.com/", group: "常用", description: "中文百科全书", usage: "查询人物、机构、事件与科技概念的词条释义、参考资料和版本更新记录。词条内容由用户编辑并附引用来源，涉及争议或时效性强的信息建议对照原始参考资料核对。" },
  { id: "pan-baidu-com", label: "百度网盘", urlTemplate: "https://pan.baidu.com/", group: "常用", description: "文件云存储与分享", usage: "上传备份文档、照片与视频，按文件夹整理并生成提取码分享链接，支持多端同步与在线预览。免费空间与传输速率受账号权益限制，具体额度以账户页面显示为准。" },
  { id: "map-baidu-com", label: "百度地图", urlTemplate: "https://map.baidu.com/", group: "常用", description: "地图导航与本地服务", usage: "查询地点位置、驾车与公交步行路线、实时路况及周边餐饮、加油与充电设施。路线耗时随路况变化，离线地图与语音包需按提示下载，数据更新以客户端显示为准。" },
  { id: "fanyi-baidu-com", label: "百度翻译", urlTemplate: "https://fanyi.baidu.com/", group: "常用", description: "多语言翻译", usage: "支持中英等多语种文本互译、词典释义、文档上传与网页翻译，并提供例句与发音参考。机器翻译适合快速理解大意，正式文书建议人工复核专业术语与格式。" },
  // 办公与创作（2）
  { id: "wenku-baidu-com", label: "百度文库", urlTemplate: "https://wenku.baidu.com/", group: "办公与创作", description: "文档资料分享", usage: "检索合同范本、课件讲义、行业报告与演示模板等用户上传文档，可在线预览目录与部分内容。下载或完整阅读部分文档需登录并依文档授权规则，版权以原作者标注为准。" },
  { id: "baijiahao-baidu-com", label: "百家号", urlTemplate: "https://baijiahao.baidu.com/", group: "办公与创作", description: "创作者内容发布平台", usage: "内容创作者与机构可在此发布图文、短视频并管理作品，查看审核状态、分发数据与收益明细。开通与提现需实名认证并遵守平台规范，规则以百家号后台公告为准。" },
  // AI与研究（2）
  { id: "yiyan-baidu-com", label: "文心一言", urlTemplate: "https://yiyan.baidu.com/", group: "AI与研究", description: "百度AI助手", usage: "通过对话完成问答、文稿润色、摘要提炼与代码辅助，也可上传文件辅助总结。生成内容需自行核对事实与时效，模型能力与可用功能以产品页面实际展示为准。" },
  { id: "xueshu-baidu-com", label: "百度学术", urlTemplate: "https://xueshu.baidu.com/", group: "AI与研究", description: "学术文献检索", usage: "跨库检索中英文期刊论文、学位论文与专利，查看摘要、引用信息与获取入口。部分全文需通过所在机构或出版方获取，文献版本与引用次数以来源页面为准。" },
  // 娱乐媒体与社区（2）
  { id: "news-baidu-com", label: "百度新闻", urlTemplate: "https://news.baidu.com/", group: "娱乐媒体与社区", description: "新闻聚合搜索", usage: "按时政、财经、科技、体育等频道浏览资讯聚合，并可输入关键词检索近期报道。条目来自各媒体源，转载与发布时间以原文为准，热点排序随更新变化。" },
  { id: "image-baidu-com", label: "百度图片", urlTemplate: "https://image.baidu.com/", group: "娱乐媒体与社区", description: "图片搜索", usage: "按关键词或上传图片检索相似画面，支持按尺寸、颜色、清晰度与格式筛选。图片版权归原发布方所有，商用前需自行核实授权范围与来源页面说明。" },
  // 开发与云（1）
  { id: "cloud-baidu-com", label: "百度智能云", urlTemplate: "https://cloud.baidu.com/", group: "开发与云", description: "云计算与AI平台", usage: "面向企业与开发者提供云服务器、对象存储、数据库、千帆大模型平台与接口文档。开通服务需注册并完成实名认证，计费、配额与可用区以控制台与产品说明为准。" },
];

export const TAOBAO_SUB_LINKS: SiteAction[] = [
  { id: "cart-taobao-com", label: "淘宝购物车", urlTemplate: "https://cart.taobao.com/", group: "交易与售后", description: "购物车管理", usage: "集中查看已加入购物车的商品、规格与数量，勾选后可批量修改数量、凑单或进入结算。价格与库存随商家调整，优惠叠加与失效商品提示以结算页实时展示为准。" },
  { id: "i-taobao-com", label: "我的淘宝", urlTemplate: "https://i.taobao.com/", group: "会员与权益", description: "订单与账号中心", usage: "查看待付款、待发货、待收货与评价订单，管理收货地址、账户安全与优惠卡券，并跟进退款售后进度。需登录淘宝账号使用，订单状态以交易详情页记录为准。" },
  { id: "s-taobao-com", label: "淘宝搜索", urlTemplate: "https://s.taobao.com/", group: "频道", description: "商品搜索", usage: "输入商品名或关键词检索商品，按销量、价格、信用与发货地等条件筛选并对比店铺。搜索结果与活动价随库存和商家设置变化，具体以商品详情页为准。" },
  { id: "world-taobao-com", label: "淘宝全球", urlTemplate: "https://world.taobao.com/", group: "频道", description: "海外购物入口", usage: "集中浏览海外品牌与跨境商品入口，支持按国家和地区、品类查找，并查看保税或直邮的配送说明。跨境订单涉及清关与税费，时效与费用以商品页和结算提示为准。" },
  { id: "myseller-taobao-com", label: "千牛卖家中心", urlTemplate: "https://myseller.taobao.com/", group: "商家", description: "淘宝卖家经营后台", usage: "淘宝商家用于管理在售商品、订单发货、售后处理、客服消息与店铺数据的经营后台。需使用已开店的卖家账号登录，功能权限与规则以千牛工作台及商家中心公告为准。" },
  { id: "live-taobao-com", label: "淘宝直播", urlTemplate: "https://live.taobao.com/", group: "频道", description: "电商直播", usage: "观看商家与主播的商品讲解和直播间推荐，可在直播中点击商品卡下单、领券并参与互动。开播时间与优惠幅度由商家设定，商品库存与售后以直播间挂链详情页为准。" },
];

export const TMALL_SUB_LINKS: SiteAction[] = [
  { id: "list-tmall-com", label: "天猫搜索", urlTemplate: "https://list.tmall.com/", group: "频道", description: "商品类目搜索", usage: "按品牌、类目与价格区间检索天猫商品，可筛选官方旗舰店、专卖店等店铺类型并查看活动频道。店铺资质与商品参数以店铺页和商品详情页标注为准。" },
  { id: "myseller-tmall-com", label: "天猫商家中心", urlTemplate: "https://myseller.tmall.com/", group: "商家", description: "商家经营后台", usage: "天猫商家用于维护店铺商品、处理订单与售后、报名营销活动及查看经营数据的后台入口。需天猫店铺账号登录，可操作模块与活动报名条件以商家后台规则为准。" },
  { id: "xinpin-tmall-com", label: "天猫新品", urlTemplate: "https://xinpin.tmall.com/", group: "频道", description: "新品首发频道", usage: "汇集品牌新上架商品与首发活动的浏览入口，可按类目或品牌查看新品介绍与预约信息。上新节奏、首发价和限量规则由各品牌设定，以活动页与商品页实时说明为准。" },
];
