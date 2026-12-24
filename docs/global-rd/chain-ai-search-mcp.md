# B线 功能清单与全链路（全球研发第一阶段认知工程）

> 基线：`origin/main` = `99f86ad48e16daab112792909302aabdb664d995`（2026-12-17 18:05 CST 复测，`git fetch` 后 `git rev-parse origin/main`）；打开 PR 33（直连 helper `ghapi.py GET /repos/xujinlong76-star/znwzdh/pulls?state=open&per_page=100` 实测）。
> 证据方式：本地克隆 `~/workspace/znwzdh-dev-20261217` 只读；`git ls-tree -r origin/main`（11974 文件）+ `git archive origin/main` 快照到 /tmp 后 grep/脚本抽取；线上 curl 只读实测（2026-12-17 18:0x CST）。未跑全量测试（内存约束），测试状态以仓内测试文件计数+既有报告为据，不冒充本轮实跑。
> 线上：`https://58q8.com/api/health` 返回 build `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f` v1.5.0。注意：b3c421dc **不是 main 祖先**——与 main 的 merge-base 为 ae7a1c69，线上分支独有 182 提交、main 独有 169 提交（`git rev-list --count` 双向实测）。即线上是分叉的 live-sync 线，不是"main 的旧版本"；重部署前必须先裁决 182 个线上独有提交的去留，否则会丢线上改动。**main 全部功能均未部署**，下文"已部署"只指线上旧线同名功能可达。

## AI 链路

- **Embedding**：本地 @huggingface/transformers，默认 Xenova/bge-small-zh-v1.5、512 维、q8、cache ./data/models；worker 线程隔离+进程内回退（embedding.ts 628 行）。远程下载默认关（allowRemote=false，2026-12-14 安全收紧），显式开启需 https+主机白名单（hf-mirror.com/huggingface.co）+模型名校验；残留 DNS rebinding 无法在此层钉扎（注释明示）。无本地缓存→语义通道如实不可用并 degraded 标注。向量存 embeddings/plugin_embeddings/favorite_ask_embeddings，适配 sqlite-vec/pgvector/memory。
- **LLM**：无内置默认 provider；站方配置（admin/ai）+用户 BYOK（user_llm_configs），备用池≤3，密钥加密存（apiKeyEnc），baseUrl 写前 SSRF 校验（用户级禁私网）。llm-config 1193 行解析/缓存（密钥只进哈希），llm/client 645+http 421+stream 299+keypool 59。非流式超时透传修复在 #832 待合（此前 safeFetch 10s 硬截断）。
- **配额/计费**：llm-quota 预留-结算（llm_quota_reservations）、llm-usage 769 行用量+价格表 llm_model_prices、admin 可观测面板+日成本图。配额拒绝结构化返回，不冒充模型故障。
- **AI 应用面**：ai-find（场景展开）、ask（收藏问答）、ai-chat、copilot（grounding）、enrich（站点富化）、ai-plugin-auditor（插件审核，静态+LLM）、crawl moderation（AI 审核+金标评估）、submission 审核、video bili summary、scene generate、metadata 抓取。全部可选降级：无 LLM 时规则/空态/明确报错，FAKE sweep 后不冒充 AI。
- **降级原则**：capability 信息随响应返回（语义是否可用），不静默给更差结果（server.ts 设计原则）。

## 搜索链路

- 四路召回：exact / FTS（CJK 二元分词 fts_tokens，FTS5 或 PG FTS）/ pinyin（pinyin_full 全拼+pinyin_initials 首字母，写入期预计算）/ semantic（embedding 向量）；并行执行，RRF 融合（core/fusion.ts），coverage 乘子奖励多路共识。
- 查询理解：query-intent（意图/分面算子）、query-correction（词典纠错+拼音展示名+did-you-mean）、cjk 分词、pinyin 音节表、别名/同义词扩展（tag_aliases、category alt_labels）。
- 重排：个性化 rerank（画像只加分不扩召回）、CTR 先验（query_site_ctr，权重 0.5 限界）、trend_score/popularity_score/popularity_pin 浏览排序、featured。
- 严格闸：词法全无命中时语义独占结果过严格门，防弱语义污染；召回池按页放大封顶 500；truncated 如实标注不谎报终页；空查询=浏览模式不走 RRF。
- 评测：scripts/search-eval（eval:search）、core/search-eval、search-ctr-aggregate 任务；客户端另有 client-vector-search（浏览器端向量）。
- 性能风险：热榜聚合曾打满 API 致首页降级（#796 缓存修复待合）；搜索耗时分通道计量（ftsMs/pinyinMs/semanticMs）。

