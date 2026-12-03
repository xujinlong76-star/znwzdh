# W246 · CI 残余红分类定案（覆盖率门禁 + SQLite flake 面）2026-12-01

> 产出：运维工程师。**只读诊断 + 仅写本文件**；未改任何门禁/阈值/台账文件、未 commit/push。
> run：**46578443101**（CI, push, sha 0d1c858525a7179e5596ba39933f88e67c2929e9, 15 jobs），jobs 与 check-runs annotations 匿名 API HTTP 200 实取。

## 0. 取数证据（命令原文 + exit + 原文引用）

```
$ web_fetch https://api.github.com/repos/xujinlong76-star/znwzdh/actions/runs/46578443101/jobs?per_page=100
HTTP 200 total_count=15
  coverage job id=142406699924 conclusion=failure
    step7「全量测试（含覆盖率插桩）」conclusion=failure（04:49:21→04:53:44）
    step8「覆盖率阈值判定」conclusion=**success**
  test-sqlite 分片1 job id=142406700084 conclusion=failure
    step9「单元/接口测试（分片 1/3）」failure；step11「红灯台账（跨轮对比 + TTL）」failure
  test-sqlite 分片2 job id=142406700130 conclusion=failure
    step9 failure；step11「红灯台账」failure
  test-sqlite 分片3 job id=142406699858 conclusion=success；前端门禁/覆盖层/ISR/响应式/MCP success

$ web_fetch https://api.github.com/repos/xujinlong76-star/znwzdh/check-runs/142406700084/annotations
HTTP 200，原文：
  {"level":"failure","path":"scripts/perf/api-bench.test.mjs","start_line":0,
   "title":"模块加载失败","message":"fetch failed"}
  （另有两条匿名 failure「Process completed with exit code 1.」）

$ web_fetch .../check-runs/142406700130/annotations
HTTP 200，原文：
  {"path":"apps/web/test/docs-truth.test.ts","start_line":121,"level":"failure",
   "title":"概览 §5.4 表合计与 metrics 一致，§9 对照表实际值已更新",
   "message":"expected '# 山羊胡 4.0 代码库架构总览…' to contain '### 5.4 `apps/api`：383 个端点 / 59 个路由插件'"}
  {"path":"apps/web/test/docs-truth.test.ts","start_line":115,"level":"failure",
   "title":"wiki 不再称 62 条路由",
   "message":"expected '# 山羊胡全景架构与核心代码工程 Wiki 全集…' to contain '383 个 REST 路由声明'"}

$ web_fetch .../check-runs/142406699924/annotations
HTTP 200，仅匿名 failure「Process completed with exit code 1.」+撤防账 notice
（coverage 具体失败用例 annotations 不提供；见 §1 的分类推理与本地复现）
```

## 1. 分类表（作业 / 步骤 / 证据 / 定性 / 处置）

