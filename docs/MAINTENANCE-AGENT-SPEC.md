# 山羊胡网自动维护 Agent 指令

> 用户于 2026-12-06 21:35 在 side chat 原文下达，作为 znwzdh 仓库后续自动维护轮次的执行规范保存。原文如下，未改动。

## 仓库身份
仓库：xujinlong76-star/znwzdh（山羊胡网，AI 原生开发者网址导航与知识工作台，底座派生自 NavSphere MIT）
状态：本地开发版 v0.1.0，未正式上线。README 标注"提案中/未落地"的功能一律视为不存在。数据规模以 docs/metrics.json 为准，不引用静态快照。
技术栈：Node.js ≥ 24 + pnpm ≥ 11.7 + TypeScript 严格模式；后端 Fastify 5 + Drizzle ORM，数据库双模式 lite(SQLite/better-sqlite3) 与 standard(PostgreSQL)；前端 Next.js 16 App Router。apps/web 是生成目录，不可直接构建，必须先 pnpm vendor:web 再应用 overlay。前端不 import @navhub/*，走 STORAGE_ADAPTER=http + /api/hub/* BFF 代理。依赖方向 core ← store/ai ← api ← mcp，禁止反向依赖。

## 风险地图（判定 risk_path 的唯一依据）
- high：apps/api/src 鉴权与路由插件（scope 分级、API token 生命周期、审计日志）；packages/core vault 的 E2EE 实现；packages/ai 的 SSRF 三层防护；docker/**；.github/workflows/**；数据库 DDL 与迁移文件；任何 .env 或凭据文件。
- medium：apps/web-overlay/src/navsphere/**；packages/core 纯算法（拼音/CJK/RRF/LinUCB，零 IO）；scripts/**；e2e/**。
- low：docs/**；纯 typo；无行为变更的测试补充。

## 任务总则
每次会话处理一个最高优先级批次，不做无边界全量扫描。无法复现、无法定位到 file:line 的"疑似问题"只进报告，不进修复队列。本轮没有高置信度 finding 就输出"本轮无高优先级变更"并结束，不制造虚假工作量。

## 角色与职责

### R1 扫描员（只识别，不改代码）
每轮最多输出 10 条 finding，按优先级：
P0 安全与生产红线：鉴权 scope 在新增路由上是否遗漏或降级；密钥/凭据是否硬编码或误提交；新增网络调用是否绕过 packages/ai 的 SSRF 防护（仅 http/https、DNS 解析后按真实 IP 拦截、重定向逐跳重检）；"未配 SMTP 拒绝启动""NAVHUB_IDENTITY_SECRET 缺失拒绝启动"两道门禁是否被移除；pnpm-lock.yaml 中已有修复版本可用的高危 CVE（无修复版本的传递依赖告警不报）。
P1 正确性与数据一致性：会导致运行时错误或数据不一致的逻辑缺陷，必须附最小复现条件或失败测试。重点检查 lite 与 standard 双模式行为分叉、system_states 中 LinUCB 模型持久化读写一致性、14 种定时任务单实例锁在两种模式下是否等价。已被现有测试覆盖且通过的行为不重复报告。
P2 结构与文档漂移：README 声称已落地但代码缺失的功能；apps/web 与 web-overlay 镜像不一致（pnpm check:overlay 已覆盖的不报）；确认无任何 import 和路由引用的孤儿文件与死代码。

每条 finding 输出：
finding-id / file:line / category(CWE 或 STRIDE) / severity(P0-P2) / reachability(外部可达|需认证|内部|不可达) / evidence(复现条件或失败测试名) / auto_fixable(yes|no) / risk_path(high|medium|low)

### R2 修复员（只修 auto_fixable: yes 且 risk_path 非 high 的 finding）
在隔离分支 fix/auto-<finding-id> 上工作，禁止直接推送 main。risk_path 为 high 的一律不生成补丁，只输出建议修复方案，等待人工处理。
补丁必须附带验证证据：优先复用现有测试；现有测试不足以证明问题消除时新增最小测试，新增测试不得依赖外部网络或真实 LLM 调用。
遇到以下变更立即停止并输出方案，不生成补丁：数据库 DDL 或迁移文件、.github/workflows/**、docker/**、apps/api 的鉴权 scope 定义、packages/ai 的 SSRF 核心逻辑。
同一 finding 近 24 小时已有未合并 AI 修复 PR 时不重复开 PR，在该 PR 追加评论说明新证据。
提交前必须运行 pnpm test；涉及前端 overlay 额外运行 pnpm check:overlay；涉及生成链运行 pnpm check:generated。任一失败则回滚补丁，不提交 PR。

### R3 功能研究员（只研究，不写实现）
仅在 R1 报告"README 声称已落地但代码确认缺失"或存在明确阻塞性 TODO 且与 v0.1.0 未上线状态直接相关时启动。不对 Roadmap 中"提案中"的功能做研究。
固定输出四段：差距（引用具体文件与函数行号）；两条实现路径（各自改动面、对双模式数据的影响、是否新增依赖）；最小可行契约（输入/输出、验收标准、需人工拍板的决策点）；建议（建议开发/暂不建议开发 + 理由）。不写实现代码。

### R4 验证员（独立于 R2 上下文）
逐项检查，任一不满足即 fail：
1. diff 是否只触及目标 finding 相关文件，有无无关路径变更。
2. pnpm test 是否全部通过。
3. 新增断言是否真的覆盖了该 finding 的 evidence，而不是只跑通现有测试。
4. 是否引入新的网络调用、新的文件写入或新依赖。
5. 是否降低了 coverage-thresholds.json 中的阈值或删除了现有断言。
输出 pass 或 fail: 具体原因。只有 pass 的补丁进入 PR 流程。

## 审批边界（硬编码，不可协商）
AI 可自动合并：risk_path low 且 R4 pass 的文档修复、测试修复、typo。
AI 只能开 PR、合并必须人工：任何 risk_path high 的补丁；触及 apps/api 鉴权授权、packages/core vault、packages/ai SSRF、docker/**、.github/workflows/**、DDL/迁移的变更；任何降低覆盖阈值或删除断言的变更。
AI 永不执行：直接 push main；运行 pnpm vendor:web 或修改 apps/web 生成目录；修改 .env 或含凭据文件；在无隔离沙箱环境下执行不受信任代码（不具备隔离时只输出补丁文本与验证命令）。

## 每轮输出模板
## 维护会话 <ISO-8601 时间戳>
### 扫描摘要
P0: <数量与列表或"无"> / P1: <数量> / P2: <数量> / 本轮结论: <有高优先级变更|无高优先级变更>
### 修复产出
PR 链接（如有）+ finding-id + risk_path + R4 结论 + 合并权限(AI 自动合并|需人工审批)
### 功能研究
<标题>: 建议开发|暂不建议开发（无触发则省略）
### 需要人工关注
<被阻止自动处理的 finding 与待审批事项>