## 推荐链路

- 热度：events 聚合→visit_count/trend_score，recompute_rank 小时任务；get_trending=近7天点击+收藏−年龄惩罚。
- 相似/平替：similar-sites+hyperbolic 双曲距离+site_relations 图谱。
- 个性化：user_profiles 画像 rerank、favorites/search_history 信号。
- 算法储备：linucb.ts 568 行（上下文老虎机）、federated-recommendation 156 行、semantic-clustering、ctr-prior——仓内引用面窄（telemetry/stats/rank/context 提及），是否真实接通线上推荐位本轮未证实，列剩余队列，不宣称已上线。
- 场景推荐：24 编辑场景步骤展开+tool-facts 筛选（免费/商用/直连），AI 生成场景标注未审核。

## 采集治理链路

- 来源：crawl_sources 运营登记+来源解析器；视频侧 B站/YouTube/TED/Dailymotion 定向采集（BFF harvester）；热榜 7 源；drama 榜单/日历源。
- 队列：crawl_tasks+租约（NAVHUB_CRAWL_LEASE_MS）、host 间隔限速（crawl-rate-limit）、4 个 crawl 任务（sources/fetch/url-queue/moderate）。
- robots：robots-rules.ts 254 行，RFC9309 口径（4xx 无限制、5xx/网络跳过本轮、认 * 与 navhubbot 组、crawl-delay）；两套 robots 语义分叉待统一（fixall medium）；通配线性匹配防 ReDoS 修复 #834 待合。
- 去重：siteDedupeKey/url_key 部分唯一索引、www/scheme 形态差宽松键兜底（#789 待合）、taxonomy 去重脚本。
- 审核：规则评分（不冒充 AI）+LLM 审核可选+crawl_ai_moderation_decisions+金标集（cases/assignments/annotations/model_evaluations）评估模型；投稿审核流 submission_reviews。
- 死信/失败：任务超时/并发上限、health 连续失败阈值、healing proposals；专用死信队列/面板指标本轮未见明确实现，列剩余队列。
- 出站安全：SSRF 守卫 ssrf.ts 1950 行（DNS 钉扎等）、outbound-budget 出站预算（#811/#812 待合）、archive 匿名面收口。

## SEO 渲染链路

- 渲染：Next 16 Cache Components（use cache+cacheLife 分档）、generateStaticParams 哨兵预渲染、hubGet Data Cache；分类/详情/合集/市场详情有 OG 图（opengraph-image）。
- 元数据：lib/seo 19 文件（metadata/json-ld/og-card/sitemap-entries/thresholds 薄页门槛/tag-taxonomy）；55 文件含 generateMetadata/JSON-LD。
- 抓取面：sitemap.ts+videos/sitemap.xml、robots.ts、feed.xml、IndexNow（key 路由+提交脚本）、llms.txt 已判不做（战略轮次 2026-12-17）。
- 线上实测：robots 200（Disallow /admin /api/ /s/ /search）、sitemap 200/897KB/5.7s 且 loc 全 www、www 无 301——canonical 分裂为 P0；origin 守卫（生产拒绝 localhost SITE_URL）#830 待合。
- 内容面：站点/标签描述批量文案在 docs/seo（batch1-4 等）待灌入验证；分类/标签描述工作表 CSV 在仓。

## MCP 工具清单（42）

