#!/usr/bin/env node
/**
 * 文档索引的单一事实源生成器（零依赖，Node >= 20 / 实测 Node 24.22.2）。
 *
 * 背景：docs/ 下 .md 按「日期 + 轮次」平铺，光看文件名分不清
 * 「现行 / 历史 / 提案」，也无从阻止并行会话新增 .md 而无人登记。
 * 本脚本把 docs/ 下每一份 .md 收进 docs/docs-index.json
 * （machine-readable），并给 --check 模式做棘轮：磁盘或 Git 索引
 * 出现未登记/不一致的 .md 就 exit 1。
 *
 * 口径（2026-12-17，PR #867 重构）：
 *   - tracked/source 只由真实执行 `git ls-files -z -- docs` 决定，
 *     逐份与磁盘枚举取交集标注。
 *   - -z 分隔避免中文路径被 core.quotepath 引号转义而漏数/错位。
 *   - Git 不可用直接失败（exit 1），不返回 null 跳过校验——跳过
 *     等于 tracked/source 无从核对时的假绿。
 *   - Git 已跟踪但磁盘缺失（删除未暂存等）在生成时直接抛错，
 *     不生成与实物矛盾的索引。
 *   - source 只取 git-tracked / disk-extra 两值：未跟踪 .md（含
 *     docs/adr/*.md）一律 disk-extra，docsMdUntrackedAdr 仅作动态
 *     计数；一旦 git add 并重生成，自动转为 git-tracked。
 *   - --check 全量语义校验：条目重复/形状非法、tracked 与 source
 *     互洽、每份条目与 git ls-files 实际跟踪状态一致、Git 已跟踪
 *     文档不得未登记、counts 与实测一致；另保留磁盘增删与结构检查。
 *   - deliverables/ 与 scripts/check-*.mjs 清单仍为静态登记
 *     （用途需逐份读源码确认，不按文件名猜），--check 校验其计数。
 *
 * 用法：
 *   node scripts/gen-docs-index.mjs            # 默认：重新生成 docs/docs-index.json
 *   node scripts/gen-docs-index.mjs --check    # 校验：未登记/不一致/JSON 非法 → exit 1
 *   node scripts/gen-docs-index.mjs --help     # 打印用法
 *
 * 退出码：0 = 生成成功 / 校验通过；1 = 校验失败或 Git 不可用；2 = 参数错误。
 *
 * 注意：本脚本只写 docs/docs-index.json（且仅在默认生成模式下写）。
 * --check 模式全程只读，不修改任何文件，可安全接入 CI / pnpm verify。
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DOCS_DIR = join(ROOT, "docs");
const OUT = join(ROOT, "docs", "docs-index.json");
const argv = process.argv.slice(2);

// ---------------- 静态登记：文档状态分类 / deliverables / check 脚本用途 ----------------
// tracked/source 不在此登记，由 git ls-files 运行时实测（见 gitTrackedDocs）。

// generatedAt 用运行时钟（与 gen-docs-metrics.mjs 同口径）：写死常量会让索引永久停在
// 建索引那天（2026-11-06），无法反映真实重出时刻；--check 不比对本字段，故不影响门禁。
const GENERATED_AT = new Date().toISOString();

/** 文档状态分类（现行 / 历史 / 提案 / 索引 / 决策记录），按「我要做什么」组织。 */
const DOC_STATUS = {
  "INDEX.md": "index",
  "CODEBASE_OVERVIEW.md": "current",
  "CODEBASE_FILE_INDEX.md": "current",
  "BACKUP-RUNBOOK.md": "current",
  "VIDEO-CATALOG-MIGRATION.md": "current",
  "ASYNC-RESTORE-DESIGN.md": "current",
  "ASYNC-RESTORE-REVIEW-2026-10-25.md": "current",
  "TESTING-CONVENTIONS.md": "current",
  "TESTING-STRATEGY.md": "current",
  "ROUTE-STATE-CONVENTIONS.md": "current",
  "CSP-ROLLOUT.md": "current",
  "OBSERVABILITY.md": "current",
  "CI-BRANCH-PROTECTION.md": "current",
  "security-notes.md": "current",
  "CODE-EXECUTION-ISOLATION-2026-11-01.md": "current",
  "BILI-PARSE-CREDENTIAL-BUDGET-2026-11-01.md": "current",
  "DESIGN-SYSTEM.md": "current",
  "GATES-OPERATIONS.md": "current",
  "wiki/README.md": "current",
  "wiki/01-architecture.md": "current",
  "wiki/02-api.md": "current",
  "wiki/03-web.md": "current",
  "wiki/04-core.md": "current",
  "wiki/05-store.md": "current",
  "wiki/06-ai.md": "current",
  "wiki/07-mcp.md": "current",
  "wiki/08-scripts-docker.md": "current",
  "wiki/09-run-and-test.md": "current",
  "wiki/10-bento-diy-and-advanced-algorithms.md": "current",
  "wiki/11-operations.md": "current",
  "wiki/12-user-center.md": "current",
  "seo/ISR-ROUTES.md": "current",
  "seo/link-architecture-navhub.md": "current",
  "seo/tag-descriptions-draft.md": "current",
  "seo-keyword-research.md": "historical",
  "SEO-TEMPLATE-COPY-AUDIT-2026-10-21.md": "historical",
  "adr/README.md": "decision",
  "adr/0001-lite-single-instance-constraint.md": "decision",
  "adr/0002-strip-types-production-runtime.md": "decision",
  "adr/0003-coverage-threshold-single-source.md": "decision",
  "adr/0004-hub-gateway-path-whitelist-vs-ssrf-guard.md": "decision",
  "adr/0005-web-overlay-source-of-truth-and-mirror-boundary.md": "decision",
  "adr/0006-job-runner-single-writer-convergence.md": "decision",
  "DOCUMENT-ANCHOR-MIGRATION.md": "current",
  "MAINTENANCE-AGENT-SPEC.md": "current"
};