| # | 作业·步骤 | 证据原文 | 定性 | 建议处置 |
|---|---|---|---|---|
| 1 | coverage·全量测试（含覆盖率插桩）step7 failure | step7 `pnpm vitest run --coverage`（ci.yml:1086）failure，但 step8「覆盖率阈值判定」`check-coverage.mjs --thresholds coverage-thresholds.json --max-age 60`（ci.yml:1090）**success** → 排除「阈值真跌」。本地插桩复现（本回合实跑）：`npx vitest run --coverage --reporter=dot` → `Test Files 10 failed / 1246 passed；Tests 14 failed / 15743 passed`，Duration 2131s；其中 8 条是**全仓扫描类守卫**（field-names / keyboard-activation / url-hygiene / header-layout-guard / dead-link / data-loader-hub-id / video-player-url-params / search-correction 性能墙钟）。**关键反证**：`npx vitest run apps/web/test/{field-names,keyboard-activation,url-hygiene}.test.ts`（非插桩）→ 3 failed EXIT 1，说明这三条在工作树 dirty 时同样红，**不是插桩负载 flake** | **工作树在途污染 + 真失败（非 flake，非阈值跌）**。CI 是干净检出，其 coverage 红的具体用例 annotations 不提供（仅匿名 exit 1），但 W224 纯 d475ab28 干净检出 0 failed 说明 CI 那次红的不是本地在途这 8 条；CI 侧另有其因（需 job log 鉴权才能定位，本轮拿不到）。本地这 14 条归因于当前工作树 24 项他人在途（ui-sim 三件 / undefined/ / navigation-content.tsx 等）被全仓扫描守卫抓到 | 不降阈值、不 skip。①本地：等他人在途提交/清理后重跑，若仍红按真回归派单；②CI：需 GITHUB_TOKEN 拉 job log 定位 coverage step7 的真实失败用例（本轮匿名 API 拿不到），不凭本地红推断 CI 红 |
| 2 | test-sqlite 分片1·单元/接口测试 step9 failure | annotation `scripts/perf/api-bench.test.mjs:0 模块加载失败 fetch failed`（本轮 annotations 原文）；该测试文件是本次 d475ab28 新落（perf:api 探针） | **用例级真失败（非 flake 特征）**：模块加载期 `fetch failed` 是确定性 import-time 网络依赖/环境缺失，不是 30s timeout | 修 `scripts/perf/api-bench.test.mjs` 的加载期 fetch 依赖（改为惰性/注入 fetch 或 fixture），归 W224 之后的新用例债；不改 CI 门禁 |
| 3 | test-sqlite 分片1·红灯台账 step11 failure | `ci-red-ledger.mjs --from junit-sqlite-1.xml --require-no-new --strict-ttl`（ci.yml:143）；`docs/ci-red-ledger.json` entries=[]（version 1, updatedAt 2026-11-06）→ 任何红都是 introduced → `require-no-new` rc 1 | **在册债为 0，机制按设计判红**：台账空 + `--require-no-new`，step9 的红必然让 step11 红。它不是独立故障，是 step9 的下游信号 | 修好 #2 后 step11 自动绿；若要把"已知红"入账，须走 `--update` 全量重建（本单禁止改台账文件，且 entries 空说明当前无在册债可登记） |
| 4 | test-sqlite 分片2·单元/接口测试 step9 failure | annotation `apps/web/test/docs-truth.test.ts:121 / :115`：文档断言期望含「383 个 REST 路由声明」「### 5.4 apps/api：383 个端点」实际文档未含 | **文档/数字漂移真失败**（非 flake）：断言要的 383 数字在 docs 当前版本里不存在；W224 基线报告也出现 metrics 数字变化（testFiles 2013→2023 等） | 由文档工程师核对 docs 总览 §5.4 / wiki 的端点数是否应更新为 383，或断言是否应随 metrics 基线刷新；不在本单改文档 |
| 5 | test-sqlite 分片2·红灯台账 step11 failure | 同 #3（entries 空 + require-no-new） | **在册债为 0，机制判红**，#4 的下游信号 | 同 #3 |

## 2. 红灯台账机制说明（从仓库文件/脚本实读，不发明新口径）

- **两份台账，职责不同**：
  - `docs/ci-red-ledger.json` —— CI 跨轮红对账（本单主角）：`{"version":1,"updatedAt":"2026-11-06","entries":[]}`。字段 `id/signature/owner/expiresAt/firstSeen/lastSeen`（`scripts/lib/ci-red-ledger.mjs:89` 形状校验）。
  - `e2e/QUARANTINE.md` / `quarantine.json` —— flake 隔离台账：唯一登记处是 `e2e/QUARANTINE.md`（`:5` 原文），`quarantine.json` 是占位（entries 空）。字段 5 列：测试名/首次 flake 日期/失败签名/归属人/到期日（≤14 天，`check-quarantine.mjs:44-45`）。
