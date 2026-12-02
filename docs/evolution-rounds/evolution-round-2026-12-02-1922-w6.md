# W6 分支/PR 卫生 — 进化轮 2026-12-02 19:22

- 检查时间：2026-12-02 19:24–19:35 CST（11:24–11:35 UTC）
- 方法：只读 `gh api`（GraphQL + REST），未碰 `~/workspace/znwzdh-evolve`，未合 main、未开/关 PR、未删分支
- 仓库：`xujinlong76-star/znwzdh`
- 原始数据：`~/workspace/goals/efficiency-goal-2/hidden_files/w6-1922-scratch/`（`open_prs.json` 全量 135 个 open PR；`parts/<n>.json` 每 PR 的 combined status + 改动文件清单）

## 结论先行

- **Open PR 总数 135，与上轮持平，零变化**：自 18:22 CST 以来新开 0、关闭 0、合并 0。最新 open PR #294 创建于 17:07 CST；最近一次关闭/合并活动是 #285（12-01 20:45 CST）。
- **CI（GraphQL statusCheckRollup）：FAILURE 89、SUCCESS 7、NONE 39**。与任务基线（FAIL 112 / PASS 7）相比 FAILURE 少 23——**不是真实好转**：PR 群体完全没变，差值只能是统计口径/快照差异（见“口径说明”）。PASS 仍为 7，不变。
- **冲突 PR 25 个（上轮 10），全部已列出**；另有 110 个 MERGEABLE。`mergeable=UNKNOWN` **清零**（上轮 46 个），抽查的 7 个老 PR 经 REST 复核全部已定论。
- **本轮候选文件冲突风险：低**。`apps/api/src/ai-finder.ts` 与 `exam-calendar.ts`（含 PEAK 表）**没有任何 open PR 在改**；bundle/收藏同步引擎相关文件也无 open PR 触碰（`apps/web/src/lib/*` 全体零 PR）。唯一贴近的重叠是收藏页（#258 冲突中、#274 可合并）与考试周边文件三重重叠（#109/#119/#175 同改 4 个考试文件，皆已冲突）。
- **应废弃分支 `fix/brief-history-contract-2026-12-02` 仍在远端、未合、无 PR**：分支存在（尖端 `82862ad7`，2026-12-02 17:36 CST），从未开过 PR（open 135 + closed 157 全扫无此 head），所以“关 PR”无从谈起，**只剩删分支一步，须有权限者执行**（本轮无权删）。

## 1. PR 总数与 CI 分布

| 指标 | 本轮实测 | 任务基线（上轮） | 变化 |
|---|---|---|---|
| Open PR 总数 | 135 | 135 | 0 |
| CI FAILURE（rollup） | 89 | 112 | −23（口径/快照差异，非好转） |
| CI SUCCESS（rollup） | 7 | 7 | 0 |
| CI NONE（rollup，无检查） | 39 | —（未单列） | — |
| CONFLICTING | 25 | 10 | +15 |
| MERGEABLE | 110 | — | — |
| mergeable=UNKNOWN | 0 | 46 | −46（全部已定论） |
| mergeState BLOCKED / CLEAN / DIRTY | 67 / 43 / 25 | — | — |
| 自 18:22 CST 新开 / 关闭 / 合并 | 0 / 0 / 0 | — | — |

- Open PR 跨度：最老 #109（2026-11-23），最新 #294（2026-12-02 17:07 CST）；11-23–11-29 创建的 97 个，11-30–12-02 创建的 38 个。
- 最近关闭/合并的 PR 是 #285（MERGED 12-01 20:45 CST）、#208（MERGED 12-01 20:35 CST）、#282（CLOSED 未合 12-01 17:00 CST）；**2026-12-02 全天无任何 PR 关闭或合并**。

### 口径说明（112 → 89 的差值）

- 本轮主口径是 GraphQL `statusCheckRollup.state`（GitHub 汇总的检查结论）：FAILURE 89 / SUCCESS 7 / NONE 39。
- 交叉验证用的 REST combined status（`/commits/{sha}/status`）显示 success 81 / pending 54 / **failure 0**——该接口只汇总旧式 commit status，不含 check runs，**不具权威性**，仅证明失败不在旧式 status 里。
- 抽查 3 个 NONE-rollup PR（#112、#113、#115）：check-runs 列表为空，**CI 从未在这些分支上跑过**，不是“跑了没结论”。39 个 NONE 均为同类（无检查运行）。
- 因此 112 这个数在本轮数据里无法复现：89（rollup 失败）与 128（89 + 39 无检查）之间没有 112 的落点。上轮很可能用了另一口径（如 `gh pr checks` 逐项计入 cancelled/pending，或更早快照）。**不要把 112→89 汇报为“CI 好转 23 个”**；真实情况是群体未变、绿灯仍只有 7 个。

## 2. 本轮候选文件冲突风险清单

