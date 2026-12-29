# 子站数据 204 条官网 URL 核验清单（2026-12-29）

- 核验时间：`2026-12-29T12:34:55.950Z`（UTC）
- 严格 TLS 负对照：`https://self-signed.badssl.com/` → `DEPTH_ZERO_SELF_SIGNED_CERT`（确证未跳过证书校验）
- 总条数：**204**（10 大站，站内归一 URL 重复 **0**）
- 本地去重品牌图标：**147** / 204（其余走同源代理 `/api/hub/assets/icon?domain=...`，零第三方 favicon 服务）

## 按母站汇总

| 母站 | 总数 | 已核验 200 | 待核（风控/反爬/417/302） | 本地真标 |
|---|---:|---:|---:|---:|
| google.com | 89 | 84 | 5 | 65 |
| baidu.com | 13 | 12 | 1 | 10 |
| taobao.com | 6 | 6 | 0 | 1 |
| tmall.com | 3 | 1 | 2 | 0 |
| microsoft.com | 19 | 15 | 4 | 16 |
| alibaba.com | 17 | 17 | 0 | 16 |
| 360.cn | 13 | 13 | 0 | 10 |
| tencent.com | 19 | 19 | 0 | 17 |
| bytedance.com | 15 | 15 | 0 | 12 |
| chatgpt.com | 10 | 9 | 1 | 0 |

## 按核验状态汇总

- 已核验200：**129** 条
- 已核验200（SPA/空标题）：**37** 条
- 已核验200（官方登录跳转）：**24** 条
- 待核（302风控/跳转）：**4** 条
- 待核（403风控/跳转）：**3** 条
- 待核（429风控/跳转）：**2** 条
- 待核（HTTP 417）：**2** 条
- 待核（200反爬拦截页）：**2** 条
- 已核验200（串行复测）：**1** 条

## 逐条明细（来源 URL 证据）

