# 网站扫描整改交付证据 · 2026-11-30

## 范围与隔离

需求方已授权自主实施、验证和推送。执行分支 `feat/site-audit-1130`，从 `9092050c` 创建；工作树位于 `C:\Users\88\AppData\Local\Temp\navhub-audit-execute-1130`。主工作区及其他团队的未提交文件未改动。前端事实源仅为 `apps/web-overlay`，`apps/web` 由镜像脚本生成。

## 已实施

- 搜索结果独立收藏按钮；仅在本机写盘成功后更新收藏态，失败提示“这一下没能保存”。
- 收藏页与用户中心常显问答入口；`/ask` 仍为 `noindex,follow`。
- `/drama` 共享 metadata 与 canonical、Open Graph URL。
- `first_visit_navigation` 首访基线/成功事件；复用 CRDT 会话，按 kind/eventId/day 跨站点去重，SQLite/PostgreSQL 部分唯一索引兜底。浏览器开关关闭时不投递；基线失败不发送成功孤儿。
- 巡检补探优先推荐、热门及未探测类目；复核优先逾期与 broken；保留预算与连续失败降级阈值。
- SEO/巡检人口口径显式区分，修复无巡检的手工 broken 被错误认定为失败证据违规。
- PR 构建后 HTTP SEO 门禁、nightly/成功生产部署只读审计与 JSON 证据上传；lint 阈值归零。
- 默认卡片不加载另外八种展示壳；按模式加载仍保留服务端真实链接。
- 浏览器回归定位并修复两处既有问题：标准卡片首次 focus 时挂载 Tooltip 重建链接、丢失焦点；首页 Cookie 重写后 MobileNav 的 SSR 高亮与浏览器路径不一致。
- 最终构建发现 MobileNav 通过 Cookie 解析器带入整份展示注册表，额外增加公共首屏 JS。将模式 ID/规范化抽成轻量事实源，原注册表继续再导出同名契约，不复制合法模式名单。

## 内容与健康基线

数据为只读连接/事务快照，不对主数据库补写或删除内容。明细文件 `site-quality-2026-11-30.json` 包含每条待办的站点/标签 ID，避免只有总数而无法分工。

两种分母有意不同：巡检为未删除且启用；SEO 在此基础上仅计 active。short description 是 trim 后 Unicode 字符数小于 40 的候选，需人工判断，不代表批量生成许可。草稿清单仅按文件名日期与文首状态标记筛选，不代表最后活动时间，也不自动判废。

保存快照的测量时间为 `2026-11-30T14:48:59.747Z`。巡检 4824，SEO 4807；active 4807、broken 16、pending 1。短描述 3636、无标签站点 2419、无描述标签 1897、无可收录站点标签 45、待核对旧草稿 0。

```powershell
node scripts/site-quality-audit.mjs '--db=C:\Users\88\Desktop\web\源码镜像\data\navhub.db' '--specs=C:\Users\88\Desktop\web\源码镜像\docs\specs' '--output=docs/reports/site-quality-2026-11-30.json' | ConvertFrom-Json | Select-Object measuredAt,population,summary | ConvertTo-Json -Depth 5
```

exit 0。输出来自脚本同一只读事务快照；`--output` 使用 UTF-8 且只新建不覆盖（`wx`），CLI 回归验证输出与 stdout 一致、源数据库字节未变化、拒绝覆盖原数据库。

```text
node scripts/check-health-coverage.mjs '--db=C:\Users\88\Desktop\web\源码镜像\data\navhub.db' --check
exit 0
启用站点 4824（active 4807 / broken 16 / 其他 1）｜已探测 1370｜未探测 3454
覆盖率 28.4%｜未探测占比 71.6%
逾期 412/1370 = 30.07%（目标 5%）｜类目超标 209/219
失败证据违规 0｜写路径不一致 0
日预算 240 = 补探 60 + 复核 180｜清未知 58 天｜复核轮完 8 天
```

