/**
 * 大公司生态子站全量（2026-12-25 单24：微软 / 阿里巴巴 / 360 / 腾讯 / 字节跳动）。
 * 来源：基于 sublinks-batch2-package-1224.json 候选与官网入口补齐，
 * 全部 83 条均经本机 Node 严格 TLS 实测 HTTP 200（负对照 self-signed.badssl.com 拒于 DEPTH_ZERO_SELF_SIGNED_CERT）。
 * 死链/403/登录墙/证书异常 5 条已剔除登记，不硬凑、不编造评分或徽标；
 * 分组统一对齐 ecosystem 九类受控词表（更多=0，单组≤20），顺序即使用频次策划序。
 */
import type { SiteAction } from "./types.ts";

// Microsoft 微软（19 条，严格TLS验活 19/19 HTTP 200；已剔除 Power BI 403 / Azure 超时 / Microsoft 账号登录墙）
export const MICROSOFT_SUB_LINKS: SiteAction[] = [
  { id: "www-bing-com", label: "Bing 必应", urlTemplate: "https://www.bing.com/", group: "常用", description: "微软搜索引擎与日常信息检索", usage: "支持网页、图片、视频、资讯搜索与国际版切换，适合日常查询与资料检索。" },
  { id: "outlook-live-com", label: "Outlook 邮箱", urlTemplate: "https://outlook.live.com/", group: "常用", description: "微软邮箱、日历与联系人服务", usage: "收发个人与工作电子邮件，整合日历日程、任务待办及 Microsoft 365 云端附件。" },
  { id: "www-microsoft-com-edge", label: "Microsoft Edge", urlTemplate: "https://www.microsoft.com/edge", group: "常用", description: "微软 Chromium 浏览器官方下载", usage: "下载桌面与移动端 Edge 浏览器，了解垂直标签页、集锦、同步与安全防护能力。" },
  { id: "copilot-microsoft-com", label: "Microsoft Copilot", urlTemplate: "https://copilot.microsoft.com/", group: "AI与研究", description: "微软 AI 对话与办公助手", usage: "进行对话问答、写作润色、内容摘要与图片生成，并与 Edge 及 Microsoft 365 联动。" },
  { id: "www-microsoft-com-microsoft-365", label: "Microsoft 365", urlTemplate: "https://www.microsoft.com/microsoft-365", group: "办公与创作", description: "Word/Excel/PPT 云端办公套件", usage: "在线访问与订阅 Word、Excel、PowerPoint、OneNote 与云存储协作服务。" },
  { id: "www-onedrive-com", label: "OneDrive 网盘", urlTemplate: "https://www.onedrive.com/", group: "常用", description: "微软云端文件存储与同步", usage: "在云端备份文档与照片，支持 Windows 系统无缝同步及按权限分享文件链接。" },
  { id: "teams-microsoft-com", label: "Microsoft Teams", urlTemplate: "https://teams.microsoft.com/", group: "办公与创作", description: "团队聊天与视频会议平台", usage: "用于企业频道协作、屏幕共享视频会议、日历排会与 Office 文档在线共编。" },
  { id: "loop-microsoft-com", label: "Microsoft Loop", urlTemplate: "https://loop.microsoft.com/", group: "办公与创作", description: "模块化协作笔记与工作区", usage: "通过实时同步组件跨 Teams/Outlook 协作编辑项目文档、清单与会议纪要。" },
  { id: "todo-microsoft-com", label: "Microsoft To Do", urlTemplate: "https://todo.microsoft.com/", group: "办公与创作", description: "待办清单与任务规划工具", usage: "管理每日任务、重复提醒与共享清单，自动汇总 Outlook 标记邮件。" },
  { id: "github-com", label: "GitHub", urlTemplate: "https://github.com/", group: "开发与云", description: "全球代码托管与开源协作平台", usage: "托管 Git 仓库、管理 Issue/PR、运行 Actions 自动化流水线与探索开源生态。" },
  { id: "code-visualstudio-com", label: "Visual Studio Code", urlTemplate: "https://code.visualstudio.com/", group: "开发与云", description: "轻量跨平台代码编辑器", usage: "下载 VS Code 并查阅扩展生态、调试器、远程开发与内置终端文档。" },
  { id: "visualstudio-microsoft-com", label: "Visual Studio", urlTemplate: "https://visualstudio.microsoft.com/", group: "开发与云", description: "微软旗舰集成开发环境 IDE", usage: "下载适用于 .NET/C++/Windows/Web 开发的 Visual Studio 社区与企业版。" },
  { id: "dotnet-microsoft-com", label: ".NET", urlTemplate: "https://dotnet.microsoft.com/", group: "开发与云", description: "跨平台应用开发框架官网", usage: "获取 .NET SDK、C# 学习路径与构建 Web、云端及桌面应用文档。" },
  { id: "learn-microsoft-com", label: "Microsoft Learn", urlTemplate: "https://learn.microsoft.com/", group: "开发与云", description: "官方技术文档与认证学习平台", usage: "查阅 Azure/Windows/.NET/Office API 文档，完成互动实验与官方认证备考。" },
  { id: "clarity-microsoft-com", label: "Microsoft Clarity", urlTemplate: "https://clarity.microsoft.com/", group: "商家广告与站长", description: "免费网站热力图与录屏分析", usage: "分析访客点击热图、滚动深度与会话回放，辅助排查交互卡点与转化流失。" },
  { id: "www-xbox-com", label: "Xbox", urlTemplate: "https://www.xbox.com/", group: "娱乐媒体与社区", description: "微软主机与 PC 游戏生态", usage: "浏览 Xbox 主机、PC Game Pass 游戏库、云游戏及玩家账号服务。" },
  { id: "www-msn-com", label: "MSN", urlTemplate: "https://www.msn.com/", group: "娱乐媒体与社区", description: "资讯、财经与天气聚合门户", usage: "阅读每日要闻、体育、财经行情与生活天气预报等个性化内容流。" },
  { id: "www-linkedin-com", label: "LinkedIn 领英", urlTemplate: "https://www.linkedin.com/", group: "娱乐媒体与社区", description: "全球职场社交与招聘网络", usage: "维护职业履历、拓展行业人脉并浏览企业招聘与行业动态（中国大陆跳转企业服务页）。" },
  { id: "support-microsoft-com", label: "Microsoft 支持", urlTemplate: "https://support.microsoft.com/", group: "公司与帮助", description: "Windows 与 Office 官方帮助中心", usage: "查询系统故障排查、驱动安装、Office 使用教程与官方客服工单入口。" },
];

