# 同行研究扩站三轮报告（2026-12-02）

William 令「继续研究同类型产品的网址，优化网站网址内容」。前两轮研究 ai-bot.cn + 11 个同行入库 203+263 站；本轮换新同行池与更深角度，继续找缺的优质站并优化内容。证据目录：`~/workspace/verify-logs/site-expand3-1202/`（research/verification/icons/live/scoring）。

## 1. 同行池与研究方法

三条研究线并行（只研究、不入库），产出报告与候选清单后由主线逐站核实：

- **线 A 中文通用导航**（`research/cn-nav-report.md`，140 候选）：114啦、搜狗网址导航、UC导航、毒霸网址大全、2345网址导航、hao123、360导航。候选池 418 站 → dedupe 缺站 218 → 精选 140。结构发现：本站 240 叶中没有房产专用叶、军事专用叶、邮箱专用叶，本轮候选暂归最近叶（房产→local-services、军事→niche-industry-news、邮箱→email-newsletter），建议分类深审评估是否单设叶。
- **线 B AI 目录深挖**（`research/ai-dir-report.md`，108 候选）：优设AI导航（AI星踪岛）、中文 AI 目录、Toolify/TAAFT/Futurepedia 未深挖分类（上一轮只筛头部，本轮按收藏榜深挖）。
- **线 C 海外起始页与垂直目录**（`research/overseas-vertical-report.md`，139 候选）：起始页 5（Symbaloo、Start.me、Protopage、Momentum、Infinity New Tab）、设计 4（优设导航、优设AI导航、站酷、Awwwards/Mobbin 对照）、开发者目录 3（Devresourc.es、free-for.dev、PublicAPIs.io）、SaaS 深层 3（AppSumo、Software Advice、Capterra）、学习目录 3（Class Central、MOOC List、Open Culture）。候选池 404 → 缺失 254 → 精选 139。
- **游戏储备启用**：扩站二轮 gaming-report 储备 9 站（Blacknut、Flax Engine、TrueAchievements、Koei Tecmo、Activision、Paradox Interactive、CrazyGames、StrategyWiki、Siliconera）本轮全部核实入选。

各同行的收录规模、分类法与缺位清单见三份研究报告（每同行逐节附实际抓取页面 URL 证据）。

## 2. 核实口径与结果

- 核实全部在电脑端直接 HTTP 执行（VM 出口代理对多站 CONNECT 超时）：浏览器 UA fetch 跟随重定向、标题/meta 提取（GBK 等 charset 解码）、停放嫌疑启发、图标探针（页面 icon 链接 + 常见 favicon 路径 + 注册域根，记录格式与尺寸评分）。机器人墙站（403/429 + Cloudflare/Vercel 挑战标题）确证存活；失败站多通道复测（curl 默认/http1.1/http 变体/-k 身份核对、搜索索引证据）。
- 查重：siteDedupeKey 同口径（主机+路径归一化）对实况 6,385 站过滤，批内去重，同主机不同产品逐站人工裁决。
- 红线剔除并登记理由（`verification/*-excluded.json`）：降重/降AI/实时面试作弊、成人向、停放/售卖域名、页游充值、博彩一律不收。本轮典型剔除：Creatie（creatie.ai 域名在售）、火山写作（writingo.net 已关停并入豆包）、Gemini Code Assist（官方停用个人版）、Ke.Design（design.ke.com 404 且无新址）、Windsurf（与 live Devin Desktop 重复）、微医 guahao.com（live 已有 weiyi.com）、百度AI探索版（与 live 文心一言同产品面）、Microsoft To Do（live 已有 todo.microsoft.com）、MiniMax 开放平台/Agent（live 已有 MiniMax/Mavis）、秘塔AI翻译（law.metaso.cn 定性不符）、Tabby（已转型 ML 可观测）、Dia（live 已有）、余额宝（PC 入口下线）、花旗中国（个人业务退出）。
- 改址/更名处置：Parabola→Prowork、Riffusion→Flow Music、Unscreen→Canva 视频去背景、优优教程网→AI星踪岛（uiiiuiii.com 宣告迁站，aixzd.com 探针 200 标题确证后改名改址入库）、Wondrium（原 Great Courses Plus）、LTX Studio、Kilo Code→kilo.ai、Vercel AI SDK→ai-sdk.dev、天涯社区→tianya.net（2026-06-01 以新域恢复）、新浪房产→乐居（house.sina.com.cn 不可达，业务现由乐居运营）、周大福→chowtaifook.com、中国银联→cn.unionpay.com、腾讯动漫→ac.qq.com 等按落地官方域入库。改址线索 24 条见线 C 报告第七节；live 存量 Dia 条目 URL 为 Notion 提示页、diabrowser.com 在电脑网络不可达，登记数据质量口径处置（本轮未改 live 存量 URL）。
- A 批 38 站待复测最终定性（`verification/c3-retest-out.json` + 搜索证据）：31 站确证保留（含 WAF 400/403 墙确证 9 站、http 入口确证 5 站、搜索证据确证 MBA中国网/太平洋时尚网/军事博物馆），7 站剔除并登记（搜狗地图 2022-05-15 下线并入腾讯地图、360doc 个人图书馆 2026-05-01 停服、慧聪网 2022 停运且 ICP 注销、九酷音乐 404、童程在线证书过期+502、NBA中国 china.nba.cn 全路径 404、违章查询网全通道不可达且第三方可信度低）。
- 入库前复导出查重（`live/sites-preingest.json`，6,385 站）发现 13 站落地 URL 与实况已收录键冲突（Paperform、Timely、Mureka、Kilo Code、WellSaid、Prowork、Flow Music、小云雀、模力方舟、无问芯穹、Vercel AI SDK、MBA智库、腾讯动漫——核实阶段按候选 URL 查重、改址后落地 URL 未复查重所致），剔除防重复并登记（`verification/c2-excluded.json`）；终稿 348 站（c2 227 + c3 121，跨 109 叶），简介全自写。

