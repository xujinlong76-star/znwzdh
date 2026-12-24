/**
 * 详情页子站推广第一批（2026-12-24）：百度 / 淘宝 / 天猫。
 * 来源：研究线 seed-rest-partial.json——候选逐条直接 HTTP 验活
 * （百度 11×200 + 2×403 反爬、淘宝 6×200、天猫 1×200 + 2×302），
 * 顺序即知名度策划序（sort 升序），不另编 popularity 分。
 * 分组按类型受控词表重映射（百度 ecosystem / 淘宝·天猫 ecommerce），
 * 原始种子分组（社区/工具/产品…）不直接用，防词表外全塌进「更多」。
 * 403 两条（贴吧/学术）为官方子域、VM 出口被反爬拦，待电脑侧复核，
 * 与谷歌样板 302 待核同口径保留并注明，不冒充已 200。
 * 正式一期迁 sub_links 表种子时本文件数据直迁，组件不返工。
 */
import type { SiteAction } from "./types.ts";

export const BAIDU_SUB_LINKS: SiteAction[] = [
  { id: "tieba-baidu-com", label: "百度贴吧", urlTemplate: "https://tieba.baidu.com/", group: "常用", description: "兴趣主题社区与论坛" },
  { id: "zhidao-baidu-com", label: "百度知道", urlTemplate: "https://zhidao.baidu.com/", group: "常用", description: "问答社区" },
  { id: "baike-baidu-com", label: "百度百科", urlTemplate: "https://baike.baidu.com/", group: "常用", description: "中文百科全书" },
  { id: "pan-baidu-com", label: "百度网盘", urlTemplate: "https://pan.baidu.com/", group: "常用", description: "文件云存储与分享" },
  { id: "map-baidu-com", label: "百度地图", urlTemplate: "https://map.baidu.com/", group: "常用", description: "地图导航与本地服务" },
  { id: "fanyi-baidu-com", label: "百度翻译", urlTemplate: "https://fanyi.baidu.com/", group: "常用", description: "多语言翻译" },
  { id: "wenku-baidu-com", label: "百度文库", urlTemplate: "https://wenku.baidu.com/", group: "办公与创作", description: "文档资料分享" },
  { id: "news-baidu-com", label: "百度新闻", urlTemplate: "https://news.baidu.com/", group: "更多", description: "新闻聚合搜索" },
  { id: "image-baidu-com", label: "百度图片", urlTemplate: "https://image.baidu.com/", group: "更多", description: "图片搜索" },
  { id: "yiyan-baidu-com", label: "文心一言", urlTemplate: "https://yiyan.baidu.com/", group: "AI", description: "百度AI助手" },
  { id: "xueshu-baidu-com", label: "百度学术", urlTemplate: "https://xueshu.baidu.com/", group: "更多", description: "学术文献检索" },
  { id: "baijiahao-baidu-com", label: "百家号", urlTemplate: "https://baijiahao.baidu.com/", group: "办公与创作", description: "创作者内容发布平台" },
  { id: "cloud-baidu-com", label: "百度智能云", urlTemplate: "https://cloud.baidu.com/", group: "开发与云", description: "云计算与AI平台" },
];

export const TAOBAO_SUB_LINKS: SiteAction[] = [
  { id: "cart-taobao-com", label: "淘宝购物车", urlTemplate: "https://cart.taobao.com/", group: "交易与售后", description: "购物车管理" },
  { id: "i-taobao-com", label: "我的淘宝", urlTemplate: "https://i.taobao.com/", group: "会员与权益", description: "订单与账号中心" },
  { id: "s-taobao-com", label: "淘宝搜索", urlTemplate: "https://s.taobao.com/", group: "频道", description: "商品搜索" },
  { id: "world-taobao-com", label: "淘宝全球", urlTemplate: "https://world.taobao.com/", group: "频道", description: "海外购物入口" },
  { id: "myseller-taobao-com", label: "千牛卖家中心", urlTemplate: "https://myseller.taobao.com/", group: "商家", description: "淘宝卖家经营后台" },
  { id: "live-taobao-com", label: "淘宝直播", urlTemplate: "https://live.taobao.com/", group: "频道", description: "电商直播" },
];

export const TMALL_SUB_LINKS: SiteAction[] = [
  { id: "list-tmall-com", label: "天猫搜索", urlTemplate: "https://list.tmall.com/", group: "频道", description: "商品类目搜索" },
  { id: "myseller-tmall-com", label: "天猫商家中心", urlTemplate: "https://myseller.tmall.com/", group: "商家", description: "商家经营后台" },
  { id: "xinpin-tmall-com", label: "天猫新品", urlTemplate: "https://xinpin.tmall.com/", group: "频道", description: "新品首发频道" },
];
