# B线 功能清单与全链路（全球研发第一阶段认知工程）

> 基线：`origin/main` = `99f86ad48e16daab112792909302aabdb664d995`（2026-12-17 18:05 CST 复测，`git fetch` 后 `git rev-parse origin/main`）；打开 PR 33（直连 helper `ghapi.py GET /repos/xujinlong76-star/znwzdh/pulls?state=open&per_page=100` 实测）。
> 证据方式：本地克隆 `~/workspace/znwzdh-dev-20261217` 只读；`git ls-tree -r origin/main`（11974 文件）+ `git archive origin/main` 快照到 /tmp 后 grep/脚本抽取；线上 curl 只读实测（2026-12-17 18:0x CST）。未跑全量测试（内存约束），测试状态以仓内测试文件计数+既有报告为据，不冒充本轮实跑。
> 线上：`https://58q8.com/api/health` 返回 build `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f` v1.5.0。注意：b3c421dc **不是 main 祖先**——与 main 的 merge-base 为 ae7a1c69，线上分支独有 182 提交、main 独有 169 提交（`git rev-list --count` 双向实测）。即线上是分叉的 live-sync 线，不是"main 的旧版本"；重部署前必须先裁决 182 个线上独有提交的去留，否则会丢线上改动。**main 全部功能均未部署**，下文"已部署"只指线上旧线同名功能可达。

## 状态分类口径（九分类）

主状态按 **main 代码成熟度** 定一类：已实现（有代码未见充分测试证据）/已测试（有对应测试文件或既有实跑报告）/已部署（main 本身已上线——本轮为 0）/未接通（代码在但链路断）/占位（示例/演示数据或空壳）/规划（只有文档/种子）/外部未配置（依赖密钥/外部服务未配齐）/故障（已知坏）/废弃（已删或待删）。线上旧线可达性单独标注，不与主状态混。

## 规模实测（计数命令见各行）

- 前端页面：`apps/web-overlay/src/app/**/page.tsx` 共 **106** 个路由页（含 admin 34、me 13、marketplace 9、auth 5）；组件目录 ai12/diy16/plugins33/user-center33/modular28/search16/scenes7 等（find 计数）。
- 后端：Fastify 路由 **426** 条（脚本正则抽 `app.(get|post|put|patch|delete)("...")`，77 文件；与 fixall 台账 2026-12-17「426 路由全枚举」一致）；路由插件 server.ts register 70+ 域。
- DB：`CREATE TABLE IF NOT EXISTS` 全仓去重 **97** 表；drizzle schema.ts 定义 61 表，其余 36 表由 driver/migrate/子系统 DDL 建（见 chain-api-db.md）。
- MCP 工具 **42**（read 29/write 12/admin 1，mutating 13；`packages/core/src/mcp-schemas.ts` MCP_TOOL_DEFS）。
- 测试文件：全仓 `.test.` **1620**（web-overlay 825、api 383、store 143、core 93、ai 32、mcp 16、scripts 约 110）+ e2e spec 58。注：含生成/守卫类测试，不等于功能覆盖率。
- tool-facts 核验记录 **27** 条（`packages/core/src/tool-facts.ts` CURATED_TOOL_FACTS，key 计数实测；cnAvailability=direct 8 处含类型定义，实际 direct 记录以文件为准、战略报告 2026-12-17 记 7 条）。
- 场景包 **24** 个编辑场景（`apps/api/src/scene-resolve.ts` 注释与展开逻辑；AI 生成场景单独标注不进 sitemap）。
- 主题种子：seed-data/themes 8 文件 + themes.ts 内 6+ 主题插件；工作台预设 5（ai/devops/health-life/seed-data/travel-planner）。
- Live Widgets：modular/modules **16** 个 widget（clock/weather/trending/rss/notes/metrics/live-api/iframe/declarative/github-heatmap/hyperbolic-radar/speculative-terminal/quick-search/quick-tools/favorites-dock/custom-category）。
- 热榜源 **7**（微博/百度/头条/抖音/B站/知乎/快手，`hotlist/sources.ts`）。
- 后台任务 kind **31**（JOB_KINDS），任务文件 26 个。