/** 15 个 deliverables 顶层子目录（Get-ChildItem -Directory 实测，含 1 个空目录）。 */
const DELIVERABLES_DIRS = [
  "ai3-stream-2026-10-28",
  "ai4a-canvas-2026-10-28",
  "ai4b-probe-2026-10-28",
  "ai4c-review-2026-10-29",
  "ai5-vector-2026-10-30",
  "ai6-cost-2026-10-30",
  "brand-admin-logo-2026-10-30",
  "code-scan-2026-11-01",
  "e2e-ui-2026-10-26",
  "engineering-assurance",
  "navhub-upgrade-2026-11-01",
  "plugin-health",
  "verify-archive-2026-10-30",
  "verify-archive-2026-10-30-pm",
  "web-audit"
];

/** 20 份 .md 报告的真实路径（磁盘全量，任务书说 19，按 20 份真实名称登记）。 */
const DELIVERABLES_REPORTS = [
  "ai3-stream-2026-10-28/README.md",
  "ai4a-canvas-2026-10-28/README.md",
  "ai4b-probe-2026-10-28/README.md",
  "ai4c-review-2026-10-29/README.md",
  "ai5-vector-2026-10-30/README.md",
  "ai6-cost-2026-10-30/README.md",
  "brand-admin-logo-2026-10-30/README.md",
  "deep-scan-report-2026-10-31.md",
  "e2e-ui-2026-10-26/REPORT.md",
  "e2e-ui-2026-10-26/results/08-raw-summary.md",
  "engineering-assurance/design-review-testing-process-2026-10-25.md",
  "navhub-upgrade-2026-11-01/REPORT.md",
  "navhub-upgrade-2026-11-01/phase2-ux-spec.md",
  "navhub-upgrade-2026-11-01/verify-f123/f4-verification-report.md",
  "plugin-health/设计-插件智能体检与AI自愈增强.md",
  "verify-archive-2026-10-30-pm/README.md",
  "verify-archive-2026-10-30/README.md",
  "web-audit/ux-review-2026-10-31/phase1-visual.md",
  "web-audit/检测报告.md",
  "web-overlay-audit-2026-11-06.md"
];

