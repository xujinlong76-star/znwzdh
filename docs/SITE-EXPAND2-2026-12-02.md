# 同行扩站二轮（2026-12-02）

在一轮扩站（203 站入库、站总数 6,149）基础上再深挖一轮：金融财经与游戏电竞垂直深挖、9 个单薄叶分类补强、通用工具池二轮筛选。实况站总数 6,149 → 6,410（入库前并行数据质量线回收站 2 站，基线 6,147 + 本轮 263）。

## 研究与候选

三条研究线并行产出候选 279 个（金融 89、游戏 80、通用+薄弱叶 110），每站官网经搜索确证：

- 金融：对照 hao123/360 金融名录、各行业协会会员名单与国际头部名单，补券商（申万宏源/方正/国信等）、基金公司（富国/博时/汇添富等）、银行（网商/微众/北京/江苏等）、保险、财经媒体国际头部（Bloomberg/FT/WSJ/CNBC 等）。红线不收荐股/配资/贷款中介/零售外汇经纪商。
- 游戏：补国内厂商官网（完美世界/盛趣/巨人/游族/吉比特/叠纸/库洛等）、国际大厂（Bandai Namco/Square Enix/Capcom/SEGA/FromSoftware/Rockstar 等）、电竞赛事与数据（电竞世界杯/PUBG Esports/ALGS/Oracle's Elixir/gol.gg）、攻略数据（Metacritic/MobyGames/PCGamingWiki 等）。不收页游充值推广、外挂私服、账号交易。
- 通用与薄弱叶：11 个薄弱叶全部补到 ≥9 站（分发与变现 4→11、专业设计软件 5→14、独立站建站 5→13、美食与餐饮 5→14、任务管理与待办 5→12、通用搜索 6→14、跨境卖家 6→15、本地生活服务 6→10、网文阅读 8→16、畅看短剧 6→9、短剧平台 8→11）；另从 TAAFT/Toolify/AlternativeTo 高分段筛 35 个工具站。

## 核实与打分

- 279 候选经 siteDedupeKey 与实况查重：12 个与实况重复剔除（Metacritic/Blender 等已在库）。
- 267 站电脑端直接 HTTP 核实（状态码+最终落地 URL+标题/meta+停放嫌疑+图标发现）：225 站 200；失败 39 站多通道复测（Node 重试、curl.exe、文本抓取）——机器人墙站（Bloomberg/FT/WSJ/Cloudflare 系）以 403+真实标题/图标确证存活收录；江苏银行 412 WAF、GameLook 502+favicon 200 按存活收录。停放嫌疑 6 站经标题核对全为误判（国家开发银行/MarketWatch 等）。
- 最终剔除 4 站：Lazada 卖家中心（多通道不可达；Lazada 主站已在库）、淘宝闪购/Dia/Gemini Notebook（最终落地与实况重复）。
- 知名度按既有方法论（06_score_any.py，Tranco/Majestic/Umbrella/CrUX/CommonCrawl 合成）：266 站打分，94.7% 有公开排名证据；17 站 0 分 + `no_public_rank_evidence` 标注（工银瑞信新域名、网联清算、上海数据交易所等）。
- 图标取站点自身 favicon/apple-touch-icon：232 站本地化（≤128px PNG 或安全 SVG），31 站多通道抓取仍无可用官方图标，保留字母徽标兜底并登记清单。

## 落库

- 入库前整库快照 `data/backups/pre-site-expand2-1202.db`（VACUUM INTO，sha256 d025913d…；回滚：停服务后 `copy /Y data\backups\pre-site-expand2-1202.db data\navhub.db` 再重启）。
- 经 `POST /api/sites/batch` 正规入库 263 created、0 duplicates、0 categoryDegraded（去重守卫生效）；站总数 6,147→6,410，navSnapshot 2349069→2356242。
- popularity .6→.7（6,410 条）：新增 263 条回填（changed=263），同步移除并行线已回收站 2 站条目；回滚快照 `data/popularity-rollback-2026-12-02.7.json`（证据目录）。
- 图标文件拷入实况 `apps/web/public/brand-icons/` 并回填 icon_key 232 条；与现图同名 4 处（apple/discord/etsy 字节一致、adobe 保留现图）。
- 抽查 10 个分类页 + 首页截图（银行 34 站、游戏平台 52 站、Rockstar/北京银行等新站位置按 pin→分数、图标真实显示），全部 200。

## 已知事项

- 金融/游戏根分类页实测可开（200）：根页门槛按子树聚合，两根子树均远超 5 站；本轮补强的是叶内质量与头部覆盖。
- 31 站无官方图标清单见证据目录 `icons/no-icon.json`（多为 Cloudflare 墙后的游戏媒体与部分银行/交易所站）。
- 游戏研究储备 9 站（Koei Tecmo/Activision/Paradox 等已确证超上限）留待下轮。
- 旁注：实况 DramaBox 用 dramaboxdb.com（数据域名），建议改规范为 dramabox.com；实况「红果短剧 hongguoduanju.com」未见字节官方背书，建议复核（本轮未动）。