## 3. 入库

- 快照：`data/backups/pre-site-expand3-1202.db`（电脑实况树内，139,063,296 B，sha256 `e044ddb518b1f8fffe72046891f913afaf975c8203a3dbd142ff377950a468a5`，VACUUM INTO 在 API 运行中生成）。
- `POST /api/sites/batch` 两批（200+148）：**created=348、duplicates=0、categoryDegraded=0**（`live/ingest-result.json`）。
- 站总数 6,385 → 6,733（增量恰为本轮 348）；broken 351、pending 1、trashed 299 入库前后不变；navSnapshot 2405267 → 2405909。
- 逐站回读（限速重跑，首轮 429 限流非数据错误）：348/348 站存在且分类与目标叶一致，iconKey 回填 294/294（`live/readback2-result.json`）。

回滚路径：快照 `data/backups/pre-site-expand3-1202.db`（电脑实况树内）；回滚 = 停 API → 用快照覆盖 `data/navhub.db` → 重启 API → health 核对站总数回到入库前 6,385。

## 4. 图标本地化

取各站自身 favicon（探针择优：SVG 与大尺寸优先），下载后转 PNG（≤128px）或保留 SVG，落 `apps/web-overlay/public/brand-icons/` 并同步电脑实况树，PATCH iconKey 回填。三轮抓取（fetch 探针 → curl -k → curl http/TLS 降级/Googlebot UA/manifest 图标）：**299/348 本地化成功**（含迟到补回 5 站）；49 站三轮均取不到（403 墙/TLS 握手失败/无 favicon，如 Capterra、Software Advice、中央气象台、军事博物馆），登记字母兜底清单 `icons/icon-missing.json`，交图标深挖线续攻。

## 5. 知名度打分

沿用既定方法（Tranco/Majestic/Umbrella/CrUX/Common Crawl 合成 composite，`06_score_any.py`，零估算）：CC 证据对本轮 348 站流式重扫 cc-main-2026-sep-oct-nov（domain 313/315、host 357/359 命中）并入 cc_extract（+293 行）。证据覆盖 334/348（96.0%）；14 站无公开排名证据按口径 0 分+标记（PublicAPIs.io、devChallenges、Devresourc.es、Slidely AI、DevUI、NaturalReader、PixTV、KDesign、解放军画报、CFA考试网、无忧留学、题库网、建造网、自考考试院）。