健康检查不变量通过不等于 SLO 通过：本次已探测 1370/4824（28.4%），未探测 3454（71.6%）；逾期 412/1370（30.07%，目标 5%），209/219 类目超标；失败证据/写路径不一致均为 0。日预算 240（补探 60、复核 180），预计清未知 58 天、复核轮完 8 天，后者仍高于 7 天目标。此批排序修复不能立即消除积压。

内容后续应按 ID 分批采编并引用真实来源；不为清零而编造 3636 条描述、给 2419 条站点硬塞标签，或删除 45 个标签。可在部署端评估补探比例调至约 0.18（同预算下约 43 补探/197 复核）；这样复核约 7 天，清未知约 81 天，需明确取舍。本批不擅改线上配置。

上述 7 天只针对当前已探测的 1370 个站点，不是长期容量承诺。按本次启用分母，稳态全部 4824 站每 7 天复核一轮至少需 690 次/日，且尚未包含补探与重试；当前 240 次/日不足以支持该稳态目标。算术命令与原始输出：

```powershell
$auditStats = [ordered]@{ measuredPopulation = 4824; sevenDaySteadyStateMinimumPerDay = [math]::Ceiling(4824 / 7); currentCheckedPopulation = 1370; currentDailyBudget = 240; proposedBackfill = [math]::Floor(240 * 0.18); proposedRefresh = 240 - [math]::Floor(240 * 0.18) }; $auditStats | ConvertTo-Json
```

exit 0：`measuredPopulation=4824, sevenDaySteadyStateMinimumPerDay=690, currentCheckedPopulation=1370, currentDailyBudget=240, proposedBackfill=43, proposedRefresh=197`。

## 验证记录

以下均为本次工作树实跑。没有 PostgreSQL 测试连接，不能声称验证过 PostgreSQL 运行时；迁移 SQL 与类型检查不能替代真实方言测试。当前缺少生产部署与仓库变量的验证证据，不能声称 nightly 或生产 HTTP 已运行。

### RED → GREEN

```text
pnpm exec vitest run apps/web/test/p3-13-search-result-row.test.ts apps/web/test/drama-metadata.test.ts --reporter=dot
RED exit 1: 2 failed | 4 passed
GREEN exit 0: 6 passed

pnpm exec vitest run apps/api/test/telemetry-first-visit.test.ts --reporter=dot
RED exit 1: 2 failed | 1 passed
pnpm exec vitest run apps/api/test/telemetry-first-visit.test.ts packages/store/test/event-idempotency.test.ts packages/store/test/schema-migrations.test.ts --reporter=dot
GREEN exit 0: 3 files / 31 passed

pnpm exec vitest run packages/store/test/patrol-priority.test.ts --reporter=dot
RED exit 1: 2 failed（排序反例）
pnpm exec vitest run packages/store/test/patrol-priority.test.ts apps/api/test/health-coverage-patrol.test.ts --reporter=dot
GREEN exit 0: 2 files / 9 passed

pnpm exec vitest run scripts/site-quality-audit.test.ts scripts/check-health-coverage.test.ts --reporter=dot
RED exit 1: 3 failed | 12 passed
GREEN exit 0: 15 passed

pnpm exec playwright test e2e/navigation-card-focus.spec.ts --config=tmp/audit-playwright.config.ts
RED exit 1: 1 failed（首次 focus 后 inactive）
GREEN exit 0: 1 passed (17.4s)；原链接节点仍 connected，Space/Escape 通过

pnpm exec vitest run apps/web/test/mobile-nav-hydration.test.ts --reporter=dot
RED exit 1: 12 failed | 1 passed（全部合法 /vm/<mode> 的首页高亮与 / 不同）
pnpm exec vitest run apps/web/test/mobile-nav-hydration.test.ts apps/web/test/mobile-nav.test.ts apps/web/test/mobile-touch-targets.test.ts apps/web/test/navigation-card-health.test.ts apps/web/test/site-card.test.ts --reporter=dot
GREEN exit 0: 5 files / 92 passed (3.92s)

pnpm exec vitest run scripts/view-mode-cookie-budget.test.ts --reporter=dot
RED exit 1: 1 failed | 1 passed（独立浏览器包 11832 B > 2048 B）
pnpm exec vitest run scripts/view-mode-cookie-budget.test.ts apps/web/test/site-display-modes.test.ts apps/web/test/mobile-nav-hydration.test.ts apps/web/test/mobile-nav.test.ts --reporter=dot
GREEN exit 0: 4 files / 48 passed (3.14s)
```