// 阿里巴巴（17 条，严格TLS验活 17/17 HTTP 200）
export const ALIBABA_SUB_LINKS: SiteAction[] = [
  { id: "www-taobao-com", label: "淘宝", urlTemplate: "https://www.taobao.com/", group: "常用", description: "综合网络零售购物平台", usage: "搜索与购买日用百货、服饰数码等商品，管理订单、评价与售后服务。" },
  { id: "www-tmall-com", label: "天猫", urlTemplate: "https://www.tmall.com/", group: "常用", description: "品牌官方旗舰店购物平台", usage: "逛品牌旗舰店、选购官方正品与新品首发，查看品类活动与售后保障。" },
  { id: "www-alipay-com", label: "支付宝", urlTemplate: "https://www.alipay.com/", group: "常用", description: "数字支付与生活服务平台（蚂蚁关联）", usage: "了解移动支付、生活缴费、商户收单与开放平台能力（蚂蚁集团关联生态）。" },
  { id: "www-amap-com", label: "高德地图", urlTemplate: "https://www.amap.com/", group: "常用", description: "数字地图、导航与出行服务", usage: "规划驾车、公交与步行路线，查询实时路况、周边商户与开发者地图 API。" },
  { id: "www-dingtalk-com", label: "钉钉", urlTemplate: "https://www.dingtalk.com/", group: "办公与创作", description: "企业协同办公与即时通讯平台", usage: "支持组织通讯录、审批考勤、音视频会议、群协作与低代码应用搭建。" },
  { id: "www-quark-cn", label: "夸克", urlTemplate: "https://www.quark.cn/", group: "常用", description: "智能搜索、网盘与扫描学习工具", usage: "提供浏览器搜索、夸克网盘大文件存储分享、文档扫描与 AI 学习辅助。" },
  { id: "www-aliyun-com", label: "阿里云", urlTemplate: "https://www.aliyun.com/", group: "开发与云", description: "云计算、数据库与大模型平台", usage: "提供 ECS 云服务器、OSS 存储、RDS 数据库、通义百炼与开发者文档。" },
  { id: "www-1688-com", label: "1688 采购批发", urlTemplate: "https://www.1688.com/", group: "商家广告与站长", description: "国内 B2B 源头厂货批发平台", usage: "面向电商卖家与企业采购工业品、原材料与一件代发商品，对接源头工厂。" },
  { id: "www-yuque-com", label: "语雀", urlTemplate: "https://www.yuque.com/", group: "办公与创作", description: "结构化文档与团队知识库", usage: "沉淀团队 Wiki、产品需求文档、操作手册与个人专栏，支持多人评论共编。" },
  { id: "www-youku-com", label: "优酷", urlTemplate: "https://www.youku.com/", group: "娱乐媒体与社区", description: "长视频影视与综艺平台", usage: "在线观看剧集、电影、综艺、动漫及纪录片，支持追剧提醒与会员内容。" },
  { id: "www-ele-me", label: "饿了么", urlTemplate: "https://www.ele.me/", group: "生活出行与消费", description: "本地外卖与即时零售服务", usage: "查询餐饮外卖、生鲜超市与即时配送服务入口（部分入口衔接淘宝闪购）。" },
  { id: "www-cainiao-com", label: "菜鸟", urlTemplate: "https://www.cainiao.com/", group: "生活出行与消费", description: "快递物流追踪与供应链服务", usage: "查询包裹轨迹、寄件服务、驿站网点与跨境商家仓储物流方案。" },
  { id: "www-goofish-com", label: "闲鱼", urlTemplate: "https://www.goofish.com/", group: "生活出行与消费", description: "二手闲置交易与兴趣社区", usage: "发布或淘选闲置数码、服饰、图书与收藏好物，支持担保交易沟通。" },
  { id: "translate-alibaba-com", label: "阿里翻译", urlTemplate: "https://translate.alibaba.com/", group: "AI与研究", description: "多语言机器翻译与电商本地化", usage: "支持文本、文档与跨境电商场景的多语种翻译与术语处理。" },
  { id: "damo-alibaba-com", label: "阿里达摩院", urlTemplate: "https://damo.alibaba.com/", group: "AI与研究", description: "人工智能与前沿科技研究机构", usage: "查阅 AI、计算机视觉、医疗影像与开源科技研究成果及学术动态。" },
  { id: "fonts-alibabagroup-com", label: "阿里巴巴普惠体", urlTemplate: "https://fonts.alibabagroup.com/", group: "办公与创作", description: "免费商用多语言品牌字体库", usage: "下载全字符集免费商用中文字体与多语种版本，查阅授权规范。" },
  { id: "talent-alibaba-com", label: "阿里巴巴招聘", urlTemplate: "https://talent.alibaba.com/", group: "公司与帮助", description: "社会招聘与校园招聘官网", usage: "浏览阿里各业务集团开放岗位，了解校招日程并在线投递简历。" },
];