/** check-*.mjs 的真实用途（逐份读文件头注释 / 源码确认；2026-11-29 补 check-pg-suite.mjs）。 */
const CHECK_SCRIPTS = [
  ["check-isr-routes.mjs", "ISR 路由门禁：构建产物 + --live 线上形态抽查，防 Next 16 读 searchParams 触发 DYNAMIC_SERVER_USAGE 500"],
  ["check-upstream-ref.mjs", "上游底座 ref 一致性：DEFAULT_REF / Dockerfile ARG / UPSTREAM.md / compose build arg 四处同源"],
  ["check-syntax.mjs", "语法快速门禁：用 esbuild 秒级解析 TS/TSX（不依赖 tsc 项目配置，与 TS 7 解耦）"],
  ["check-large-files.mjs", "大文件入库守卫：--staged 默认 50 MiB / --unpushed 扫未推送 blob，防 100 MiB 推送被拒"],
  ["check-committed-refs.mjs", "提交完整性：已跟踪文件不得引用未入库文件（仓库内相对引用 / package.json 的 node scripts/x.mjs）"],
  ["check-client-node-imports.mjs", "客户端模块图不得 import node 内建模块（防 'use client' 把 crypto/buffer 打进首屏）"],
  ["check-core-mirrors.mjs", "core 镜像一致性：读 HEAD 提交内容，防 packages/core 改了而 overlay 镜像没重生成"],
  ["check-component-contracts.mjs", "组件 props 契约静态检查：调用点多传未声明属性 / 必填属性全没传（正则，非 AST）"],
  ["check-gates-registry.mjs", "门禁清单对账：scripts/gates.json ↔ pre-commit ↔ pre-push ↔ ci.yml 三向一致"],
  ["check-hooks-fresh.mjs", "钩子新鲜度：.git/hooks 生成物仍是 install-git-hooks.mjs 的产物（仅 pre-commit 跑）"],
  ["check-commit-closure.mjs", "提交闭包：按「HEAD 缺了哪些符号」判定一组文件能否作为完整提交（少文件 / 多带别人半成品）"],
  ["check-rate-limit-exemption.mjs", "限流豁免集成覆盖：预览站上 A/B 验证 SSR 取数不再 429 降级成 noindex 壳"],
  ["check-bundle-budget.mjs", "首屏 JS 预算：从构建产物静态统计路由初始 chunk（扣除异步 chunk / polyfills）"],
  ["check-dom-budget.mjs", "DOM 节点预算：预渲染产物元素数逐路由上限 + 活档量首页初始 DOM 与展开单帧新增卡数（防一次全量挂载长任务回归）"],
  ["check-public-asset-size.mjs", "P0-5 公共静态资源单文件体积门禁：brand-icons SVG ≤50KB / 其他 ≤120KB、min.js gzip ≤50KB、json ≤250KB"],
  ["check-cleanup-coverage.mjs", "清理动作覆盖每条出口（登记制 CLEANUP_RULES），尤其提前 return 绕过 finally"],
  ["check-source-truth.mjs", "读路径事实源判据必须是显式开关（如 resolveVideoStoreMode() === 'db'），不许按哪边数据多"],
  ["check-deps-integrity.mjs", "依赖完整性：抓 pnpm Windows EPERM 安装半途而废导致的「被装残的包」"],
  ["check-defused-thickness.mjs", "撤防账厚度棘轮：比对 explain-ci-failure --defused --json 快照的道数，防写侧漏登记"],
  ["check-web-overlay.mjs", "apps/web 与 apps/web-overlay 一致性：正向漂移失败 exit 1，反向只告警（可选 --fix）"],
  ["check-search-recall.mjs", "检索召回回归器：起盘上引擎 + 临时库副本，重放金标集之外的「召不回来」缺陷探针"],
  ["check-rest-contract-coverage.mjs", "REST 契约覆盖率：路由表 ↔ RESPONSE_SCHEMA_BINDINGS 对账，写路由 100% 绑定或进 allowlist"],
  ["check-commit-atomicity.mjs", "提交原子性：本次提交的测试不得依赖「脏了但没提交」的源码 / 非代码文件"],
  ["check-import-boundaries.mjs", "依赖边界：规则表化「谁能 import 谁」，防 overlay 直接 import @navhub/core 在镜像里 TS2307"],
  ["check-sparsity.mjs", "分类稀疏度巡检：拉 :8787 /api/categories 与 counts，核验 18 根 / 215 叶站点数 ≥20 达标率并抽查权重排序"],
  ["check-ci-gate.mjs", "CI 合并门禁离线校验：解析 ci.yml 全部 jobs 与 ci-passed 的 needs 聚合关系并断言"],
  ["check-coverage.mjs", "覆盖率取数：只读 vitest JSON，出数 / --thresholds 判红 / --max-age 防旧数据假绿"],
  ["check-plan-status.mjs", "计划项 → 落地证据收口：按符号名 / 特征字符串判定 docs/plan-status.json 的 landed 证据"],
  ["check-env-surface.mjs", "配置面登记棘轮：process.env.NAVHUB_* 新增未登记变量判红（against scripts/env-surface.json）"],
  ["check-audit-exceptions.mjs", "依赖审计例外到期：ghsa/reason/owner/expiresAt 齐全，过期判红，可 --emit-ignore"],
  ["check-governance.mjs", "治理门禁聚合器：把 plan-status / env-surface / audit-exceptions 三条单一事实源合成 verify 一步"],
  // ---- 以下 12 份为 2026-11-08 补齐（原清单固定 30 份，磁盘实物已有 42 份）----
  ["check-csp-browser-route-guard.mjs", "零回环浏览器 CSP 响应头守卫：Playwright page.route 进程内下发 hash 档 CSP 头与测试 HTML，真实 Chromium 核验匹配脚本执行、未授权脚本被拦截触发 securitypolicyviolation、双视口无横向溢出"],
  ["check-csp-microcache-inprocess.mjs", "零回环 CSP 微缓存 CI 守卫运行器：串联 vitest 进程内直调守卫、探针无网络自检与 CSP 双档位头契约校验，可选 --browser 真实浏览器拦截校验"],
  ["check-csp-headers.mjs", "CSP 双档位契约测试：隔离 env 档位加载同一份 next.config.js 的 headers()，断言默认档不下发、enforce 档下发的策略（不依赖 Docker）"],
  ["check-db-integrity.mjs", "数据库引用完整性 + 保留策略健康（只读）：扫 9 项孤儿引用（关联表指向不存在的 sites/categories），并检查 events/audit_logs/search_history/site_archives/health_checks 五张表的保留期积压，过期占比 >50% 且 >5000 行判红"],
  ["check-dead-modules.mjs", "死模块候选扫描棘轮：overlay 内 0 引用模块，仅「不在基线里的新候选」判红；BASELINE_NOTES 逐份登记 keep/delete 结论"],
  ["check-file-line-ratchet.mjs", "文件行数棘轮：源码文件 1000 行阈值，存量巨石逐个登记基线（file-line-ratchet-baseline.json，含拆分批次）只降不升，新文件超阈值或基线文件回增判红；--update-baseline 只收紧"],
  ["check-tag-data.mjs", "标签数据护栏（只读）：扫全库站点，报告零标签站点 / 超长标签(CJK>6) / 单卡包含关系三类瑕疵；--strict 时任一违规退出码 1，用于防新增站点漏填标签与分类名复读回归"],
  ["check-root-hygiene.mjs", "根目录卫生门禁：检查已跟踪及未跟踪且未被忽略的根目录条目，命中 diag-/measure-/verify-/shot-/probe- 一次性脚本、*-notes.md 过程笔记或 *-evidence/ 验证据目录即报错；--strict 用于 CI，防止临时产物再堆回仓库根目录"],
  ["check-frontend-typecheck.mjs", "前端类型门禁棘轮：校验 apps/web（构建镜像）的 tsc --noEmit 错误数必须为 0，改 overlay 后需先同步镜像再跑"],
  ["check-generated-all.mjs", "生成/镜像链聚合入口：core 镜像 / 路由策略 / REST 契约 / overlay→web / 同构副本 / 插件清单六条链一次跑完，任一退出非 0 即整体判红"],
  ["check-health-coverage.mjs", "健康探测覆盖与新鲜度 SLO（只读）：已探测样本中超 7×24h 比例 ≤5%、单类目未探测占比 ≤20%"],
  ["check-icon-coverage.mjs", "图标覆盖门禁：种子数据（navigation.json + seed-data.json）每站必须有可用图标，无图标站逐站登记待取队列且总数只降不升，本地引用悬空直接判红（替代原 check-icons 人工探针）"],
  ["check-navigation-health.mjs", "导航健康数据可信口径：重算 trustworthy_fail_rate / untested_rate 双口径，守住「探测中止不得算 unverified」"],
  ["check-numeric-env.mjs", "数值型环境变量守卫：全仓 Number(process.env.X) 读取点所在文件须有 isFinite 校验或钳位/兜底，防 NaN 静默进超时与上限"],
  ["check-quarantine.mjs", "E2E 隔离台账校验：标记形态 / e2e/QUARANTINE.md 五字段 / 到期日 ≤14 天，形状非法即红（政策唯一来源是 TESTING-STRATEGY.md §4.3）"],
  ["check-strip-syntax.mjs", "strip-types 不兼容语法守卫：apps/api 内的 enum / namespace / 构造函数参数属性 / 装饰器任一命中即违规（tsc 全绿也测不出运行时抛错）"],
  ["check-web-config-parity.mjs", "前端配置唯一事实源断言：apps/web 与 overlay 的 next.config.js / package.json / tsconfig.json 必须同源"],
  ["check-no-explicit-any.mjs", "显式 any 棘轮守卫：按文件基线只减不增（TypeScript 语法树数 AnyKeyword，口径与 eslint 一致）；--staged 供 pre-commit 只查暂存集"],
  ["check-a11y-token-changed.mjs", "冷区 a11y token 变更门禁：pre-push 只扫改动 overlay 文件，防新引入冷区 a11y token 违例"],
  ["check-hub-id.mjs", "hubId 映射门禁：hubId 与导航 id 不一致或重复即失败，缺失仅告警；可传 --hub-list 交叉校验中枢 id 与归一化 URL"],
  ["check-no-raw-palette.mjs", "raw palette 棘轮守卫：按文件基线限制 overlay 源码中的 Tailwind 彩色调色板类只减不增，防绕过语义 Token 与高对比模式"],
  ["check-root-hygiene.test.mjs", "根目录卫生门禁单测：锁定未跟踪探针文件纳入扫描、目录折叠与永久 scripts 探针放行规则"],
  ["check-pg-suite.mjs", "PG 跨方言 pre-push 左移门禁：无 PG 时只跑三条静态接线（e2e 清单登记 / runRollup 传 dialect / JobRunner 复用），并显式打印 SKIP 与覆盖不到什么；有 NAVHUB_TEST_DATABASE_URL 时才真跑 test:pg:suite"],
  ["check-pseudo-guards.mjs", "伪守卫静态棘轮（W147）：扫 509 个测试文件，圈出读源码文本的结构性恒绿/恒红断言（C1 indexOf 顺序高危 / C2 剥注释后只在注释 / C3 常量自证），高危集与 C1 总数只许减不许增，C2/C3 恒为 0"],
  ["check-pseudo-guards.test.mjs", "伪守卫门禁单测（自执行 node 脚本，非 vitest 套件）：钉住三条判据的分类与收集集口径，防掩码器误杀或高危集漏判"],
  ["check-comment-only-assertions.mjs", "W178 假绿守卫门禁：抓断言只靠源码注释通过的 toContain（与 pseudo-guards C2 互补，C2 抓剥注释后恒红，本门禁抓原文假绿），棘轮只许减不许增"],
  ["check-comment-only-assertions.test.mjs", "W178 假绿守卫门禁单测（自执行 node 脚本，非 vitest 套件）：钉住原始读取变量识别与去注释比对判据"],
  ["check-site-search-index.mjs", "W285 检索索引列覆盖率验收（只读）：活跃站点（deleted_at IS NULL AND enabled）的 fts_tokens / pinyin_full / pinyin_initials 任一为空即判红，防迁移遗漏/手工改库导致搜索静默漏召回；库复制到临时目录打开，不碰 data/navhub.db 本体"],
  ["check-site-metadata-quality.mjs", "站点元数据质检（P0 数据止血）：扫实体串台/竞品名误植、描述内部重复句尾、共享主域多产品清单；默认只读报告，--json 出 JSON，--fix 自动清洗高置信度脏文案，--db 指定 sqlite 路径"],
  ["check-first-screen-baseline.mjs", "W301 首屏性能基线门禁（同机 A/B）：4 高价值页 HTML 体积 3 次采样取 maxObserved 入基线 JSON（含机器指纹/采样时间），当前 max 超基线×(1+slack) 判红；跨机指纹不符拒绝并强制重采，杜绝跨机比数字（W249 api-bench 教训）"],
  ["check-pr-test-evidence.mjs", "PR 正文测试证据检查：PR 上下文里判正文含「## 测试证据」一节且节内有真实围栏代码块输出（≥20 非空白字符、非模板占位），非 PR 上下文跳过；把 PR 模板的测试证据要求落成机器可判"],
  ["check-sites-budget.mjs", "/sites 首屏 JS 预算复核薄壳：prod 构建后按 Turbopack 口径静态复核 /sites 与 /sites/p/[n] 是否在 bundle-budget.json 预算内，只读不改预算与产物"],
  ["check-generated-consistency.mjs", "跨生成物一致性校验（GOV-28/R3-97）：只读比对 metrics.json / docs-index.json / FILE_INDEX 三者的公共口径（docsMd、testFiles、check 脚本数、FILE_INDEX 合计），各自 --check 全绿但互相矛盾时判红；--source-only 只查迁移 manifest 与 check 脚本登记（PR 阶段用，不依赖三件套）"],
  ["check-generated-not-in-pr.mjs", "PR 阶段禁带文档生成物三件套（方案 B2 PR 侧闸，#1019）：pull_request diff 含 docs/CODEBASE_FILE_INDEX.md / docs/docs-index.json / docs/metrics.json 任一精确路径即判红，合并后由 regen-generated-docs 统一重出；非 PR 上下文跳过"],
  ["check-extensions.mjs", "扩展删除不回潮守卫：extensions/ 目录、/extension 路由、extension API 任一重新出现即判红（2026-12-11 扩展功能整体删除后设立，CI gate-extensions 步骤执行）"],
  ["check-schema-parity.mjs", "Schema 三源一致性门禁（后端升级 §3.1）：静态解析 driver.ts 双份 DDL（DDL_SQLITE/DDL_PG）、schema.ts Drizzle 表与 migrate.ts COLUMN_ALTERS/版本化迁移的表/列集合，三方不一致即阻断；方言专属差异须登记 schema-parity-exemptions.json，过期豁免同样判红"],
  ["check-page-payload-budget.mjs", "页面载荷预算门禁：关键页 HTML 总字节 + RSC flight 字节上限（bundle/html 旧门禁看不见的文档膨胀），缺文件/非 200/截断一律失败"],
  ["check-file-line-ratchet.test.mjs", "文件行数棘轮判据自检（vitest）：回放存量巨石回增与新文件超阈值两种真实旧错形态断言判红，防放宽阈值或 --update-baseline 抬高基线"],
  ["check-destructive-migrations.mjs", "破坏性迁移守卫（2026-12-18 安全改造）：查 base..head 全 diff 新增行 DROP/TRUNCATE/ALTER...DROP 与既有迁移改/删/重命名，deploy.yml 真部署硬阻断、放行仅 dispatch 显式"],
  ["check-destructive-migrations.test.mjs", "破坏性迁移守卫单测（vitest）：复刻旧内联逻辑逐条证明其漏检（改既有迁移/DROP INDEX/TRUNCATE/ALTER DROP CONSTRAINT/删迁移）而新守卫会红"],

];