### 定向套件与门禁登记

```text
pnpm exec vitest run apps/web/test/first-visit-delivery.test.ts apps/web/test/visit-session.test.ts apps/web/test/drama-metadata.test.ts apps/web/test/p3-13-search-result-row.test.ts apps/api/test/telemetry-first-visit.test.ts apps/api/test/health-coverage-patrol.test.ts packages/store/test/patrol-priority.test.ts packages/store/test/event-idempotency.test.ts packages/store/test/schema-migrations.test.ts scripts/site-quality-audit.test.ts scripts/check-health-coverage.test.ts scripts/seo-workflow.test.ts scripts/seo-audit.test.ts scripts/lib/seo-audit.test.ts --reporter=dot
exit 0: 14 files / 105 passed (27.99s)

node scripts/check-ci-gate.mjs
exit 0: 解析 12 个作业，ci-passed 聚合 11 个作业；9 作业 / 36 道门禁，5 个可信度声明
pnpm exec vitest run scripts/seo-workflow.test.ts scripts/ci-defused.test.ts scripts/check-ci-gate.test.ts --reporter=dot
exit 0: 3 files / 109 passed (38.65s)
```

CI 定向初跑为 exit 1、2 failed /107 passed：新增 `seo-http` 后门禁数 35→36，负例用通用 SEO 命令定位误命中新 PR 步骤。同步明确计数、将负例定位收窄至生产 URL 命令后重新通过；未删除或放宽负例。

### 全量回归与失败复核

首次全量命令 `pnpm exec vitest run --reporter=dot`，exit 1，原始统计：

```text
Test Files  5 failed | 1242 passed | 2 skipped (1249)
Tests       7 failed | 15631 passed | 35 skipped | 4 todo (15677)
Start       22:54:18
Duration    1578.17s
```

其中五项为 CI 新门禁登记后的关联夹具/计数或命令定位未同步：`check-ci-gate` 两项、`check-defused-thickness` 一项、`ci-defused-thickness` 两项。本轮将门禁计数同步为 36、`check-isr-live` 合成对账夹具同步为 5；合成夹具明确不是历史实跑输出，所有负例保留。另两项 `copilot-stream`、`failure-surface` 各触发一次 30000ms 超时，未修改这两个文件、断言或超时；定向复跑未复现，不能据此断言超时根因。

```text
node scripts/generate-web-mirror.mjs
pnpm exec vitest run scripts/check-ci-gate.test.ts scripts/check-defused-thickness.test.ts scripts/ci-defused-thickness.test.ts scripts/ci-defused.test.ts scripts/seo-workflow.test.ts apps/api/test/copilot-stream.test.ts apps/web/test/failure-surface.test.ts --reporter=dot
exit 0: 7 files / 160 passed (24.15s)
```

定向通过不替代最终固定源码的全量回归；最终全量结果另列。

第二轮全量命令 `pnpm exec vitest run --reporter=dot --reporter=json --outputFile=tmp/audit-vitest-final.json`，输出完整保存到 `tmp/audit-vitest-final.log`，exit 1：

```text
Test Files  1 failed | 1248 passed | 2 skipped (1251)
Tests       1 failed | 15652 passed | 35 skipped | 4 todo (15692)
Start       23:56:51
Duration    1119.36s
```

唯一失败是 `scripts/precommit-select.test.ts` 的“改 check-bundle-budget.mjs”词根回退守卫，`4 > 3`。只读 dry-run 明确选出 `bundle-budget-summary`、`check-bundle-budget`、本批新增的 `view-mode-cookie-budget`、`worker-budget` 四个测试。新增测试仅打包 Cookie 模块，不依赖预算检查脚本；通用文件名词根 `budget` 导致无关选测。将本批新文件改为更准确的 `view-mode-cookie-footprint.test.ts`；2KiB 断言、选测器实现、候选数上限 3 均不改，原测试文件/断言不削弱。上述体积 RED/GREEN 命令记录保留当时原名，以便对应日志。

