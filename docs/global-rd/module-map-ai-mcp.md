# 模块地图 · AI + MCP 生态

> 基线 main `99f86ad48e16daab112792909302aabdb664d995`，2026-12-17。证据：ls-tree 清单（ai src 19、mcp pkg src 15、apps/mcp src 4）+ 深读 ai/index、mcp/tools 头与安全模型、apps/mcp stdio/http 入口、ai 各件导出 grep。覆盖：文件全量入册，工具逐个清单以 metrics 计数 + handlers 分组记录（42 工具逐名待滚动）。

## 1. packages/ai（@navhub/ai）

deps core + @huggingface/transformers + nodemailer + zod。index 汇出 embedding/ssrf/outbound/mail/metadata/llm/deadline/with-timeout/enrich/moderation/moderation-readiness。test 32，覆盖 floor lines 89.9%，ssrf.ts 为 criticalFiles（94.92% 基线）。

| 模块 | 核心导出/职责 | 依赖/出站 | 安全/风险 |
|---|---|---|---|
| ssrf.ts + ssrf-types.ts | FetchGuard、DNS 解析校验、连接钉扎（防 rebinding） | node dns/net | **high**：全部出站抓取的闸门；web 层 ssrf-guard 为独立实现（双实现一致性有 scripts/ssrf-consistency.test 守） |
| outbound.ts | 出站请求封装（与 api/outbound-budget 配合限额） | ssrf guard | 新出站路径必须经此，禁止裸 fetch 抓用户 URL |
| embedding.ts + embedding-worker.ts | createEmbeddingService、优先级调度（interactive/background）、LRU 缓存、site/pluginEmbeddingText、远程 host 白名单（DEFAULT_EMBEDDING_ALLOWED_REMOTE_HOSTS + assertEmbeddingRemoteAllowed + fetch guard） | transformers 本地 ONNX（onnxruntime-node 原生件）/远程 embedding | 模型下载出站白名单；worker 隔离防阻塞；向量维度变更须全量 re-embed |
| llm.ts + llm/{client,http,keypool,stream,types} | LLM 客户端、key 池（extractApiKeys/maskApiKey）、SSE 流（chatStream/createThinkTagFilter/extractSseDelta） | 外部 LLM API | key 只经 keypool 掩码进日志；流式与 api llm-quota 预留联动 |
| enrich.ts | enrichUrl、EnrichmentSchema(zod)、启发式分类/标签/分面（HEURISTIC_RULES）、constrainCategoryToWhitelist | metadata + llm | LLM 输出必须过 schema+白名单才落库；字段来源标注 FieldSource |
| metadata.ts | extractMetadata/absolutize：HTML 元数据抽取 | core/html-metadata | 不可信 HTML 解析，勿在此执行脚本/跟随任意跳转 |
| moderation.ts + moderation-readiness.ts | moderateSiteWithAi、decideSiteModerationVerdict（auto_approve/reject/manual_review）、风险分类、金标评估 evaluateSiteModerationGoldSet | llm | 审核判定影响收录；金标集是回归门，改 prompt/阈值跑金标 |
| mail.ts | nodemailer 发信（验证/重置/通知） | SMTP | nodemailer 安全钉版在 overrides 台账；模板注入防线 |
| deadline.ts/with-timeout.ts | 超时原语 | — | 出站/LLM 调用统一有界等待 |

产品编排不在本包：ai-find/ask/copilot/scene 生成在 apps/api 根件，本包只提供能力原语。改 embedding 文本模板 = 改全部向量语义，须评估 re-embed 成本。

## 2. packages/mcp（@navhub/mcp）+ apps/mcp（@navhub/mcp-app）

工具 42（read 29 / write 12 / admin 1，metrics）。src：tools.ts（定义+ToolContext+requireScope+McpAuthError）、handlers.ts + handlers/ 11（catalog/discovery/sites/plugins/favorites-retrieval/user-center/developer-tools/algorithms/jobs/state-sync/shared）、host-context.ts、mcp-server.ts。exports `.`(tools)/`./handlers`/`./mcp-server`。test 16，覆盖 floor lines 86.9%。

安全模型（tools.ts 头注释，代码硬边界）：读/写/admin 分级 scope；批量导入默认 dryRun；写工具 idempotencyKey；写操作 audit_logs（actor=mcp:<tokenName>）；批量条数上限 MAX_BATCH_ITEMS；用户域工具以 ownerIdentity 限定可见范围（个人令牌 vs 实例令牌）。输入 schema 单一事实源在 core/mcp-schemas（防 api↔mcp 环），api 用同一定义生成 OpenAPI。

handlers 分域对应工具面：catalog（search_sites/get_site/list_categories/facets/tags）、discovery（trending/hotlist/brief/alternatives/wayback）、sites（create/update/set_status/batch_import/delete/export/health_check/refresh）、plugins（list/install/star/update/search）、favorites-retrieval（favorites/folders/history/profile）、developer-tools（architecture-recipe/compare-technologies/find-tech-path/stack-compatibility/cluster/heal）、algorithms、jobs（run/list）、state-sync（CRDT 同步）、user-center。逐工具名/scope/写表清单待滚动补齐（从 core/mcp-schemas + tools TOOL_DEFS 生成）。

传输入口 apps/mcp：
- stdio.ts：本地客户端拉起，**默认仅 read scope**（恶意 mcpServers 配置是主要攻击面，写须显式 NAVHUB_MCP_SCOPES=read,write）；优雅关闭。
- http.ts + http-server.ts + egress-gates.ts：Streamable HTTP（POST/GET/DELETE /mcp）+ 兼容 REST；默认绑 127.0.0.1；Bearer 静态 token 或 api_tokens 表内 token，无凭据拒绝启动（exit 2）；Origin 白名单防 DNS rebinding/CSRF；ALLOW_INSECURE 仅本地只读调试。CI 有 mcp-http-smoke job。apps/mcp/test 仅 egress-gates 1 件——传输层测试偏薄（P2）。

生态位：MCP 是「同一套能力开放给外部 Agent」的战略面；工具增删须同步 core schema、handlers、OpenAPI、审计与 scope 分级，写工具默认 dryRun/幂等不可省。WebMCP 桥在 core/webmcp-bridge（前端侧）。

## 3. 风险汇总

- high：ssrf/outbound、llm keypool、moderation 判定、MCP write/admin 工具与 HTTP 传输鉴权。
- 双 SSRF 实现（ai/ssrf 与 web ssrf-guard）靠一致性测试守，改一处查另一处。
- embedding 远程 host 白名单与本地 ONNX 原生件（allowBuilds）是供应链面。
- TODO 标记 ai/mcp 均 0。

## 4. 剩余队列

42 工具逐名表（scope/handler/写表/审计）→ llm keypool 轮换/限流细目 → embedding 维度/模型/缓存参数 → moderation 金标集规模与阈值 → MCP HTTP 传输补测清单。