// ---------------- 动态枚举 docs/ 下的 .md ----------------
function walkMd(dir, base, out) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === ".git") continue;
      walkMd(full, base, out);
    } else if (e.isFile() && e.name.toLowerCase().endsWith(".md")) {
      const rel = relative(base, full).split(sep).join("/");
      out.push(rel);
    }
  }
}

// 取 docs/ 下全部 .md 文档（相对路径，已排序）
function diskDocs() {
  const out = [];
  walkMd(DOCS_DIR, DOCS_DIR, out);
  return out.sort();
}

/** 按文件名前缀推断状态（DOC_STATUS 未显式列出的默认归为 historical/提案）。 */
function inferStatus(rel) {
  if (Object.prototype.hasOwnProperty.call(DOC_STATUS, rel)) return DOC_STATUS[rel];
  if (/^(UPGRADE|AUDIT|GUI-TEST|P3-|PROJECT-PROGRESS|VIDEO-HOTSPOT|SITE-HEALTH|ACCOUNT-LIFECYCLE)/.test(rel)) return "historical";
  if (/(PLAN|PROPOSAL|RECOMMENDATIONS|DESIGN|SCAN|REVIEW|EVAL)/.test(rel)) return "proposal";
  return "historical";
}

// 构建文档索引对象：磁盘枚举与 Git 跟踪集合交集逐份标注来源与状态
function buildIndex() {
  const disk = diskDocs();
  const diskSet = new Set(disk);
  const tracked = gitTrackedDocs();
  const missingOnDisk = [...tracked].filter((rel) => !diskSet.has(rel));
  if (missingOnDisk.length) {
    throw new Error(
      "git 已跟踪但磁盘缺失的 docs .md 有 " + missingOnDisk.length + " 份：" +
        missingOnDisk.map((f) => "docs/" + f).join("、") +
        "（先恢复文件或把删除暂存进 Git，再重新生成索引）",
    );
  }
  const docs = disk.map((rel) => {
    const isTracked = tracked.has(rel);
    return {
      path: rel,
      tracked: isTracked,
      source: isTracked ? "git-tracked" : "disk-extra",
      status: inferStatus(rel)
    };
  });
  return {
    schemaVersion: 1,
    description: "NavHub docs/ 文档索引的单一事实源（由 scripts/gen-docs-index.mjs 生成；--check 防漏登记）",
    generatedAt: GENERATED_AT,
    generator: "scripts/gen-docs-index.mjs",
    counts: {
      docsMdDisk: disk.length,
      docsMdGitTracked: tracked.size,
      docsMdUntrackedAdr: disk.filter((rel) => rel.startsWith("adr/") && !tracked.has(rel)).length,
      deliverablesTopLevelDirs: DELIVERABLES_DIRS.length,
      deliverablesMdReports: DELIVERABLES_REPORTS.length,
      scriptsCheckMjs: CHECK_SCRIPTS.length
    },
    notes: [
      "tracked/source 由生成时真实执行的 git ls-files -z -- docs 决定，逐份与磁盘枚举取交集。",
      "source 仅有 git-tracked 和 disk-extra 两种：是否被跟踪完全由 git ls-files -z -- docs 决定；ADR 的 decision 状态由 DOC_STATUS/inferStatus 表达，docsMdUntrackedAdr 独立按磁盘 ADR 路径与 Git 跟踪集合动态计算；git add 后重生成即自动转为 git-tracked。",
      "任务书给的 deliverables/ 19 份报告 = 旧口径；磁盘实存 20 份 .md，按真实名称全量登记，不凑数删减。",
      "本索引只登记 docs/ 下的 .md；docs/ 下另有 metrics.json / plan-status.json 等非 .md 文件，由各自生成器负责（metrics.json 见 scripts/gen-docs-metrics.mjs）。",
      "docs/_archive/README.md、docs/seo/CURRENT.md、scripts/INDEX.md、deliverables/INDEX.md 是治理新建的人读文档；其中位于 docs/ 下的两份会由 --check 自动纳入登记范围。"
    ],
    docs,
    deliverables: {
      topLevelDirs: DELIVERABLES_DIRS,
      mdReports: DELIVERABLES_REPORTS
    },
    scripts: {
      checkMjs: CHECK_SCRIPTS.map(([file, purpose]) => ({ file, purpose }))
    }
  };
}