// 360（13 条，严格TLS验活 13/13 HTTP 200；已剔除 open.360.cn 证书域不匹配）
export const QIHOO360_SUB_LINKS: SiteAction[] = [
  { id: "www-so-com", label: "360 搜索", urlTemplate: "https://www.so.com/", group: "常用", description: "360 综合网页搜索引擎", usage: "进行网页、资讯、百科与日常问题检索，提供安全网址提醒与筛选。" },
  { id: "browser-360-cn", label: "360 安全浏览器", urlTemplate: "https://browser.360.cn/", group: "常用", description: "双核安全浏览器官方下载", usage: "下载桌面版 360 安全浏览器，支持网页安全检测、扩展插件与跨端书签同步。" },
  { id: "weishi-360-cn", label: "360 安全卫士", urlTemplate: "https://weishi.360.cn/", group: "常用", description: "电脑安全防护与系统清理工具", usage: "下载官方安全卫士，了解木马查杀、漏洞修复、启动项优化与垃圾清理功能。" },
  { id: "yunpan-360-cn", label: "360 AI 云盘", urlTemplate: "https://yunpan.360.cn/", group: "常用", description: "云端文件存储与 AI 整理", usage: "备份办公文档、照片与压缩包，支持链接分享、多人协作与在线预览。" },
  { id: "ai-360-cn", label: "360 智脑", urlTemplate: "https://ai.360.cn/", group: "AI与研究", description: "360 大模型与 AI 对话平台", usage: "体验中文对话问答、文案生成、文档总结与企业大模型能力说明。" },
  { id: "map-360-cn", label: "360 地图", urlTemplate: "https://map.360.cn/", group: "生活出行与消费", description: "网页地图与路线查询服务", usage: "搜索城市地点、周边生活设施与基础驾车公交路线信息。" },
  { id: "bangong-360-cn", label: "苏打办公", urlTemplate: "https://bangong.360.cn/", group: "办公与创作", description: "PDF、图片与文档效率工具集", usage: "使用格式转换、PPT 模板、压缩修图与办公素材等轻量效率工具。" },
  { id: "fanyi-so-com", label: "360 翻译", urlTemplate: "https://fanyi.so.com/", group: "办公与创作", description: "在线多语言翻译工具", usage: "即时翻译中英文及其他常用语种短句与段落，适合阅读查词。" },
  { id: "baike-so-com", label: "360 百科", urlTemplate: "https://baike.so.com/", group: "AI与研究", description: "中文知识词条百科平台", usage: "检索人物、科技、历史与常识词条说明及相关参考来源。" },
  { id: "sd-360-cn", label: "360 杀毒", urlTemplate: "https://sd.360.cn/", group: "账号支付与设备", description: "轻量化免费防病毒软件", usage: "下载 360 杀毒安装包，提供实时病毒查杀与 U 盘/下载防护。" },
  { id: "hao-360-com", label: "360 导航", urlTemplate: "https://hao.360.com/", group: "娱乐媒体与社区", description: "综合网址导航与热点聚合", usage: "快捷访问常用新闻、视频、生活工具与本地天气资讯入口。" },
  { id: "xiaoyouxi-360-cn", label: "360 小游戏", urlTemplate: "https://xiaoyouxi.360.cn/", group: "娱乐媒体与社区", description: "网页休闲小游戏大厅", usage: "免下载在线试玩益智、动作与策略类网页休闲小游戏。" },
  { id: "soft-360-cn", label: "360 软件管家", urlTemplate: "https://soft.360.cn/", group: "开发与云", description: "常用桌面软件下载与升级入口", usage: "按分类查找正版常用桌面软件，查看版本号并管理软件更新卸载。" },
];

