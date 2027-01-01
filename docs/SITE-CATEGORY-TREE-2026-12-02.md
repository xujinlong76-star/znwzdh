# 分类树结构调整报告（2026-12-02）

来源：分类深审报告 §4.3 结构提案，William 于 2026-12-02 21:45 点选「拆胖叶+新建叶+清空根，都做」。
分支：`feat/category-tree-1202`。实况已先行落地（:3005），仓库侧以幂等迁移对齐。

## 1. 做了什么

### 1.1 拆胖叶（新叶 2 个，迁站 74）

| 新叶 | slug | 挂载根 | 站数 | 来源 |
|---|---|---|---|---|
| MCP 生态 | `mcp-ecosystem` | AI 工具（ai-tools） | 39 | 智能体与自动化 20 + 向量数据库与 RAG 9（MCP 服务器）+ 数据库与存储 5 + 网关与流量 1 + 接口检查 1 + 接口设计与治理 1 + 速查表 1 + AI 编程助手 1 |
| AI PPT | `ai-ppt` | AI 工具（ai-tools） | 35 | AI 写作办公 35（全部在原叶内） |

拆分口径：MCP 服务器/客户端/SDK/注册表/官方生态页进 MCP 生态；AI 生成演示文稿的站进 AI PPT。
原叶变化：智能体与自动化 194→173、AI 写作办公 137→102，剩余站确属原语义（截图断言核查）。

### 1.2 新建叶（新叶 2 个，迁站 40，全库扫同类归位）

| 新叶 | slug | 挂载根 | 站数 | 来源 |
|---|---|---|---|---|
| 影音与自建服务 | `home-media-and-self-hosted` | 影音娱乐（entertainment） | 20 | 长视频 8 + 音乐 8 + 播客与有声书 3 + 编码工具 1（Immich） |
| CRM 与企业管理 | `crm-and-enterprise-management` | 效率办公（office-productivity） | 20 | 私域社群 9 + 办公套件 6 + 财税发票 2（用友/金蝶）+ 邮件营销 1（HubSpot）+ 表单问卷 1 + 智能体与自动化 1 |

家庭影音成员（20）：Jellyfin、Plex、Emby、Kodi、Radarr、Sonarr、Jellyfin Vue、Stash、Navidrome、Subsonic、Airsonic、Mopidy、Volumio、moOde audio、Funkwhale、beets、Audiobookshelf×2、Podhouse/Podgrab、Immich。
CRM 成员（20）：纷享销客、销售易、Salesforce、Zoho CRM、Microsoft Dynamics 365、NetSuite、Freshworks、Pipedrive、monday CRM、Odoo、HubSpot、麦客 CRM、Lightfield、Freshdesk、用友网络、金蝶软件、Zendesk、Intercom、Crisp、Help Scout。

### 1.3 清空根（删 5 个 0 站根）

`devops-and-security`（运维与安全）、`data-and-analytics`（数据与分析）、`academic-research`（学术科研）、
`public-services`（公共服务）、`gaming-and-esports`（游戏电竞）。

实况库里这 5 根早已 0 子叶 0 站（叶子在历史合并中已挂到合并根下），删前逐个只读复核：
0 子类、0 站点引用、0 `related_categories` 引用、0 `category_remaps` 引用，复核全 0 后 API 删除，GET 回读全 404。
注册表侧同步：删 5 根，其注册叶按实况父级并入合并根（运维 9+数据 6→后端与云，学术 7→学习成长，
游戏 11→影音娱乐，公共服务 13→消费生活；AI 安全与对齐→AI 工具），根数 19→14、sort 重排 1–14。
被删根名经合并根 `altLabels`/`legacyTitles` 继续解析（运维与安全/数据与分析→后端与云，学术科研→学习成长，
游戏电竞→影音娱乐，公共服务→消费生活），安装/富化按旧名反查不落空。

## 2. 命名调整（守卫驱动，点名）

批准名「家庭影音与自建服务」为 9 视觉单位，超类目标题上限 7（`CATEGORY_TITLE_MAX_UNITS=7`，
`packages/core/src/taxonomy-rules.ts`）。注册/显示标题取合规名「影音与自建服务」（7 单位），
批准长名放入 `altLabels`（家庭影音与自建服务/家庭影音/媒体服务器/NAS 影音），按长名解析仍命中该叶。
其余三名合规：MCP 生态 3.5、AI PPT 3、CRM 与企业管理 7.0。
Slug 由 `categorySlug(titleEn)` 派生且与注册 slug 一致：mcp-ecosystem / ai-ppt /
home-media-and-self-hosted / crm-and-enterprise-management（叶子 slug 不带 `reg-`，navigation id 带 `reg-`）。

挂载根理由：MCP 生态与 AI PPT 均为 AI 工具子域（与智能体/AI 写作同根）；影音与自建服务是影音消费的自建形态，
挂影音娱乐；CRM 与企业管理是办公协作软件，挂效率办公（原暂归办公套件即此根）。

## 3. 守卫调整（R8，点名）

`packages/core/test/category-registry.test.ts` 三处断言按新行为改写（不删除断言，注释写明理由）：