### 零风险（无任何 open PR 触碰）

| 候选文件 | 触碰的 open PR 数 |
|---|---|
| `apps/api/src/ai-finder.ts`（drama 门控） | **0** |
| `exam-calendar.ts`（任意路径，含 PEAK 表 `apps/web-overlay/src/lib/exam-calendar.ts`） | **0** |
| `apps/web/src/lib/*` 全体（收藏同步引擎所在目录层级） | **0** |
| 文件名同时含 favorites + sync/engine/export | **0** |

### 贴近重叠（不在候选文件本身，但同区域，需本轮作者知晓）

| 区域 | PR | 分支 | 状态 | 说明 |
|---|---|---|---|---|
| 收藏页 `apps/web-overlay/src/app/favorites/*` | #258 | `fix/me-consistency-overview-wiring-1130` | CONFLICTING / FAILURE | 改 layout/page/shelved/stale/trash 5 个收藏页；若 bundle 工作动收藏页，先 rebase 它或等它处理 |
| 收藏页 `apps/web-overlay/src/app/favorites/page.tsx` | #274 | `fix/turbopack-fs-cache-1201` | MERGEABLE / FAILURE | Turbopack 缓存修复，仅碰 favorites/page.tsx 一个文件 |
| 收藏 API `apps/api/src/routes/favorites.ts` | #239 | `fix/batchf-b1-b2-envelope-1129` | CONFLICTING / FAILURE | API 侧收藏路由 + 3 个收藏测试，非 web 同步引擎 |
| 收藏测试 | #288 | `feat/category-popularity-ranking-1201` | MERGEABLE / FAILURE | 仅 `favorites-live-resolve.test.ts` 一个测试文件 |

### 考试周边三重重叠（与候选文件无关，但同轮若有人动考试文件必撞）

- **#109、#119、#175 三个分支改完全相同的 4 个文件**，且三者全部 CONFLICTING：
  - `apps/web-overlay/src/app/exam/my-exam-tracker.tsx`
  - `apps/web-overlay/src/lib/exam-node-link-copy.ts`
  - `apps/web-overlay/test/exam-node-link-copy.test.ts`
  - `e2e/exam-node-links-u124.spec.ts`
  - （#109：11-23；#119：11-24 集成栈；#175：11-24 集成栈终版）
- #186 只碰其中 e2e spec 一个文件（CONFLICTING）；#288 只碰两个 exam-page 测试文件（MERGEABLE）。`exam-calendar.ts` 本身无人碰。

### 背景性重叠簇（非本轮候选，但说明 PR 堆积的热点文件）

- `apps/api/src/routes/crawl-operations.ts`：约 15 个 open PR 在改；`crawl-worker.task.ts`：约 10 个；`routes/health-audit.ts`：#114/#116/#117/#118/#119/#175；`ai-plugin-auditor.ts`：#196/#201/#228/#231/#257/#263；`server.ts`：#124/#125/#129/#171/#175/#184/#239/#244/#261/#265/#293。
- 这些簇与本轮候选文件无交集，只作卫生背景。

## 3. 应废弃分支 `fix/brief-history-contract-2026-12-02` 现状

- **分支仍在远端**：`git ls-remote` 命中，尖端 `82862ad7`，提交时间 2026-12-02 09:36:22 UTC（17:36 CST），信息 `fix(contracts): register GET /api/brief/history response schema`。
- **从未开过 PR**：open 135 个 + closed 157 个全量扫描，`headRefName` 无一匹配。所谓“与 W326 平行重复”的另一方，在 open/closed PR 里找不到含 `326` 的分支或标题——W326 的工作可能尚未推 PR 或不在此命名下，本轮无法定位。
- **结论：未合、未关（无 PR 可关）、未删**。废弃只剩删分支一步，本轮按硬约束未执行，须 coordinator/有权限者删。
- 顺带：open PR 里碰 `brief` 的只有 #265（`apps/api/src/brief/brief.ts`，CONFLICTING）、#279（`apps/web-overlay/src/app/brief/page.tsx`，MERGEABLE）、#288（一个 brand icon），均与该废弃分支的文件（`/api/brief/history` 契约注册）不重叠。

## 4. 46 个 mergeable=UNKNOWN 老 PR 抽查

- **现状：UNKNOWN 已清零**。全量 135 个 open PR 的 GraphQL `mergeable` 字段：MERGEABLE 110、CONFLICTING 25、UNKNOWN 0。
- 11-23–11-29 创建的 97 个老 PR：CONFLICTING 17、MERGEABLE 80、UNKNOWN 0。
- REST 复核抽查（`mergeable` / `mergeable_state`）：
  - 可合并侧：#113、#123、#128、#133 均为 `mergeable: true / clean`，与 GraphQL 一致。
  - 冲突侧：#109、#118、#217 均为 `mergeable: false / dirty`，与 GraphQL 一致。
