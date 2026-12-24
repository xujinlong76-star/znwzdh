# 战略研发轮次10（2026-12-16）Perplexity 类 AI 答案入口 × 截流与 GEO；tool-facts 扩容第一批

## 状态实测与遗留清理
远程 main 起始 19ea26362、打开 PR 29 个（维护线 #785–#793 集中涌入）。先清遗留：轮次8 PR #784 全绿（26 success/1 skipped）串行合入，main→709634805f5b。轮次9 PR #786 三红同根：EVENT_KINDS 新增 ai_find_query 未更新契约钉测试（telemetry-contract 精确白名单），覆盖率红为同根连带（阈值本身达标）；本轮补钉（9b9cdb8）后文件索引漂移再红，重生成索引推送，CI 重跑中。本地克隆 3 个生成目录脏文件为既有无关改动，未卷入；本轮代码在干净 worktree（origin/main）实施。

## 多线程分线（4 线并行 + 主线串行合入）
- A 同行功能线：Perplexity/ChatGPT Search/秘塔/夸克答案呈现字段核查。
- B 流量与 SEO/GEO 线：Perplexity 流量结构、AI 引荐量级、零点击、中文选型词快照。
- C 知识线：GEO 官方口径（Google/Perplexity/OpenAI 爬虫）、引用机制证据分级与反证、AI 答案准确率。
- D 我方现状线：robots/llms/JSON-LD/SSR/sitemap/tool-facts 覆盖实测、候选排序。
- 主线：价值门、切片实现、报告台账同步。合入串行因 #786 台账/索引文件与本轮同步相撞，须等其合入或明确卡点。

## 知识掌握（知识门：过，限本轮决策）
GEO 不是独立标记术：Google 官方（2026-12-02 更新版）明示 AI 功能根植核心排名+RAG，不需要 llms.txt、特殊 schema、人工切块；PerplexityBot/OAI-SearchBot 与训练爬虫（GPTBot/Google-Extended）相互独立，放行搜索型即可。引用机制证据：位置/检索排名效应远大于文案改写（C-SEO Bench NeurIPS 2025，多数改写无显著增益、加统计 19/24 设置显著降名次）；未被引 65.5% 是语义不对齐（缺所问事实/日期/地区，Tian 等 2026），补齐缺口引用率 +22.94pp（实验室）；llms.txt 与被引用无相关（SE Ranking 近30万域、SISTRIX、Ahrefs 日志 97% 零请求）。AI 答案时效事实重灾区：Tow Center 2025-03 八家 >60% 答错来源、Perplexity 最好仍错 37%；价格类错误率最高（厂商 opt-in 数据，单来源方向证据）。未掌握：百度/豆包/夸克 App 内引用口径与官方爬虫政策、中文 AI 答案引用结构、我方被引基线（无站长数据，用户事项）。

## 对比三栏（Perplexity 类 AI 答案入口）
- 对方强：意图理解+追问澄清、跨源综合速度、编号引用可溯源、Perplexity 已弃广告靠订阅（不卖排名，推荐更可信、截流更彻底）；入口心智在目录之前（浏览器/移动语音/默认位）。购物卡证明决策点正搬进答案里。
- 对方弱：无结构化事实层——免费额度、地区可用性、商用授权、核验日期四字段全缺，散文式综合靠当次检索、会漂移过期；引用≠正确（最好者 37% 来源错误）；Perplexity 大陆不可直连、无本地支付、中国非主场（网页月访估算 0.8–1.5 亿且份额跌至 AI 网页流量约 0.8%，九成靠品牌习惯）；秘塔/夸克中文好但工具档案深度同为零；答案不可筛选/收藏成工作流。
- 我方差：GEO 底座已齐（robots `*` 全放行含 AI 搜索爬虫、详情 SSR 预载、Breadcrumb/FAQ LD、成熟 sitemap），缺的是可引用事实本身——tool-facts 仅 3 种子、详情页无工具实体 LD、筛选谓词零生产消费。中文真截流方是平台 AI（豆包月活 3.82 亿 QuestMobile 2026-06、夸克/百度/微信），非 Perplexity；AI 引荐单站普遍 <1% 流量（Ahrefs 74,752 站 AI 占 0.28%），GEO 是高意图小水流+防截流，不是增长引擎。零点击使信息型清单点击腰斩（Pew 8% vs 15%、Ahrefs 首位 CTR -58%），但带约束选型对照表仍赢中文前排（「Midjourney平替 国内可用 免费」快照 2026-12-16，目录对照页占首位，同行已在做、窗口收窄）。