// 腾讯（19 条，严格TLS验活 19/19 HTTP 200；已剔除 cdc.tencent.com ECONNRESET）
export const TENCENT_SUB_LINKS: SiteAction[] = [
  { id: "weixin-qq-com", label: "微信", urlTemplate: "https://weixin.qq.com/", group: "常用", description: "国民级即时通讯与社交平台", usage: "下载各平台微信客户端，了解公众号、小程序、视频号与微信支付生态。" },
  { id: "im-qq-com", label: "QQ", urlTemplate: "https://im.qq.com/", group: "常用", description: "跨平台即时通讯与社群工具", usage: "下载 Windows/macOS/手机版 QQ，支持群聊协作、大文件传输与语音通话。" },
  { id: "mail-qq-com", label: "QQ 邮箱", urlTemplate: "https://mail.qq.com/", group: "常用", description: "腾讯个人邮箱与文件中转站", usage: "收发邮件、管理订阅信与超大附件中转，支持扫码与多端提醒。" },
  { id: "v-qq-com", label: "腾讯视频", urlTemplate: "https://v.qq.com/", group: "常用", description: "综合影视剧集与动漫视频平台", usage: "在线追看热播剧、电影、综艺、动漫及纪录片，同步多端观影进度。" },
  { id: "y-qq-com", label: "QQ 音乐", urlTemplate: "https://y.qq.com/", group: "常用", description: "正版数字音乐与播客流媒体", usage: "听歌、创建歌单、查看歌词与排行榜，跨手机及桌面端同步收藏。" },
  { id: "docs-qq-com", label: "腾讯文档", urlTemplate: "https://docs.qq.com/", group: "办公与创作", description: "多人实时协作在线文档表格", usage: "在线创建 Word/Excel/PPT/收集表/思维导图，支持微信与 QQ 一键分享协作。" },
  { id: "meeting-tencent-com", label: "腾讯会议", urlTemplate: "https://meeting.tencent.com/", group: "办公与创作", description: "高清云端视频会议平台", usage: "预约与发起多人视频会议，支持屏幕共享、实时转写、纪要总结与录制回放。" },
  { id: "wj-qq-com", label: "腾讯问卷", urlTemplate: "https://wj.qq.com/", group: "办公与创作", description: "免费在线问卷调研与统计", usage: "搭建投票、报名与调研问卷，实时生成交叉图表与导出 Excel 数据。" },
  { id: "yuanbao-tencent-com", label: "腾讯元宝", urlTemplate: "https://yuanbao.tencent.com/", group: "AI与研究", description: "腾讯混元大模型 AI 助手", usage: "支持深度问答、长文档解析总结、联网检索信息与日常写作辅助。" },
  { id: "ai-tencent-com", label: "腾讯 AI Lab", urlTemplate: "https://ai.tencent.com/", group: "AI与研究", description: "腾讯人工智能前沿研究官网", usage: "了解计算机视觉、自然语言处理、语音与 AI for Science 研究成果与论文。" },
  { id: "map-qq-com", label: "腾讯地图", urlTemplate: "https://map.qq.com/", group: "生活出行与消费", description: "地图导航与位置信息服务", usage: "查询地点坐标、驾车公交路线、实时路况及开发者定位地图能力。" },
  { id: "news-qq-com", label: "腾讯新闻", urlTemplate: "https://news.qq.com/", group: "娱乐媒体与社区", description: "要闻资讯与深度报道门户", usage: "浏览时政、科技、财经、体育与文化频道新闻及专题直播。" },
  { id: "game-qq-com", label: "腾讯游戏", urlTemplate: "https://game.qq.com/", group: "娱乐媒体与社区", description: "腾讯互动娱乐游戏官网矩阵", usage: "查阅端游、手游与发行产品资讯、赛事活动及官方客服入口。" },
  { id: "sports-qq-com", label: "腾讯体育", urlTemplate: "https://sports.qq.com/", group: "娱乐媒体与社区", description: "体育赛事直播、赛程与数据", usage: "关注 NBA、足球及综合体育赛程比分、集锦视频与球队数据统计。" },
  { id: "qzone-qq-com", label: "QQ 空间", urlTemplate: "https://qzone.qq.com/", group: "娱乐媒体与社区", description: "个人动态与云相册社交空间", usage: "管理历史说说、日志与好友相册备份，需登录 QQ 账号访问。" },
  { id: "gu-qq-com", label: "腾讯自选股", urlTemplate: "https://gu.qq.com/", group: "生活出行与消费", description: "股票行情与财经资讯入口", usage: "查看沪深港美股实时行情、自选股涨跌提醒与上市公司公告解读。" },
  { id: "cloud-tencent-com", label: "腾讯云", urlTemplate: "https://cloud.tencent.com/", group: "开发与云", description: "云计算、数据库与音视频服务", usage: "提供 CVM、COS、数据库、实时音视频 TRTC、混元 API 及技术文档。" },
  { id: "ardot-tencent-com", label: "腾讯 Ardot", urlTemplate: "https://ardot.tencent.com/", group: "开发与云", description: "AI 设计与研发协作工具", usage: "探索面向产品设计与研发团队的界面协作与智能化工作流平台。" },
  { id: "e-qq-com", label: "腾讯广告", urlTemplate: "https://e.qq.com/", group: "商家广告与站长", description: "全场景数字营销与投放平台", usage: "面向商家管理微信朋友圈、视频号、公众号及腾讯生态广告投放报表。" },
];

