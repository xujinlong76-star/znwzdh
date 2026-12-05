# 技术百科大纲（2026-12-02）

> 性质：**内容大纲 + 术语表**，以 `docs/wiki/` 13 份架构文档为语料源，为后续做「技术百科」内容栏目备料。
> 本轮纯内容：不接页面、不引渲染依赖（overlay 当前无 markdown 渲染依赖，见竞品会自核）、不宣称功能已上线。
>  wiki/ 13 份全覆盖（01–12 + README），每篇给「百科条目名 / 摘要 / 关键锚点（file:line）」；术语表按文档出现顺序汇总，释义均出自原文。
> 来源清单见 [wiki/README.md](../wiki/README.md)，状态均为现行/历史混合，条目化时保留原状态标注。

## 一、目录结构（13 条，对应 wiki/ 13 份）

### 1. 分层架构（`wiki/01-architecture.md`，252 行）
- 百科条目：《山羊胡分层架构：前端 → BFF → 中枢 → 存储》
- 摘要：五层结构与依赖方向、AppContext 能力可选装配。
- 关键锚点：见 [01-architecture.md](../wiki/01-architecture.md) 全文（分层与依赖方向，[INDEX.md:57-59](../INDEX.md) 标为现行）。

### 2. REST API（`wiki/02-api.md`，560 行）
- 百科条目：《REST 路由、鉴权与 scope 分级》
- 摘要：中枢路由按域拆分、`public/read/write/admin` 分级、token 生命周期。
- 关键锚点：[02-api.md:12](../wiki/02-api.md)（auth.ts/server.ts）、[:112](../wiki/02-api.md)（REST 鉴权）、[:126](../wiki/02-api.md)（scope 表）。

### 3. 前端（`wiki/03-web.md`，263 行）
- 百科条目：《Next.js 前端路由与组件结构》
- 摘要：ISR 收录型路由、BFF `/api/hub/*` 代理、双目录镜像边界。
- 关键锚点：[03-web.md](../wiki/03-web.md)（[INDEX.md:61](../INDEX.md) 标为现行）。

### 4. 领域核心（`wiki/04-core.md`，368 行）
- 百科条目：《@navhub/core 领域模型与插件契约》
- 摘要：检索融合、授权、健康、CRDT、DIY 布局、插件清单契约。
- 关键锚点：[04-core.md](../wiki/04-core.md)（[INDEX.md:62](../INDEX.md) 现行）。

### 5. 存储层（`wiki/05-store.md`，422 行）
- 百科条目：《仓储层、双方言与迁移》
- 摘要：SQLite/PG 双驱动、FTS + 向量、schema 迁移幂等。
- 关键锚点：[05-store.md](../wiki/05-store.md)（[INDEX.md:63](../INDEX.md) 现行）。

### 6. AI 能力（`wiki/06-ai.md`，269 行）
- 百科条目：《向量检索与 LLM 调用》
- 摘要：embedding、富化、出站 SSRF 防护、超时与 deadline。
- 关键锚点：[06-ai.md](../wiki/06-ai.md)（[INDEX.md:64](../INDEX.md) 现行）。

### 7. MCP（`wiki/07-mcp.md`，374 行）
- 百科条目：《MCP 服务端：工具、读写权限、幂等与审计》
- 摘要：stdio + HTTP 双通道、工具表、只读个人令牌接入。
- 关键锚点：[07-mcp.md](../wiki/07-mcp.md)（[INDEX.md:65](../INDEX.md) 现行）；工具数口径以 `metrics.json` 与守卫为准（[docs-truth 测试](../../apps/web-overlay/test/docs-truth.test.ts) 钉 45 个）。

### 8. 扩展 / 脚本 / Docker（`wiki/08-extensions-scripts-docker.md`，161 行）
- 百科条目：《浏览器扩展、工程脚本与容器部署》
- 摘要：扩展规范、scripts 门禁、Docker profile。
- 关键锚点：[08-extensions-scripts-docker.md](../wiki/08-extensions-scripts-docker.md)（[INDEX.md:66](../INDEX.md) 现行）。

### 9. 运行、配置与测试（`wiki/09-run-and-test.md`，456 行）
- 百科条目：《本地开发、环境变量全表与测试分层》
- 摘要：双终端启动、环境变量全表、跨方言测试、压测基线。
- 关键锚点：[09-run-and-test.md:12-24](../wiki/09-run-and-test.md)（本地开发）、[:112](../wiki/09-run-and-test.md)（环境变量）、[:217](../wiki/09-run-and-test.md)（测试）、[:278](../wiki/09-run-and-test.md)（压测）。