```text
pnpm exec vitest run scripts/precommit-select.test.ts scripts/view-mode-cookie-footprint.test.ts --reporter=dot
exit 0: 2 files / 21 passed (124.94s)
```

进一步通过生成的选测器做双向只读 dry-run：`NAVHUB_PRECOMMIT_FILES=scripts/check-bundle-budget.mjs, NAVHUB_PRECOMMIT_DRYRUN=1, NAVHUB_PRECOMMIT_NO_GRAPH=1` 时，候选为原有三个测试；将文件改为 `apps/web-overlay/src/lib/modular/view-mode-cookie.ts`、`NO_GRAPH=0` 时，exit 0、`selectedCount=236, cookieFootprintIncluded=true`，证明新名称没有让真实依赖变更漏选该测试。再次全量命令改用 `--outputFile=tmp/audit-vitest-verified.json`，完整日志保存到 `tmp/audit-vitest-verified.log`。

第三轮最终全量保持业务源码、断言与超时不变，实跑命令：

```powershell
pnpm exec vitest run --reporter=dot --reporter=json --outputFile=tmp/audit-vitest-verified.json 2>&1 | Out-File -FilePath tmp/audit-vitest-verified.log -Encoding utf8
$auditVerifiedExit=$LASTEXITCODE
Get-Content -Encoding utf8 tmp/audit-vitest-verified.log -Tail 35
Write-Output "verified full vitest exit code: $auditVerifiedExit"
exit $auditVerifiedExit
```

exit 0，原始统计：

```text
Test Files  1249 passed | 2 skipped (1251)
Tests       15653 passed | 35 skipped | 4 todo (15692)
Start at    00:22:20
Duration    861.84s (tests 55%, import 43%, worker 1%, transform 1%)
Isolate     1251 workers spawned · ~409ms startup each
verified full vitest exit code: 0
```

`rollup-pg` 和 `llm-quota-reservation-pg` 明确因未设置 `NAVHUB_TEST_DATABASE_URL` 而整套跳过；这两套不产生任何 PostgreSQL 运行时覆盖。最终通过不覆盖或抹除前两轮失败证据。此后仅补充交付文档，没有更改业务代码。

### 浏览器

独立 API 8912、Web 3212，仅绑定 loopback，任务与 embedding 关闭。真实种子库含 392 个站点和 2265 个视频，不使用主库。收藏测试通过 HTTP 创建并删除自己的站点夹具。配置与 trace/截图在 worktree 的 `tmp/audit-playwright.config.ts`、`test-results/audit/`，未作为源文件提交。

```powershell
$env:NAVHUB_API_PORT='8912'; pnpm exec playwright test e2e/search-favorite.spec.ts --config=tmp/audit-playwright.config.ts
```

exit 0 原始统计：`6 passed (58.4s)`。覆盖不导航/不开标签、刷新持久化、写盘失败、两页零收藏问答入口、首访同会话/阶段幂等、390px 目标尺寸与无横向溢出。

既有矩阵首次与收藏组合执行为 exit 1、`4 failed / 6 passed (2.8m)`，四档均在 standard 首次 focus 丢失。独立 RED/GREEN 回归确认修复后，再跑矩阵为 exit 1、4 failed：均定位至 Cookie 重写后的 MobileNav 水合属性差异。完整 trace 明确显示首页链接服务端无 `aria-current`、浏览器为 `page`。未屏蔽控制台警告，未修改矩阵断言；最终组合结果在下方收尾记录。

MobileNav 修复后的组合为 exit 1、`10 passed / 1 failed (6.5m)`；仅 1440px 的搜索入口在 SSR 可见但 React 尚未接管时被点击，后续输入框未出现。矩阵只补充点击前等待搜索入口水合的前置条件，原焦点、Cookie 重载、控制台水合告警、65% 文本宽度与溢出等断言均保留。

```powershell
$env:NAVHUB_API_PORT='8912'; pnpm exec playwright test e2e/view-modes-matrix.spec.ts e2e/navigation-card-focus.spec.ts e2e/search-favorite.spec.ts --config=tmp/audit-playwright.config.ts
```