popularity 在实况现行 .7（2026-12-02.7，6,410 条）上递增为 **2026-12-03.8**（6,780 条 = 旧 6,410 + 新 348 + 种子补分 22；种子补分系扩站二轮种子同步新增的 22 个 nav- id 此前无分数，本轮同法补齐）。全量复算（`scoring/recompute-check.json`）：旧 6,410 条分数/来源/tier **0 变化、0 删除**；新 348 站与打分表逐一一致；pin 20 个 id 不变（说明文字恢复 .7 原文案，entries 与生成器输出逐字节一致）。回填：`popularity-backfill-main.ts` changed=398（348 新站 + 50 存量列补齐到文件值）、category-sort changed=40，两项重放均 changed=0；未匹配 47 = .7 残留 25 + 种子 id 22（与预期一致）。与数据质量整合线 .8 的合并关系：整合线 .8 尚未落地，本版先行占用 .8；整合线的 7 项登记修正（ACE-Step 折扣、5 站 URL 迁移重算、国考局 tier）与 25 条回收站移除请在其上递增 .9 合并。

## 6. 分类头部缺位补强（内容优化面）

本轮优先补头部缺位：browser-and-pwa（起始页/新标签页整组缺位，+10）、crm-and-enterprise-management（+16，含 Workday/BambooHR/Gusto/Rippling/Sierra 等头部）、online-courses/open-courses（Class Central、Open Culture、Stanford Online、OpenLearn 等）、design-systems（KDesign/Zan/DevUI/支付宝设计社区等国内大厂设计系统）、kids-and-hobbies（ABCya/Prodigy/TypingClub 等）、language-learning（italki/Preply/Cambly/Memrise）、question-banks（万题库/题库网/出卷网/高顿题库）、email-newsletter（163/126/139/新浪/阿里邮箱整组）、banking（汇丰中国外资行）、agents-and-automation 与 mcp-ecosystem（腾讯元器、Skills.sh、ClawHub 等新生态头部）。

## 7. 门禁与验收

- `pnpm mirror:web` exit 0（写入 303 个文件）；前端 tsc（`node scripts/check-frontend-typecheck.mjs`）**0 错**；`pnpm typecheck` **5/5 通过**（24.6s）；定向 vitest 全绿：site-batch-dedupe + nav-icons + iconbatch-2122 = 36/36，site-favicon-gradient/dark-tile + seed-dedupe = 34/34，ranking-nan-guard/profile + adaptive-ranking-coldstart = 37/37。
- :3005 截图验收（`live/e3-shots/`，首页 + 9 分类页）：新站按 pin→分数序展示、图标真实加载（browser-and-pwa 27/27、crm 14/14、online-courses 40/40、design-systems 22/22、kids-and-hobbies 20/20、mcp-ecosystem 34/34、email-newsletter 22/22、game-platforms 34/36、agents-and-automation 49/59，未加载项为字母兜底站）。
- 注：vendor-web 上游 tarball 解包被执行风险检查拦截，本轮门禁在 mirror:web 镜像树上跑，CI 自行 vendor；本地钩子因沙箱 core.hooksPath=/dev/null 不运行，钩子类测试以 CI 为准。
- 分支 `feat/site-expand3-1202` 堆叠 `feat/site-expand2-1202`（PR #296）之上推送，ls-remote 回读一致（head SHA 见 PR 正文）。

## 8. PR 前对齐核验（2026-12-05）

建 PR 前按 RESUME 清单对 348 站逐项复核（证据：`~/workspace/verify-logs/site-expand3-1202/live/recheck-1205/audit-1204snapshot.json`，基线为 2026-12-04 实况导出 6,677 站；2026-12-05 10:20 电脑 health 站总数仍 6,677），并与 #298（分类树）、#299（数据质量整合 .9）、#300/#301（图标深挖/仓库同步）对齐：