- **TTL 规则**（`ci-red-ledger.mjs:11-13`、`lib/ci-red-ledger.mjs:16,157-159`）：每条新红带 `expiresAt`（默认 14 天，`--ttl-days` 可调）；过期仍在红 → `expired` 报「过期未修」；`--strict-ttl` 下 rc 1。绿轮不刷新 lastSeen、TTL 照旧（`:222`）。
- **判据**（`diffLedger` lib:112-161）：无 entry → `introduced`（`:128`「台账里没有这条红」）；同 id 不同 signature → `changed`（`:136`「同用例换因」，按新红处理并重置 TTL，文件头 :14）；同签名 → `persisted`。
- **这次新增红是哪些条目**：因 entries=[]，**#2 api-bench fetch failed、#4 docs-truth 两条断言全部是 introduced**（含「同用例换因」也算新红），无任何 persisted/expired 条目；`--strict-ttl` 本次无过期项可判（空账）。
- **红灯台账允许登记 flake 吗？——按现有机制语义：不允许，走另一条。** `ci-red-ledger` 登记的是「在册真红 + owner + TTL 催修」，不是 flake 豁免；flake 的正式归口是 E2E 隔离台账（@quarantine tag + 14 天 SLA + 复活需连续 5 次绿，`e2e/QUARANTINE.md:39`）。把 flake 登进 `ci-red-ledger` 会把「已知红」变成永久欠账，违背其「台账不是免死金牌」的设计（lib:16）。当前 `e2e/QUARANTINE.md` 0 条，W224 两条 flake 未登记（隔离复跑即绿，按政策不需要永久隔离）。

## 3. 建议工单文本（本单不创建，供总管派单）

1. **【测试/前端】perf:api 探针加载期 fetch failed**：修 `scripts/perf/api-bench.test.mjs` 的 import-time 网络依赖（惰性 fetch 或 fixture）；验收 `npx vitest run scripts/perf/api-bench.test.mjs` EXIT 0；关联 run 46578443101 分片1 annotation。
2. **【文档】docs-truth 383 端点数字漂移**：核对 docs 总览 §5.4 / wiki 是否应更新为 383，或断言随 metrics 基线刷新；验收 `npx vitest run apps/web/test/docs-truth.test.ts` EXIT 0。
3. **【测试/性能】coverage 插桩态 O(全树) 用例超时**：隔离复跑确认是否 W224 两例之一（check-web-overlay-staged.test.ts:68 / client-hardcoded-credentials.test.ts）；若为 flake 按 §4 政策登记隔离台账或缩小扫描面，不降阈值不 skip；验收插桩全量绿 + 阈值判定仍 success。
4. **（不做）红灯台账入账**：当前 entries 空、无在册债，不执行 `--update`；待上述 1/2 真失败修掉后自然归零。

## 4. 本地复现证据补录（本回合实跑，已并入 §1 第 1 行）

```
$ npx vitest run --coverage --reporter=dot
 Test Files  10 failed | 1246 passed | 3 skipped (1259)
      Tests  14 failed | 15743 passed | 39 skipped | 4 todo (15800)
   Duration  2131.28s
[exit code: 1]
# 失败的 14 条中 8 条为全仓扫描/性能类守卫，2 条 precommit-select 超时，
# 其余为 hotlist-brief ×3 等；均非 W224 的两条 flake（那两条本次未红）。

$ npx vitest run apps/web/test/field-names.test.ts apps/web/test/keyboard-activation.test.ts apps/web/test/url-hygiene.test.ts --reporter=dot
 Test Files  3 failed (3)
      Tests  3 failed | 42 passed (45)
[exit code: 1]
# 非插桩也红 ⇒ 本地这 3 条不是插桩负载 flake，而是工作树 dirty 触发的真失败。
```

## 5. 边界声明

只读诊断 + 仅写本文件；未改门禁/阈值/台账文件（ci-red-ledger.json / QUARANTINE.md / quarantine.json 原样），未 commit/push，未动他人在途文件。CI 侧 coverage step7 的真实失败用例因匿名 API 无 job log 权限拿不到，本单未凭本地红推断 CI 红，已在 §1/§3 标为需 GITHUB_TOKEN 定位。