### 10. Bento DIY 与高级算法（`wiki/10-bento-diy-and-advanced-algorithms.md`，177 行）
- 百科条目：《Bento 自由排版与推荐算法》
- 摘要：DIY 布局、LinUCB、双曲几何、0-RTT 预取。
- 关键锚点：[10-bento-diy-and-advanced-algorithms.md](../wiki/10-bento-diy-and-advanced-algorithms.md)（[INDEX.md](../INDEX.md) 现行）。

### 11. 运维（`wiki/11-operations.md`，434 行）
- 百科条目：《部署运维与常见故障速查》
- 摘要：健康检查入口、容器起不来/收录失败的症状排查。
- 关键锚点：[11-operations.md:70](../wiki/11-operations.md)（镜像可构建）、[:107](../wiki/11-operations.md)（鉴权 fail-closed 症状）。

### 12. 用户中心（`wiki/12-user-center.md`，97 行）
- 百科条目：《用户中心：分组、端点与鉴权》
- 摘要：`/me` 各页面与端点分组、鉴权边界。
- 关键锚点：[12-user-center.md:22](../wiki/12-user-center.md)（端点/鉴权表）。

### 13. wiki 总入口（`wiki/README.md`，57 行）
- 百科条目：《技术文档导航：13 篇 wiki 怎么读》
- 摘要：wiki 编号体系与读者分工。
- 关键锚点：[wiki/README.md:11](../wiki/README.md)（02-api 条目示例）。

## 二、术语表（按文档出现顺序，释义出自原文）

| 术语 | 释义 | 来源 |
|---|---|---|
| scope | REST 鉴权分级 `public < read < write < admin` | [02-api.md:126](../wiki/02-api.md) |
| AppContext | 中枢全局装配、能力可选失败不致命 | [01-architecture.md](../wiki/01-architecture.md) |
| BFF（`/api/hub/*`） | 前端同源运行时代理访问中枢 | [03-web.md](../wiki/03-web.md) |
| ISR | 收录型路由 `revalidate` 预渲染；读 `searchParams` 会退化动态 | [09-run-and-test.md:456](../wiki/09-run-and-test.md) 全文 / [wiki/03-web.md](../wiki/03-web.md) |
| 双方言 | SQLite（lite）与 PostgreSQL（standard）仓储实现 | [05-store.md](../wiki/05-store.md) |
| FTS5 / 二元分词 | SQLite 全文索引与 CJK 分词写入期展开 | [05-store.md](../wiki/05-store.md) |
| rehydrate | 向量库按持久层 `embeddings` 计数不一致时全量重灌的自愈机制 | [05-store.md](../wiki/05-store.md) |
| embedding | 本地 `Xenova/bge-small-zh-v1.5`、512 维、24MB | [09-run-and-test.md:162](../wiki/09-run-and-test.md) |
| SSRF 守卫 | 出站抓取的协议白名单 + DNS/IP 网段 + 重定向逐跳复检 | [06-ai.md](../wiki/06-ai.md) |
| MCP | Model Context Protocol，stdio + HTTP 双通道开放工具给 Agent | [07-mcp.md](../wiki/07-mcp.md) |
| dryRun | 写操作预演，不落库（如恢复、数据保留） | [09-run-and-test.md](../wiki/09-run-and-test.md)、[BACKUP-RUNBOOK.md:113](../BACKUP-RUNBOOK.md) |
| reindex | 检索索引重建任务，恢复后按需入队 | [BACKUP-RUNBOOK.md:124](../BACKUP-RUNBOOK.md) |
| jobId / statusUrl | 异步恢复任务的句柄与进度查询地址 | [BACKUP-RUNBOOK.md:133-135](../BACKUP-RUNBOOK.md) |
| fail-closed | 配置不满足时拒绝启动/拒绝请求，而非降级放行 | [11-operations.md:107](../wiki/11-operations.md) |
| LinUCB | 个性化/推荐用的上下文多臂老虎机算法 | [10-bento-diy-and-advanced-algorithms.md](../wiki/10-bento-diy-and-advanced-algorithms.md) |
| Bento DIY | 用户可持久化的模块化自由排版工作台 | [10-bento-diy-and-advanced-algorithms.md](../wiki/10-bento-diy-and-advanced-algorithms.md) |

> 边界：本大纲是**内容骨架**，条目化写作与页面渲染另排（渲染依赖另立项）；所有术语释义都能在来源文档找到原文，未补任何"看起来专业"的自造概念。