最终 exit 0 原始统计：`11 passed (6.1m)`。四档视口 390×844、1024×768、1280×800、1440×900 均完整遍历 7 种模式。该结果为本机 Chrome 自动化实测，不冒充独立测试工程师签字。

为落盘成功截图，追加 HTML reporter 复跑键盘与收藏七项，exit 0：`7 passed (58.0s)`。命令为 `pnpm exec playwright test e2e/navigation-card-focus.spec.ts e2e/search-favorite.spec.ts --config=tmp/audit-playwright.config.ts '--reporter=list,html' --output=test-results/audit-visual`，环境 `NAVHUB_API_PORT=8912, PLAYWRIGHT_HTML_OUTPUT_DIR=playwright-report/audit-visual, PLAYWRIGHT_HTML_OPEN=never`。成功图片位于 `playwright-report/audit-visual/data/`，已打开查看手机搜索与桌面键盘速览两图；临时报告不进入源码提交。

模式标识抽离后再次执行完整组合，exit 0：`11 passed (7.3m)`。命令为 `pnpm exec playwright test e2e/view-modes-matrix.spec.ts e2e/navigation-card-focus.spec.ts e2e/search-favorite.spec.ts --config=tmp/audit-playwright.config.ts '--reporter=list,html' --output=test-results/audit-final`，环境 `NAVHUB_API_PORT=8912, PLAYWRIGHT_HTML_OUTPUT_DIR=playwright-report/audit-final, PLAYWRIGHT_HTML_OPEN=never`。此轮是最终源码浏览器证据，HTML 报告位于 `playwright-report/audit-final/index.html`。

### 真实 HTTP SEO

```powershell
$env:SEO_AUDIT_TIMEOUT_MS='45000'; node scripts/seo-audit.mjs --base=http://127.0.0.1:3212 --limit=20 --concurrency=1 --retries=1 --json | ConvertFrom-Json | Select-Object summary,issues | ConvertTo-Json -Depth 6
```

exit 0 原始摘要：`sitemapUrls=620, pages=20, failed=0, pagesWithIssues=0, metaIssues=0, canonicalIssues=0, robotsIssues=0, ogMissing=0, jsonLdInvalid=0, internalLinkMissing=0, titleDuplicateGroups=0, descriptionDuplicateGroups=0, descriptionTooShort=0, descriptionTooLong=6, fetchRetries=0, durationMs=84553; issues=[]`。长描述 6 条是脚本非阻塞记账，不写成零。只代表独立开发服务的 20 页抽样，不代表 620 页全检或生产 HTTP。

尝试在 3213 启动 `next start` 被执行环境策略拒绝，未换壳绕过。服务未启动时对该端口的先行审计 exit 1、pages=0、4 fetch failed，属于前提不成立，不计 SEO 通过；随后使用既有 3212 开发服务完成上述抽样。生产运行时与真实 deployment 触发仍未验证。

### 工程检查

```text
pnpm typecheck:web
exit 0: 前端 tsc 错误 0
pnpm --filter @navhub/api --filter @navhub/store typecheck
exit 0: both Done
node scripts/check-generated-all.mjs
exit 0: 4/4 一致
pnpm --filter navsphere exec eslint . --max-warnings 0
exit 0: 无 ESLint 诊断
pnpm --filter navsphere exec eslint src/lib/modular/view-mode-ids.ts src/lib/modular/view-mode-cookie.ts src/lib/modular/card-display-modes.ts --max-warnings 0
exit 0: 最后抽离的三个模块无 ESLint 诊断
pnpm lint:backend
exit 0: store / api both Done
```

lint 初跑原始统计为 `0 errors, 6 warnings`，不是历史报告的 7 条；修复的是这 6 条，未改已在 HEAD 修复的 admin/jobs。Node 的 NO_COLOR/FORCE_COLOR 环境提示与构建中的既有 Edge Runtime 警告不属于 ESLint 警告。

## 性能与最终验收

