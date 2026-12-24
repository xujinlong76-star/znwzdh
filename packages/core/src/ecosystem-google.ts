/**
 * 谷歌官网子站全量（2026-12-24 样板数据源，九类方案升级）。
 * 来源：研究线B seed-google.json——候选逐条直接 HTTP 验活（87×200 + 1×302），
 * 顺序即使用频率与知名度策划序（Top12 保持高频核心产品；各组内常用排前不常用排后），
 * 不另编 popularity 分。
 * 分组按 2026-12-24 九类受控词表映射（更多=0，单组≤20）：
 * 常用 8 / 办公与创作 16 / AI与研究 10 / 生活出行与消费 8 / 娱乐媒体与社区 7 /
 * 账号支付与设备 11 / 开发与云 14 / 商家广告与站长 11 / 公司与帮助 4（合计 89）。
 * 注：Gemini（单22 补入，归 AI与研究）图标复用已落盘官方 /brand-icons/gemini.svg；
 * 本机出口对 gemini.google.com 首页探针超时，线上可达性待生产侧/用户侧复核。
 * 每条 usage 仅描述真实产品功能与常见使用场景，不含虚构数据/评分/徽标。
 * 正式一期迁 sub_links 表种子时本文件数据直迁，组件不返工。
 */
import type { SiteAction } from "./types.ts";