// 字节跳动（15 条，严格TLS验活 15/15 HTTP 200）
export const BYTEDANCE_SUB_LINKS: SiteAction[] = [
  { id: "www-douyin-com", label: "抖音", urlTemplate: "https://www.douyin.com/", group: "常用", description: "短视频与直播内容消费平台", usage: "在网页端刷短视频、搜索百科教程、关注创作者与管理点赞收藏。" },
  { id: "www-doubao-com", label: "豆包", urlTemplate: "https://www.doubao.com/", group: "常用", description: "字节跳动 AI 对话与效率助手", usage: "进行日常对话问答、写作润色、阅读总结、代码辅导与创意构思。" },
  { id: "www-feishu-cn", label: "飞书", urlTemplate: "https://www.feishu.cn/", group: "常用", description: "一站式企业协作与文档平台", usage: "整合即时消息、云文档、多维表格、日历会议与 OKR 目标管理。" },
  { id: "www-capcut-cn", label: "剪映", urlTemplate: "https://www.capcut.cn/", group: "办公与创作", description: "桌面与移动端视频剪辑工具", usage: "下载剪映专业版，使用自动字幕、关键帧、调色与模板快速剪辑短视频。" },
  { id: "www-toutiao-com", label: "今日头条", urlTemplate: "https://www.toutiao.com/", group: "常用", description: "综合资讯与热点内容分发平台", usage: "按频道浏览时政、科技、财经、体育资讯与长图文深度报道。" },
  { id: "live-douyin-com", label: "抖音直播", urlTemplate: "https://live.douyin.com/", group: "娱乐媒体与社区", description: "网页版实时直播频道入口", usage: "观看游戏、知识、才艺与购物等分类实时直播并参与弹幕互动。" },
  { id: "www-ixigua-com", label: "西瓜视频", urlTemplate: "https://www.ixigua.com/", group: "娱乐媒体与社区", description: "中长视频与科普创作者平台", usage: "浏览科技评测、科普人文、影视解说与纪录片等中长横屏视频。" },
  { id: "fanqienovel-com", label: "番茄小说", urlTemplate: "https://fanqienovel.com/", group: "娱乐媒体与社区", description: "正版网络文学阅读与创作平台", usage: "在线检索阅读正版小说书库，或进入作家专区发布原创连载作品。" },
  { id: "www-dongchedi-com", label: "懂车帝", urlTemplate: "https://www.dongchedi.com/", group: "生活出行与消费", description: "汽车车型对比、评测与报价", usage: "查询新车参数、车主真实口碑、评测视频与各地经销商报价参考。" },
  { id: "www-coze-cn", label: "扣子 Coze", urlTemplate: "https://www.coze.cn/", group: "AI与研究", description: "可视化 AI 智能体与工作流平台", usage: "免代码编排插件、知识库与多步工作流，快速发布自定义 AI 智能体。" },
  { id: "creator-douyin-com", label: "抖音创作者中心", urlTemplate: "https://creator.douyin.com/", group: "商家广告与站长", description: "创作者投稿与作品数据分析后台", usage: "上传视频、查看播放留存分析、粉丝画像与管理商业合作任务（需登录）。" },
  { id: "open-douyin-com", label: "抖音开放平台", urlTemplate: "https://open.douyin.com/", group: "开发与云", description: "小程序、API 与能力接入平台", usage: "供开发者接入抖音小程序、登录授权、内容发布与数据开放接口文档。" },
  { id: "www-oceanengine-com", label: "巨量引擎", urlTemplate: "https://www.oceanengine.com/", group: "商家广告与站长", description: "数字化营销与广告投放平台", usage: "面向企业管理抖音、今日头条等多端广告投放、线索收集与效果归因。" },
  { id: "school-jinritemai-com", label: "抖音电商学习中心", urlTemplate: "https://school.jinritemai.com/", group: "商家广告与站长", description: "商家经营规则与直播课程平台", usage: "查阅抖店入驻规则、平台政策公告、选品技巧与达人运营教学课程。" },
  { id: "jobs-bytedance-com", label: "字节跳动招聘", urlTemplate: "https://jobs.bytedance.com/", group: "公司与帮助", description: "社招与校招官方岗位入口", usage: "按业务线、城市与岗位类别浏览开放职位，跟踪应聘与面试进度。" },
];