基线构建 `.next-audit-before` exit 0，bundle budget exit 0、violations=[]。首页 1,477,180 B，对比既有预算 1,486,848 B，仅有 0.6502345902203857% 余量。10% 余量目标要求 ≤1,338,163 B。仅比较同一脚本的未压缩初始 JS 静态口径，不把开发服务器延迟写成生产性能改善。

中间构建 `.next-audit-verified` 成功（exit 0），但预算 JSON 明确包含 `/pack: 928777 > 920576`，超出 8201 B。预算脚本因源码未提交而仅告警、exit 0，**不能据此认定通过**。与上一构建 `.next-audit-final` 的 `/pack=918706` 对比，额外 10071 B；客户端 manifest 显示新增含 `defaultItemsPerSubcategory` 的展示注册表 chunk。定位为 MobileNav → Cookie 解析器 → 完整模式注册表依赖链。轻量事实源拆分后重新构建，不上调任何预算。

最终构建命令（环境值均为隔离测试用途）：

```powershell
$env:NAVHUB_STORAGE_BASE_URL='http://127.0.0.1:8912'
$env:NAVHUB_SITE_URL='http://127.0.0.1:3213'
$env:NEXT_DIST_DIR='.next-audit-ready'
$env:NAVHUB_INTERNAL_TOKEN='navhub-e2e-internal-token-0123456789'
$env:AUTH_SECRET='audit-isolated-build-secret-01234567890123456789'
$env:NAVHUB_COOP='off'
pnpm --filter navsphere build 2>&1 | Out-File -FilePath tmp/audit-build-ready.log -Encoding utf8
```

exit 0，原始输出：`Compiled successfully in 2.3min`、`Finished TypeScript in 7.8min`、`Generating static pages using 2 workers (207/207) in 43s`、`Turbopack build encountered 7 warnings`。七条为既有 Edge Runtime 下的 Node 内建模块警告（auth 的 crypto，以及 ssrf-guard 的 dns/http/https/net/stream/zlib）；未写成零构建警告。

```powershell
$env:NEXT_DIST_DIR='.next-audit-ready'; node scripts/check-bundle-budget.mjs --json
```

exit 0，`violations=[]`。最终原始路由统计：

| 路由 | 初始 JS（B） |
| --- | ---: |
| `/` | 1441928 |
| `/favorites` | 1201102 |
| `/me` | 1041071 |
| `/pack` | 919709 |
| `/search` | 909566 |
| `/drama` | 810300 |

`$env:NEXT_DIST_DIR='.next-audit-ready'; node tmp/headroom.mjs` exit 1，原始 JSON 为 `bytes=1441928, budget=1486848, headroomPercent=3.021156163911846, targetBytes=1338163`。首页较基线减少 35252 B，但离 10% 目标仍差 103765 B；性能目标**未完成**。安全拆分已经落地，更深的首页状态/编辑模块解耦需要另批规格和完整行为回归，不能抬预算或牺牲 SSR 真实链接凑目标。

```powershell
node scripts/perf/first-screen.mjs --base http://127.0.0.1:3212 --viewports 390x844,1024x768,1280x800,1440x900 --json tmp/audit-first-screen-ready.json
```

exit 0，最终开发服务首屏原始输出：

```text
viewport         首卡 top       占比     完整卡    列数     孤儿组      横向溢出
390x844             408    48.3%       3     1       0         否
1024x768            347    45.2%       9     3       0         否
1280x800            313    39.1%      10     4       0         否
1440x900            267    29.7%      10     4       0         否
```

## 审查、发布与回滚

当前环境没有可用子代理/独立审查工具，不能把自审写成测试工程师或独立 reviewer 结论。仅推独立功能分支，不自动合并主分支，不部署线上。

### 提交与共享仓库核对

使用 `tmp/stage-site-audit.ps1` 的固定文件清单逐项暂存：55 个文件；脚本验证目录、分支、空索引、文件存在及清单与暂存集完全一致，未使用 `git add -A`。没有纳入生成的 `apps/web`、临时文件、数据库、构建或浏览器产物。执行命令：

```powershell
& ([scriptblock]::Create((Get-Content -Raw -Encoding utf8 tmp/stage-site-audit.ps1)))
git commit -F tmp/site-audit-commit-message.txt
```

