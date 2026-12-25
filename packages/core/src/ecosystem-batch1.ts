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
  { id: "tieba-baidu-com", label: "百度贴吧", urlTemplate: "https://tieba.baidu.com/", group: "常用", description: "兴趣主题社区与论坛", usage: "按关键词进入主题吧发帖讨论、查阅经验攻略与关注兴趣圈子动态。" },
  { id: "zhidao-baidu-com", label: "百度知道", urlTemplate: "https://zhidao.baidu.com/", group: "常用", description: "问答社区", usage: "检索日常与专业问题解答，也可提问并参考已采纳或高赞的历史回复。" },
  { id: "baike-baidu-com", label: "百度百科", urlTemplate: "https://baike.baidu.com/", group: "常用", description: "中文百科全书", usage: "快速查询人物、事件、科技概念与机构词条摘要、参考资料及更新记录。" },
  { id: "pan-baidu-com", label: "百度网盘", urlTemplate: "https://pan.baidu.com/", group: "常用", description: "文件云存储与分享", usage: "备份与整理文档、照片和视频，通过提取码链接分享文件并跨端同步下载。" },
  { id: "map-baidu-com", label: "百度地图", urlTemplate: "https://map.baidu.com/", group: "常用", description: "地图导航与本地服务", usage: "查询地点位置、实时路况、驾车/公交路线规划及周边餐饮与生活设施。" },
  { id: "fanyi-baidu-com", label: "百度翻译", urlTemplate: "https://fanyi.baidu.com/", group: "常用", description: "多语言翻译", usage: "支持文本、词典释义、文档及网页在线翻译，适合外语阅读与写作查词。" },
  // 办公与创作（2）
  { id: "wenku-baidu-com", label: "百度文库", urlTemplate: "https://wenku.baidu.com/", group: "办公与创作", description: "文档资料分享", usage: "检索与浏览合同范本、课件讲义、行业报告及 PPT 模板等参考文档。" },
  { id: "baijiahao-baidu-com", label: "百家号", urlTemplate: "https://baijiahao.baidu.com/", group: "办公与创作", description: "创作者内容发布平台", usage: "内容创作者与机构用于发布图文、视频文章，并查看分发数据与收益管理。" },
  // AI与研究（2）
  { id: "yiyan-baidu-com", label: "文心一言", urlTemplate: "https://yiyan.baidu.com/", group: "AI与研究", description: "百度AI助手", usage: "基于对话完成问答、写作润色、摘要提炼、代码辅助与常见灵感构思。" },
  { id: "xueshu-baidu-com", label: "百度学术", urlTemplate: "https://xueshu.baidu.com/", group: "AI与研究", description: "学术文献检索", usage: "检索中英文期刊论文、学位论文与专利信息，查看引用量与文献获取入口。" },
  // 娱乐媒体与社区（2）
  { id: "news-baidu-com", label: "百度新闻", urlTemplate: "https://news.baidu.com/", group: "娱乐媒体与社区", description: "新闻聚合搜索", usage: "浏览时政、财经、科技、体育等频道要闻，并按关键词搜索近期报道。" },
  { id: "image-baidu-com", label: "百度图片", urlTemplate: "https://image.baidu.com/", group: "娱乐媒体与社区", description: "图片搜索", usage: "按关键词或上传图片搜索相似画面，支持按尺寸、清晰度与类别筛选。" },
  // 开发与云（1）
  { id: "cloud-baidu-com", label: "百度智能云", urlTemplate: "https://cloud.baidu.com/", group: "开发与云", description: "云计算与AI平台", usage: "面向企业与开发者提供云服务器、对象存储、数据库、千帆大模型与接口文档。" },
];

export const TAOBAO_SUB_LINKS: SiteAction[] = [
  { id: "cart-taobao-com", label: "淘宝购物车", urlTemplate: "https://cart.taobao.com/", group: "交易与售后", description: "购物车管理", usage: "查看已加购商品的价格变动、跨店满减合并与一键结算入口（需登录）。" },
  { id: "i-taobao-com", label: "我的淘宝", urlTemplate: "https://i.taobao.com/", group: "会员与权益", description: "订单与账号中心", usage: "集中管理待付款、待收货、退款售后、收货地址与会员权益记录（需登录）。" },
  { id: "s-taobao-com", label: "淘宝搜索", urlTemplate: "https://s.taobao.com/", group: "频道", description: "商品搜索", usage: "按关键词、价格区间、发货地与店铺属性检索筛选全站商品。" },
  { id: "world-taobao-com", label: "淘宝全球", urlTemplate: "https://world.taobao.com/", group: "频道", description: "海外购物入口", usage: "面向海外与跨境消费者的淘宝频道，提供地区切换与集运购物指引。" },
  { id: "myseller-taobao-com", label: "千牛卖家中心", urlTemplate: "https://myseller.taobao.com/", group: "商家", description: "淘宝卖家经营后台", usage: "供淘宝商家处理商品上架、订单发货、客服接待、营销与店铺数据报表（需登录）。" },
  { id: "live-taobao-com", label: "淘宝直播", urlTemplate: "https://live.taobao.com/", group: "频道", description: "电商直播", usage: "浏览达人与品牌直播间，观看商品讲解、参与互动并直达下单。" },
];

export const TMALL_SUB_LINKS: SiteAction[] = [
  { id: "list-tmall-com", label: "天猫搜索", urlTemplate: "https://list.tmall.com/", group: "频道", description: "商品类目搜索", usage: "按品牌旗舰店、品类与价格筛选天猫官方正品商品列表。" },
  { id: "myseller-tmall-com", label: "天猫商家中心", urlTemplate: "https://myseller.tmall.com/", group: "商家", description: "商家经营后台", usage: "面向天猫品牌与旗舰店商家管理经营指标、售后工单与营销活动（需登录）。" },
  { id: "xinpin-tmall-com", label: "天猫新品", urlTemplate: "https://xinpin.tmall.com/", group: "频道", description: "新品首发频道", usage: "聚焦品牌官方新品首发、小黑盒抽签与限时试用活动。" },
];