- 解释：UNKNOWN 是 GitHub 惰性计算的过渡态，上轮查询时 46 个尚未算出；本轮全部已定论，其中 15 个落为冲突（10→25 的增量即来源于此），其余落为可合并。**不是新增冲突，是旧 UNKNOWN 的定论**。

## 附录：25 个 CONFLICTING PR 全表

| # | 分支 | 创建日 | Rollup | 标题（截断） |
|---|---|---|---|---|
| 109 | fix/ci-home-seo-exam-e2e-2026-11-24 | 11-23 | FAILURE | fix(ci): 修复首页重复 H1 与考试 E2E 预期 |
| 110 | fix/account-reset-mail-cooldown-2026-11-24 | 11-23 | FAILURE | fix(account): 增加密码重置邮件持久化冷却 |
| 118 | docs/search-quality-annotation-protocol-2026-11-24 | 11-23 | NONE | docs(search): add human golden-set annotation protocol |
| 119 | integration/ai-discovery-quality-stack-2026-11-24 | 11-24 | FAILURE | feat(ai): integrate evidence-backed discovery and quality stack |
| 171 | fix/restore-discovery-candidate-store-and-moderation-types-2026-11-24 | 11-24 | FAILURE | fix(store/api): restore crawl discovery and moderation persistence |
| 172 | fix/register-upstream-site-config-route-baseline-2026-11-24 | 11-24 | FAILURE | fix(overlay): register upstream site config route in baseline |
| 175 | release/ai-discovery-quality-stack-final-ci-2026-11-24 | 11-24 | FAILURE | integration: run full mainline CI for AI discovery and moderation stack |
| 181 | fix/auth-security-hardening-2026-11-v2 | 11-24 | FAILURE | fix(auth): harden session, identity and credential boundaries |
| 184 | security/phase2-shared-db-mfa-token-rotation | 11-24 | FAILURE | feat(auth): complete phase-two authentication hardening |
| 186 | fix/gh-ci-red | 11-25 | FAILURE | fix(ci): 修复 CI 变红根因 |
| 201 | security-hardening/phase-1-2026-11 | 11-26 | FAILURE | Security hardening: fail-closed AI plugin auditing |
| 212 | fix/ci-gates-lychee-mcp-2026-11-29 | 11-29 | FAILURE | fix(ci): restore link and pre-push quality gates |
| 217 | fix/ci-gate-baseline-2026-11-29 | 11-29 | SUCCESS | fix(ci): repair baseline gate configuration and runner drift |
| 229 | fix/pg-taxonomy-boolean-seed-2026-11-29 | 11-29 | FAILURE | fix(store): use PostgreSQL boolean for taxonomy seed rows |
| 230 | integration/ci-baseline-refresh-2026-11-29 | 11-29 | FAILURE | 集成 CI 基线修复并刷新主分支验证 |
| 239 | fix/batchf-b1-b2-envelope-1129 | 11-29 | FAILURE | fix(batchf): 统一错误信封 B1+B2 |
| 253 | fix/search-command-panel-1130 | 11-29 | FAILURE | feat: 搜索面板重构（Command Palette 双轨 + 即输即算） |
| 255 | fix/user-ai-token-write-scope-2026-11-30 | 11-30 | FAILURE | 补齐个人 AI 接口的 API Token write scope 权限校验 |
| 258 | fix/me-consistency-overview-wiring-1130 | 11-30 | FAILURE | fix(me): wire overview page, shell key expansion, growth shell |
| 259 | fix/ci-red-combined-1130 | 11-30 | FAILURE | fix(ci): combine PG boolean, docker-smoke identity/admin token |
| 261 | fix/import-e2ee-1130 | 11-30 | FAILURE | feat(import): E2EE vault sync, privacy gate, health probe |
| 265 | fix/drama-hub-rework-1130 | 11-30 | FAILURE | 短剧专区重构：统一数据管线 + 峰值徽章 + 追剧角标修复 |
| 268 | fix/display-view-layered-1130 | 11-30 | SUCCESS | 展示视图分层重构：11 风格映射 + 密度/锚点/抽屉修复 |
| 286 | fix/peer-design-1201 | 12-01 | FAILURE | 设计优化：同行实测驱动的排版/字体/图标 P0 改进 |
| 291 | fix/home-rawcounts-1202 | 12-02 | FAILURE | fix(home): 首页收录总数求和改走 Map 契约 helper |

- 25 个冲突 PR 中 22 个 CI FAILURE、2 个 SUCCESS（#217、#268）、1 个 NONE（#118，从未跑过 CI）；17 个创建于 11-23–11-29，8 个创建于 11-30–12-02。
- 另注：中途一次服务重启清空了 /tmp，原始 JSON 已改存持久化目录（见文首），数据是重启后重拉的同一快照，两次 GraphQL 全量结果一致（135 / 89 / 7 / 39 / 25 / 0）。