均 exit 0。实现提交为 `544905236149ff07b5e140e2fa2b93dc0212ed0a`；原始统计 `55 files changed, 37049 insertions(+), 152 deletions(-)`，其中质量清单为脚本生成的 35667 行，不能把它算成手写业务代码。正常运行全部提交钩子，没有跳过验证；暂存 overlay 路径漂移/缺失/孤儿均为 0，语法检查 `45 个文件，0 错误`，依赖完整性 `894 个包全部入口可解析`。

提交后 `git status --short --untracked-files=all` 无输出，工作树干净；复跑原预算门禁：

```powershell
$env:NEXT_DIST_DIR='.next-audit-ready'
node scripts/check-bundle-budget.mjs
```

exit 0，原始结论 `[bundle] 全部路由在预算内`。此检查复用前述最终构建，不声称提交后重新构建；业务源码与构建时一致。

```powershell
git -c http.version=TLSv1.2 -c http.sslVersion=tlsv1.2 push -u github feat/site-audit-1130
git -c http.version=TLSv1.2 -c http.sslVersion=tlsv1.2 ls-remote github refs/heads/feat/site-audit-1130
```

均 exit 0。首次推送输出 `[new branch] feat/site-audit-1130 -> feat/site-audit-1130`，远端核对原始输出：

```text
544905236149ff07b5e140e2fa2b93dc0212ed0a refs/heads/feat/site-audit-1130
remote HEAD equals local HEAD: 544905236149ff07b5e140e2fa2b93dc0212ed0a
```

保留用户指定的 `http.version=TLSv1.2` 会产生 `unknown value given to http.version: 'TLSv1.2'` 警告，因为该配置控制 HTTP 而不是 TLS 版本；同一命令额外使用正确的 `http.sslVersion=tlsv1.2`，未更改全局 Git 配置。推送钩子没有跳过：路由权限 `1 file /16 passed`，客户端闭包 Node 内建引用 0，已提交契约/core/测试镜像同源；无障碍 token 检查 `1166 个改动文件，0 处新引入违例（119706ms）`，公共资源体积超限 0，最终 `[pre-push-gates] 通过`。

实现分支已共享，但未创建 PR、未合并、未部署；当前没有 `gh` 工具，也没有独立 reviewer 或远端 CI 完成证据。GitHub 返回的 PR 创建入口为 `https://github.com/xujinlong76-star/znwzdh/pull/new/feat/site-audit-1130`，它不是已存在的 PR。此后仅补充本节与计划勾选记录的文档提交；实现 SHA 用于定位上述验证源码，不做文档提交 SHA 的递归自引用。

合并/上线前仍需独立审查者与 store 方言、门禁领域负责人核对；本地通过不能替代远端 `ci-passed`。本批跨域中首访事件的 API、存储迁移、前端调用是同一契约闭环，必须一起评审；未改 package/lockfile/全局 Vitest 配置。PR 建议按契约、UI/性能、巡检/门禁分组审读，生成的质量明细不作为手写 diff 计数。

后续执行顺序与边界：

- 上线前：在有测试 PostgreSQL 的环境实跑双方言迁移/幂等；在允许启动生产服务的环境实跑真实 HTTP SEO；配置仓库 `NAVHUB_SITE_URL` 后检查 runtime workflow 实际触发与 artifact，不能把配置测试当成上线证据。
- 运营容量：先评估巡检网络成本、限流、超时与可用运行时，再决定扩容或调整 SLO。0.18 补探比例只是在当前分母上的折中，不解决稳态至少 690 次/日的容量缺口。
- 内容采编：按质量 JSON 的站点/标签 ID 分配人工批次，逐条引用来源；短描述、缺标签与空标签分别复核，不自动生成或删除。
- 性能下一批：针对首页最大同步客户端入口，进一步隔离非首屏状态/编辑依赖，继续保持 SSR 链接、Cookie 首帧和键盘回归；10% 余量目标保持不变。

回滚应通过逆向提交撤回本批调用、UI、巡检排序与 CI，不删除历史 events。不要删除已执行的迁移台账或覆盖其他团队的更改。