## 功能清单（46 项）

格式：价值｜入口｜API｜后端｜存储｜依赖/AI｜权限｜异常｜测试｜**主状态**（线上旧线）｜缺陷→下一步

### 发现与选型（核心）

1. **首页导航**：网址大全首屏+分类卡片流｜`/`｜`/api/hub/sites`、`/api/home/navigation`（BFF）｜navsphere 路由+navigation-shards 分片｜sites/categories｜无 AI｜public｜分片失败缓存重试（#794 待合）｜overlay 测试多｜**已测试**（线上 200，3.6s，HTML 812KB 偏大）｜首页仍网址大全呈现、非选型定位（战略审计 2026-12-16）→ 场景/决策入口前置、HTML 瘦身。
2. **站内搜索**：中文语义+拼音+关键词混合召回｜`/search`、命令面板｜`GET /api/search` 等 3 条｜store/search.ts 2001 行四路召回+RRF｜sites.fts_tokens/pinyin_*/embeddings/query_site_ctr｜embedding 本地 bge-small-zh 512 维｜public，登录个性化 rerank｜语义不可用如实 degraded、did-you-mean｜store/api 测试｜**已测试**（线上 hub/search 200 2.4s）｜embedding 远程下载默认关、无本地缓存则语义通道不可用→ 部署时预置模型缓存并监控 degraded 率。
3. **分类浏览**：分类树+分页 SEO 页｜`/category`、`/category/[slug]`、`/p/[n]`｜`/api/categories` 13 条｜categories 路由+category-registry｜categories（anchor 物化路径/slug/alt_labels）｜无｜public 读、admin 写｜取数失败哨兵预渲染 404 壳｜有｜**已测试**（线上 sitemap 含分类）｜分类迁移 B3（#826）未合→ 合入后核对 41 条迁移。
4. **标签**：标签云+标签页+别名合并｜`/tags`、`/tags/[slug]`｜`/api/tags` 8 条｜tags 路由｜tags/tag_aliases/site_tags｜无｜public 读、admin 写｜别名 resolve｜有｜**已测试**（线上 200 级）｜标签描述批量文案在 docs/seo 待灌→ 灌入并验薄页阈值。
5. **站点详情/决策卡**：单站事实、健康、平替、tool-facts 徽章｜`/site/[id]`｜`/api/sites` 36 条含详情/决策｜sites 路由+site-decision.ts｜sites/site_facets/site_relations/site_prices｜tool-facts 静态核验层｜public｜死链判定统一横幅+平替回退（2026-12-17 战略轮）｜有｜**已测试**（线上旧线详情可达，main 决策卡未部署）｜tool-facts 仅 27 条、覆盖率低→ 按短视频工作流扩 50–70 深核验。
6. **AI 找站（ai-find）**：自然语言需求→场景展开+候选+理由｜首页/搜索 AI 入口、ai-finder-panel｜`POST /api/ai/find`（/api/ai 共 2 条）｜ai-finder.ts 710 行｜场景定义进程内+sites｜LLM 可选、规则兜底｜public+配额｜无 LLM 降级规则展开、漏斗埋点 ETD（#786 待合）｜有｜**外部未配置**（LLM 密钥/配额决定真实质量；线上旧线有入口）｜完成率埋点为零（战略审计）→ 先埋点再优化提示词。
7. **AI 对话/Ask/Copilot**：收藏内问答、全局助手抽屉｜`/ask`、ai-copilot-drawer｜`/api/ask` 2、`/api/copilot` 1、`/api/ai/chat`｜ask.ts+ask-retrieval 477 行、copilot-grounding｜favorite_ask_embeddings/search_history｜LLM 必需｜public/用户域｜无模型明确报错不编造｜有｜**外部未配置**（线上 /ask 200 1.8s 仅证明页面可达）｜BYOK 与站方配额双轨复杂→ 明确默认路径与成本上限。
8. **场景包**：24 编辑场景按步骤选工具｜`/scenes`、`/scenes/[id]`｜`/api/scenes` 6 条｜scene-resolve 展开（24 场景并行，旧串行 2.6–4.1s）｜scene_favorites/scene_generated/scene_submissions｜LLM 生成场景未审核标注｜public 读、用户收藏/投稿｜生成场景不进 sitemap｜有｜**已测试**（线上 /scenes 200 2.1s）｜场景完成率无埋点→ 补步骤完成事件。
9. **工具对比**：2–4 站多维对照（公开 16 维口径见战略报告；core site-comparison 11 格+价格格）｜`/compare`、`/pub/compare/[slug]`｜`/api/compare` 8 条+comparisons｜compare 路由+comparison.ts 867 行｜comparison_snapshots/shares/site_prices｜tool-facts｜public，收藏对比需身份｜未验证格标"未验证"不打分｜有｜**已测试**（线上 /compare 200 2.7s）｜维度口径文档与代码注释（7/11/16）不一致→ 统一口径并写契约测试。
10. **平替/相似**：同类替代推荐｜`/similar`、`/similar/[domain]`、详情内嵌｜`/api/similar` 2 条｜similar 路由 592 行+similar-sites 808 行+hyperbolic 双曲距离｜site_relations/embeddings｜向量可选｜public｜无向量降级词法/分类｜有｜**已测试**｜双曲等算法价值未经线上 A/B→ 以有效发现次数验。
11. **技术图谱**：技术栈关系/路径/配方｜`/graph`｜`/api/graph` 4 条｜graph 路由 343 行+knowledge-graph 405 行｜site_relations（图谱数据）｜无 LLM（算法）｜public｜生态图谱示例数据角标（FAKE-FEATURES-SWEEP 2026-12-04 已标注）｜有｜**占位**（生态图谱部分示例数据未接入站点库；线上 /graph 200 4.1s）｜示例数据与真实图谱混排→ 接入真实关系或下线示例面板。
12. **合集/专题**：编辑精选专题｜`/collections`、`/collections/[slug]`｜`/api/collections` 9 条｜collections 路由｜collections/collection_items｜无｜public 读、write 写｜停用草稿 all=1 关缓存｜有｜**已测试**｜书签导出 XSS 已修在 #835 待合→ 合入。
13. **每日简报**：热点精选+新收录｜`/brief`、首页 brief 条｜`/api/brief` 3 条｜brief.ts 503 行+daily_brief 任务｜daily_briefs｜热榜源+LLM 可选｜public｜未生成返回明确空态不编造｜有｜**已测试**（线上 /brief 200 4.6s、hub/brief/today 200 1.7s）｜页面 996KB 偏大→ 瘦身。
14. **热榜**：7 平台热搜聚合｜`/hot`｜`/api/hotlist`、`/api/hot`｜hotlist refresh+sources 483 行｜hotlist_sources/hotlist_entries｜外部热榜接口｜public｜抓取失败 degraded 标注｜有｜**已测试**（线上 /hot 200 6.9s、hub/hotlist 200 2.4s）｜聚合缓存修复 #796 待合、搜索打满 API 致首页降级→ 合入并压测。
15. **视频导航**：视频目录/播放/B站解析/采集｜`/videos`、`/videos/player`、`/videos/v/[id]`｜`/api/videos` 4 条+BFF 多条（harvest/bili-parse/bili-stream 等）｜video-catalog 672 行+BFF harvester｜video_categories/video_items/video_replacements｜B站等外部源、CRON_SECRET｜public 读、cron 写需密钥｜合成章节/字幕已标注（2026-12-04 清零）｜有｜**故障**（线上采集新鲜度失败：CRON_SECRET 不一致，#752；/videos 200 6.2s/1.13MB）｜密钥对齐（用户项）+页面瘦身。
16. **短剧导航**：开播日历/榜单/追剧｜`/drama`｜`/api/drama` 4 条｜drama/* 8 文件+4 个 drama 任务｜drama_check_states+dist 快照 JSON｜外部榜单源｜public，用户追剧同步｜快照陈旧如实标注日期、损坏回退基线｜有｜**已测试**（线上 sitemap 含 /drama）｜与 AI 工具选型定位弱相关→ 评估流量贡献再定投入。

### 用户域

17. **收藏/收藏夹**：收藏、文件夹、搁置/过期/回收站分诊｜`/favorites` 及 shelved/stale/trash｜`/api/favorites` 9 条（handler 内身份双闸）｜favorites 路由｜favorites/favorite_folders｜无｜用户域（identityTrusted+写闸）｜软删可恢复、purge_trash 任务｜有｜**已测试**｜个人令牌上限竞态（fixall 入队，high）→ 事务化。
18. **搜索历史/画像**：历史、常逛类目/标签画像、个性化 rerank｜`/me/history`｜`/api/search-history` 5、`/api/profile` 3｜history/profile 路由+profile-service｜search_history/user_profiles/events｜无 LLM｜用户域｜历史保留期可配｜有｜**已测试**｜画像只 rerank 不扩召回（设计如此）→ 评估是否做主动推荐位。
19. **用户中心**：概览/账号/数据导入导出/设置/通知/我的站点/插件/工作区/金库/想要/关注/批注/反馈 13 页｜`/me/*`｜`/api/me` 46 条（最大用户域）｜me.ts 2103 行｜user_settings/user_profiles/notifications 等｜无｜用户域，BFF 签名身份头｜导出 JSON/书签 HTML、注销清数据｜有｜**已测试**｜面广而深浅不一→ 按使用埋点砍低频页。
20. **DIY 工作台/Bento**：拖拽布局、预设包、分享｜首页 DIY、`/custom`、layout-pack-studio｜`/api/workspaces` 7、navigation BFF｜diy-layout core 9 文件+bento 组件 16｜user_workspace_blobs｜无｜用户域/匿名本地｜撤销/历史/健康检查｜e2e DIY spec（#763 待合）｜**已测试**｜跨类拖拽守卫 #760 待合→ 合入 e2e。
21. **主题/外观**：主题插件、密度/字号/老年模式/高对比｜外观弹层、`/me/settings`｜插件市场主题类+me/settings｜seed 主题 14+、display-mode core｜user_settings｜无｜用户域｜—｜有｜**已测试**｜主题与插件市场耦合→ 主题预览/回滚体验核查。
22. **Live Widgets（modular）**：16 个可配置小部件画布｜modular-canvas、widget 配置弹窗｜weather/rss/live-api BFF 等｜modular 组件 28+registry｜本地 pinned/feature-mask store｜外部 API（天气/RSS/GitHub）｜public/用户｜模块错误边界隔离｜有｜**占位**（github-heatmap/trending 含"模拟/演示数据"标注，FAKE sweep 确认已标注；其余真实）｜演示 widget 长期占位→ 接真实数据或移除。
23. **0-RTT 微工具**：输入即算（JWT/Cron/时间戳/Base64/颜色/算术等 speculative-intent）｜搜索框内嵌、geek-micro-tools、speculative-terminal widget｜`/api/intent` 1 条（服务端版）｜core/speculative-intent 10 文件｜无（纯本地计算）｜无外部调用｜public｜—｜有｜**已测试**｜与选型主线弱相关→ 保留为搜索增强、不扩面。
24. **自定义站点/导入导出**：我的站点、书签导入、备份导入｜`/me/sites`、`/import`、bookmark-importer｜custom-sites、`/api/me/import`、`/api/import`｜custom-sites 路由+bookmark-parser core｜user_custom_sites｜无｜用户域，上限配额｜伪协议 URL 拒绝、合并去重申报截断｜有｜**已测试**｜导入隐私门（import-privacy-gate）→ 保持审计。
25. **公开页/分享包**：个人导航公开页、对比分享、短链｜`/pub/[slug]`、`/pack`、`/s/[code]`｜`/api/public-pages` 5、`/api/shortlinks` 2、compare-share｜public-pages 路由｜public_pages/short_links/comparison_snapshot_shares｜无｜public 读、用户写｜—｜有｜**已测试**｜分享页 SEO/滥用面→ 限流与举报复核。
26. **投稿/举报/想要**：提交站点、审核流、死链举报、wanted searches｜`/submit`、`/me/wanted`、admin/submissions｜`/api/submissions` 5、site-reports、wanted-searches｜submissions 822 行（元数据抓取+LLM 审核可选）｜submission_owners/reviews/site_reports/wanted_searches｜LLM 可选、SSRF 守卫抓取｜public 投、admin 审｜配额拒绝结构化说明｜有｜**已测试**｜审核吞吐靠人工→ AI shadow 审核扩围需金标集。
27. **通知/关注**：站内通知、追剧/站点关注、watchlist 同步｜`/me/notifications`、`/me/watchlist`｜me 内通知/watchlist sync｜notifications 服务｜notifications/notification_outbox/watch_entries｜邮件可选｜用户域｜outbox 重试｜有｜**已实现**（邮件通道未配则站内 only）｜SMTP 未配（用户项）→ 配后验送达。
28. **Vault/CRDT 同步**：E2EE 金库、多端无冲突同步｜`/me/vault`、crdt 组件｜`/api/vault` 5、`/api/crdt` 3、`/api/storage` 5｜vault.ts core 918 行、crdt-sync 812 行｜user_vault_sync/user_import_vault_sync/user_sync_state｜客户端加密｜用户域双闸｜冲突快照表｜有｜**已测试**｜vault v1 弱格式残留+v2 AAD 未绑上下文（fixall 入队 high，只报告）→ 用户拍板后修。
29. **工作区**：多工作区切换/快照｜workspace-switcher、`/me/workspaces`｜`/api/workspaces` 7 条｜workspaces 路由｜user_workspace_blobs｜无｜用户域｜—｜有｜**已实现**｜与 DIY/插件预设三套布局概念并存→ 概念收敛。
30. **天气**：天气页+widget｜`/weather`｜BFF `/api/weather`、`/api/weather/search`｜BFF 代理外部天气源｜无｜外部天气 API｜public｜—｜弱｜**已实现**｜与定位无关→ 降级为 widget，不占一级入口。

### 平台与运营

31. **插件市场**：网址包/工作台预设/主题的发布、审核、版本、评价、星标、安装、短链/tap｜`/marketplace` 9 页｜`/api/plugins` **63 条**（最大域）｜plugins 路由 p1–p5 分片+ai-plugin-auditor 869 行｜plugins/plugin_versions/reviews/stars/installs/taps/embeddings 等 10+ 表｜LLM 审核可选、语义搜索向量｜public 读、write 发布/安装、admin 审｜幂等键、未上架拒绝、计数竞态已知（fixall low）｜有｜**已测试**（线上 /marketplace 200 但 6.2s/1.56MB）｜面过大、真实供给/安装量未知→ 埋点后决定投入；页面瘦身。
32. **管理后台**：站点/分类/标签/合集/投稿/采集/任务/AI 配置/令牌/统计/备份恢复/视频等 34 页｜`/admin/*`｜`/api/admin` **81 条**｜各域 admin 路由｜全库｜LLM 配置管理｜admin scope｜三处 admin 写无审计（fixall medium 入队）｜有｜**已测试**｜补审计；admin 面与 API 81 条对齐核查。
33. **登录注册/账号**：邮箱注册验证、找回、GitHub OAuth、better-auth 宿主｜`/auth/*` 5 页｜`/api/account` 6、`/api/auth/*`（better-auth）、`/api/auth-nh/session`｜auth-better.ts 699 行（ADR-0012 自 next-auth 迁移）｜user/session/account/verification（better-auth）+users/sessions（旧）双套｜SMTP、GitHub OAuth 外部配置｜public+会话｜验证邮件、限流｜有｜**外部未配置**（SMTP/OAuth 生产配置用户项；旧 next-auth 代码残留待清）｜双套用户表并存→ 迁移收尾与旧表退役计划。
34. **API 令牌**：个人/实例令牌、scope、轮换、审计｜`/admin/tokens`、me 内｜`/api/tokens` 6 条｜tokens 路由+auth.ts scope 阶梯 read<favorites<write<admin｜api_tokens/auth_tokens/revoked_users｜无｜admin/用户域｜已吊销 token 轮换回死凭据（fixall high 入队）｜有｜**已测试**｜修轮换语义（high 路径走 PR+用户）。
35. **采集治理**：来源登记、抓取队列、robots、去重、AI 审核、金标评估｜`/admin/crawl-ops`｜crawl-sources/operations/overview 路由（operations 1014 行）｜crawl/*+crawl-moderation-run+4 个 crawl 任务｜crawl_sources/crawl_tasks/crawl_ai_moderation_* 6 表+site_discovery_candidates｜LLM 审核可选、SSRF 守卫｜admin｜robots 5xx 跳过本轮、速率限制、租约｜有｜**已测试**（线上采集新鲜度故障见 #15）｜死信/重试可观测性→ 补队列深度与死信面板指标。
36. **健康探活/自愈**：站点巡检、死链判定、Wayback、替代推荐、截图｜admin/data/link-health、详情横幅｜health/link-health/import-health/screenshots/assets 路由｜site-probe、healing-proposals、screenshot-capture 任务｜health_checks/site_healing_proposals/screenshot_captures/site_archives｜外部抓取 SSRF 守卫｜admin 写、public 读状态｜连续失败阈值 2、bot-blocked 不误杀｜有｜**故障**（线上 health-probe 连红与 CRON_SECRET 相关，#752；main 代码本身已测试）｜密钥对齐后复测探活覆盖率。
37. **任务调度**：31 kind、cron 声明+interval 实跑、租约单写者｜`/admin/jobs`｜`/api/jobs` 9 条｜jobs/* 5290 行（26 任务文件）｜jobs/job_runner_lease｜各任务依赖外部源｜admin，run_job 需 admin scope｜超时/并发上限/去重键｜有｜**已测试**｜cron 声明与 interval 双轨易漂移（注释已警示）→ 单一事实源。
38. **备份恢复**：定时备份、校验、恢复 staging、数据清单｜`/admin/data/restore`｜`/api/backup` 5 条｜backup 路由+restore-staging+scheduled-backup 任务｜文件+backup-inventory｜无｜admin｜恢复演练脚本 rehearse:db｜有｜**已测试**｜生产备份异地/演练记录未知→ 定期演练留痕。
39. **遥测/指标/审计**：事件、vitals、Prometheus /metrics、审计日志、客户端错误｜admin/stats｜`/api/events`、`/api/vitals`、`/api/metrics`、`/api/stats`、audit 路由｜metrics.ts 918 行、telemetry、audit-queue｜events/audit_logs/query_site_ctr｜无｜events public 写（限流小体积）、metrics 需权限｜审计队列落盘｜有｜**已测试**｜有效工具发现次数（核心指标）口径未全链埋点→ 见 P0。
40. **LLM 配置/配额/富化**：站方+用户 BYOK、备用池≤3、价格表、用量、配额预留结算、站点富化、插件审核｜`/admin/ai`、me 内 LLM 卡｜`/api/admin/ai/*`、enrich、ai-config 路由｜llm-config 1193 行、llm-usage 769、llm-quota 232、enrich 772｜user_llm_configs/llm_usage/llm_model_prices/llm_quota_reservations｜外部 LLM provider（无内置默认，未配为空 provider）｜admin/用户域，密钥加密存｜SSRF 校验 baseUrl、超时透传修复 #832 待合｜有｜**外部未配置**（生产 provider/密钥不在仓内证据范围）｜成本护栏与降级文案持续核查。
41. **tool-facts 核验层**：27 条官网核验事实（价格/免费额度/商用/国内直连/中文/水印，TTL 过期降级）｜决策卡/场景徽章/对比格｜随 sites/scenes/compare 响应｜core/tool-facts.ts 559 行静态数据+校验函数｜代码内静态（非 DB）｜人工官网核验｜public｜verified 必须有 sourceUrl+verifiedAt、过期不命中肯定筛选｜有｜**已测试**（未部署 main 版）｜27 条太少、静态更新靠人工→ 扩容流水线+过期巡检。
42. **MCP 服务**：42 工具 stdio+Streamable HTTP、egress 门、审计对账｜无前端（Agent 入口）｜`/api/mcp` 2 条 REST 便捷端点+独立 apps/mcp 进程｜packages/mcp handlers 10 文件、apps/mcp http-server 596 行｜audit_logs+全库｜无 LLM｜read/write/admin scope+用户域令牌 owner 限定｜默认只听 127.0.0.1、限流 120/min、dryRun/幂等｜有（mcp 16+apps/mcp 1 测试文件）｜**已实现**（对外暴露/上架未做，战略轮次34 深研中）｜HTTP 对外需部署与鉴权决策→ 先只读 token 试点。
43. **浏览器扩展**：新标签页工作台、弹窗验真、一键收藏 MV3 v0.1｜extension/（238 行）｜`https://58q8.com/api/hub/*`｜shared.js 匿名 id/Bearer｜chrome.storage｜无｜storage+activeTab 最小权限、host 仅 58q8.com｜—｜无自动化测试见仓内｜**已实现**（未上架商店、未签名、Firefox 未适配）｜上架（用户项）+徽标/场景入口后续切片。
44. **移动端/PWA/离线**：响应式、manifest、SW、离线快照页、快捷方式｜全站、`/offline`｜—｜pwa-register、offline-shell、manifest.ts｜本地快照｜无｜public｜中枢不可达 manifest 降级默认值｜有（mobile spec 文档 2026-12-02）｜**已测试**（部署后手机复测待用户项）｜真机复测未做（旧部署）→ 重部署后复测清单。
45. **国际化**：title_en/description_en 字段、lang=zh-CN 固定｜—｜响应含 En 字段｜schema 双语列｜sites/categories En 列｜无｜—｜—｜弱｜**占位**（无 locale 路由/翻译框架，英文内容覆盖未知）｜若做国际化先测 En 字段填充率。
46. **SEO 渲染**：ISR/Cache Components、sitemap、robots、JSON-LD、OG 图、IndexNow、feed.xml｜各公开页｜BFF sitemap.ts/robots.ts/feed.xml/indexnow-key｜lib/seo 19 文件、55 文件含 metadata/JSON-LD｜—｜IndexNow 外部提交｜public｜origin 守卫拒绝 localhost（#830 待合）｜有（seo-audit 脚本+测试）｜**已测试**（线上 robots/sitemap 200，但 sitemap 指向 www 且 www 无 301、5.7s/897KB）｜www 301（用户项 nginx）+canonical 统一。

### 废弃/已删（不计入 46）

- 假 P2P 模块、视频假课件/假译文等：2026-12-04 FAKE-FEATURES-SWEEP 已删/改诚实标注。**废弃**。
- next-auth 旧实现：better-auth 迁移后残留类型别名与双套用户表，待退役。**废弃**（进行中）。
- `apps/web`（22 文件）：overlay 的 vendored 镜像底座，非独立产品；与 overlay 5 文件漂移（fixall 第2轮 medium-low）。**废弃**（作为产品面）。
- agents 信令端点：无 Web 客户端调用，下线候选（FAKE sweep S6）。**未接通**。

## 状态分布（46 项主状态）

| 状态 | 数 | 项 |
|---|---|---|
| 已测试 | 32 | 1-5,8-10,12-14,16-21,23-26,28,31,32,34,35,37-39,41,44,46 |
| 已实现 | 5 | 27,29,30,42,43 |
| 外部未配置 | 4 | 6,7,33,40 |
| 占位 | 3 | 11,22,45 |
| 故障 | 2 | 15,36（均为线上配置/密钥故障，main 代码已测试） |
| 未接通 | 0 | （agents 信令在废弃节单列） |
| 规划 | 0 | （扩展上架/i18n 完整版在缺陷列） |
| 已部署（main） | 0 | main 未部署；线上为分叉旧线 |
| 废弃 | 0 | （单列 4 项不计入 46） |

## 线上实测（2026-12-17 18:0x CST，curl 只读）

| URL | 码 | 耗时 | 大小 |
|---|---|---|---|
| / | 200 | 3.65s | 812KB |
| /api/health | 200 | 1.89s | build b3c421dc v1.5.0 |
| /health | 404 | 1.70s | — |
| /api/hub/sites | 200 | 3.08s | 113KB |
| /api/hub/search?q=AI | 200 | 2.35s | 51KB |
| /ask /scenes /compare | 200 | 1.8/2.1/2.7s | 47/217/49KB |
| /marketplace /brief /hot /videos /graph | 200 | 6.2/4.6/6.9/6.2/4.1s | 1.56MB/996KB/553KB/1.13MB/69KB |
| /api/hub/hotlist、/api/hub/brief/today | 200 | 2.40/1.69s | 99/13KB |
| /robots.txt、/sitemap.xml | 200 | 1.60/5.70s | sitemap 897KB 且 loc 全为 www |
| www.58q8.com/ | 200（无 301） | 12.07s | 与裸域同内容 |
| /api/openapi.json | 404 | 1.57s | BFF 无此路由（API 直连才有且需 read scope） |

## 与 main 的差距清单

1. **分叉而非落后**：线上独有 182 提交（live-sync 线，含 12-16 数据快照/SEO 修等），main 独有 169 提交。重部署 = 一次合并裁决，不是简单升级。P0。
2. main 独有但线上没有（举例，merge-base 后）：P0-34-A 迁移路径安全（#827）、tool-facts 扩容与决策卡接线、对比维度扩展、死链判定统一、better-auth 迁移段、采集治理金标、newsletter、扩展种子等——逐项以 `git log ae7a1c69..origin/main` 为准，本轮未逐条比对线上独有 182 条。剩余队列。
3. 线上独有但 main 没有：drama 数据快照刷新、部分 SEO/proxy 修复、bundle 预算调整等（b3c421dc 等），合并时防回退。
4. 性能：首页/市场/视频/简报 HTML 0.8–1.56MB、TTFB 级耗时 3.6–6.9s（单次 curl，含网络）；www 无 301 且更慢（12s）。
5. 配置故障：CRON_SECRET 不一致致视频采集/health-probe 失败（#752）；SMTP/OAuth/LLM 生产配置状态仓内不可见。

## P0/P1 发现

- **P0** 线上与 main 分叉（182 vs 169），且 www 无 301、sitemap 全指 www：canonical 分裂 + 重部署丢改动风险。
- **P0** 核心指标"有效工具发现次数"无全链埋点（场景完成率零埋点，战略审计 2026-12-16；ai-find ETD 埋点 #786 未合）。
- **P1** AI 找站/对话/富化全系 LLM 外部未配置证据缺失：无 provider 时产品核心卖点降级为规则，部署验收须含 LLM 连通+配额+成本。
- **P1** 插件市场 63 API+9 页、用户中心 46 API：面积极大但使用量未知，维护成本与攻击面不成比例。
- **P1** 双套用户表（better-auth user/session/account/verification + 旧 users/sessions）与双套布局概念（DIY/工作区/插件预设）收敛未完成。
- **P1** 图谱/生态与部分 widget 仍示例/模拟数据（已标注），与"核查与发现层"定位冲突。

## 剩余队列（本轮未覆盖，不谎报）

- 逐功能真机/浏览器交互验证（本线只读代码+curl，未跑 UI）。
- 线上独有 182 提交逐条与 main 对照表。
- 各功能测试实跑（本轮未跑全量；CI 状态见 fixall 台账：Linux runner offline 阻塞）。
- En 字段填充率、插件真实供给/安装量、LLM 生产配置、备份异地状态：需生产数据/用户项。
- admin 34 页与 81 条 admin API 逐项对齐；BFF 路由（web-overlay app/api 约 60 个 route.ts）逐条清单未做（见 chain-api-db 备注）。