传输：stdio（apps/mcp/src/stdio.ts）+ Streamable HTTP（http-server.ts 596 行，官方 SDK，有状态会话+SSE，默认只听 127.0.0.1）+ REST 便捷端点 /api/mcp。Schema 单一事实源 core/mcp-schemas.ts（zod），OpenAPI x-mcp-tools 同源。权限 read29/write12/admin1；mutating 13。幂等：写工具接受 idempotencyKey（create_site/install_plugin 等）、delete_site 不存在默认成功、star_plugin 幂等、batch_import 默认 dryRun=true。审计：写操作落 audit_logs actor=mcp:<tokenName>，mcp_audit_reconciliation 日任务对账；egress 门限流 120/min（-32029）、结果截断防审计表膨胀。用户域工具（list_favorites/search_favorites/list_favorite_folders/list_search_history/get_profile_summary/compare_sites）仅带 owner_identity 的个人令牌可用，实例令牌拒绝。

| 工具 | scope | mutating | 输入 schema |
|---|---|---|---|
| search_sites | read | 否 | SearchSitesInput |
| get_site | read | 否 | GetSiteInput |
| list_categories | read | 否 | ListCategoriesInput |
| get_stats | read | 否 | z.object({}) |
| create_site | write | 是 | CreateSiteInput |
| update_site | write | 是 | UpdateSiteInput |
| set_status | write | 是 | SetStatusInput |
| batch_import | write | 是 | BatchImportInput |
| health_check | write | 是 | HealthCheckInput |
| delete_site | write | 是 | DeleteSiteInput |
| export_sites | read | 否 | ExportSitesInput |
| get_trending | read | 否 | GetTrendingInput |
| get_hotlist | read | 否 | GetHotlistInput |
| get_today_brief | read | 否 | GetTodayBriefInput |
| list_tags | read | 否 | ListTagsInput |
| list_facets | read | 否 | ListFacetsInput |
| refresh_site | write | 是 | RefreshSiteInput |
| run_job | admin | 是 | RunJobInput |
| list_jobs | read | 否 | ListJobsInput |
| list_favorites | read | 否 | ListFavoritesInput |
| search_favorites | read | 否 | SearchFavoritesInput |
| list_favorite_folders | read | 否 | ListFavoriteFoldersInput |
| list_search_history | read | 否 | ListSearchHistoryInput |
| get_profile_summary | read | 否 | GetProfileSummaryInput |
| list_collections | read | 否 | ListCollectionsInput |
| get_collection | read | 否 | GetCollectionInput |
| get_architecture_recipe | read | 否 | GetArchitectureRecipeInput |
| compare_technologies | read | 否 | CompareTechnologiesInput |
| compare_sites | read | 否 | CompareSitesInput |
| heal_broken_site | write | 是 | HealBrokenSiteInput |
| find_tech_path | read | 否 | FindTechPathInput |
| analyze_stack_compatibility | read | 否 | AnalyzeStackCompatibilityInput |
| cluster_sites | read | 否 | ClusterSitesInput |
| sync_crdt_operations | write | 是 | SyncCrdtOperationsInput |
| evaluate_developer_intent | read | 否 | EvaluateDeveloperIntentInput |
| get_alternatives | read | 否 | GetAlternativesInput |
| resolve_wayback | read | 否 | ResolveWaybackInput |
| list_plugins | read | 否 | ListPluginsInput |
| search_plugins | read | 否 | SearchPluginsInput |
| install_plugin | write | 是 | InstallPluginInput |
| star_plugin | write | 是 | StarPluginInput |
| update_plugin | write | 是 | UpdatePluginInput |

## 浏览器扩展

MV3 v0.1.0（extension/ 238 行）：新标签页工作台（任务搜索+收藏快捷）、弹窗验真（当前域名 vs 目录官网、未收录警示、一键收藏）、选项页填个人令牌。权限 storage+activeTab，host 仅 https://58q8.com/*，无 <all_urls>/远程代码。API 走 /api/hub/*，匿名 x-navhub-anon-id 开箱可用。未上架、未签名、Firefox 未适配、无自动化测试；后续切片：收藏徽标、场景入口、上架签名。

## 剩余队列

- LinUCB/联邦推荐是否接通真实推荐位；采集死信可观测；MCP HTTP 对外部署形态；embedding 生产缓存与 degraded 率；LLM 生产 provider/成本；搜索评测集分数基线（本轮未跑 eval:search）。