- **去重**：canonicalizeUrl 口径下 348 站批内无重复；与全站比对发现 1 处真重复——腾讯 Ardot（本轮 `091e42cb`，ardot.tencent.com，分数 24.73）与种子站 Ardot（`nav-4c3a76821394`，分数 0）。成因不在本轮：入库前种子站 URL 为 ardot.ai，本轮按 ardot.tencent.com 查重无冲突；其后 #299 整合把种子站 URL 迁移到 ardot.tencent.com 才撞键。处置登记：按数据质量去重流程合并，保留腾讯 Ardot（自写简介 + 本轮图标），种子站条目退役；合并前 .9 中两条 entries 并存（种子站 0 分）。同主机不同产品 6 组逐站裁决保留：Unscreen（Canva 去背景功能页）vs Canva 主站、Semrush Academy vs SEMrush、百度千帆 vs Sugar BI/智能云一念、腾讯教育/娱乐/汽车三频道 vs 腾讯新闻主站。
- **分类**：348 站跨 106 叶，实况 categoryId 与入库目标逐站一致（categoryDegraded=0 复核成立）；#298 四新叶已被本轮使用（ai-ppt 3、mcp-ecosystem 4、crm-and-enterprise-management 16、home-media-and-self-hosted 0）。3 个实况独有叶（ai-music-generation 2、local-services 3、whiteboards-and-diagrams 1）为 #298 报告 §5 已登记的既有差异，非本轮引入。1 处漂移登记：Dora AI 入库为 low-code-builder（无代码 AI 建站，简介与功能相符），实况现为 ai-image-generation，建议分类复核时恢复 low-code-builder。
- **简介与标题**：348 站实况 description 与 `final-selected.json` 自写简介逐字一致（漂移 0），title 与选定名一致，URL canonical 一致。
- **图标**：本轮分支原缺 49 站图标文件（字母兜底登记），已按实况 iconKey 从整合版补齐（#302 图标攻坚二轮 43、#300 图标深挖 3、#313 图标清零 3，字节与 main 一致）；`news-qq-com.png`（腾讯教育/娱乐/汽车共用）对齐 #300/main 版；删除 8 个孤儿图标（ai-sdk-dev、flowmusic-app、infinigence-ai-com、kilo-ai、mureka-cn、timely-com、wellsaid-io、xiaoyunque-com，系入库前剔除的 13 站重复候选图标，实况无站引用）。对齐后 348/348 站图标文件齐全（346 个唯一文件：news-qq 三站共用、cloud-baidu-com 为基线既有），字母兜底 0，体积门禁内（PNG ≤120KB、SVG ≤50KB）。
- **popularity**：分支 .8（6,780 条）整体对齐 #299 整合版 **.9**（`2026-12-03.9`，6,689 条，blob 与 #299/main 逐字节一致）。348 站分数/tier/source 在 .9 中与本轮打分表实质一致（仅 URL 尾斜杠归一）；.9 相对 .8 的其余差异（补证 50、7 项修正、URL 迁移重算、回收站移除、pin ID 重映射）为整合线成果，本分支不带回 .8 旧值。PR 正文以 .9 为准。
- **存活**：2026-12-05 电脑侧三轮复测（node fetch → curl.exe → 公共 DNS + --resolve，证据 `live/recheck-1205/liveness-final.json`）：348 站中 340 站当日确证存活（直达 200/202/302/405 共 257、机器人墙 403/429 共 38、curl 复测确证 36、降级通道有响应 9），无停放/出售标题，无死站确证。8 站因电脑 DNS 超时与 fake-IP（198.20.x）降级未能直连确证：腾讯智影、军事博物馆经当日公开证据佐证存活（腾讯智影近 3 日评测更新、军博官网现行收录）；其余 6 站（自考考试院、MBA中国网、朝鲜日报中文网、中国基金网、搜狐读书、搜狐女人）2026-12-02 入库复测均为存活，登记待巡检补测，不作死站处理（自考考试院另注：非官方考试院站点，建议数据质量复核命名）。入库核实（2026-12-02）348 站全定性存活（200 共 263、机器人墙确证 40、复测确证 30、其余多通道确证）；2026-12-04 巡检快照：47 站 health ok、10 站 BOT_BLOCKED、3 站抓取失败、288 站巡检未覆盖——本次复测已覆盖该 288+3。
- **门禁（对齐后实跑）**：`pnpm mirror:web` exit 0；前端 tsc（官方脚本）0 错；`pnpm typecheck` 5/5；定向 vitest 128/128（site-batch-dedupe、seed-dedupe、site-duplicates、category-registry、ranking-nan-guard、ranking-profile、nav-icons、iconbatch-2122、adaptive-ranking-coldstart、site-favicon-gradient、site-favicon-dark-tile）。