- 根数 19→14、sort 1–19→1–14：5 空根并入合并根。
- 每根叶数上限 18→32：合并根承接两棵旧根的叶子（消费生活 31、后端与云 28、影音娱乐 28、学习成长 22），
  32=现最大 31+小余量，仍作防失控生长的气味守卫；历史抬格先例 15→16→18 同款。文件头注释同步，
  并写明再涨过 32 先拆根/拆叶、不再抬上限。
- 新增断言：被并空根名解析到合并根、4 新叶（含长名）解析为叶。

另 `apps/web-overlay/test/import-workbench.test.ts` 启发式表键数断言 18→13（注册表 14 根、短剧根一向不在表内；
被删根关键词已并入合并根键，命中覆盖不降）。

## 4. 判定登记：留原叶的不确定项

以下站判定为不确定，按任务口径留原叶并登记（后续复核可再议）：

- AI PPT 边界：PicDoc（图表生成）、万兴智演 Presentory（视频课件）、飞象老师、Napkin。
- MCP 边界（MCP 仅附带功能）：Cursor、Claude Desktop、Anthropic Quickstarts、Speakeasy、Deno MCP 博客。
- CRM 边界：尘锋 SCRM/腾讯企点/微伴助手/句子互动（微信生态私域工具，留私域社群）、名片全能王、
  Einstein Copilot/Agentforce（留智能体与自动化）、畅捷通/柠檬云（财税优先，留财税发票）、
  薪人薪事/北森（HR，留职业招聘）。
- 家庭影音边界：Castopod、MusicBee、FeelUOwn。
- 假阳性排除（非同类）：The Numbers（票房数据）、Perplexity、咕咚、盒马、度小满、Duda。

## 5. 既有差异登记（不在本线范围，未动）

注册表与实况库的历史父级差异，本线只对齐 5 空根相关部分，其余保持原样登记：

- 资讯媒体（news-and-media）注册叶在实况库挂内容创作根下；注册表保留资讯媒体根（实况该根仍有通用搜索叶 14 站），观察中。
  （2026-12-29 补：分叉已由播种 `parentForks` 自动报告——每次启动/seed 非空时日志一行汇总 slug 清单，
  只报告不自动搬；收口决策后以 parentForks 回读为空为机器验收判据，不再靠人工 curl 排查。）
- `inference-and-deployment` 实况在 AI 工具根、注册表在后端与云；短剧两叶实况在影音娱乐、注册表在短剧根。
  （2026-12-29 订正：`web-novels-reading` 注册表现已在影音娱乐（entertainment，2026-11-29 P1 清洗切片 3 移入），
  与实况一致，不再是分叉，原登记过期。）
- 实况独有叶（ai-music-generation、whiteboards-and-diagrams、general-search、local-services）与
  注册独有叶（job-hunting、video-platforms）不在本线范围。

## 6. 落地与核查证据

实况落地（2026-12-02 晚）：整库快照 `data/backups/pre-category-tree-1202.db`（135,766,016 B，
sha256 f8e470e8002ab11a8d40f72bc59b496664e98e84a83401fd239f271ca230ee35）→ API 建 4 新叶 →
114 站逐站 PATCH（from 守卫）：114 moved / 0 skipped / 0 failed → 5 空根复核后删除。

迁移前后全量比对（export2→export3）：站总数 6,684→6,684、活跃 6,385→6,385、分类 256→255（+4 新叶 −5 根）；
类别变化恰 114（=计划数）；problems: none；URL/deleted_at/非计划副分类差异 none；分数与 pin 全站零变化。
新叶计数 mcp 39 / ai-ppt 35 / home-media 20 / crm 20（均 ≥5）；原叶 agents 194→173、ai-writing-office 137→102、
long-video 25→17、music 26→18、office-suites 20→14、private-community 24→15。根 20→15（含未分类）。
五分类页 curl 全 200；Playwright 截图 13 条断言全 PASS（新叶含目标站、不含留原叶站；原叶反之）。

仓库侧：注册表 14 根 242 叶；`navigation.json`/`navigation-default.json` 删 3 空根节点、子分类移入合并根（条目数守恒）；
导入启发式与工作台预设同步合并根；幂等迁移 `20261202_category_tree_restructure`（建叶按 slug 跳过已存在、
114 站 URL+原分类双守卫、删根五重 0 引用守卫）。全效依赖深审迁移（PR #297）先合入：
无 #297 的库里少数站守卫不命中跳过、不误迁。

> 2026-12-07 更正（随注册表合并落地）：本文初版 §3 与 §6 写的“消费生活 30、影音娱乐 27、
> 学习成长 24”与“238 叶”均系算术笔误——按 §1.3 搬运规则逐叶验算为消费生活 31、影音娱乐 28、
> 学习成长 22、总量 242（合并只搬叶不删叶；238 在任何基线上都算不出来）。
> 逐叶安置表见 docs/category-registry-placement-2026-12-07.md。

门禁：前端 tsc 0（官方脚本，vendor 全量树）、typecheck 5/5、定向 vitest 全绿（core/store/api/web 共 26 文件 281 测试）；
新迁移测试 R7 红先绿后（去掉原分类守卫→守卫站被误迁→断言红；恢复→绿，日志在证据目录）。

## 7. 回滚

- 实况：停服务后以 `data/backups/pre-category-tree-1202.db` 覆盖 `data/navhub.db` 再重启。
- 仓库迁移：`rollbackCategoryTreeRestructure` 反向迁站、删空新叶、补回 5 根行（实况回滚以快照为准）。