// 把索引对象序列化成带尾换行的标准 JSON 文本
function canonicalize(obj) {
  return JSON.stringify(obj, null, 2) + "\n";
}

// 读现有索引文件：不存在返回 null，解析失败返回错误信息
function loadExisting() {
  if (!existsSync(OUT)) return null;
  try {
    return { text: readFileSync(OUT, "utf8"), json: JSON.parse(readFileSync(OUT, "utf8")) };
  } catch (e) {
    return { error: e.message };
  }
}

/**
 * git ls-files 口径的 docs/*.md 集合（相对 docs/ 的路径）。
 * -z 分隔：中文路径不被 core.quotepath 引号转义。Git 不可用直接抛错，
 * 不返回 null 跳过——tracked/source 无从核对时必须判红而非假绿。
 */
function gitTrackedDocs() {
  let out;
  try {
    out = execFileSync("git", ["ls-files", "-z", "--", "docs"], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    throw new Error("git ls-files -z -- docs 执行失败，tracked/source 无从核对：" + e.message);
  }
  return new Set(
    out.split("\0").filter((f) => f.startsWith("docs/") && f.toLowerCase().endsWith(".md")).map((f) => f.slice("docs/".length)),
  );
}

/**
 * tracked/source 全量语义校验（2026-12-17，PR #867）：
 * 每份条目的 tracked/source 必须与 git ls-files 实际跟踪状态逐份一致，
 * 不能只数条目数——已提交文档若被误标 tracked=false/source=disk-extra，
 * 只数条目数的校验查不出来。
 * 覆盖：条目重复、形状非法（source 只许 git-tracked / disk-extra）、
 * tracked/source 互洽且与 Git 实际一致、Git 已跟踪未登记、索引标
 * 已跟踪但 Git 无此文件、counts 实测。
 */
function trackedSourceProblems(idx, gitTracked, disk) {
  const problems = [];
  const diskSet = new Set(disk);
  const seen = new Set();
  let trackedEntries = 0;
  let adrUntrackedEntries = 0;
  for (const d of idx.docs) {
    if (!d || typeof d.path !== "string" || !d.path) {
      problems.push("索引条目形状非法：path 缺失或非字符串（" + JSON.stringify(d) + "）");
      continue;
    }
    if (seen.has(d.path)) problems.push("索引条目重复：docs/" + d.path);
    seen.add(d.path);
    if (typeof d.tracked !== "boolean" || !["git-tracked", "disk-extra"].includes(d.source)) {
      problems.push("tracked/source 形状非法：docs/" + d.path + " tracked=" + d.tracked + " source=" + d.source);
      continue;
    }
    if ((d.source === "git-tracked") !== d.tracked) {
      problems.push("tracked/source 不互洽：docs/" + d.path + " tracked=" + d.tracked + " source=" + d.source + "（tracked=true 必须且只能是 source=git-tracked）");
    }
    const inGit = gitTracked.has(d.path);
    if (d.tracked !== inGit) {
      problems.push(
        "tracked 与 git ls-files 不一致：docs/" + d.path + " 索引 tracked=" + d.tracked +
          "，git ls-files " + (inGit ? "已跟踪" : "未跟踪") + "（重生成索引或核对 Git 暂存状态）",
      );
    }
    const expectedSource = inGit ? "git-tracked" : "disk-extra";
    if (d.source !== expectedSource) {
      problems.push("source 与 git ls-files 不一致：docs/" + d.path + " source=" + d.source + "，应为 " + expectedSource);
    }
    if (d.tracked) trackedEntries += 1;
    if (!d.tracked && d.path.startsWith("adr/")) adrUntrackedEntries += 1;
  }
  for (const f of gitTracked) {
    if (!seen.has(f)) problems.push("git 已跟踪但索引未登记：docs/" + f);
    if (!diskSet.has(f)) problems.push("git 已跟踪但磁盘缺失：docs/" + f);
  }
  const counts = idx.counts;
  if (!counts || typeof counts !== "object") {
    problems.push("counts 缺失或形状非法");
  } else {
    if (counts.docsMdDisk !== disk.length || counts.docsMdDisk !== idx.docs.length) {
      problems.push("counts.docsMdDisk=" + counts.docsMdDisk + " 与磁盘实测 " + disk.length + " / 索引条目 " + idx.docs.length + " 不符");
    }
    if (counts.docsMdGitTracked !== gitTracked.size || counts.docsMdGitTracked !== trackedEntries) {
      problems.push("counts.docsMdGitTracked=" + counts.docsMdGitTracked + " 与 git ls-files 实测 " + gitTracked.size + " / 索引已跟踪条目 " + trackedEntries + " 不符");
    }
    const adrUntrackedDisk = disk.filter((rel) => rel.startsWith("adr/") && !gitTracked.has(rel)).length;
    if (counts.docsMdUntrackedAdr !== adrUntrackedEntries || counts.docsMdUntrackedAdr !== adrUntrackedDisk) {
      problems.push("counts.docsMdUntrackedAdr=" + counts.docsMdUntrackedAdr + " 与索引未跟踪 adr 条目 " + adrUntrackedEntries + " / 磁盘未跟踪 adr 实测 " + adrUntrackedDisk + " 不符");
    }
  }
  return problems;
}

// 检查现有索引与磁盘/Git 是否一致：增删、重复、计数与语义不一致都记问题
function check() {
  const problems = [];
  const existing = loadExisting();
  if (!existing) {
    problems.push("docs/docs-index.json 不存在 → 先跑默认生成模式");
  } else if (existing.error) {
    problems.push("docs/docs-index.json 不是合法 UTF-8 JSON：" + existing.error);
  } else {
    const idx = existing.json;
    if (!idx || typeof idx !== "object" || !Array.isArray(idx.docs)) {
      problems.push("docs/docs-index.json 形状非法：缺 docs 数组");
    } else {
      const registered = new Set(idx.docs.map((d) => d && d.path).filter(Boolean));
      const disk = diskDocs();
      const diskSet = new Set(disk);
      for (const f of disk.filter((rel) => !registered.has(rel))) {
        problems.push("新增 .md 未登记：docs/" + f);
      }
      for (const f of [...registered].filter((rel) => !diskSet.has(rel))) {
        problems.push("索引里登记但磁盘已不存在：docs/" + f);
      }
      if (idx.counts && idx.counts.scriptsCheckMjs !== undefined && idx.counts.scriptsCheckMjs !== CHECK_SCRIPTS.length) {
        problems.push("counts.scriptsCheckMjs 与清单长度不符");
      }
      if (idx.counts && idx.counts.deliverablesMdReports !== undefined && idx.counts.deliverablesMdReports !== DELIVERABLES_REPORTS.length) {
        problems.push("counts.deliverablesMdReports 与清单长度不符");
      }
      problems.push(...trackedSourceProblems(idx, gitTrackedDocs(), disk));
    }
  }
  // 人读文档存在性（只检查，不修改）
  for (const f of ["docs/_archive/README.md", "docs/seo/CURRENT.md", "scripts/INDEX.md", "deliverables/INDEX.md"]) {
    if (!existsSync(join(ROOT, f))) problems.push("人读文档缺失：" + f);
  }
  if (problems.length) {
    console.error("[docs-index] ❌ --check 未通过（" + problems.length + " 项）：");
    for (const p of problems) console.error("  - " + p);
    console.error("  修法：PR 阶段勿带三件套（方案 B2，合并后由 regen job 统一重出）；main 上出现此红说明 regen 未落地，查 regen-generated-docs workflow，勿本地 regen 提交。");
    process.exit(1);
  }
  const idx = existing.json;
  console.log("[docs-index] ✅ --check 通过：docs/ 下 " + diskDocs().length + " 份 .md 全部已登记" +
    "（git 已跟踪 " + idx.counts.docsMdGitTracked + " / 未跟踪 adr " + idx.counts.docsMdUntrackedAdr + "，与 git ls-files 逐份一致）；" +
    "deliverables/ " + idx.counts.deliverablesMdReports + " 份报告 / " + idx.counts.deliverablesTopLevelDirs + " 个子目录；" +
    "scripts/ " + idx.counts.scriptsCheckMjs + " 个 check-*.mjs。");
  /**
   * 非致命告警：check-*.mjs 登记数与磁盘实物不一致时必须看得见，
   * 没登记的脚本「存在但没人知道它做什么」正是本门禁想防的假绿；
   * 不直接判红以免立刻打断 CI，由维护者补齐清单（用途逐份读源码）。
   */
  const liveCheckMjs = readdirSync(join(ROOT, "scripts")).filter(
    (n) => n.startsWith("check-") && n.endsWith(".mjs"),
  ).length;
  if (liveCheckMjs !== idx.counts.scriptsCheckMjs) {
    console.warn(
      "[docs-index] ⚠ check-*.mjs 登记数与实物不符：登记 " + idx.counts.scriptsCheckMjs +
        "，实物 " + liveCheckMjs + "。请把缺的 " + (liveCheckMjs - idx.counts.scriptsCheckMjs) +
        " 份补进本脚本的 check 清单（每项都要写真实用途，别按文件名猜）。",
    );
  }
  process.exit(0);
}

// 生成文档索引 JSON 并写盘（写盘操作），打印计数后退出 0
function generate() {
  const idx = buildIndex();
  const text = canonicalize(idx);
  writeFileSync(OUT, text, "utf8");
  console.log("[docs-index] 已生成 " + OUT);
  console.log("[docs-index] docs/ .md = " + idx.counts.docsMdDisk + "（git 已跟踪 " + idx.counts.docsMdGitTracked +
    " / 未跟踪 adr " + idx.counts.docsMdUntrackedAdr + "）；deliverables 报告 " + idx.counts.deliverablesMdReports +
    "；scripts check-*.mjs " + idx.counts.scriptsCheckMjs + "。");
  process.exit(0);
}

// 打印用法与退出码说明
function help() {
  console.log("用法：");
  console.log("  node scripts/gen-docs-index.mjs            # 重新生成 docs/docs-index.json（默认）");
  console.log("  node scripts/gen-docs-index.mjs --check    # 校验：新增 .md 未登记 / JSON 非法 → exit 1");
  console.log("  node scripts/gen-docs-index.mjs --help     # 本帮助");
  console.log("退出码：0 成功 / 1 校验失败 / 2 参数错误");
}

const unknown = argv.filter((a) => a !== "--check" && a !== "--help" && a !== "-h");
if (unknown.length) {
  console.error("[docs-index] 未知参数：" + unknown.join(" "));
  help();
  process.exit(2);
}
if (argv.includes("--help") || argv.includes("-h")) { help(); process.exit(0); }
try {
  if (argv.includes("--check")) { check(); } else { generate(); }
} catch (e) {
  console.error("[docs-index] ❌ " + e.message);
  process.exit(1);
}