| 母站 | ID | 名称 | 分类 | 官方 URL | 状态 | 图标 | 结论 | 备注 |
|---|---|---|---|---|---|---|---|---|
| google.com | `mail-google-com` | Gmail | 常用 | https://mail.google.com/ | 301→200 | `/brand-icons/sl-mail-google-com.svg` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `www-youtube-com` | YouTube | 常用 | https://www.youtube.com/ | 200 | `/brand-icons/youtube-com.png` | 已核验200 | title: YouTube |
| google.com | `maps-google-com` | Google Maps 地图 | 常用 | https://maps.google.com/ | 302→200 | `/brand-icons/sl-maps-google-com.png` | 已核验200 | title: Google 地图 |
| google.com | `drive-google-com` | Google Drive 云端硬盘 | 常用 | https://drive.google.com/ | 302→200 | `/brand-icons/sl-drive-google-com.svg` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `docs-google-com` | Google Docs 文档 | 办公与创作 | https://docs.google.com/ | 302→200 | `/brand-icons/sl-docs-google-com.svg` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `translate-google-com` | Google Translate 翻译 | 常用 | https://translate.google.com/ | 200 | `/brand-icons/translate-google-com.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `calendar-google-com` | Google Calendar 日历 | 办公与创作 | https://calendar.google.com/ | 302→200 | `/brand-icons/sl-calendar-google-com.svg` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `photos-google-com` | Google Photos 相册 | 生活出行与消费 | https://photos.google.com/ | 302→200 | `/brand-icons/sl-photos-google-com.svg` | 已核验200 | title: Google Photos: Edit, Organize, Search, and Backup Your Photo |
| google.com | `play-google-com` | Google Play | 常用 | https://play.google.com/ | 302→200 | `/brand-icons/play-google-com.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `www-google-com-chrome` | Chrome 浏览器 | 常用 | https://www.google.com/chrome/ | 200 | `/brand-icons/sl-www-google-com-chrome.png` | 已核验200 | title: Google Chrome 网络浏览器 |
| google.com | `www-android-com` | Android | 常用 | https://www.android.com/ | 200 | `/brand-icons/sl-www-android-com.png` | 已核验200 | title: Android \| Do More With Google on Android Phones &amp; Device |
| google.com | `news-google-com` | Google News 新闻 | 娱乐媒体与社区 | https://news.google.com/ | 302→200 | `/brand-icons/news-google-com.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `meet-google-com` | Google Meet | 办公与创作 | https://meet.google.com/ | 302→200 | `/brand-icons/meet-google-com.svg` | 已核验200 | title: Google Meet：在线网络和视频会议通话 \| Google Workspace |
| google.com | `sheets-google-com` | Google Sheets 表格 | 办公与创作 | https://sheets.google.com/ | 301→200 | `/brand-icons/sl-sheets-google-com.svg` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `slides-google-com` | Google Slides 演示文稿 | 办公与创作 | https://slides.google.com/ | 301→200 | `/brand-icons/sl-slides-google-com.svg` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `forms-google-com` | Google Forms 表单 | 办公与创作 | https://forms.google.com/ | 301→200 | `/brand-icons/sl-forms-google-com.svg` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `keep-google-com` | Google Keep 记事 | 办公与创作 | https://keep.google.com/ | 302→200 | `/brand-icons/sl-keep-google-com.svg` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `tasks-google-com` | Google Tasks 待办 | 办公与创作 | https://tasks.google.com/ | 302→200 | `/brand-icons/sl-tasks-google-com.svg` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `chat-google-com` | Google Chat | 办公与创作 | https://chat.google.com/ | 302→200 | `/brand-icons/sl-chat-google-com.svg` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `contacts-google-com` | Google Contacts 通讯录 | 办公与创作 | https://contacts.google.com/ | 302→200 | `(proxy)` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `workspace-google-com` | Google Workspace | 办公与创作 | https://workspace.google.com/ | 200 | `/brand-icons/workspace-google-com.svg` | 已核验200 | title: Google Workspace \| 办公应用 &amp; 协作工具 |
| google.com | `classroom-google-com` | Google Classroom 课堂 | 办公与创作 | https://classroom.google.com/ | 302→200 | `/brand-icons/sl-classroom-google-com.svg` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `sites-google-com` | Google Sites 协作平台 | 办公与创作 | https://sites.google.com/ | 302→200 | `(proxy)` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `www-blogger-com` | Blogger | 办公与创作 | https://www.blogger.com/ | 302→200 | `/brand-icons/sl-www-blogger-com.png` | 已核验200 | title: Blogger.com - 轻松创建独一无二的精美博客。 |
| google.com | `vids-google-com` | Google Vids | 办公与创作 | https://vids.google.com/ | 301→200 | `(proxy)` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `admin-google-com` | Google Admin 管理控制台 | 办公与创作 | https://admin.google.com/ | 302 | `(proxy)` | 待核（302风控/跳转） | title: 302 Moved |
| google.com | `gemini-google-com` | Gemini | AI与研究 | https://gemini.google.com/ | 302 | `/brand-icons/gemini.svg` | 待核（302风控/跳转） | title: 302 Moved |
| google.com | `aistudio-google-com` | Google AI Studio | AI与研究 | https://aistudio.google.com/ | 302→200 | `/brand-icons/aistudio-google.png` | 已核验200 | title: Google AI Studio \| Build with the Gemini API |
| google.com | `notebooklm-google-com` | NotebookLM | AI与研究 | https://notebooklm.google.com/ | 301→200 | `/brand-icons/notebooklm-google.svg` | 已核验200 | title: Gemini Notebook |
| google.com | `scholar-google-com` | Google Scholar 学术 | AI与研究 | https://scholar.google.com/ | 302→429 | `/brand-icons/scholar-google-com.png` | 待核（429风控/跳转） | title: https://scholar.google.com/ |
| google.com | `books-google-com` | Google Books 图书 | AI与研究 | https://books.google.com/ | 403 | `(proxy)` | 待核（403风控/跳转） | title: Sorry... |
| google.com | `ai-google` | Google AI | AI与研究 | https://ai.google/ | 200 | `/brand-icons/ai-google.svg` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `deepmind-google` | Google DeepMind | AI与研究 | https://deepmind.google/ | 200 | `/brand-icons/deepmind-google.svg` | 已核验200 | title: Google DeepMind |
| google.com | `cloud-google-com-vertex-ai` | Vertex AI | AI与研究 | https://cloud.google.com/vertex-ai | 301→200 | `(proxy)` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `patents-google-com` | Google Patents 专利 | AI与研究 | https://patents.google.com/ | 200 | `(proxy)` | 已核验200 | title: Google Patents |
| google.com | `datasetsearch-research-google-com` | Dataset Search 数据集搜索 | AI与研究 | https://datasetsearch.research.google.com/ | 200 | `(proxy)` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `www-google-com-shopping` | Google Shopping 购物 | 生活出行与消费 | https://www.google.com/shopping | 200 | `/brand-icons/sl-www-google-com-shopping.png` | 已核验200 | title: Google 购物 |
| google.com | `www-google-com-travel` | Google Travel 旅行 | 生活出行与消费 | https://www.google.com/travel/ | 301→200 | `/brand-icons/sl-www-google-com-travel.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `www-google-com-travel-flights` | Google Flights 机票 | 生活出行与消费 | https://www.google.com/travel/flights | 200 | `(proxy)` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `www-google-com-travel-hotels` | Google Hotels 酒店 | 生活出行与消费 | https://www.google.com/travel/hotels | 302→200 | `/brand-icons/sl-www-google-com-travel-hotels.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `www-google-com-finance` | Google Finance 财经 | 生活出行与消费 | https://www.google.com/finance/ | 302→200 | `(proxy)` | 已核验200 | title: Verifying... |
| google.com | `earth-google-com` | Google Earth 地球 | 生活出行与消费 | https://earth.google.com/ | 301→200 | `/brand-icons/sl-earth-google-com.ico` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `www-waze-com` | Waze | 生活出行与消费 | https://www.waze.com/ | 200 | `/brand-icons/sl-www-waze-com.ico` | 已核验200 | title: Driving Directions &amp; Traffic Reports by Waze |
| google.com | `images-google-com` | Google Images 图片搜索 | 娱乐媒体与社区 | https://images.google.com/ | 302→429 | `(proxy)` | 待核（429风控/跳转） | title: https://images.google.com/ |
| google.com | `music-youtube-com` | YouTube Music 音乐 | 娱乐媒体与社区 | https://music.youtube.com/ | 200 | `/brand-icons/music-youtube-com.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `www-youtubekids-com` | YouTube Kids 儿童版 | 娱乐媒体与社区 | https://www.youtubekids.com/ | 200 | `/brand-icons/sl-www-youtubekids-com.png` | 已核验200 | title: YouTube Kids |
| google.com | `groups-google-com` | Google Groups 网上论坛 | 娱乐媒体与社区 | https://groups.google.com/ | 302→200 | `(proxy)` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `www-google-com-alerts` | Google Alerts 快讯 | 娱乐媒体与社区 | https://www.google.com/alerts | 200 | `(proxy)` | 已核验200 | title: Google快讯 - 随时跟踪网上是否有您感兴趣的新内容 |
| google.com | `artsandculture-google-com` | Google Arts & Culture 艺术文化 | 娱乐媒体与社区 | https://artsandculture.google.com/ | 200 | `/brand-icons/sl-artsandculture-google-com.png` | 已核验200 | title: Google 艺术与文化 |
| google.com | `myaccount-google-com` | Google 账号 | 账号支付与设备 | https://myaccount.google.com/ | 302→200 | `(proxy)` | 已核验200 | title: Google 账号 |
| google.com | `passwords-google-com` | Google 密码管理器 | 账号支付与设备 | https://passwords.google.com/ | 302→200 | `(proxy)` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `one-google-com` | Google One | 账号支付与设备 | https://one.google.com/ | 302→200 | `/brand-icons/sl-one-google-com.png` | 已核验200 | title: Get More Storage, More AI capabilities, and More Features -  |
| google.com | `pay-google-com` | Google Pay | 账号支付与设备 | https://pay.google.com/ | 302→200 | `/brand-icons/sl-pay-google-com.svg` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `wallet-google-com` | Google Wallet 钱包 | 账号支付与设备 | https://wallet.google.com/ | 302→200 | `(proxy)` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `store-google-com` | Google Store 商店 | 账号支付与设备 | https://store.google.com/ | 302→200 | `/brand-icons/sl-store-google-com.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `chromewebstore-google-com` | Chrome Web Store 应用商店 | 账号支付与设备 | https://chromewebstore.google.com/ | 200 | `/brand-icons/chromewebstore-google-com.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `safety-google` | Google Safety 安全中心 | 账号支付与设备 | https://safety.google/ | 200 | `(proxy)` | 已核验200 | title: Control Your Online Safety and Privacy - Google Safety Cente |
| google.com | `messages-google-com` | Google Messages 信息 | 账号支付与设备 | https://messages.google.com/ | 200 | `/brand-icons/sl-messages-google-com.svg` | 已核验200 | title: Google Messages - A simple, helpful text messaging app |
| google.com | `voice-google-com` | Google Voice | 账号支付与设备 | https://voice.google.com/ | 302→200 | `(proxy)` | 已核验200 | title: Google Voice: Business Phone Number &amp; Systems \| Google W |
| google.com | `www-fitbit-com` | Fitbit | 账号支付与设备 | https://www.fitbit.com/ | 301→200 | `/brand-icons/sl-www-fitbit-com.svg` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `cloud-google-com` | Google Cloud 云 | 开发与云 | https://cloud.google.com/ | 200 | `/brand-icons/cloud-google-com.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `firebase-google-com` | Firebase | 开发与云 | https://firebase.google.com/ | 302→200 | `/brand-icons/firebase-google-com.png` | 已核验200 | title: Firebase \| Google&apos;s Mobile and Web App Development Plat |
| google.com | `developers-google-com` | Google Developers 开发者 | 开发与云 | https://developers.google.com/ | 302→200 | `/brand-icons/developers-google-com.png` | 已核验200 | title: Google for Developers - 从 AI 和云到移动和 Web |
| google.com | `colab-research-google-com` | Google Colab | 开发与云 | https://colab.research.google.com/ | 200 | `/brand-icons/sl-colab-research-google-com.ico` | 已核验200 | title: Google Colab |
| google.com | `www-kaggle-com` | Kaggle | 开发与云 | https://www.kaggle.com/ | 200 | `/brand-icons/kaggle-com.png` | 已核验200 | title: Kaggle: The World&#x2019;s AI Proving Ground |
| google.com | `fonts-google-com` | Google Fonts 字体 | 开发与云 | https://fonts.google.com/ | 200 | `/brand-icons/google-fonts.svg` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `play-google-com-console` | Google Play Console 开发者后台 | 开发与云 | https://play.google.com/console/ | 302→200 | `/brand-icons/sl-play-google-com-console.png` | 已核验200 | title: Google Play for business \| Launch &amp; monetize your apps \| |
| google.com | `flutter-dev` | Flutter | 开发与云 | https://flutter.dev/ | 200 | `/brand-icons/flutter-dev.png` | 已核验200 | title: Flutter - Build apps for any screen |
| google.com | `go-dev` | Go 语言 | 开发与云 | https://go.dev/ | 200 | `/brand-icons/go.svg` | 已核验200 | title: The Go Programming Language |
| google.com | `angular-dev` | Angular | 开发与云 | https://angular.dev/ | 200 | `/brand-icons/angular-dev.svg` | 已核验200 | title: Home • Angular |
| google.com | `www-tensorflow-org` | TensorFlow | 开发与云 | https://www.tensorflow.org/ | 302→200 | `/brand-icons/tensorflow.png` | 已核验200 | title: 关于TensorFlow \| TensorFlow中文官网 |
| google.com | `web-dev` | web.dev | 开发与云 | https://web.dev/ | 302→200 | `/brand-icons/web-dev.png` | 已核验200 | title: web.dev |
| google.com | `www-google-com-recaptcha` | reCAPTCHA | 开发与云 | https://www.google.com/recaptcha/ | 301→200 | `(proxy)` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `www-appsheet-com` | AppSheet | 开发与云 | https://www.appsheet.com/ | 302→200 | `/brand-icons/sl-www-appsheet-com.png` | 已核验200 | title: Google AppSheet \| Build apps with no code |
| google.com | `search-google-com-search-console` | Search Console 站长工具 | 商家广告与站长 | https://search.google.com/search-console | 302→200 | `/brand-icons/sl-search-google-com-search-console.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `analytics-google-com` | Google Analytics 分析 | 商家广告与站长 | https://analytics.google.com/ | 301→200 | `/brand-icons/analytics.webp` | 已核验200 | title: Redirecting... |
| google.com | `ads-google-com` | Google Ads 广告 | 商家广告与站长 | https://ads.google.com/ | 302→200 | `/brand-icons/gads.webp` | 已核验200 | title: Google Ads US - Reach Customers Across YouTube &amp; Search |
| google.com | `adsense-google-com` | Google AdSense | 商家广告与站长 | https://adsense.google.com/ | 302→200 | `/brand-icons/sl-adsense-google-com.svg` | 已核验200 | title: Google AdSense - 利用网站创收 |
| google.com | `trends-google-com` | Google Trends 趋势 | 商家广告与站长 | https://trends.google.com/ | 301→200 | `/brand-icons/trends-google-com.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| google.com | `studio-youtube-com` | YouTube Studio 创作者后台 | 商家广告与站长 | https://studio.youtube.com/ | 302→200 | `/brand-icons/sl-studio-youtube-com.svg` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `tagmanager-google-com` | Tag Manager 标签管理器 | 商家广告与站长 | https://tagmanager.google.com/ | 302→200 | `/brand-icons/sl-tagmanager-google-com.svg` | 已核验200（官方登录跳转） | 跳转至 accounts.google.com |
| google.com | `lookerstudio-google-com` | Looker Studio 数据洞察 | 商家广告与站长 | https://lookerstudio.google.com/ | 301→200 | `/brand-icons/lookerstudio-google-com.svg` | 已核验200 | title: Data Studio Overview |
| google.com | `merchants-google-com` | Merchant Center 商家中心 | 商家广告与站长 | https://merchants.google.com/ | 302→200 | `(proxy)` | 已核验200 | title: Google for Retail US - Promote Your Business with Merchant C |
| google.com | `www-google-com-business` | Google 商家资料 | 商家广告与站长 | https://www.google.com/business/ | 301→200 | `(proxy)` | 已核验200 | title: Get Listed on Google - Google Business Profile US |
| google.com | `admob-google-com` | AdMob | 商家广告与站长 | https://admob.google.com/ | 301→200 | `/brand-icons/sl-admob-google-com.png` | 已核验200 | title: Google AdMob - Earn More With Mobile App Monetization |
| google.com | `support-google-com` | Google 帮助中心 | 公司与帮助 | https://support.google.com/ | 200 | `(proxy)` | 已核验200 | title: Google 用户中心 |
| google.com | `blog-google` | Google 官方博客 | 公司与帮助 | https://blog.google/ | 200 | `(proxy)` | 已核验200 | title: News from Google \| Google Product and Technology News and St |
| google.com | `about-google` | About Google 关于谷歌 | 公司与帮助 | https://about.google/ | 200 | `/brand-icons/sl-about-google.png` | 已核验200 | title: 关于 Google：我们的产品、技术以及公司信息 - About Google |
| google.com | `www-google-com-about-careers` | Google Careers 招聘 | 公司与帮助 | https://www.google.com/about/careers/ | ERR | `(proxy)` | 已核验200（串行复测） | 并发16时 ECONNRESET；串行复测 200 |
| baidu.com | `tieba-baidu-com` | 百度贴吧 | 常用 | https://tieba.baidu.com/ | 403 | `(proxy)` | 待核（403风控/跳转） | title: 百度安全验证 |
| baidu.com | `zhidao-baidu-com` | 百度知道 | 常用 | https://zhidao.baidu.com/ | 200 | `/brand-icons/zhidao-baidu-com.svg` | 已核验200 | title: 百度知道 - 全球领先中文互动问答平台 |
| baidu.com | `baike-baidu-com` | 百度百科 | 常用 | https://baike.baidu.com/ | 200 | `/brand-icons/sl-baike-baidu-com.png` | 已核验200 | title: 百度百科_全球领先的中文百科全书 |
| baidu.com | `pan-baidu-com` | 百度网盘 | 常用 | https://pan.baidu.com/ | 200 | `/brand-icons/pan-baidu-com.png` | 已核验200 | title: 百度网盘-免费云盘丨文件共享软件丨超大容量丨存储安全 |
| baidu.com | `map-baidu-com` | 百度地图 | 常用 | https://map.baidu.com/ | 200 | `/brand-icons/baidumap.png` | 已核验200 | title: 百度地图 |
| baidu.com | `fanyi-baidu-com` | 百度翻译 | 常用 | https://fanyi.baidu.com/ | 302→200 | `/brand-icons/fanyi-baidu-com.png` | 已核验200 | title: 百度翻译-您的超级翻译伙伴（文本、文档翻译） |
| baidu.com | `wenku-baidu-com` | 百度文库 | 办公与创作 | https://wenku.baidu.com/ | 200 | `/brand-icons/wenku-baidu-com.svg` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| baidu.com | `baijiahao-baidu-com` | 百家号 | 办公与创作 | https://baijiahao.baidu.com/ | 302→200 | `(proxy)` | 已核验200 | title: 百家号——从这里影响世界 |
| baidu.com | `yiyan-baidu-com` | 文心一言 | AI与研究 | https://yiyan.baidu.com/ | 302→200 | `/brand-icons/wenxin.png` | 已核验200 | title: 百度文心助手 - 办公学习一站解决 |
| baidu.com | `xueshu-baidu-com` | 百度学术 | AI与研究 | https://xueshu.baidu.com/ | 200 | `/brand-icons/sl-xueshu-baidu-com.ico` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| baidu.com | `news-baidu-com` | 百度新闻 | 娱乐媒体与社区 | https://news.baidu.com/ | 200 | `/brand-icons/news-baidu-com.png` | 已核验200 | title: 百度新闻——海量中文资讯平台 |
| baidu.com | `image-baidu-com` | 百度图片 | 娱乐媒体与社区 | https://image.baidu.com/ | 200 | `(proxy)` | 已核验200 | title: 百度图片 \| 免费AI图像生成工具与海量高清图平台 |
| baidu.com | `cloud-baidu-com` | 百度智能云 | 开发与云 | https://cloud.baidu.com/ | 200 | `/brand-icons/cloud-baidu-com.png` | 已核验200 | title: 百度智能云-“芯云模体”新全栈AI云 |
| taobao.com | `cart-taobao-com` | 淘宝购物车 | 交易与售后 | https://cart.taobao.com/ | 302→200 | `(proxy)` | 已核验200（官方登录跳转） | 跳转至 login.taobao.com |
| taobao.com | `i-taobao-com` | 我的淘宝 | 会员与权益 | https://i.taobao.com/ | 302→200 | `(proxy)` | 已核验200（官方登录跳转） | 跳转至 login.taobao.com |
| taobao.com | `s-taobao-com` | 淘宝搜索 | 频道 | https://s.taobao.com/ | 200 | `(proxy)` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| taobao.com | `world-taobao-com` | 淘宝全球 | 频道 | https://world.taobao.com/ | 200 | `(proxy)` | 已核验200 | title: Taobao \| 淘寶 |
| taobao.com | `myseller-taobao-com` | 千牛卖家中心 | 商家 | https://myseller.taobao.com/ | 302→200 | `(proxy)` | 已核验200（官方登录跳转） | 跳转至 loginmyseller.taobao.com |
| taobao.com | `live-taobao-com` | 淘宝直播 | 频道 | https://live.taobao.com/ | 302→200 | `/brand-icons/live-taobao-com.png` | 已核验200（官方登录跳转） | 跳转至 login.taobao.com |
| tmall.com | `list-tmall-com` | 天猫搜索 | 频道 | https://list.tmall.com/ | 200 | `(proxy)` | 已核验200 | title: Title |
| tmall.com | `myseller-tmall-com` | 天猫商家中心 | 商家 | https://myseller.tmall.com/ | 302 | `(proxy)` | 待核（302风控/跳转） | 302 -> https://pass.tmall.com/add?cookie2=1873e4082e3258db2fa99da7a816 |
| tmall.com | `xinpin-tmall-com` | 天猫新品 | 频道 | https://xinpin.tmall.com/ | 302 | `(proxy)` | 待核（302风控/跳转） | 302 -> https://pass.tmall.com/add?cookie2=16109a051b5b9e3f08c8a1b6ed83 |
| microsoft.com | `www-bing-com` | Bing 必应 | 常用 | https://www.bing.com/ | 302→200 | `/brand-icons/bing-com.png` | 已核验200 | title: 搜索 - Microsoft 必应 |
| microsoft.com | `outlook-live-com` | Outlook 邮箱 | 常用 | https://outlook.live.com/ | 301→417 | `/brand-icons/outlook-live-com.png` | 待核（HTTP 417） | 非浏览器客户端两次实测 417，需浏览器/生产复核 |
| microsoft.com | `www-microsoft-com-edge` | Microsoft Edge | 常用 | https://www.microsoft.com/edge | 301→200 | `/brand-icons/sl-www-microsoft-com-edge.png` | 已核验200 | title: 了解 Microsoft Edge |
| microsoft.com | `copilot-microsoft-com` | Microsoft Copilot | AI与研究 | https://copilot.microsoft.com/ | 301→200 | `/brand-icons/sl-copilot-microsoft-com.ico` | 已核验200（官方登录跳转） | 跳转至 copilot.com |
| microsoft.com | `www-microsoft-com-microsoft-365` | Microsoft 365 | 办公与创作 | https://www.microsoft.com/microsoft-365 | 302→200 | `(proxy)` | 待核（200反爬拦截页） | title: Your request has been blocked. This could be due to several rea |
| microsoft.com | `www-onedrive-com` | OneDrive 网盘 | 常用 | https://www.onedrive.com/ | 301→200 | `/brand-icons/sl-www-onedrive-com.ico` | 待核（200反爬拦截页） | title: Your request has been blocked. This could be due to several rea |
| microsoft.com | `teams-microsoft-com` | Microsoft Teams | 办公与创作 | https://teams.microsoft.com/ | 302→200 | `/brand-icons/sl-teams-microsoft-com.ico` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| microsoft.com | `loop-microsoft-com` | Microsoft Loop | 办公与创作 | https://loop.microsoft.com/ | 307→200 | `/brand-icons/loop-microsoft-com.svg` | 已核验200 | title: Microsoft Loop |
| microsoft.com | `todo-microsoft-com` | Microsoft To Do | 办公与创作 | https://todo.microsoft.com/ | 301→417 | `/brand-icons/todo-microsoft-com.png` | 待核（HTTP 417） | 非浏览器客户端两次实测 417，需浏览器/生产复核 |
| microsoft.com | `github-com` | GitHub | 开发与云 | https://github.com/ | 200 | `/brand-icons/github.svg` | 已核验200 | title: GitHub · Change is constant. GitHub keeps you ahead. · GitHu |
| microsoft.com | `code-visualstudio-com` | Visual Studio Code | 开发与云 | https://code.visualstudio.com/ | 200 | `/brand-icons/code-visualstudio-com.png` | 已核验200 | title: Visual Studio Code - Build what comes next |
| microsoft.com | `visualstudio-microsoft-com` | Visual Studio | 开发与云 | https://visualstudio.microsoft.com/ | 200 | `(proxy)` | 已核验200 | title: Visual Studio: IDE and Code Editor for Software Development |
| microsoft.com | `dotnet-microsoft-com` | .NET | 开发与云 | https://dotnet.microsoft.com/ | 302→200 | `/brand-icons/dotnet-microsoft-com.png` | 已核验200 | title: .NET - 构建新式应用和功能强大的云服务 |
| microsoft.com | `learn-microsoft-com` | Microsoft Learn | 开发与云 | https://learn.microsoft.com/ | 302→200 | `(proxy)` | 已核验200 | title: Microsoft Learn：构建触手可及的答案 |
| microsoft.com | `clarity-microsoft-com` | Microsoft Clarity | 商家广告与站长 | https://clarity.microsoft.com/ | 200 | `/brand-icons/clarity-microsoft-com.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| microsoft.com | `www-xbox-com` | Xbox | 娱乐媒体与社区 | https://www.xbox.com/ | 307→200 | `/brand-icons/xbox-com.png` | 已核验200 | title: XBOX Official Site: Play Games Anywhere \| XBOX |
| microsoft.com | `www-msn-com` | MSN | 娱乐媒体与社区 | https://www.msn.com/ | 200 | `/brand-icons/sl-www-msn-com.ico` | 已核验200 | title: MSN |
| microsoft.com | `www-linkedin-com` | LinkedIn 领英 | 娱乐媒体与社区 | https://www.linkedin.com/ | 302→200 | `/brand-icons/linkedin-com.svg` | 已核验200 | title: 领英企业服务 |
| microsoft.com | `support-microsoft-com` | Microsoft 支持 | 公司与帮助 | https://support.microsoft.com/ | 301→200 | `/brand-icons/support-microsoft-com.png` | 已核验200 | title: Microsoft &#x652F;&#x6301; \| Microsoft Support |
| alibaba.com | `www-taobao-com` | 淘宝 | 常用 | https://www.taobao.com/ | 200 | `/brand-icons/taobao.png` | 已核验200 | title: 淘宝 |
| alibaba.com | `www-tmall-com` | 天猫 | 常用 | https://www.tmall.com/ | 200 | `(proxy)` | 已核验200 | title: 天猫Tmall.com - 买正品上天猫就购了 |
| alibaba.com | `www-alipay-com` | 支付宝 | 常用 | https://www.alipay.com/ | 200 | `/brand-icons/alipay.png` | 已核验200 | title: 支付宝 |
| alibaba.com | `www-amap-com` | 高德地图 | 常用 | https://www.amap.com/ | 302→200 | `/brand-icons/amap.png` | 已核验200 | title: 高德地图官网 - 在线地图查询_路线规划_实时路况与导航 |
| alibaba.com | `www-dingtalk-com` | 钉钉 | 办公与创作 | https://www.dingtalk.com/ | 200 | `/brand-icons/dingtalk-com.png` | 已核验200 | title: 钉钉，AI时代工作方式 |
| alibaba.com | `www-quark-cn` | 夸克 | 常用 | https://www.quark.cn/ | 200 | `/brand-icons/quark.png` | 已核验200 | title: 夸克_AI旗舰应用官网 |
| alibaba.com | `www-aliyun-com` | 阿里云 | 开发与云 | https://www.aliyun.com/ | 200 | `/brand-icons/aliyun-com.png` | 已核验200 | title: 阿里云-计算，为了无法计算的价值 |
| alibaba.com | `www-1688-com` | 1688 采购批发 | 商家广告与站长 | https://www.1688.com/ | 200 | `/brand-icons/1688-com.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| alibaba.com | `www-yuque-com` | 语雀 | 办公与创作 | https://www.yuque.com/ | 200 | `/brand-icons/yuque.png` | 已核验200 | title: 语雀，为每一个人提供优秀的文档和知识库工具 · 语雀 |
| alibaba.com | `www-youku-com` | 优酷 | 娱乐媒体与社区 | https://www.youku.com/ | 302→200 | `/brand-icons/youku-com.png` | 已核验200 | title: 优酷-热门独播剧集综艺电影在线观看-为好内容全力以赴 |
| alibaba.com | `www-ele-me` | 饿了么 | 生活出行与消费 | https://www.ele.me/ | 302→200 | `/brand-icons/taobaoshangou-ele.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| alibaba.com | `www-cainiao-com` | 菜鸟 | 生活出行与消费 | https://www.cainiao.com/ | 200 | `/brand-icons/cainiao-com.png` | 已核验200 | title: 菜鸟集团-电商物流行业的全球领导者 |
| alibaba.com | `www-goofish-com` | 闲鱼 | 生活出行与消费 | https://www.goofish.com/ | 200 | `/brand-icons/goofish-com.png` | 已核验200 | title: 闲鱼 - 闲不住？上闲鱼！ |
| alibaba.com | `translate-alibaba-com` | 阿里翻译 | AI与研究 | https://translate.alibaba.com/ | 200 | `/brand-icons/translate-alibaba.png` | 已核验200 | title: 阿里翻译-多领域多语种在线机器翻译 |
| alibaba.com | `damo-alibaba-com` | 阿里达摩院 | AI与研究 | https://damo.alibaba.com/ | 200 | `/brand-icons/damo-alibaba-com.png` | 已核验200 | title: 达摩院 |
| alibaba.com | `fonts-alibabagroup-com` | 阿里巴巴普惠体 | 办公与创作 | https://fonts.alibabagroup.com/ | 200 | `/brand-icons/fonts-alibabagroup-com.png` | 已核验200 | title: 阿里巴巴普惠体 |
| alibaba.com | `talent-alibaba-com` | 阿里巴巴招聘 | 公司与帮助 | https://talent.alibaba.com/ | 200 | `/brand-icons/talent-alibaba-com.png` | 已核验200 | title: Index of Template Application |
| 360.cn | `www-so-com` | 360 搜索 | 常用 | https://www.so.com/ | 200 | `/brand-icons/so.png` | 已核验200 | title: 360搜索，SO靠谱 |
| 360.cn | `browser-360-cn` | 360 安全浏览器 | 常用 | https://browser.360.cn/ | 200 | `/brand-icons/browser-360-cn.png` | 已核验200 | title: 360安全浏览器-全面保护上网安全，4亿用户共同选择 |
| 360.cn | `weishi-360-cn` | 360 安全卫士 | 常用 | https://weishi.360.cn/ | 200 | `/brand-icons/sl-weishi-360-cn.webp` | 已核验200 | title: 360安全卫士官网-电脑清理加速_软件管理_安全防护_AI办公 |
| 360.cn | `yunpan-360-cn` | 360 AI 云盘 | 常用 | https://yunpan.360.cn/ | 200 | `/brand-icons/yunpan-360-cn.png` | 已核验200 | title: 360AI云盘官网-360云盘升级-安全网盘-文件同步-备份存储 |
| 360.cn | `ai-360-cn` | 360 智脑 | AI与研究 | https://ai.360.cn/ | 200 | `/brand-icons/ai-360-cn.png` | 已核验200 | title: 360 AI |
| 360.cn | `map-360-cn` | 360 地图 | 生活出行与消费 | https://map.360.cn/ | 200 | `/brand-icons/map-360-cn.png` | 已核验200 | title: 360地图 – 出门之前，搜一下 |
| 360.cn | `bangong-360-cn` | 苏打办公 | 办公与创作 | https://bangong.360.cn/ | 200 | `/brand-icons/bangong-360.png` | 已核验200 | title: 苏打办公 |
| 360.cn | `fanyi-so-com` | 360 翻译 | 办公与创作 | https://fanyi.so.com/ | 200 | `(proxy)` | 已核验200 | title: 360翻译 |
| 360.cn | `baike-so-com` | 360 百科 | AI与研究 | https://baike.so.com/ | 200 | `(proxy)` | 已核验200 | title: 360百科 - 让求知更简单 |
| 360.cn | `sd-360-cn` | 360 杀毒 | 账号支付与设备 | https://sd.360.cn/ | 200 | `/brand-icons/sl-sd-360-cn.ico` | 已核验200 | title: 360杀毒_首页 |
| 360.cn | `hao-360-com` | 360 导航 | 娱乐媒体与社区 | https://hao.360.com/ | 200 | `(proxy)` | 已核验200 | title: 360导航_一个主页，整个世界 |
| 360.cn | `xiaoyouxi-360-cn` | 360 小游戏 | 娱乐媒体与社区 | https://xiaoyouxi.360.cn/ | 200 | `/brand-icons/xiaoyouxi-360-cn.png` | 已核验200 | title: 360游娱司 |
| 360.cn | `soft-360-cn` | 360 软件管家 | 开发与云 | https://soft.360.cn/ | 200 | `/brand-icons/sl-soft-360-cn.ico` | 已核验200 | title: 360软件宝库-软件下载中心_官方免费软件下载就在360软件宝库 |
| tencent.com | `weixin-qq-com` | 微信 | 常用 | https://weixin.qq.com/ | 200 | `/brand-icons/weixin.png` | 已核验200 | title: 微信，是一个生活方式 |
| tencent.com | `im-qq-com` | QQ | 常用 | https://im.qq.com/ | 200 | `/brand-icons/sl-im-qq-com.svg` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| tencent.com | `mail-qq-com` | QQ 邮箱 | 常用 | https://mail.qq.com/ | 200 | `/brand-icons/mail-qq-com.png` | 已核验200 | title: 登录QQ邮箱 |
| tencent.com | `v-qq-com` | 腾讯视频 | 常用 | https://v.qq.com/ | 200 | `/brand-icons/v-qq-com.png` | 已核验200 | title: 腾讯视频-中国领先的在线视频媒体平台，海量高清视频在线观看 |
| tencent.com | `y-qq-com` | QQ 音乐 | 常用 | https://y.qq.com/ | 200 | `/brand-icons/y-qq-com.png` | 已核验200 | title: QQ音乐-千万正版音乐海量无损曲库新歌热歌天天畅听的高品质音乐平台！ |
| tencent.com | `docs-qq-com` | 腾讯文档 | 办公与创作 | https://docs.qq.com/ | 200 | `/brand-icons/tencent-docs.jpg` | 已核验200 | title: 腾讯文档-官方网站-支持多人在线编辑Word、Excel和PPT文档 |
| tencent.com | `meeting-tencent-com` | 腾讯会议 | 办公与创作 | https://meeting.tencent.com/ | 200 | `/brand-icons/meeting-tencent-com.png` | 已核验200 | title: 腾讯会议官方——腾讯会议 会开会 |
| tencent.com | `wj-qq-com` | 腾讯问卷 | 办公与创作 | https://wj.qq.com/ | 200 | `/brand-icons/wj-qq-com.png` | 已核验200 | title: 人人都会用的AI调研平台 - 腾讯问卷 |
| tencent.com | `yuanbao-tencent-com` | 腾讯元宝 | AI与研究 | https://yuanbao.tencent.com/ | 200 | `/brand-icons/yuanbao-tencent-com.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| tencent.com | `ai-tencent-com` | 腾讯 AI Lab | AI与研究 | https://ai.tencent.com/ | 200 | `(proxy)` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| tencent.com | `map-qq-com` | 腾讯地图 | 生活出行与消费 | https://map.qq.com/ | 200 | `/brand-icons/map-qq-com.png` | 已核验200 | title: 腾讯地图 |
| tencent.com | `news-qq-com` | 腾讯新闻 | 娱乐媒体与社区 | https://news.qq.com/ | 200 | `/brand-icons/sl-news-qq-com.png` | 已核验200 | title: 腾讯网-要闻 |
| tencent.com | `game-qq-com` | 腾讯游戏 | 娱乐媒体与社区 | https://game.qq.com/ | 200 | `/brand-icons/sl-game-qq-com.ico` | 已核验200 | title: Spark More��ȥ���֣����޿���--��Ѷ��Ϸ�ٷ���վ |
| tencent.com | `sports-qq-com` | 腾讯体育 | 娱乐媒体与社区 | https://sports.qq.com/ | 200 | `/brand-icons/sports-qq-com.png` | 已核验200 | title: 腾讯体育 - 看NBA足球网球赛车NFL |
| tencent.com | `qzone-qq-com` | QQ 空间 | 娱乐媒体与社区 | https://qzone.qq.com/ | 200 | `/brand-icons/qzone-qq-com.svg` | 已核验200 | title: QQ空间-分享生活，留住感动 |
| tencent.com | `gu-qq-com` | 腾讯自选股 | 生活出行与消费 | https://gu.qq.com/ | 301→200 | `(proxy)` | 已核验200 | title: 行情中心_腾讯证券 |
| tencent.com | `cloud-tencent-com` | 腾讯云 | 开发与云 | https://cloud.tencent.com/ | 200 | `/brand-icons/tencent-cloud.png` | 已核验200 | title: 腾讯云 产业智变·云启未来 - 腾讯 |
| tencent.com | `ardot-tencent-com` | 腾讯 Ardot | 开发与云 | https://ardot.tencent.com/ | 200 | `/brand-icons/ardot-tencent-com.png` | 已核验200 | title: 腾讯设计 Ardot — AI 驱动的智能设计工具 |
| tencent.com | `e-qq-com` | 腾讯广告 | 商家广告与站长 | https://e.qq.com/ | 200 | `/brand-icons/sl-e-qq-com.png` | 已核验200 | title: 腾讯广告营销平台 |
| bytedance.com | `www-douyin-com` | 抖音 | 常用 | https://www.douyin.com/ | 200 | `/brand-icons/douyin.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| bytedance.com | `www-doubao-com` | 豆包 | 常用 | https://www.doubao.com/ | 302→200 | `/brand-icons/doubao-com.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| bytedance.com | `www-feishu-cn` | 飞书 | 常用 | https://www.feishu.cn/ | 200 | `/brand-icons/feishu.png` | 已核验200 | title: 飞书｜字节跳动旗下AI工作平台 - 飞书官网 |
| bytedance.com | `www-capcut-cn` | 剪映 | 办公与创作 | https://www.capcut.cn/ | 200 | `/brand-icons/capcut-cn.png` | 已核验200 | title: 剪映官网-剪映AI 创作无限新可能 |
| bytedance.com | `www-toutiao-com` | 今日头条 | 常用 | https://www.toutiao.com/ | 200 | `/brand-icons/toutiao-com.png` | 已核验200 | title: 今日头条 |
| bytedance.com | `live-douyin-com` | 抖音直播 | 娱乐媒体与社区 | https://live.douyin.com/ | 200 | `(proxy)` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| bytedance.com | `www-ixigua-com` | 西瓜视频 | 娱乐媒体与社区 | https://www.ixigua.com/ | 200 | `/brand-icons/ixigua-com.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| bytedance.com | `fanqienovel-com` | 番茄小说 | 娱乐媒体与社区 | https://fanqienovel.com/ | 200 | `/brand-icons/fanqienovel-com.png` | 已核验200 | title: 小说,番茄小说网_好看的小说尽在番茄小说官网 |
| bytedance.com | `www-dongchedi-com` | 懂车帝 | 生活出行与消费 | https://www.dongchedi.com/ | 200 | `/brand-icons/dongchedi-com.png` | 已核验200 | title: 懂车帝 - 说真的还得懂车帝 |
| bytedance.com | `www-coze-cn` | 扣子 Coze | AI与研究 | https://www.coze.cn/ | 200 | `/brand-icons/coze.svg` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| bytedance.com | `creator-douyin-com` | 抖音创作者中心 | 商家广告与站长 | https://creator.douyin.com/ | 200 | `(proxy)` | 已核验200 | title: 抖音创作者中心 |
| bytedance.com | `open-douyin-com` | 抖音开放平台 | 开发与云 | https://open.douyin.com/ | 200 | `(proxy)` | 已核验200 | title: 抖音开放平台 |
| bytedance.com | `www-oceanengine-com` | 巨量引擎 | 商家广告与站长 | https://www.oceanengine.com/ | 200 | `/brand-icons/oceanengine-com.png` | 已核验200 | title: 巨量引擎官网｜今日头条营销_抖音营销_抖音营销平台 |
| bytedance.com | `school-jinritemai-com` | 抖音电商学习中心 | 商家广告与站长 | https://school.jinritemai.com/ | 302→200 | `/brand-icons/school-jinritemai-com.png` | 已核验200 | title: 抖音电商-学习中心 |
| bytedance.com | `jobs-bytedance-com` | 字节跳动招聘 | 公司与帮助 | https://jobs.bytedance.com/ | 200 | `/brand-icons/jobs-bytedance-com.png` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| chatgpt.com | `chatgpt-com-gpts` | GPT商店 | 常用 | https://chatgpt.com/gpts | 200 | `(proxy)` | 已核验200 | title: ChatGPT |
| chatgpt.com | `sora-com` | Sora | 常用 | https://sora.com/ | 403 | `(proxy)` | 待核（403风控/跳转） | title: Just a moment... |
| chatgpt.com | `platform-openai-com` | OpenAI API平台 | 开发与云 | https://platform.openai.com/ | 200 | `(proxy)` | 已核验200 | title: OpenAI Platform |
| chatgpt.com | `status-openai-com` | OpenAI状态页 | 开发与云 | https://status.openai.com/ | 200 | `(proxy)` | 已核验200（SPA/空标题） | HTTP 200（SPA/空标题） |
| chatgpt.com | `openai-com-chatgpt-pricing` | ChatGPT定价 | 账号支付与设备 | https://openai.com/chatgpt/pricing/ | 301→200 | `(proxy)` | 已核验200 | title: 套餐和价格 \| ChatGPT |
| chatgpt.com | `openai-com-research` | OpenAI研究 | AI与研究 | https://openai.com/research/ | 200 | `(proxy)` | 已核验200 | title: Research \| OpenAI |
| chatgpt.com | `community-openai-com` | OpenAI社区 | 娱乐媒体与社区 | https://community.openai.com/ | 200 | `(proxy)` | 已核验200 | title: OpenAI Developer Community - Community of developers buildin |
| chatgpt.com | `openai-com` | OpenAI官网 | 公司与帮助 | https://openai.com/ | 200 | `(proxy)` | 已核验200 | title: OpenAI \| Research &amp; Deployment |
| chatgpt.com | `help-openai-com` | OpenAI帮助中心 | 公司与帮助 | https://help.openai.com/ | 302→200 | `(proxy)` | 已核验200 | title: OpenAI Help Center |
| chatgpt.com | `openai-com-careers` | OpenAI招聘 | 公司与帮助 | https://openai.com/careers/ | 200 | `(proxy)` | 已核验200 | title: Careers \| OpenAI |