export const GOOGLE_SUB_LINKS: SiteAction[] = [
  // Top 12 保持核心高频序（甲态直显），同时各自归入对应九类分组
  { id: "mail-google-com", label: "Gmail", urlTemplate: "https://mail.google.com/", group: "常用", description: "谷歌邮箱，收发邮件与搜索归档", usage: "用于收发电子邮件，支持标签分类、全文搜索、过滤规则与 Google Workspace 协作联动。" },
  { id: "www-youtube-com", label: "YouTube", urlTemplate: "https://www.youtube.com/", group: "常用", description: "全球最大视频平台", usage: "浏览、订阅与上传长短视频及直播内容，支持播放列表管理与多端续播。" },
  { id: "maps-google-com", label: "Google Maps 地图", urlTemplate: "https://maps.google.com/", group: "常用", description: "地图、导航与本地商户查询", usage: "规划驾车、公交与步行路线，查看实时路况、街景与商户营业时间。" },
  { id: "drive-google-com", label: "Google Drive 云端硬盘", urlTemplate: "https://drive.google.com/", group: "常用", description: "文件云存储与共享", usage: "在云端备份与管理文档、图片和视频，支持按权限分享链接并跨设备同步。" },
  { id: "docs-google-com", label: "Google Docs 文档", urlTemplate: "https://docs.google.com/", group: "办公与创作", description: "在线文档协作编辑", usage: "多人实时编辑文字文档，提供评论、修订建议、版本历史与导出 Word/PDF。" },
  { id: "translate-google-com", label: "Google Translate 翻译", urlTemplate: "https://translate.google.com/", group: "常用", description: "多语言文本、网页与文档翻译", usage: "即时翻译文本、上传文档或整页网页，适合跨语言阅读与日常沟通。" },
  { id: "calendar-google-com", label: "Google Calendar 日历", urlTemplate: "https://calendar.google.com/", group: "办公与创作", description: "日程安排与提醒", usage: "创建个人或团队日程、设置重复提醒、预约会议并同步 Google Meet 链接。" },
  { id: "photos-google-com", label: "Google Photos 相册", urlTemplate: "https://photos.google.com/", group: "生活出行与消费", description: "照片视频备份与整理", usage: "自动云备份照片和视频，支持按人物、地点与关键词检索并创建共享相册。" },
  { id: "play-google-com", label: "Google Play", urlTemplate: "https://play.google.com/", group: "常用", description: "安卓应用、游戏与影视商店", usage: "浏览与管理 Android 应用、游戏和数字内容，支持网页端远程安装到关联设备。" },
  { id: "www-google-com-chrome", label: "Chrome 浏览器", urlTemplate: "https://www.google.com/chrome/", group: "常用", description: "Chrome 浏览器下载与介绍", usage: "下载桌面与移动端 Chrome 浏览器，了解安全防护、跨设备同步与扩展生态。" },
  { id: "www-android-com", label: "Android", urlTemplate: "https://www.android.com/", group: "常用", description: "安卓系统与设备官网", usage: "查看 Android 系统版本特性、隐私安全能力及手机、平板、手表等生态设备。" },
  { id: "news-google-com", label: "Google News 新闻", urlTemplate: "https://news.google.com/", group: "娱乐媒体与社区", description: "个性化新闻聚合", usage: "按地区、主题与关注来源聚合全球资讯，方便追踪同一事件的关联报道。" },

  // 办公与创作（其余 14 条，合计 16）
  { id: "meet-google-com", label: "Google Meet", urlTemplate: "https://meet.google.com/", group: "办公与创作", description: "视频会议", usage: "发起或加入网页端视频会议，支持屏幕共享、实时字幕与日历日程一键联动。" },
  { id: "sheets-google-com", label: "Google Sheets 表格", urlTemplate: "https://sheets.google.com/", group: "办公与创作", description: "在线电子表格协作", usage: "协同处理数据表格，支持常用函数、数据透视表、图表制作与 CSV/XLSX 导入导出。" },
  { id: "slides-google-com", label: "Google Slides 演示文稿", urlTemplate: "https://slides.google.com/", group: "办公与创作", description: "在线幻灯片协作", usage: "在线制作与共享演示文稿，支持多人同时排版、批注讨论及演讲者备注视图。" },
  { id: "forms-google-com", label: "Google Forms 表单", urlTemplate: "https://forms.google.com/", group: "办公与创作", description: "问卷与表单收集", usage: "快速搭建调查问卷、活动报名表与测验，回收结果可自动汇总至 Google Sheets。" },
  { id: "keep-google-com", label: "Google Keep 记事", urlTemplate: "https://keep.google.com/", group: "办公与创作", description: "云端便签与清单", usage: "记录灵感便签、待办清单与图片笔记，支持颜色标签分类及与 Docs 侧边栏联动。" },
  { id: "tasks-google-com", label: "Google Tasks 待办", urlTemplate: "https://tasks.google.com/", group: "办公与创作", description: "待办任务管理", usage: "在 Gmail 与日历侧边创建任务、子任务与截止日期，便于按天跟进工作事项。" },
  { id: "chat-google-com", label: "Google Chat", urlTemplate: "https://chat.google.com/", group: "办公与创作", description: "团队即时消息", usage: "进行一对一私信或按项目建立空间群聊，直接共享 Drive 文件与发起会议。" },
  { id: "contacts-google-com", label: "Google Contacts 通讯录", urlTemplate: "https://contacts.google.com/", group: "办公与创作", description: "联系人管理与同步", usage: "集中维护联系人信息、标签分组与重复项合并，自动同步至 Gmail 与手机。" },
  { id: "workspace-google-com", label: "Google Workspace", urlTemplate: "https://workspace.google.com/", group: "办公与创作", description: "企业办公套件官网", usage: "了解面向团队与企业的自定义域名邮箱、协作套件版本对比与管理方案。" },
  { id: "classroom-google-com", label: "Google Classroom 课堂", urlTemplate: "https://classroom.google.com/", group: "办公与创作", description: "师生作业与课程管理", usage: "教师发布课件、布置与批改作业，学生集中提交任务并接收课程通知。" },
  { id: "sites-google-com", label: "Google Sites 协作平台", urlTemplate: "https://sites.google.com/", group: "办公与创作", description: "免代码建站", usage: "通过拖拽模块搭建团队内网、项目主页或教学展示站点，可嵌入 Docs/Calendar。" },
  { id: "www-blogger-com", label: "Blogger", urlTemplate: "https://www.blogger.com/", group: "办公与创作", description: "免费博客发布平台", usage: "创建与托管个人或专题博客，支持文章定时发布、主题排版与自定义域名绑定。" },
  { id: "vids-google-com", label: "Google Vids", urlTemplate: "https://vids.google.com/", group: "办公与创作", description: "AI辅助视频制作", usage: "面向办公场景的协作视频工具，可基于文档或模板生成演示、培训与汇报视频。" },
  { id: "admin-google-com", label: "Google Admin 管理控制台", urlTemplate: "https://admin.google.com/", group: "办公与创作", description: "Workspace 组织管理后台", usage: "管理员用于管理企业成员账号、域名验证、应用权限与安全合规策略。" },

  // AI与研究（10 条，单22 补入 Gemini）
  { id: "gemini-google-com", label: "Gemini", urlTemplate: "https://gemini.google.com/", group: "AI与研究", description: "谷歌 AI 对话与多模态助手", usage: "进行对话问答、写作润色、代码辅助、图片与文档多模态理解，并与 Google Workspace 联动。" },
  { id: "aistudio-google-com", label: "Google AI Studio", urlTemplate: "https://aistudio.google.com/", group: "AI与研究", description: "Gemini模型调试与API密钥", usage: "在浏览器中调试 Gemini 提示词与多模态输入，并申请和管理开发者 API 密钥。" },
  { id: "notebooklm-google-com", label: "NotebookLM", urlTemplate: "https://notebooklm.google.com/", group: "AI与研究", description: "基于资料的AI笔记与问答", usage: "上传文档、网页或音频作为参考源，基于所选资料生成摘要、问答与学习笔记。" },
  { id: "scholar-google-com", label: "Google Scholar 学术", urlTemplate: "https://scholar.google.com/", group: "AI与研究", description: "学术文献检索", usage: "检索论文、学位论文、书籍与引用关系，支持生成引用格式与追踪作者发文。" },
  { id: "books-google-com", label: "Google Books 图书", urlTemplate: "https://books.google.com/", group: "AI与研究", description: "图书搜索与预览", usage: "按书名、作者或内文关键词检索出版物，查看部分试读页面与图书馆馆藏信息。" },
  { id: "ai-google", label: "Google AI", urlTemplate: "https://ai.google/", group: "AI与研究", description: "谷歌AI产品与研究总览", usage: "汇总谷歌消费级 AI 应用、开发者工具、研究成果及负责任 AI 准则。" },
  { id: "deepmind-google", label: "Google DeepMind", urlTemplate: "https://deepmind.google/", group: "AI与研究", description: "DeepMind AI研究官网", usage: "发布前沿基础模型、科学计算研究论文、技术博客与安全性评测进展。" },
  { id: "cloud-google-com-vertex-ai", label: "Vertex AI", urlTemplate: "https://cloud.google.com/vertex-ai", group: "AI与研究", description: "企业级AI模型平台", usage: "在 Google Cloud 上统一托管、微调、评估与部署自研及第三方机器学习模型。" },
  { id: "patents-google-com", label: "Google Patents 专利", urlTemplate: "https://patents.google.com/", group: "AI与研究", description: "全球专利检索", usage: "检索多国专利全文与审查状态，支持按申请人、分类号与引用网络筛选分析。" },
  { id: "datasetsearch-research-google-com", label: "Dataset Search 数据集搜索", urlTemplate: "https://datasetsearch.research.google.com/", group: "AI与研究", description: "开放数据集检索", usage: "跨科研机构与开放数据平台搜索公开数据集，查看来源、格式与授权说明。" },

  // 生活出行与消费（其余 7 条，合计 8）
  { id: "www-google-com-shopping", label: "Google Shopping 购物", urlTemplate: "https://www.google.com/shopping", group: "生活出行与消费", description: "商品搜索与比价", usage: "跨商家搜索商品规格、价格区间与评价摘要，快速跳转对应零售商页面。" },
  { id: "www-google-com-travel", label: "Google Travel 旅行", urlTemplate: "https://www.google.com/travel/", group: "生活出行与消费", description: "旅行计划、机票酒店聚合", usage: "统一整理行程、目的地攻略、机票与住宿搜索结果，便于对比出行日期。" },
  { id: "www-google-com-travel-flights", label: "Google Flights 机票", urlTemplate: "https://www.google.com/travel/flights", group: "生活出行与消费", description: "机票比价与预订入口", usage: "对比不同航司与日期的航班价格趋势，支持设置低价变动邮件提醒。" },
  { id: "www-google-com-travel-hotels", label: "Google Hotels 酒店", urlTemplate: "https://www.google.com/travel/hotels", group: "生活出行与消费", description: "酒店比价与预订入口", usage: "按地理位置、预算与设施筛选酒店，比较各预订渠道价格并查看地图周边。" },
  { id: "www-google-com-finance", label: "Google Finance 财经", urlTemplate: "https://www.google.com/finance/", group: "生活出行与消费", description: "股票行情与财经资讯", usage: "查看全球股指、个股与汇率走势，配置自选观察列表并浏览相关财经新闻。" },
  { id: "earth-google-com", label: "Google Earth 地球", urlTemplate: "https://earth.google.com/", group: "生活出行与消费", description: "三维地球与街景探索", usage: "在浏览器中缩放浏览三维卫星地形、城市建筑、街景与历史地理影像。" },
  { id: "www-waze-com", label: "Waze", urlTemplate: "https://www.waze.com/", group: "生活出行与消费", description: "社区众包导航", usage: "基于驾驶者实时上报拥堵、事故与施工信息动态重算驾车路线。" },

  // 娱乐媒体与社区（其余 6 条，合计 7）
  { id: "images-google-com", label: "Google Images 图片搜索", urlTemplate: "https://images.google.com/", group: "娱乐媒体与社区", description: "图片检索", usage: "按关键词或以图搜图查找图片，支持按尺寸、颜色与使用权限筛选结果。" },
  { id: "music-youtube-com", label: "YouTube Music 音乐", urlTemplate: "https://music.youtube.com/", group: "娱乐媒体与社区", description: "音乐流媒体", usage: "收听专辑、单曲、翻唱与现场版音频，支持按心情生成歌单并同步播放记录。" },
  { id: "www-youtubekids-com", label: "YouTube Kids 儿童版", urlTemplate: "https://www.youtubekids.com/", group: "娱乐媒体与社区", description: "儿童安全视频", usage: "面向儿童与家长的独立视频入口，提供适龄内容分级、时间限制与频道审核。" },
  { id: "groups-google-com", label: "Google Groups 网上论坛", urlTemplate: "https://groups.google.com/", group: "娱乐媒体与社区", description: "邮件群组与论坛", usage: "创建或加入公共论坛与邮件列表，集中归档团队问答、公告与历史讨论。" },
  { id: "www-google-com-alerts", label: "Google Alerts 快讯", urlTemplate: "https://www.google.com/alerts", group: "娱乐媒体与社区", description: "关键词更新邮件提醒", usage: "订阅特定品牌、行业或主题关键词，有新网页或新闻收录时自动发送邮件摘要。" },
  { id: "artsandculture-google-com", label: "Google Arts & Culture 艺术文化", urlTemplate: "https://artsandculture.google.com/", group: "娱乐媒体与社区", description: "博物馆与文化遗产在线展览", usage: "在线参观全球合作博物馆的高清馆藏画作、虚拟展厅与文化遗产专题。" },

  // 账号支付与设备（11 条）
  { id: "myaccount-google-com", label: "Google 账号", urlTemplate: "https://myaccount.google.com/", group: "账号支付与设备", description: "账号安全与隐私管理", usage: "管理两步验证、登录设备、隐私活动记录、数据导出与第三方应用授权。" },
  { id: "passwords-google-com", label: "Google 密码管理器", urlTemplate: "https://passwords.google.com/", group: "账号支付与设备", description: "已保存密码管理", usage: "跨 Chrome 与 Android 查看、更新和检查已保存账号密码及通行密钥状态。" },
  { id: "one-google-com", label: "Google One", urlTemplate: "https://one.google.com/", group: "账号支付与设备", description: "云存储订阅与会员权益", usage: "管理 Drive/Gmail/Photos 共享云盘容量套餐、家庭共享组与附加会员权益。" },
  { id: "pay-google-com", label: "Google Pay", urlTemplate: "https://pay.google.com/", group: "账号支付与设备", description: "支付与付款方式管理", usage: "添加与管理银行卡、账单地址及各 Google 服务的订阅付款与历史交易记录。" },
  { id: "wallet-google-com", label: "Google Wallet 钱包", urlTemplate: "https://wallet.google.com/", group: "账号支付与设备", description: "票券、卡证与支付钱包", usage: "集中存放与管理非接触支付卡、登机牌、活动门票与会员卡。" },
  { id: "store-google-com", label: "Google Store 商店", urlTemplate: "https://store.google.com/", group: "账号支付与设备", description: "Pixel等谷歌硬件官方商店", usage: "浏览与购买 Pixel 手机、耳机、手表及 Nest 智能家居硬件，查询订单保修。" },
  { id: "chromewebstore-google-com", label: "Chrome Web Store 应用商店", urlTemplate: "https://chromewebstore.google.com/", group: "账号支付与设备", description: "Chrome扩展与主题商店", usage: "搜索、安装与管理 Chrome 浏览器扩展程序及界面主题，查看权限声明与更新日期。" },
  { id: "safety-google", label: "Google Safety 安全中心", urlTemplate: "https://safety.google/", group: "账号支付与设备", description: "安全与隐私保护说明", usage: "了解账号防钓鱼、隐私控制开关、家庭安全守护与数据加密保护机制。" },
  { id: "messages-google-com", label: "Google Messages 信息", urlTemplate: "https://messages.google.com/", group: "账号支付与设备", description: "网页版短信与RCS消息", usage: "与 Android 手机扫码配对，在电脑浏览器端收发短信、彩信与 RCS 聊天消息。" },
  { id: "voice-google-com", label: "Google Voice", urlTemplate: "https://voice.google.com/", group: "账号支付与设备", description: "网络电话与语音信箱", usage: "在支持地区管理统一虚拟号码、跨设备拨打电话、收发短信与转写语音信箱。" },
  { id: "www-fitbit-com", label: "Fitbit", urlTemplate: "https://www.fitbit.com/", group: "账号支付与设备", description: "健康穿戴设备官网", usage: "查看手环与智能手表硬件系列、运动与睡眠追踪功能及与 Google 账号衔接说明。" },

  // 开发与云（14 条）
  { id: "cloud-google-com", label: "Google Cloud 云", urlTemplate: "https://cloud.google.com/", group: "开发与云", description: "谷歌云计算平台", usage: "提供计算、存储、数据库、Kubernetes 与网络基础设施服务及产品文档入口。" },
  { id: "firebase-google-com", label: "Firebase", urlTemplate: "https://firebase.google.com/", group: "开发与云", description: "应用后端与分析平台", usage: "为移动与 Web 应用提供身份认证、实时数据库、托管部署、崩溃监控与消息推送。" },
  { id: "developers-google-com", label: "Google Developers 开发者", urlTemplate: "https://developers.google.com/", group: "开发与云", description: "开发者文档与API中心", usage: "检索 Android、Chrome、Maps、Cloud 等各平台 API 文档、示例与开发者社区活动。" },
  { id: "colab-research-google-com", label: "Google Colab", urlTemplate: "https://colab.research.google.com/", group: "开发与云", description: "云端Jupyter笔记本", usage: "免本地配置在浏览器运行 Python 代码与 Notebook，适合数据分析与模型实验。" },
  { id: "www-kaggle-com", label: "Kaggle", urlTemplate: "https://www.kaggle.com/", group: "开发与云", description: "数据科学竞赛与数据集社区", usage: "查找公开数据集、复现公开 Notebook 代码并参与机器学习竞赛交流。" },
  { id: "fonts-google-com", label: "Google Fonts 字体", urlTemplate: "https://fonts.google.com/", group: "开发与云", description: "免费开源字体库", usage: "预览、筛选与下载开源 Web 字体及图标集，获取 CSS 引入或本地托管文件。" },
  { id: "play-google-com-console", label: "Google Play Console 开发者后台", urlTemplate: "https://play.google.com/console/", group: "开发与云", description: "安卓应用发布与管理", usage: "上架与更新 Android 应用，管理测试轨道、版本灰度、崩溃数据与内购配置。" },
  { id: "flutter-dev", label: "Flutter", urlTemplate: "https://flutter.dev/", group: "开发与云", description: "跨平台应用开发框架", usage: "查阅使用单一代码库构建 iOS、Android、Web 与桌面应用的框架文档和示例。" },
  { id: "go-dev", label: "Go 语言", urlTemplate: "https://go.dev/", group: "开发与云", description: "Go编程语言官网", usage: "下载 Go 安装包，查阅官方教程、标准库文档、模块生态与版本发布说明。" },
  { id: "angular-dev", label: "Angular", urlTemplate: "https://angular.dev/", group: "开发与云", description: "Angular前端框架文档", usage: "访问 Angular 官方指南、互动教程、CLI 工具说明与框架 API 参考文档。" },
  { id: "www-tensorflow-org", label: "TensorFlow", urlTemplate: "https://www.tensorflow.org/", group: "开发与云", description: "机器学习开源框架", usage: "获取机器学习模型训练、移动端 LiteRT 与浏览器端推理教程及开源库文档。" },
  { id: "web-dev", label: "web.dev", urlTemplate: "https://web.dev/", group: "开发与云", description: "Web开发最佳实践与测速", usage: "学习 Core Web Vitals 性能优化、现代 CSS、可访问性、安全与 PWA 开发指南。" },
  { id: "www-google-com-recaptcha", label: "reCAPTCHA", urlTemplate: "https://www.google.com/recaptcha/", group: "开发与云", description: "人机验证服务", usage: "为网站表单、登录与关键接口接入自动化滥用防护与风控验证文档。" },
  { id: "www-appsheet-com", label: "AppSheet", urlTemplate: "https://www.appsheet.com/", group: "开发与云", description: "无代码应用搭建", usage: "基于电子表格或数据库快速配置内部巡检、审批与表单类业务应用。" },

  // 商家广告与站长（11 条）
  { id: "search-google-com-search-console", label: "Search Console 站长工具", urlTemplate: "https://search.google.com/search-console", group: "商家广告与站长", description: "网站收录与搜索表现监控", usage: "提交站点地图、排查抓取索引问题并查看自然搜索展示量、点击与查询词。" },
  { id: "analytics-google-com", label: "Google Analytics 分析", urlTemplate: "https://analytics.google.com/", group: "商家广告与站长", description: "网站与应用流量分析", usage: "统计访问来源、页面路径、留存与自定义事件转化，辅助产品与内容运营分析。" },
  { id: "ads-google-com", label: "Google Ads 广告", urlTemplate: "https://ads.google.com/", group: "商家广告与站长", description: "搜索与展示广告投放", usage: "创建与管理搜索、视频、购物及展示广告系列，配置预算、受众与转化追踪。" },
  { id: "adsense-google-com", label: "Google AdSense", urlTemplate: "https://adsense.google.com/", group: "商家广告与站长", description: "网站广告变现", usage: "站长用于审核自有网站接入广告单元，查看收益明细与合规政策提示。" },
  { id: "trends-google-com", label: "Google Trends 趋势", urlTemplate: "https://trends.google.com/", group: "商家广告与站长", description: "搜索热度趋势查询", usage: "按地区与时间段比较关键词搜索相对热度变化，洞察季节性与热点上升词。" },
  { id: "studio-youtube-com", label: "YouTube Studio 创作者后台", urlTemplate: "https://studio.youtube.com/", group: "商家广告与站长", description: "频道管理与数据分析", usage: "创作者管理视频上传、字幕封面、评论审核、受众留存报表与变现资格。" },
  { id: "tagmanager-google-com", label: "Tag Manager 标签管理器", urlTemplate: "https://tagmanager.google.com/", group: "商家广告与站长", description: "网站标签部署管理", usage: "通过网页界面集中配置分析与广告监测代码及触发器，减少频繁改版发码。" },
  { id: "lookerstudio-google-com", label: "Looker Studio 数据洞察", urlTemplate: "https://lookerstudio.google.com/", group: "商家广告与站长", description: "数据报表与可视化", usage: "连接表格、数据库或分析平台生成可分享的交互式数据看板与定时报告。" },
  { id: "merchants-google-com", label: "Merchant Center 商家中心", urlTemplate: "https://merchants.google.com/", group: "商家广告与站长", description: "商品数据与购物广告管理", usage: "上传并校验店铺商品清单、库存与价格数据，供搜索免费展示与购物广告调用。" },
  { id: "www-google-com-business", label: "Google 商家资料", urlTemplate: "https://www.google.com/business/", group: "商家广告与站长", description: "地图与搜索商户展示管理", usage: "认领与维护线下门店在搜索和地图中的地址、营业时间、照片与顾客回复。" },
  { id: "admob-google-com", label: "AdMob", urlTemplate: "https://admob.google.com/", group: "商家广告与站长", description: "移动应用广告变现", usage: "面向 iOS/Android 开发者接入插屏、横幅与激励广告，管理填充与聚合收益。" },

  // 公司与帮助（4 条）
  { id: "support-google-com", label: "Google 帮助中心", urlTemplate: "https://support.google.com/", group: "公司与帮助", description: "各产品官方帮助文档", usage: "按产品检索故障排查教程、账号恢复指引、功能说明及社区问答帖子。" },
  { id: "blog-google", label: "Google 官方博客", urlTemplate: "https://blog.google/", group: "公司与帮助", description: "谷歌产品与公司动态", usage: "阅读官方发布的新功能公告、产品幕后说明、安全通告与年度活动报道。" },
  { id: "about-google", label: "About Google 关于谷歌", urlTemplate: "https://about.google/", group: "公司与帮助", description: "公司介绍与产品总览", usage: "了解公司使命、主要产品索引、可持续发展进展与公开承诺报告。" },
  { id: "www-google-com-about-careers", label: "Google Careers 招聘", urlTemplate: "https://www.google.com/about/careers/", group: "公司与帮助", description: "谷歌职位与招聘", usage: "按城市、团队与技术方向浏览开放全职/实习岗位并提交简历与了解面试流程。" },
];
