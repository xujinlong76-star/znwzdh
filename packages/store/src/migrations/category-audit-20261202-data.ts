// 2026-12-02 分类深审纠正清单（547 条）：url + 审计时原分类 slug + 目标分类 slug。
// 生成自 ~/workspace/verify-logs/category-audit-1202/final-moves-applied.json，逐条理由见 docs/CATEGORY-AUDIT-2026-12-02.md。
// 公务员考试网 chinagwy.org 不在本清单：域名 NXDOMAIN 已由数据质量线于 2026-12-02 18:37 软删处置。
export const CATEGORY_AUDIT_20261202_MOVES: ReadonlyArray<{ url: string; from: string; to: string }> = [
  { url: "https://acl2024.org/", from: "academic-community", to: "academic-conferences" }, // ACL 计算语言学年会
  { url: "https://chemrxiv.org", from: "academic-community", to: "open-access" }, // ChemRxiv
  { url: "https://cvpr.thecvf.com/", from: "academic-community", to: "academic-conferences" }, // CVPR 计算机视觉大会
  { url: "https://iclr.cc/", from: "academic-community", to: "academic-conferences" }, // ICLR 国际学习表征大会
  { url: "https://icml.cc/", from: "academic-community", to: "academic-conferences" }, // ICML 国际机器学习大会
  { url: "https://neurips.cc/", from: "academic-community", to: "academic-conferences" }, // NeurIPS 官方网站
  { url: "https://www.nsfc.gov.cn/", from: "academic-community", to: "research-management" }, // 国家自然科学基金委员会
  { url: "https://www.most.gov.cn/", from: "academic-community", to: "research-management" }, // 科学技术部
  { url: "https://aclanthology.org", from: "academic-conferences", to: "open-access" }, // ACL Anthology (国际计算语言学学会论文集)
  { url: "https://openaccess.thecvf.com", from: "academic-conferences", to: "open-access" }, // CVF Open Access (CVPR / ICCV / WACV)
  { url: "https://dblp.org", from: "academic-conferences", to: "literature-search" }, // DBLP 计算机科学文献库
  { url: "https://proceedings.mlr.press", from: "academic-conferences", to: "open-access" }, // Proceedings of Machine Learning Research (PMLR)
  { url: "https://www.springer.com/", from: "academic-conferences", to: "literature-search" }, // Springer
  { url: "https://www.ccf.org.cn", from: "academic-conferences", to: "academic-community" }, // 中国计算机学会 (CCF)
  { url: "https://base44.com/", from: "agents-and-automation", to: "low-code-builder" }, // BASE44
  { url: "https://creao.ai/", from: "agents-and-automation", to: "low-code-builder" }, // CREAO
  { url: "https://www.genspark.ai", from: "agents-and-automation", to: "ai-search-knowledge" }, // Genspark
  { url: "https://magpieai.cc/", from: "agents-and-automation", to: "inference-and-deployment" }, // Magpie
  { url: "https://nocode.cn/", from: "agents-and-automation", to: "low-code-builder" }, // NoCode
  { url: "https://www.qmusespace.com/", from: "agents-and-automation", to: "low-code-builder" }, // QMuse
  { url: "https://www.todesk.com/", from: "agents-and-automation", to: "desktop-utilities" }, // ToDesk
  { url: "https://www.trae.ai/", from: "agents-and-automation", to: "ai-coding-assistant" }, // Trae
  { url: "https://trickle.so/", from: "agents-and-automation", to: "low-code-builder" }, // Trickle AI
  { url: "https://wanaka.app/", from: "agents-and-automation", to: "engines-and-tools" }, // Wanaka Studio
  { url: "https://whacka.app/", from: "agents-and-automation", to: "low-code-builder" }, // Whacka
  { url: "https://www.wron.ai/", from: "agents-and-automation", to: "low-code-builder" }, // Wron
  { url: "https://www.functorz.com/", from: "agents-and-automation", to: "low-code-builder" }, // Zion
  { url: "https://wanxiaozhi.aliyun.com/", from: "agents-and-automation", to: "low-code-builder" }, // 万小智
  { url: "https://shuyanai.com/", from: "agents-and-automation", to: "models-and-datasets" }, // 数眼智能AI
  { url: "https://www.tezign.com/", from: "agents-and-automation", to: "freelance" }, // 特赞 Tezign
  { url: "https://www.miaoda.cn/", from: "agents-and-automation", to: "low-code-builder" }, // 秒哒
  { url: "https://modelers.cn/", from: "agents-and-automation", to: "models-and-datasets" }, // 魔乐社区
  { url: "https://www.cau.edu.cn/", from: "agriculture-and-rural", to: "higher-education" }, // 中国农业大学
  { url: "https://www.hzau.edu.cn/", from: "agriculture-and-rural", to: "higher-education" }, // 华中农业大学
  { url: "https://www.njau.edu.cn/", from: "agriculture-and-rural", to: "higher-education" }, // 南京农业大学
  { url: "https://www.ndrc.gov.cn/", from: "agriculture-and-rural", to: "government-affairs" }, // 国家发展改革委
  { url: "https://www.nwafu.edu.cn/", from: "agriculture-and-rural", to: "higher-education" }, // 西北农林科技大学
  { url: "https://flowmusic.ai/", from: "ai-audio-voice", to: "ai-music-generation" }, // Flow Music
  { url: "https://www.lemonaide.ai/", from: "ai-audio-voice", to: "ai-music-generation" }, // Lemonaid
  { url: "https://miya.fm/", from: "ai-audio-voice", to: "ai-music-generation" }, // miya.fm
  { url: "https://musicbuddy.ai/", from: "ai-audio-voice", to: "ai-music-generation" }, // MusicBuddy
  { url: "https://www.flowmusic.app/", from: "ai-audio-voice", to: "ai-music-generation" }, // Producer.ai
  { url: "https://treblo.com/", from: "ai-audio-voice", to: "ai-music-generation" }, // Sonauto
  { url: "https://www.haimian.com", from: "ai-audio-voice", to: "ai-music-generation" }, // 海绵音乐 (字节跳动)
  { url: "https://claude.ai/download", from: "ai-coding-assistant", to: "chat-assistants" }, // Claude Desktop
  { url: "https://hocoos.com/", from: "ai-coding-assistant", to: "low-code-builder" }, // Hocoos
  { url: "https://marsx.dev/", from: "ai-coding-assistant", to: "low-code-builder" }, // MarsX
  { url: "https://coding.qq.com/", from: "ai-coding-assistant", to: "programming-learning" }, // 腾讯扣叮
  { url: "https://www.jiqizhixin.com/", from: "ai-eval-and-learning", to: "tech-news" }, // 机器之心
  { url: "https://www.qbitai.com/", from: "ai-eval-and-learning", to: "tech-news" }, // 量子位
  { url: "https://github.com/modelcontextprotocol/servers/tree/main/src/puppeteer", from: "ai-hardware-and-embodied", to: "agents-and-automation" }, // Puppeteer MCP Server
  { url: "https://www.litera.com/capabilities/review", from: "ai-image-editing", to: "justice-and-law" }, // Kira
  { url: "https://www.58pic.com/", from: "ai-image-editing", to: "stock-media" }, // 千图网
  { url: "https://beecut.cn/", from: "ai-image-editing", to: "ai-video-editing" }, // 蜜蜂剪辑
  { url: "https://www.135editor.com", from: "ai-image-generation", to: "writing-and-layout" }, // 135编辑器
  { url: "https://clipdrop.co/", from: "ai-image-generation", to: "ai-image-editing" }, // ClipDrop
  { url: "https://www.dora.run/", from: "ai-image-generation", to: "low-code-builder" }, // Dora AI
  { url: "https://fontjoy.com/", from: "ai-image-generation", to: "icons-and-typefaces" }, // Fontjoy
  { url: "https://hourone.ai/", from: "ai-image-generation", to: "ai-video-generation" }, // Hour One
  { url: "https://www.jiaotuai.cn/", from: "ai-image-generation", to: "ai-image-editing" }, // 椒图AI
  { url: "https://www.flyworks.cn/", from: "ai-image-generation", to: "ai-video-generation" }, // 飞影数字人
  { url: "https://maxaeo.com/", from: "ai-search-knowledge", to: "seo-and-growth" }, // MaxAEO
  { url: "https://sheepgeo.com/", from: "ai-search-knowledge", to: "seo-and-growth" }, // SheepGeo
  { url: "https://www.xiaoyuzhoufm.com", from: "ai-search-knowledge", to: "podcast-and-audiobooks" }, // 小宇宙 App
  { url: "https://www.kuaijianji.com/", from: "ai-video-editing", to: "video-editing" }, // 快剪辑
  { url: "https://colourlab.ai/", from: "ai-video-generation", to: "ai-video-editing" }, // Colourlab.ai
  { url: "https://www.cutout.pro/zh-CN", from: "ai-video-generation", to: "ai-image-editing" }, // Cutout.Pro
  { url: "https://www.loom.com/", from: "ai-video-generation", to: "screenshots-and-pdf" }, // Loom
  { url: "https://www.topazlabs.com/", from: "ai-video-generation", to: "ai-video-editing" }, // Topaz Labs
  { url: "https://vizard.ai/", from: "ai-video-generation", to: "ai-video-editing" }, // Vizard
  { url: "https://www.5118.com/", from: "ai-writing-office", to: "seo-and-growth" }, // 5118
  { url: "https://surfer.ai/", from: "ai-writing-office", to: "seo-and-growth" }, // SurferSEO
  { url: "https://588ku.com/", from: "ai-writing-office", to: "stock-media" }, // 千库网
  { url: "https://www.ju1.cn/", from: "ai-writing-office", to: "copyright-and-compliance" }, // 句易网
  { url: "https://mp.toutiao.com/", from: "ai-writing-office", to: "creator-community" }, // 头条号
  { url: "https://mp.weixin.qq.com", from: "ai-writing-office", to: "private-community" }, // 微信公众平台
  { url: "https://www.tukuppt.com/", from: "ai-writing-office", to: "content-assets" }, // 熊猫办公
  { url: "https://github.com/karpathy/llm.c", from: "algorithm-interviews", to: "model-training-and-finetuning" }, // llm.c (Karpathy)
  { url: "https://github.com/karpathy/micrograd", from: "algorithm-interviews", to: "model-training-and-finetuning" }, // micrograd (Karpathy)
  { url: "https://github.com/geohot/tinygrad", from: "algorithm-interviews", to: "model-training-and-finetuning" }, // tinygrad
  { url: "https://arstechnica.com/", from: "anime-and-fandom", to: "tech-news" }, // Ars Technica
  { url: "https://book.sfacg.com/", from: "anime-and-fandom", to: "web-novels-reading" }, // 菠萝包轻小说
  { url: "https://www.linovel.net/", from: "anime-and-fandom", to: "web-novels-reading" }, // 轻之文库
  { url: "https://insomnia.rest/", from: "api-design-and-governance", to: "api-inspection" }, // Insomnia
  { url: "https://github.com/modelcontextprotocol/create-python-server", from: "api-inspection", to: "agents-and-automation" }, // create-python-server
  { url: "https://github.com/modelcontextprotocol/create-typescript-server", from: "api-inspection", to: "agents-and-automation" }, // create-typescript-server
  { url: "https://github.com/stedolan/jq", from: "api-inspection", to: "cheatsheets" }, // jq 命令行 JSON 处理器
  { url: "https://orm.drizzle.team", from: "backend-frameworks", to: "database-operations" }, // Drizzle ORM
  { url: "https://pingpongx.com/", from: "banking", to: "payments-and-wallets" }, // PingPong 金融
  { url: "https://wise.com/business/", from: "banking", to: "payments-and-wallets" }, // Wise Business
  { url: "https://www.payoneer.com/", from: "banking", to: "payments-and-wallets" }, // 派安盈 (Payoneer)
  { url: "https://airwallex.com/", from: "banking", to: "payments-and-wallets" }, // 空中云汇 (Airwallex)
  { url: "https://www.statista.com", from: "bi-and-reporting", to: "research-and-reports" }, // Statista
  { url: "https://www.iresearch.com.cn", from: "bi-and-reporting", to: "research-and-reports" }, // 艾瑞网 (iResearch)
  { url: "https://www.aliresearch.com", from: "bi-and-reporting", to: "research-and-reports" }, // 阿里研究院
  { url: "https://www.51shebao.com/", from: "blue-collar-and-gig", to: "social-security-and-housing-fund" }, // 51社保
  { url: "https://www.adobe.com/express/", from: "brand-and-identity", to: "online-design-tools" }, // Adobe Express
  { url: "https://github.com/sissbruecker/linkding", from: "browser-and-pwa", to: "notes-and-pkb" }, // linkding 自托管书签
  { url: "https://raindrop.io", from: "browser-and-pwa", to: "notes-and-pkb" }, // Raindrop 书签管理
  { url: "https://wallabag.org", from: "browser-and-pwa", to: "notes-and-pkb" }, // wallabag 自托管稍后读
  { url: "https://www.doyoudo.com/", from: "certifications", to: "online-courses" }, // doyoudo
  { url: "https://www.itcast.cn/", from: "certifications", to: "programming-learning" }, // 传智播客
  { url: "https://www.qinxue.com/", from: "certifications", to: "online-courses" }, // 勤学网
  { url: "https://www.51zxw.net/", from: "certifications", to: "online-courses" }, // 我要自学网
  { url: "https://www.huke88.com/", from: "certifications", to: "online-courses" }, // 虎课网
  { url: "https://www.tedu.cn/", from: "certifications", to: "programming-learning" }, // 达内教育
  { url: "https://chinanpo.mca.gov.cn/", from: "charity-and-volunteering", to: "government-affairs" }, // 中国社会组织政务服务平台
  { url: "https://you.com/", from: "chat-assistants", to: "ai-search-knowledge" }, // You.com
  { url: "https://github.com/dandavison/delta", from: "cheatsheets", to: "coding-utilities" }, // git-delta
  { url: "https://github.com/charmbracelet/glow", from: "cheatsheets", to: "coding-utilities" }, // Glow 终端 Markdown 渲染器
  { url: "https://github.com/charmbracelet/gum", from: "cheatsheets", to: "coding-utilities" }, // Gum 终端交互组件
  { url: "https://github.com/jesseduffield/lazydocker", from: "cheatsheets", to: "coding-utilities" }, // lazydocker
  { url: "https://github.com/jesseduffield/lazygit", from: "cheatsheets", to: "coding-utilities" }, // lazygit
  { url: "https://linuxjourney.com/", from: "cheatsheets", to: "learning-paths" }, // Linux Journey (Linux 旅程)
  { url: "https://github.com/charmbracelet/vhs", from: "cheatsheets", to: "coding-utilities" }, // VHS 终端录像机
  { url: "https://linux.vbird.org/", from: "cheatsheets", to: "learning-paths" }, // 鸟哥的 Linux 私房菜
  { url: "https://灯塔.中国/", from: "cinema-ticketing", to: "film-criticism" }, // 灯塔专业版
  { url: "https://piaofang.maoyan.com", from: "cinema-ticketing", to: "film-criticism" }, // 猫眼专业版 (实时票房数据)
  { url: "https://uuyc.163.com/", from: "cloud-drives-and-transfer", to: "desktop-utilities" }, // 网易UU远程
  { url: "https://coding.net/", from: "code-hosting", to: "project-and-dev-management" }, // CODING
  { url: "https://git-fork.com/", from: "code-hosting", to: "coding-utilities" }, // Fork
  { url: "https://git-scm.com/", from: "code-hosting", to: "official-docs" }, // Git 官方文档
  { url: "https://www.toptal.com/developers/gitignore", from: "code-hosting", to: "coding-utilities" }, // gitignore.io
  { url: "https://www.gitkraken.com/", from: "code-hosting", to: "coding-utilities" }, // GitKraken
  { url: "https://www.gitguardian.com/", from: "code-review", to: "app-and-key-security" }, // GitGuardian
  { url: "https://gogs.io/getting-started/introduction", from: "coding-utilities", to: "code-hosting" }, // Gogs
  { url: "https://www.home-assistant.io/", from: "coding-utilities", to: "digital-and-home" }, // Home Assistant
  { url: "https://nextcloud.com/", from: "coding-utilities", to: "cloud-drives-and-transfer" }, // Nextcloud
  { url: "https://stirlingpdf.io/", from: "coding-utilities", to: "screenshots-and-pdf" }, // Stirling PDF
  { url: "https://uptime.kuma.pet/", from: "coding-utilities", to: "observability-and-monitoring" }, // Uptime Kuma
  { url: "https://www.tapd.cn/", from: "collaborative-docs", to: "project-and-dev-management" }, // TAPD
  { url: "https://www.teambition.com/", from: "collaborative-docs", to: "project-and-dev-management" }, // Teambition
  { url: "https://worktile.com/", from: "collaborative-docs", to: "project-and-dev-management" }, // Worktile
  { url: "https://www.zentao.net/", from: "collaborative-docs", to: "project-and-dev-management" }, // 禅道
  { url: "https://www.alienware.com/", from: "console-and-cloud-gaming", to: "digital-and-home" }, // Alienware 外星人
  { url: "https://www.hyperx.com/", from: "console-and-cloud-gaming", to: "digital-and-home" }, // HyperX
  { url: "https://www.razer.com/", from: "console-and-cloud-gaming", to: "digital-and-home" }, // Razer 雷蛇
  { url: "https://steelseries.com/", from: "console-and-cloud-gaming", to: "digital-and-home" }, // SteelSeries 赛睿
  { url: "https://rog.asus.com/", from: "console-and-cloud-gaming", to: "digital-and-home" }, // 华硕 ROG
  { url: "https://www.msi.com/", from: "console-and-cloud-gaming", to: "digital-and-home" }, // 微星 MSI
  { url: "https://www.logitechg.com/", from: "console-and-cloud-gaming", to: "digital-and-home" }, // 罗技 G
  { url: "https://www.cca.org.cn/", from: "consumer-life", to: "market-regulation" }, // 中国消费者协会
  { url: "https://www.12315.cn/", from: "consumer-life", to: "market-regulation" }, // 全国12315平台
  { url: "https://www.cdc.gov/", from: "consumer-life", to: "healthcare" }, // 美国疾病控制与预防中心
  { url: "https://www.fda.gov/", from: "consumer-life", to: "market-regulation" }, // 美国食品药品监督管理局
  { url: "https://tousu.sina.com.cn/", from: "consumer-life", to: "market-regulation" }, // 黑猫投诉
  { url: "https://github.com/kubeflow/kubeflow", from: "containers-and-orchestration", to: "model-training-and-finetuning" }, // Kubeflow
  { url: "https://www.run.ai/", from: "containers-and-orchestration", to: "inference-and-deployment" }, // Run:ai
  { url: "https://www.100font.com/", from: "content-assets", to: "icons-and-typefaces" }, // 100font
  { url: "https://iconscout.com/", from: "content-assets", to: "icons-and-typefaces" }, // Iconscout
  { url: "https://kt.fkw.com/", from: "content-assets", to: "online-design-tools" }, // 凡科快图
  { url: "https://818ps.com/", from: "content-assets", to: "online-design-tools" }, // 图怪兽
  { url: "https://699pic.com/", from: "content-assets", to: "stock-media" }, // 摄图网
  { url: "https://www.maoken.com/", from: "content-assets", to: "icons-and-typefaces" }, // 猫啃网
  { url: "https://www.hellorf.com", from: "content-assets", to: "stock-media" }, // 站酷海洛
  { url: "https://stock.adobe.com/", from: "copyright-and-compliance", to: "stock-media" }, // Adobe Stock
  { url: "https://freemusicarchive.org/", from: "copyright-and-compliance", to: "content-assets" }, // Free Music Archive
  { url: "https://www.gettyimages.com/", from: "copyright-and-compliance", to: "stock-media" }, // Getty Images
  { url: "https://adonisjs.com/", from: "core-frameworks", to: "backend-frameworks" }, // AdonisJS
  { url: "https://www.typescriptlang.org/", from: "core-frameworks", to: "languages-and-runtimes" }, // TypeScript
  { url: "https://www.typescriptlang.org/play", from: "core-frameworks", to: "playgrounds" }, // TypeScript Playground
  { url: "https://huahuo.bilibili.com/", from: "creator-community", to: "monetization-and-mcn" }, // 哔哩哔哩花火平台
  { url: "https://pgy.xiaohongshu.com/", from: "creator-community", to: "monetization-and-mcn" }, // 小红书蒲公英平台
  { url: "https://ad.weixin.qq.com/", from: "creator-community", to: "monetization-and-mcn" }, // 微信互选广告 / 视频号互选平台
  { url: "https://k.kuaishou.com/", from: "creator-community", to: "monetization-and-mcn" }, // 快手磁力聚星
  { url: "https://afdian.com", from: "creator-community", to: "monetization-and-mcn" }, // 爱发电 (Afdian)
  { url: "https://mianbaoduo.com/", from: "creator-community", to: "monetization-and-mcn" }, // 面包多 Mianbaoduo
  { url: "https://www.sec.gov/edgar", from: "credit-and-reports", to: "research-and-reports" }, // SEC EDGAR
  { url: "https://www.amazon.com/", from: "cross-border-ecommerce", to: "cross-border-shopping" }, // Amazon
  { url: "https://shopee.com/", from: "cross-border-ecommerce", to: "cross-border-shopping" }, // Shopee
  { url: "https://www.aliexpress.com/", from: "cross-border-ecommerce", to: "cross-border-shopping" }, // 全球速卖通
  { url: "https://www.ymatou.com", from: "cross-border-ecommerce", to: "cross-border-shopping" }, // 洋码头
  { url: "https://doris.apache.org", from: "data-integration-etl", to: "databases-and-storage" }, // Apache Doris
  { url: "https://www.starrocks.io", from: "data-integration-etl", to: "databases-and-storage" }, // StarRocks
  { url: "https://www.piyao.org.cn/", from: "data-journalism", to: "fact-checking" }, // 中国互联网联合辟谣平台
  { url: "https://www.kepuchina.cn/", from: "data-journalism", to: "popular-science" }, // 科普中国
  { url: "https://www.iimedia.cn/", from: "data-journalism", to: "research-and-reports" }, // 艾媒咨询
  { url: "https://www.dydata.io/", from: "data-journalism", to: "data-visualization" }, // 镝数聚
  { url: "https://superset.apache.org/", from: "data-visualization", to: "bi-and-reporting" }, // Apache Superset
  { url: "https://lookerstudio.google.com/", from: "data-visualization", to: "bi-and-reporting" }, // Looker Studio
  { url: "https://www.metabase.com/", from: "data-visualization", to: "bi-and-reporting" }, // Metabase
  { url: "https://www.tableau.com", from: "data-visualization", to: "bi-and-reporting" }, // Tableau
  { url: "https://www.db-fiddle.com/", from: "databases-and-storage", to: "playgrounds" }, // DB Fiddle
  { url: "https://www.mongodb.com/products/tools/compass", from: "databases-and-storage", to: "database-operations" }, // MongoDB Compass
  { url: "https://redis.io/insight/", from: "databases-and-storage", to: "database-operations" }, // RedisInsight
  { url: "https://tableplus.com/", from: "databases-and-storage", to: "database-operations" }, // TablePlus
  { url: "https://godly.website/", from: "design-blogs", to: "inspiration-and-showcase" }, // Godly
  { url: "https://httpster.net/", from: "design-blogs", to: "inspiration-and-showcase" }, // Httpster
  { url: "https://www.interaction-design.org/", from: "design-blogs", to: "online-courses" }, // Interaction Design Foundation
  { url: "https://land-book.com/", from: "design-blogs", to: "inspiration-and-showcase" }, // Land-book
  { url: "https://onepagelove.com/", from: "design-blogs", to: "inspiration-and-showcase" }, // One Page Love
  { url: "https://www.commarts.com/", from: "design-systems", to: "design-blogs" }, // Communication Arts
  { url: "https://www.designobserver.com/", from: "design-systems", to: "design-blogs" }, // Design Observer
  { url: "https://fonts.google.com/knowledge", from: "design-systems", to: "icons-and-typefaces" }, // Google Fonts Knowledge
  { url: "https://www.heroui.com/", from: "design-systems", to: "components-and-ui" }, // HeroUI
  { url: "https://www.typography.com/", from: "design-systems", to: "icons-and-typefaces" }, // Hoefler&Co
  { url: "https://www.printmag.com/", from: "design-systems", to: "design-blogs" }, // PRINT Magazine
  { url: "https://tailwindui.com/", from: "design-systems", to: "components-and-ui" }, // Tailwind UI
  { url: "https://www.typewolf.com/", from: "design-systems", to: "icons-and-typefaces" }, // Typewolf
  { url: "https://www.hellofont.cn/", from: "desktop-utilities", to: "icons-and-typefaces" }, // 字由
  { url: "https://www.foundertype.com/", from: "desktop-utilities", to: "icons-and-typefaces" }, // 方正字库
  { url: "https://www.hanyi.com.cn/", from: "desktop-utilities", to: "icons-and-typefaces" }, // 汉仪字库
  { url: "https://fonts.alibabagroup.com/", from: "desktop-utilities", to: "icons-and-typefaces" }, // 阿里巴巴普惠体
  { url: "https://www.smzdm.com", from: "digital-and-home", to: "deals-and-comparison" }, // 什么值得买
  { url: "https://bytebytego.com/", from: "distributed-and-ratelimit", to: "learning-paths" }, // ByteByteGo
  { url: "https://github.com/donnemartin/system-design-primer", from: "distributed-and-ratelimit", to: "learning-paths" }, // System Design Primer
  { url: "https://www.ly.com/", from: "ecommerce", to: "travel-and-lodging" }, // 同程旅行
  { url: "https://waimai.meituan.com/", from: "ecommerce", to: "grocery-and-delivery" }, // 美团外卖
  { url: "https://www.newjobs.com.cn/", from: "education-and-civic-services", to: "general-job-boards" }, // 中国国家人才网
  { url: "https://www.chinajob.gov.cn/", from: "education-and-civic-services", to: "general-job-boards" }, // 中国就业网
  { url: "https://www.cscse.edu.cn", from: "education-and-civic-services", to: "postgrad-and-study-abroad" }, // 中国留学网 (CSCSE)
  { url: "https://www.ncss.cn", from: "education-and-civic-services", to: "campus-and-internship" }, // 国家大学生就业服务平台 (24365校园招聘)
  { url: "https://www.ouchn.edu.cn", from: "education-and-civic-services", to: "higher-education" }, // 国家开放大学
  { url: "https://www.osta.org.cn/", from: "education-and-civic-services", to: "certifications" }, // 技能人才评价工作网
  { url: "https://www.medicare.gov/", from: "end-of-life-care", to: "healthcare" }, // Medicare 官方门户
  { url: "https://www.redcross.org.cn", from: "end-of-life-care", to: "charity-and-volunteering" }, // 中国红十字会总会
  { url: "https://www.dotabuff.com/", from: "esports-events", to: "game-wikis-and-data" }, // Dotabuff
  { url: "https://www.op.gg/", from: "esports-events", to: "game-wikis-and-data" }, // OP.GG
  { url: "https://u.gg/", from: "esports-events", to: "game-wikis-and-data" }, // U.GG
  { url: "https://www.kuaiji.com", from: "exam-prep", to: "certifications" }, // 会计网
  { url: "https://jiaoshi.huatu.com/", from: "exam-prep", to: "certifications" }, // 华图教师网
  { url: "http://www.mof.gov.cn/", from: "finance-news", to: "official-releases" }, // 中华人民共和国财政部
  { url: "http://www.csrc.gov.cn/", from: "finance-news", to: "official-releases" }, // 中国证券监督管理委员会
  { url: "https://www.safe.gov.cn/", from: "finance-news", to: "official-releases" }, // 国家外汇管理局
  { url: "https://www.nfra.gov.cn/", from: "finance-news", to: "official-releases" }, // 国家金融监督管理总局
  { url: "https://www.xiangha.com", from: "food-and-dining", to: "food-and-drink" }, // 香哈网
  { url: "https://www.opentable.com/", from: "food-and-drink", to: "food-and-dining" }, // OpenTable
  { url: "https://www.thefork.com/", from: "food-and-drink", to: "food-and-dining" }, // TheFork
  { url: "https://www.tripadvisor.com/Restaurants", from: "food-and-drink", to: "food-and-dining" }, // Tripadvisor 餐厅
  { url: "https://www.yelp.com/", from: "food-and-drink", to: "food-and-dining" }, // Yelp
  { url: "https://www.zomato.com/", from: "food-and-drink", to: "food-and-dining" }, // Zomato
  { url: "https://www.100.me/", from: "food-and-drink", to: "grocery-and-delivery" }, // 叮咚买菜
  { url: "https://www.benlai.com/", from: "food-and-drink", to: "grocery-and-delivery" }, // 本来生活
  { url: "https://www.freshhema.com/", from: "food-and-drink", to: "grocery-and-delivery" }, // 盒马
  { url: "https://remotive.com/", from: "freelance", to: "remote-and-overseas-jobs" }, // Remotive
  { url: "https://biomejs.dev/", from: "frontend-testing", to: "code-review" }, // Biome
  { url: "https://eslint.org/", from: "frontend-testing", to: "code-review" }, // ESLint
  { url: "https://oxc.rs/", from: "frontend-testing", to: "code-review" }, // Oxc (oxlint)
  { url: "https://deno.com/", from: "fullstack-and-server", to: "languages-and-runtimes" }, // Deno
  { url: "https://upstash.com/", from: "fullstack-and-server", to: "databases-and-storage" }, // Upstash (Redis/QStash)
  { url: "http://www.pbc.gov.cn/", from: "funds-and-wealth", to: "banking" }, // 中国人民银行
  { url: "https://www.unionpay.com/", from: "funds-and-wealth", to: "payments-and-wallets" }, // 中国银联
  { url: "https://www.duowan.com", from: "game-platforms", to: "gaming-media" }, // 多玩游戏网
  { url: "https://www.3dmgame.com", from: "game-wikis-and-data", to: "gaming-media" }, // 3DMGAME
  { url: "https://www.ali213.net", from: "game-wikis-and-data", to: "gaming-media" }, // 游侠网
  { url: "https://www.mcmod.cn/", from: "gaming-community", to: "game-wikis-and-data" }, // MC 百科
  { url: "https://minecraft.wiki/", from: "gaming-community", to: "game-wikis-and-data" }, // Minecraft Wiki
  { url: "https://ntce.neea.edu.cn/", from: "general-job-boards", to: "certifications" }, // 中小学教师资格考试网
  { url: "https://news.baidu.com/", from: "general-news-portals", to: "news-aggregators" }, // 百度新闻
  { url: "https://inlang.com/", from: "global-creation", to: "i18n-and-a11y" }, // inlang
  { url: "https://lokalise.com/", from: "global-creation", to: "i18n-and-a11y" }, // Lokalise
  { url: "https://next-intl-docs.vercel.app/", from: "global-creation", to: "i18n-and-a11y" }, // next-intl
  { url: "https://www.shopline.com/", from: "global-creation", to: "store-building" }, // SHOPLINE
  { url: "https://weblate.org/", from: "global-creation", to: "i18n-and-a11y" }, // Weblate
  { url: "https://www.worldfirst.com.cn/", from: "global-creation", to: "payments-and-wallets" }, // 万里汇 WorldFirst
  { url: "https://gs.amazon.cn/", from: "global-creation", to: "cross-border-ecommerce" }, // 亚马逊全球开店
  { url: "https://www.shoplazza.com/", from: "global-creation", to: "store-building" }, // 店匠 SHOPLAZZA
  { url: "https://www.chinapost.com.cn", from: "government-affairs", to: "transit-and-mobility" }, // 中国邮政集团
  { url: "https://www.xuexi.cn/", from: "government-affairs", to: "official-releases" }, // 学习强国
  { url: "https://www.ets.org/gre", from: "higher-education", to: "postgrad-and-study-abroad" }, // GRE
  { url: "https://www.cicpa.org.cn/", from: "higher-education", to: "certifications" }, // 中国注册会计师协会
  { url: "https://www.ets.org/toefl", from: "higher-education", to: "postgrad-and-study-abroad" }, // 托福 TOEFL
  { url: "https://www.ielts.org/", from: "higher-education", to: "postgrad-and-study-abroad" }, // 雅思 IELTS
  { url: "https://blush.design/", from: "icons-and-typefaces", to: "ui-assets" }, // Blush
  { url: "https://creativemarket.com/", from: "icons-and-typefaces", to: "ui-assets" }, // Creative Market
  { url: "https://www.drawkit.com/", from: "icons-and-typefaces", to: "ui-assets" }, // DrawKit
  { url: "https://www.openpeeps.com/", from: "icons-and-typefaces", to: "ui-assets" }, // Open Peeps
  { url: "https://storyset.com/", from: "icons-and-typefaces", to: "ui-assets" }, // Storyset
  { url: "https://undraw.co/", from: "icons-and-typefaces", to: "ui-assets" }, // unDraw
  { url: "https://www.wenming.cn/", from: "independent-media", to: "official-releases" }, // 中国文明网
  { url: "https://www.cssn.cn/", from: "independent-media", to: "official-releases" }, // 中国社会科学网
  { url: "https://www.workercn.cn/", from: "independent-media", to: "official-releases" }, // 中工网
  { url: "https://opinion.people.com.cn/", from: "independent-media", to: "official-releases" }, // 人民网评
  { url: "https://www.12371.cn/", from: "independent-media", to: "official-releases" }, // 共产党员网
  { url: "https://www.71.cn/", from: "independent-media", to: "official-releases" }, // 宣讲家网
  { url: "https://www.qstheory.cn/", from: "independent-media", to: "official-releases" }, // 求是网
  { url: "https://authenticjobs.com/", from: "inspiration-and-showcase", to: "general-job-boards" }, // Authentic Jobs
  { url: "https://www.krop.com/", from: "inspiration-and-showcase", to: "general-job-boards" }, // Krop
  { url: "https://www.webex.com/", from: "instant-messaging", to: "video-conferencing" }, // Cisco Webex
  { url: "https://meet.google.com/", from: "instant-messaging", to: "video-conferencing" }, // Google Meet
  { url: "https://whereby.com/", from: "instant-messaging", to: "video-conferencing" }, // Whereby
  { url: "https://www.shuidichou.com/", from: "insurance", to: "charity-and-volunteering" }, // 水滴筹
  { url: "https://www.gov.cn/zhengce/", from: "justice-and-law", to: "official-releases" }, // 中国政府网政策
  { url: "https://www.gov.cn/zhengce/zhengcewenjianku/", from: "justice-and-law", to: "official-releases" }, // 国务院政策文件库
  { url: "https://www.edsurge.com/", from: "k12-and-enrollment", to: "niche-industry-news" }, // EdSurge
  { url: "https://www.jszg.edu.cn/", from: "k12-and-enrollment", to: "certifications" }, // 中国教师资格网
  { url: "https://www.jiemodui.com/", from: "k12-and-enrollment", to: "niche-industry-news" }, // 芥末堆
  { url: "https://www.zuoyebang.com/", from: "kids-and-hobbies", to: "k12-and-enrollment" }, // 作业帮
  { url: "https://tuchong.com/", from: "kids-and-hobbies", to: "inspiration-and-showcase" }, // 图虫
  { url: "https://www.xueersi.com/", from: "kids-and-hobbies", to: "k12-and-enrollment" }, // 学而思网校
  { url: "https://www.gogoup.com/", from: "kids-and-hobbies", to: "online-courses" }, // 高高手
  { url: "http://zxgk.court.gov.cn/", from: "labor-rights", to: "justice-and-law" }, // 人民法院公告网 / 中国执行信息公开网
  { url: "https://cloud.tencent.com/product/weda", from: "landing-page-builder", to: "low-code-builder" }, // 腾讯云微搭
  { url: "https://www.ted.com/", from: "language-learning", to: "popular-science" }, // TED
  { url: "https://dictionary.cambridge.org/", from: "language-learning", to: "dictionaries-and-translators" }, // 剑桥词典
  { url: "https://dict.eudic.net/", from: "language-learning", to: "dictionaries-and-translators" }, // 欧路词典
  { url: "https://www.iciba.com/", from: "language-learning", to: "dictionaries-and-translators" }, // 金山词霸
  { url: "https://crates.io/crates/mcp", from: "languages-and-runtimes", to: "agents-and-automation" }, // crates.io mcp
  { url: "https://jax.readthedocs.io/", from: "languages-and-runtimes", to: "model-training-and-finetuning" }, // JAX (Google)
  { url: "https://github.com/modelcontextprotocol/kotlin-sdk", from: "languages-and-runtimes", to: "agents-and-automation" }, // MCP Kotlin SDK
  { url: "https://github.com/modelcontextprotocol/python-sdk", from: "languages-and-runtimes", to: "agents-and-automation" }, // MCP Python SDK
  { url: "https://github.com/modelcontextprotocol/rust-sdk", from: "languages-and-runtimes", to: "agents-and-automation" }, // MCP Rust SDK
  { url: "https://github.com/modelcontextprotocol/typescript-sdk", from: "languages-and-runtimes", to: "agents-and-automation" }, // MCP TypeScript SDK
  { url: "https://github.com/metoro-io/mcp-golang", from: "languages-and-runtimes", to: "agents-and-automation" }, // mcp-golang
  { url: "https://www.npmjs.com/package/@modelcontextprotocol/sdk", from: "languages-and-runtimes", to: "agents-and-automation" }, // npm @modelcontextprotocol/sdk
  { url: "https://onnx.ai/", from: "languages-and-runtimes", to: "inference-and-deployment" }, // ONNX (Open Neural Network Exchange)
  { url: "https://onnxruntime.ai/", from: "languages-and-runtimes", to: "inference-and-deployment" }, // ONNX Runtime
  { url: "https://pypi.org/project/mcp/", from: "languages-and-runtimes", to: "agents-and-automation" }, // PyPI mcp 官方包
  { url: "https://www.healthline.com/", from: "literature-search", to: "healthcare" }, // Healthline
  { url: "https://medlineplus.gov/", from: "literature-search", to: "healthcare" }, // MedlinePlus
  { url: "https://www.webmd.com/", from: "literature-search", to: "healthcare" }, // WebMD
  { url: "https://www.wikipedia.org/", from: "literature-search", to: "digital-libraries" }, // Wikipedia（维基百科）
  { url: "https://my.clevelandclinic.org/", from: "literature-search", to: "healthcare" }, // 克利夫兰诊所
  { url: "https://www.mayoclinic.org/", from: "literature-search", to: "healthcare" }, // 梅奥诊所
  { url: "https://www.ema.europa.eu/", from: "literature-search", to: "healthcare" }, // 欧洲药品管理局
  { url: "https://zh.wikipedia.org", from: "literature-search", to: "digital-libraries" }, // 维基百科
  { url: "https://life.douyin.com/", from: "live-streaming-ops", to: "local-services" }, // 抖音来客
  { url: "https://www.logitech.com/", from: "live-streaming-ops", to: "digital-and-home" }, // 罗技
  { url: "https://www.t3go.cn", from: "local-services", to: "transit-and-mobility" }, // T3出行
  { url: "https://hellobike.com", from: "local-services", to: "transit-and-mobility" }, // 哈啰
  { url: "https://www.ziroom.com", from: "local-services", to: "digital-and-home" }, // 自如
  { url: "https://handbrake.fr/", from: "long-video", to: "video-editing" }, // HandBrake
  { url: "https://github.com/mandarons/videomass", from: "long-video", to: "video-editing" }, // Videomass
  { url: "https://m.yangshipin.cn/", from: "long-video", to: "short-drama-platform" }, // 央视频·短剧
  { url: "https://storyfm.cn/", from: "longform-journalism", to: "podcast-and-audiobooks" }, // 故事 FM
  { url: "https://read.douban.com/", from: "longform-journalism", to: "web-novels-reading" }, // 豆瓣阅读
  { url: "https://getkap.co/", from: "media-toolkit", to: "screenshots-and-pdf" }, // ScreenStudio / Kap (开源Mac高清GIF与录屏工具)
  { url: "https://bj.96weixin.com/", from: "media-toolkit", to: "writing-and-layout" }, // 微小宝 / 96微信编辑器
  { url: "https://xiumi.us", from: "media-toolkit", to: "writing-and-layout" }, // 秀米
  { url: "https://www.lucidchart.com/", from: "mindmaps-and-boards", to: "whiteboards-and-diagrams" }, // Lucidchart
  { url: "https://mermaid.live", from: "mindmaps-and-boards", to: "whiteboards-and-diagrams" }, // Mermaid Live Editor
  { url: "https://whimsical.com/", from: "mindmaps-and-boards", to: "whiteboards-and-diagrams" }, // Whimsical
  { url: "https://www.4399.com/", from: "mobile-game-channels", to: "game-platforms" }, // 4399
  { url: "https://deepmind.google/models/gemma", from: "model-training-and-finetuning", to: "models-and-datasets" }, // Gemma
  { url: "https://docs.jax.dev/en/latest", from: "models-and-datasets", to: "model-training-and-finetuning" }, // JAX
  { url: "https://keras.io/", from: "models-and-datasets", to: "model-training-and-finetuning" }, // Keras
  { url: "https://lmstudio.ai/", from: "models-and-datasets", to: "inference-and-deployment" }, // LM Studio
  { url: "https://deepmind.google/models/model-cards/nano-banana-2-1/", from: "models-and-datasets", to: "ai-image-generation" }, // Nano Banana
  { url: "https://open.bochaai.com/", from: "models-and-datasets", to: "ai-search-knowledge" }, // 博查万象
  { url: "https://www.antom.com/cn", from: "monetization-and-mcn", to: "payments-and-wallets" }, // Antom
  { url: "https://bitly.com/", from: "monetization-and-mcn", to: "social-and-growth-ops" }, // Bitly
  { url: "https://linktr.ee/", from: "monetization-and-mcn", to: "social-and-growth-ops" }, // Linktree
  { url: "https://waffo.com/en", from: "monetization-and-mcn", to: "payments-and-wallets" }, // Waffo Pancake
  { url: "https://www.epwk.com/", from: "monetization-and-mcn", to: "freelance" }, // 一品威客
  { url: "https://www.weidian.com/", from: "monetization-and-mcn", to: "store-building" }, // 微店
  { url: "https://www.newrank.cn", from: "monetization-and-mcn", to: "trend-topics" }, // 新榜 (NewRank)
  { url: "https://chromewebstore.google.com/detail/%E6%9C%88%E4%BA%AE%E6%A0%91%E9%80%89%E5%93%81-%E5%A5%BD%E7%94%A8%E7%9A%84%E4%BA%9A%E9%A9%AC%E9%80%8A%E9%80%89%E5%93%81%E3%80%81%E4%BE%B5%E6%9D%83%E6%A3%80%E6%B5%8B%E5%92%8C%E5%85%B3%E9%94%AE%E8%AF%8D%E5%B7%A5%E5%85%B7/ocnaeglbfbbdklpjjjhcceeaoopdkfjk?hl=zh-CN", from: "monetization-and-mcn", to: "cross-border-ecommerce" }, // 月亮树AI选品
  { url: "https://www.mihuashi.com/", from: "monetization-and-mcn", to: "freelance" }, // 米画师
  { url: "https://www.protopie.io/", from: "motion-and-interaction", to: "prototyping-and-collab" }, // ProtoPie
  { url: "https://www.lizhi.fm/", from: "music", to: "podcast-and-audiobooks" }, // 荔枝FM
  { url: "https://www.charlesproxy.com/", from: "network-and-speedtest", to: "api-inspection" }, // Charles
  { url: "https://www.telerik.com/fiddler", from: "network-and-speedtest", to: "api-inspection" }, // Fiddler
  { url: "https://www.agdaily.com/", from: "news-aggregators", to: "niche-industry-news" }, // AgDaily
  { url: "https://github.com/modelcontextprotocol/inspector", from: "observability-and-monitoring", to: "api-inspection" }, // MCP Inspector
  { url: "https://element.io/", from: "office-suites", to: "instant-messaging" }, // Element (Matrix)
  { url: "https://focalboard.com/", from: "office-suites", to: "project-and-dev-management" }, // Focalboard
  { url: "https://planka.app/", from: "office-suites", to: "project-and-dev-management" }, // Planka
  { url: "https://taiga.io/", from: "office-suites", to: "project-and-dev-management" }, // Taiga
  { url: "https://mubu.com/", from: "office-suites", to: "mindmaps-and-boards" }, // 幕布
  { url: "https://www.trancy.org/", from: "online-courses", to: "language-learning" }, // Trancy
  { url: "https://eva.design/", from: "online-design-tools", to: "design-systems" }, // Eva Design System
  { url: "https://spline.design", from: "online-design-tools", to: "three-d-and-ar" }, // Spline
  { url: "https://ibaotu.com/", from: "online-design-tools", to: "content-assets" }, // 包图网
  { url: "https://www.aibiao.com/", from: "online-docs", to: "data-visualization" }, // AiBiao
  { url: "https://beacon.qq.com/", from: "online-docs", to: "data-visualization" }, // marmos
  { url: "https://pdf.ai/", from: "online-docs", to: "screenshots-and-pdf" }, // PDF.ai
  { url: "https://datarc.cn/", from: "online-docs", to: "data-visualization" }, // 北极九章
  { url: "https://kezign.cn/", from: "online-docs", to: "data-visualization" }, // 可赞AI
  { url: "https://www.asktable.com/zh-CN", from: "online-docs", to: "data-visualization" }, // 察言观数AskTable
  { url: "https://aitubiao.com/", from: "online-docs", to: "data-visualization" }, // 爱图表
  { url: "https://wj.qq.com", from: "online-docs", to: "forms-and-surveys" }, // 腾讯问卷
  { url: "https://cloud.yoo-ai.com/", from: "online-docs", to: "data-visualization" }, // 轻云图
  { url: "https://www.youkaoshi.cn", from: "online-docs", to: "question-banks" }, // 问卷网考试系统 / 优考试
  { url: "https://openalex.org/", from: "open-access", to: "literature-search" }, // OpenAlex
  { url: "https://www.sciencedirect.com", from: "open-access", to: "literature-search" }, // ScienceDirect (Elsevier)
  { url: "https://link.springer.com", from: "open-access", to: "literature-search" }, // SpringerLink
  { url: "https://www.wiley.com", from: "open-access", to: "literature-search" }, // Wiley Online Library
  { url: "https://www.powerthesaurus.org/", from: "open-courses", to: "dictionaries-and-translators" }, // Power Thesaurus
  { url: "https://www.slidescarnival.com/", from: "open-courses", to: "content-assets" }, // SlidesCarnival
  { url: "https://slidesgo.com/", from: "open-courses", to: "content-assets" }, // SlidesGo
  { url: "https://stackedit.io/", from: "open-courses", to: "notes-and-pkb" }, // StackEdit
  { url: "https://www.thesaurus.com/", from: "open-courses", to: "dictionaries-and-translators" }, // Thesaurus.com
  { url: "https://www.authentik.io/", from: "passwords-and-privacy", to: "app-and-key-security" }, // authentik
  { url: "https://github.com/crowdsecurity/crowdsec", from: "passwords-and-privacy", to: "app-and-key-security" }, // CrowdSec
  { url: "https://fail2ban.org/", from: "passwords-and-privacy", to: "app-and-key-security" }, // Fail2ban
  { url: "https://www.virustotal.com/", from: "passwords-and-privacy", to: "app-and-key-security" }, // VirusTotal
  { url: "https://www.huorong.cn/", from: "passwords-and-privacy", to: "app-and-key-security" }, // 火绒安全
  { url: "https://gumroad.com/", from: "payments-and-wallets", to: "monetization-and-mcn" }, // Gumroad
  { url: "https://curlconverter.com/", from: "playgrounds", to: "api-inspection" }, // curl converter
  { url: "https://devdocs.io/", from: "playgrounds", to: "official-docs" }, // DevDocs
  { url: "https://hoppscotch.io/", from: "playgrounds", to: "api-inspection" }, // Hoppscotch
  { url: "https://www.postman.com/", from: "playgrounds", to: "api-inspection" }, // Postman
  { url: "https://transform.tools/", from: "playgrounds", to: "coding-utilities" }, // Transform
  { url: "https://castopod.org/", from: "podcast-and-audiobooks", to: "podcast-production" }, // Castopod
  { url: "https://podhome.fm/", from: "podcast-and-audiobooks", to: "podcast-production" }, // Podhome
  { url: "https://www.zhangyue.com/", from: "podcast-and-audiobooks", to: "web-novels-reading" }, // 掌阅
  { url: "https://podcasts.apple.com/", from: "podcast-production", to: "podcast-and-audiobooks" }, // Apple Podcasts
  { url: "https://sound-effects.bbcrewind.co.uk/", from: "podcast-production", to: "content-assets" }, // BBC Sound Effects
  { url: "https://castbox.fm/", from: "podcast-production", to: "podcast-and-audiobooks" }, // Castbox
  { url: "https://incompetech.com/music/royalty-free/", from: "podcast-production", to: "content-assets" }, // Incompetech
  { url: "https://soundbible.com/", from: "podcast-production", to: "content-assets" }, // SoundBible
  { url: "https://www.zapsplat.com/", from: "podcast-production", to: "content-assets" }, // ZapSplat
  { url: "https://sc.chinaz.com/", from: "podcast-production", to: "content-assets" }, // 站长素材
  { url: "https://openstax.org/", from: "postgrad-and-study-abroad", to: "open-access" }, // OpenStax
  { url: "https://www.saylor.org/", from: "postgrad-and-study-abroad", to: "online-courses" }, // Saylor Academy
  { url: "https://www.zgsydw.com/", from: "postgrad-and-study-abroad", to: "civil-service-exams" }, // 中公事业单位考试网
  { url: "http://www.banyuetan.org/", from: "postgrad-and-study-abroad", to: "civil-service-exams" }, // 半月谈
  { url: "https://www.freshworks.com/", from: "product-analytics", to: "office-suites" }, // Freshworks
  { url: "https://dynamics.microsoft.com/", from: "product-analytics", to: "office-suites" }, // Microsoft Dynamics 365
  { url: "https://monday.com/crm", from: "product-analytics", to: "office-suites" }, // monday CRM
  { url: "https://www.odoo.com/", from: "product-analytics", to: "office-suites" }, // Odoo
  { url: "https://www.netsuite.com/", from: "product-analytics", to: "office-suites" }, // Oracle NetSuite
  { url: "https://www.pipedrive.com/", from: "product-analytics", to: "office-suites" }, // Pipedrive
  { url: "https://trendinsight.oceanengine.com", from: "product-analytics", to: "trend-topics" }, // 巨量算数
  { url: "https://www.eventbrite.com", from: "professional-networking", to: "event-ticketing" }, // 百格活动 / Eventbrite (国际专业会议人脉)
  { url: "https://www.desmos.com/", from: "programming-learning", to: "school-subjects" }, // Desmos
  { url: "https://www.geogebra.org/", from: "programming-learning", to: "school-subjects" }, // GeoGebra
  { url: "https://oeis.org/", from: "programming-learning", to: "school-subjects" }, // OEIS
  { url: "https://www.khanacademy.org/math", from: "programming-learning", to: "school-subjects" }, // 可汗学院数学
  { url: "https://www.atlassian.com/software/confluence", from: "project-and-dev-management", to: "collaborative-docs" }, // Confluence
  { url: "https://slack.com/", from: "project-and-dev-management", to: "instant-messaging" }, // Slack
  { url: "https://www.mingdao.com/", from: "project-and-dev-management", to: "low-code-builder" }, // 明道云
  { url: "https://www.jiandaoyun.com/", from: "project-and-dev-management", to: "low-code-builder" }, // 简道云
  { url: "https://www.adalo.com", from: "prototyping-and-collab", to: "low-code-builder" }, // Adalo
  { url: "https://www.canva.cn/", from: "prototyping-and-collab", to: "online-design-tools" }, // Canva 可画
  { url: "https://www.specifyapp.com/", from: "prototyping-and-collab", to: "design-systems" }, // Specify
  { url: "https://styledictionary.com/", from: "prototyping-and-collab", to: "design-systems" }, // Style Dictionary
  { url: "https://www.supernova.io/", from: "prototyping-and-collab", to: "design-systems" }, // Supernova
  { url: "https://tokens.studio/", from: "prototyping-and-collab", to: "design-systems" }, // Tokens Studio
  { url: "https://frontendmasters.com/", from: "qa-communities", to: "online-courses" }, // Frontend Masters
  { url: "https://www.ruankao.org.cn/", from: "question-banks", to: "certifications" }, // 全国计算机等级考试 NCRE / 软考网
  { url: "https://www.animenewsnetwork.com/encyclopedia/", from: "ratings-and-reviews", to: "anime-and-fandom" }, // Anime News Network (ANN Encyclopedia & Ratings)
  { url: "https://www.ssrn.com/", from: "research-and-reports", to: "open-access" }, // SSRN
  { url: "https://www.cs.com.cn/", from: "research-and-reports", to: "finance-news" }, // 中国证券报
  { url: "https://www.hexun.com/", from: "research-and-reports", to: "finance-news" }, // 和讯网
  { url: "https://www.jrj.com.cn/", from: "research-and-reports", to: "finance-news" }, // 金融界
  { url: "https://www.iyiou.com/", from: "salary-insights", to: "niche-industry-news" }, // 亿欧
  { url: "https://www.qianzhan.com/", from: "salary-insights", to: "research-and-reports" }, // 前瞻产业研究院
  { url: "https://www.chyxx.com/", from: "salary-insights", to: "research-and-reports" }, // 智研咨询
  { url: "https://apod.nasa.gov/apod/astropix.html", from: "school-subjects", to: "popular-science" }, // APOD 每日一天文图
  { url: "https://www.biorxiv.org/", from: "school-subjects", to: "open-access" }, // bioRxiv
  { url: "https://www.cell.com/", from: "school-subjects", to: "literature-search" }, // Cell
  { url: "https://in-the-sky.org/", from: "school-subjects", to: "popular-science" }, // In-The-Sky
  { url: "https://www.medrxiv.org/", from: "school-subjects", to: "open-access" }, // medRxiv
  { url: "https://www.nasa.gov/", from: "school-subjects", to: "popular-science" }, // NASA
  { url: "https://science.nasa.gov/solar-system/", from: "school-subjects", to: "popular-science" }, // NASA 太阳系探索
  { url: "https://skyandtelescope.org/", from: "school-subjects", to: "popular-science" }, // Sky & Telescope
  { url: "https://www.who.int/", from: "school-subjects", to: "healthcare" }, // 世界卫生组织
  { url: "https://www.jyeoo.com", from: "school-subjects", to: "question-banks" }, // 菁优网
  { url: "https://amymind.com/", from: "screenshots-and-pdf", to: "mindmaps-and-boards" }, // AmyMind
  { url: "https://www.chatba.com/", from: "screenshots-and-pdf", to: "ai-writing-office" }, // ChatBA
  { url: "https://obsproject.com/", from: "screenshots-and-pdf", to: "live-streaming-ops" }, // OBS Studio
  { url: "https://www.dongchedi.com/usedcar", from: "secondhand-market", to: "car-and-driving" }, // 懂车帝二手车
  { url: "https://www.che168.com", from: "secondhand-market", to: "car-and-driving" }, // 车168
  { url: "https://www.chinawealth.com.cn/", from: "securities-and-quotes", to: "funds-and-wealth" }, // 中国理财网
  { url: "https://www.crazyegg.com/", from: "seo-and-growth", to: "product-analytics" }, // Crazy Egg
  { url: "https://www.fullstory.com/", from: "seo-and-growth", to: "product-analytics" }, // FullStory
  { url: "https://clarity.microsoft.com/", from: "seo-and-growth", to: "product-analytics" }, // Microsoft Clarity
  { url: "https://www.smartlook.com/", from: "seo-and-growth", to: "product-analytics" }, // Smartlook
  { url: "https://neon.tech/docs/ai/mcp", from: "serverless-and-events", to: "databases-and-storage" }, // Neon Serverless Postgres
  { url: "https://render.com/", from: "serverless-and-events", to: "cloud-and-iac" }, // Render
  { url: "https://upstash.com/docs/redis/overall/getstarted", from: "serverless-and-events", to: "databases-and-storage" }, // Upstash Redis 入门
  { url: "https://open.youku.com/", from: "short-drama-platform", to: "short-drama-distribute" }, // 优酷内容开放平台·短剧
  { url: "https://mp.iqiyi.com/", from: "short-drama-platform", to: "short-drama-distribute" }, // 爱奇艺内容合作·微短剧
  { url: "https://cc.oceanengine.com/", from: "short-video", to: "social-and-growth-ops" }, // 字节跳动巨量创意（短视频创意灵感库）
  { url: "https://school.jinritemai.com/", from: "short-video", to: "monetization-and-mcn" }, // 抖音电商学习中心（短视频带货与创作官方课堂）
  { url: "https://www.ixigua.com", from: "short-video", to: "long-video" }, // 西瓜视频
  { url: "https://weixin.qq.com/", from: "social-and-dating", to: "instant-messaging" }, // 微信
  { url: "https://www.jianshu.com/", from: "social-and-dating", to: "creator-community" }, // 简书
  { url: "https://www.feedly.com/", from: "social-and-growth-ops", to: "news-aggregators" }, // Feedly
  { url: "https://www.framer.com/ai/", from: "social-and-growth-ops", to: "landing-page-builder" }, // Framer AI
  { url: "https://www.logoai.com/", from: "social-and-growth-ops", to: "brand-and-identity" }, // Logoai
  { url: "https://looka.com/", from: "social-and-growth-ops", to: "brand-and-identity" }, // Looka
  { url: "https://designer.microsoft.com/", from: "social-and-growth-ops", to: "online-design-tools" }, // Microsoft Designer
  { url: "https://pictographic.ai/", from: "social-and-growth-ops", to: "online-design-tools" }, // Pictographic
  { url: "https://seede.ai/", from: "social-and-growth-ops", to: "online-design-tools" }, // Seede AI
  { url: "https://vizcom.com/", from: "social-and-growth-ops", to: "online-design-tools" }, // Vizcom
  { url: "https://wegic.ai/zh-cn", from: "social-and-growth-ops", to: "landing-page-builder" }, // Wegic
  { url: "https://www.miaoyaai.cn/", from: "social-and-growth-ops", to: "online-design-tools" }, // 妙呀
  { url: "https://www.xmyeditor.com", from: "social-and-growth-ops", to: "writing-and-layout" }, // 小墨鹰编辑器 (原小蚂蚁编辑器)
  { url: "https://www.yiketu.com/", from: "social-and-growth-ops", to: "online-design-tools" }, // 易可图
  { url: "https://zhihui.qq.com/iframeDemo", from: "social-and-growth-ops", to: "online-design-tools" }, // 智绘设计
  { url: "https://www.isheji.com/", from: "social-and-growth-ops", to: "online-design-tools" }, // 爱设计
  { url: "https://www.meijian.com/", from: "social-and-growth-ops", to: "online-design-tools" }, // 美间AI
  { url: "https://ling.jd.com/", from: "social-and-growth-ops", to: "online-design-tools" }, // 羚珑
  { url: "https://www.chanmama.com", from: "social-and-growth-ops", to: "trend-topics" }, // 蝉妈妈
  { url: "https://www.kujiale.com/", from: "social-and-growth-ops", to: "digital-and-home" }, // 酷家乐
  { url: "https://www.opendoodles.com", from: "stock-media", to: "ui-assets" }, // Open Doodles
  { url: "https://www.framer.com", from: "store-building", to: "landing-page-builder" }, // Framer
  { url: "https://webflow.com/", from: "store-building", to: "landing-page-builder" }, // Webflow
  { url: "https://abema.tv/", from: "subtitle-communities", to: "overseas-streaming" }, // ABEMA
  { url: "https://www.acfun.cn/", from: "subtitle-communities", to: "long-video" }, // AcFun
  { url: "https://tver.jp/", from: "subtitle-communities", to: "overseas-streaming" }, // TVer
  { url: "https://www.nicovideo.jp/", from: "subtitle-communities", to: "overseas-streaming" }, // ニコニコ動画
  { url: "https://www.315online.com/", from: "tax-and-invoicing", to: "market-regulation" }, // 中国质量万里行
  { url: "https://www.cqn.com.cn/", from: "tax-and-invoicing", to: "market-regulation" }, // 中国质量新闻网
  { url: "https://www.51cto.com/", from: "tech-hiring", to: "programming-learning" }, // 51CTO
  { url: "https://www.teamblind.com/", from: "tech-hiring", to: "professional-networking" }, // Blind
  { url: "https://flowcv.com/", from: "tech-hiring", to: "resume-tools" }, // FlowCV
  { url: "https://www.indeed.com/", from: "tech-hiring", to: "general-job-boards" }, // Indeed
  { url: "https://www.levels.fyi/", from: "tech-hiring", to: "salary-insights" }, // Levels.fyi
  { url: "https://rxresume.org/", from: "tech-hiring", to: "resume-tools" }, // Reactive Resume
  { url: "https://developer.huaweicloud.com/", from: "tech-hiring", to: "qa-communities" }, // 华为云开发者社区
  { url: "https://www.cnblogs.com/", from: "tech-hiring", to: "qa-communities" }, // 博客园
  { url: "https://www.shixiseng.com/", from: "tech-hiring", to: "campus-and-internship" }, // 实习僧
  { url: "https://cloud.tencent.com/developer", from: "tech-hiring", to: "qa-communities" }, // 腾讯云开发者社区
  { url: "https://developer.aliyun.com/", from: "tech-hiring", to: "qa-communities" }, // 阿里云开发者社区
  { url: "https://jitter.video/", from: "three-d-and-ar", to: "motion-and-interaction" }, // Jitter
  { url: "https://lottiefiles.com/", from: "three-d-and-ar", to: "motion-and-interaction" }, // LottieFiles
  { url: "https://rive.app/", from: "three-d-and-ar", to: "motion-and-interaction" }, // Rive
  { url: "https://www.ke.com", from: "transit-and-mobility", to: "digital-and-home" }, // 贝壳找房
  { url: "https://www.lianjia.com", from: "transit-and-mobility", to: "digital-and-home" }, // 链家网
  { url: "https://analytics.google.com/", from: "trend-topics", to: "product-analytics" }, // Google Analytics
  { url: "https://www.aizhan.com/", from: "trend-topics", to: "seo-and-growth" }, // 爱站网
  { url: "https://tongji.baidu.com/", from: "trend-topics", to: "product-analytics" }, // 百度统计
  { url: "https://www.sensorsdata.cn/", from: "trend-topics", to: "product-analytics" }, // 神策数据
  { url: "https://www.chinaz.com/", from: "trend-topics", to: "seo-and-growth" }, // 站长之家
  { url: "https://elements.envato.com/", from: "ui-assets", to: "content-assets" }, // Envato Elements
  { url: "https://www.remove.bg/zh", from: "ui-assets", to: "ai-image-editing" }, // remove.bg
  { url: "https://www.smashingmagazine.com/category/ux", from: "user-research", to: "design-blogs" }, // Smashing Magazine (UX)
  { url: "https://www.paragraphai.com/", from: "vector-db-and-rag", to: "ai-writing-office" }, // ParagraphAI
  { url: "https://www.brieflyai.com/", from: "video-conferencing", to: "ai-audio-voice" }, // Briefly
  { url: "https://circleback.ai", from: "video-conferencing", to: "ai-audio-voice" }, // Circleback
  { url: "https://www.fathom.ai", from: "video-conferencing", to: "ai-audio-voice" }, // Fathom
  { url: "https://fireflies.ai/", from: "video-conferencing", to: "ai-audio-voice" }, // Fireflies.ai
  { url: "https://www.granola.ai", from: "video-conferencing", to: "ai-audio-voice" }, // Granola
  { url: "https://noty.ai/", from: "video-conferencing", to: "ai-audio-voice" }, // Noty.ai
  { url: "https://otter.ai/", from: "video-conferencing", to: "ai-audio-voice" }, // Otter.ai
  { url: "https://www.read.ai/zh", from: "video-conferencing", to: "ai-audio-voice" }, // Read AI
  { url: "https://riverside.fm/", from: "video-conferencing", to: "podcast-production" }, // Riverside
  { url: "https://tldv.io", from: "video-conferencing", to: "ai-audio-voice" }, // tl;dv
  { url: "https://tinrec.com/", from: "video-conferencing", to: "ai-audio-voice" }, // 秒听
  { url: "https://tingwu.aliyun.com", from: "video-conferencing", to: "ai-audio-voice" }, // 通义听悟 (阿里智能音视频纪要)
  { url: "https://www.feishu.cn/product/minutes", from: "video-conferencing", to: "ai-audio-voice" }, // 飞书妙记 (Lark Minutes)
  { url: "https://work.duiopen.com/", from: "video-conferencing", to: "ai-audio-voice" }, // 麦耳会记
  { url: "https://www.pcgeshi.com/", from: "video-editing", to: "desktop-utilities" }, // 格式工厂
  { url: "https://www.aigei.com/", from: "video-editing", to: "content-assets" }, // 爱给网
  { url: "https://www.ebrun.com/", from: "writing-and-layout", to: "niche-industry-news" }, // 亿邦动力
  { url: "https://www.adquan.com/", from: "writing-and-layout", to: "niche-industry-news" }, // 广告门
  { url: "https://www.feishu.cn/product/docs", from: "writing-and-layout", to: "online-docs" }, // 飞书文档
  { url: "https://www.madisonboom.com/", from: "writing-and-layout", to: "niche-industry-news" }, // 麦迪逊邦
  { url: "https://www.oceanbase.com/", from: "xinchuang-and-private-cloud", to: "databases-and-storage" }, // OceanBase
  { url: "https://www.opengauss.org/", from: "xinchuang-and-private-cloud", to: "databases-and-storage" }, // openGauss
  { url: "https://www.hiascend.com/", from: "xinchuang-and-private-cloud", to: "ai-hardware-and-embodied" }, // 华为昇腾计算 (Ascend)
  { url: "https://www.iluvatar.com/", from: "xinchuang-and-private-cloud", to: "ai-hardware-and-embodied" }, // 天数智芯 (Iluvatar)
  { url: "https://www.cambricon.com/", from: "xinchuang-and-private-cloud", to: "ai-hardware-and-embodied" }, // 寒武纪 (Cambricon)
  { url: "https://www.mthreads.com/", from: "xinchuang-and-private-cloud", to: "ai-hardware-and-embodied" }, // 摩尔线程 (Moore Threads)
];