## 价值深研与反证
候选一「做 llms.txt/显式 AI 爬虫规则/SoftwareApplication LD 抢 GEO」：反证压倒——官方明说不用、实测无相关、robots 已全放行无功能增益、无真实评分硬上 LD 违红线。候选二「自建 AI 答案/通用聊天」：战略明确不做，且与平台 AI 正面撞、零壁垒。候选三「tool-facts 扩容」：解决谁的问题——中文创作者选型时「能不能用/够不够/值不值/新不新」四问，AI 答案与同行目录都答不好，我方决策卡+FAQ 已接线（#784 合入）但覆盖仅 3；语义补齐是引用机制中证据最强的增益项；纯数据+测试、低风险可逆；反证与约束：27 条待入记录含冲突/摘要来源/全 pending（ElevenLabs 全待核验、Premiere 价格摘要来源、Runway/Luma/Pika 口径冲突），整表照抄会把错误放大进 AI 引用、信任损失更大——故分批、只入干净子集、冲突字段降 pending。停损：扩容后 30 天看决策卡核验区曝光/出站与 ai-find 漏斗（#786 合入后有分母），无信号则先修入口曝光不继续堆覆盖；字段过期（30 天 TTL）未复核自动 stale 降级，不冒充新鲜。
三方案：不做（事实层停在 3、承诺落空）/ 改进现有（分批扩容+冲突降级，本轮）/ 新建（GEO 技巧包或 AI 答案产品，证据与定位双否）。决策：tool-facts 扩容第一批**立即开发**；llms.txt 作为 GEO 手段、robots 显式规则、详情页 SoftwareApplication/Offer LD、自建 AI 答案**明确不做**；筛选谓词接线**延后观察**（触发=覆盖达头部量级+软筛选方案过门，禁止拿 9 条覆盖硬过滤数千站点）；中文平台 AI 引用实测（豆包/夸克 App 内）列下一轮候选。

## 落地切片（本轮）
- `packages/core/src/tool-facts.ts` 新增 6 条：Pictory、InVideo、Captions、Descript、Pika、D-ID（key 与 pricing-overrides 同键法，均已在目录键空间）；覆盖 3→9。只转录 2026-12-16 官网核验原文可证字段（verify-a/c），每字段带 sourceUrl/sourceType/verifiedAt 与价格 basis 口径（年付折月/促销/币种地区明示）。
- 冲突降级：Captions 免费额度与水印（官网两处冲突）、D-ID 试用额度与起步价（定价页未呈现）降 pending 并注明；六条 cnAvailability 全 pending（官网未点名不推断直连）。
- 测试：计数钉 3→9，新增 key 唯一/冲突 pending/地区不冒充断言；本地 vitest 9/9、validate 全量 9 条 ok（Pictory 达 deep 级）。
- 未做：其余 21 条待逐批入表（国产组 verify-b 与冲突条目复核后）；筛选谓词不接线。

## 下一轮候选
tool-facts 第二批（verify-b 国产 10 款干净子集+HeyGen/Submagic/Kapwing 键空间核对）；场景工作流/模板平台轮换补研（台账待研）；中文平台 AI（豆包/夸克）App 内引用实测；纠错回告闭环。复查 2027-01-16（本批字段 TTL 到期前复核、ai-find 漏斗首月读数、Perplexity 份额与中文选型词占位变化）。
