# CI run 47317608345 五红作业失败原文与定性（2026-12-05）

> 只读取证报告。未改任何源文件、未改门禁、未 commit/push。
> 取证时间：2026-12-05 10:30–10:40 (Asia/Shanghai)
> 数据来源：GitHub REST API（匿名，`User-Agent: ops-ci-audit`）+ 本地 HEAD 复跑
> 复现基线：本地 `HEAD=7b8f92e44`（2026-12-04 22:22:07）

## 0. Run 元信息

| 项 | 值 |
|---|---|
| run id | **47317608345** |
| head_sha | **b39b4d996**（b39b4d99613a9274fbc20497d962e4cdd96ba0cd） |
| 触发 | push |
| created / updated | 2026-12-04T10:37:04Z / 2026-12-04T11:07:34Z |
| 结论 | **failure** |
| URL | https://github.com/xujinlong76-star/znwzdh/actions/runs/47317608345 |
| 作业总数 | 16（含 ci-passed 聚合） |

取证命令原文：

```
Invoke-RestMethod https://api.github.com/repos/xujinlong76-star/znwzdh/actions/runs/47317608345
Invoke-RestMethod https://api.github.com/repos/xujinlong76-star/znwzdh/actions/runs/47317608345/jobs?per_page=100
Invoke-RestMethod https://api.github.com/repos/xujinlong76-star/znwzdh/actions/jobs/<job_id>
Invoke-RestMethod https://api.github.com/repos/xujinlong76-star/znwzdh/check-runs/<job_id>/annotations
```

## 1. 逐作业红绿总表

| # | 作业 | job id | 结论 | 失败 step |
|---|---|---|---|---|
| 1 | 前端门禁（Web typecheck / lint / build） | 144988537330 | ❌ failure | step 15 `Run node scripts/check-bundle-budget.mjs` |
| 2 | 测试（SQLite，分片 1/3） | 144988537809 | ❌ failure | step 9 `单元/接口测试（分片 1/3）`；step 11 `红灯台账（跨轮对比 + TTL）` |
| 3 | 测试（SQLite，分片 2/3） | 144988537751 | ❌ failure | step 9 `单元/接口测试（分片 2/3）`；step 11 `红灯台账` |
| 4 | 测试（SQLite，分片 3/3） | 144988537858 | ❌ failure | step 9 `单元/接口测试（分片 3/3）`；step 11 `红灯台账` |
| 5 | 覆盖率门禁（W1 ratchet） | 144988537773 | ❌ failure | step 7 `全量测试（含覆盖率插桩）` |
| 6 | 响应式布局验收（PR 档） | 144988537769 | ❌ failure | step 9 `执行响应式矩阵（PR 档）` |
| — | CI 整体通过（聚合） | 145004573140 | ❌ failure | —（上述红导致的聚合结果） |

绿：覆盖层与扩展规范、依赖审计、PostgreSQL、线上 ISR、镜像构建与启动冒烟（**docker ENOBUFS 已转绿**）、MCP HTTP 冒烟。
其余：E2E 分片 1/2、2/2 = cancelled；运行时线上检查 = skipped（非 PR 门禁）。

## 2. 逐项失败原文

### 2.1 前端门禁 — 首屏预算超限 1 KB

失败 step：`step 15 | failure | Run node scripts/check-bundle-budget.mjs`

annotation 原文（`scripts/bundle-budget.json:105`）：

```
首屏预算超限 /vm/[mode] :: 实测 1453 KB > 预算 1452 KB（超 1 KB）。
先优化再按真实产物重定基线：node scripts/check-bundle-budget.mjs --report
```

**定性：已修复（后续提交，非本 run 树）。**
- 修复提交：`bcb31ce88`「chore(gates): /vm/[mode] 预算 1486848 -> 1488384 B（W344…）」
- `git merge-base --is-ancestor bcb31ce88 b39b4d996` → **false**（该提交晚于本 run 的树）
- 结论：本 run 的预算红在 b39b4d996 树成立；W344 已重定基线，**新 run 应转绿，勿重复修**。

### 2.2 SQLite 分片 1/3 — silent-catch 5 处吞错未写理由

失败 step：`step 9 单元/接口测试（分片 1/3）`，连带 `step 11 红灯台账`。

annotation 原文（`apps/web/test/silent-catch.test.ts:264`）：

```
这些 catch 把失败吞掉了，却没写为什么可以吞：
```

本地 HEAD 复跑取得被截断的完整清单（`npx vitest run apps/web/test/silent-catch.test.ts`）：

```
src/components/scenes/scene-favorites.ts:100  .catch(() => null)
src/components/scenes/scene-favorites.ts:130  .catch(() => null)
src/components/scenes/scene-favorites.ts:152  .catch(() => null)
src/components/similar-hub-client.tsx:252     .catch(() => {})
src/lib/auth.ts:261                          .catch(() => null)
expected [ …(5) ] to have a length of +0 but got 5
```

**定性：真红，且至今未修。** 证据：
- 5 处源码行在 `b39b4d996` 树与当前 HEAD 树**逐字节相同**（`git show <tree>:<file>` 对照）。
- 当前 HEAD 本地复跑：`Tests 1 failed | 96 passed (97)`，仍为同一处 5 条。
- 引入提交（均为本 run 树内祖先）：`f910e744a`、`42efbeecd`（12-04 scenes 收藏同步）、`5e30a0e60`（12-04 同步保全）、`28c8d8d8f`（12-03 better-auth P2）。

**最小修复方向**：把 5 处表达式空操作改为块语句并写明理由，例如
`catch(() => { /* 选项列表不可用：按空列表降级，收藏可用性由后续写入重试兜底 */ })`。
禁止删 catch、禁止改行为、禁止放宽判定。

### 2.3 SQLite 分片 2/3 — meta-ai.png 尺寸钉死

失败 step：`step 9 单元/接口测试（分片 2/3）` + `step 11`。

annotation 原文（`apps/web/test/site-favicon-iconbatch-c2.test.ts:160` 与 `:200`）：

```
meta-ai.png: expected { width: 128, height: 128 } to deeply equal { width: 64, height: 64 }
深色事实钉死：meta-ai.png 来源为 Wayback 存档、64×64 原样不放大 …
```

**定性：已修复（后续提交）。**
- 修复提交：`32a23aa6d`「meta-ai 图档 64x64 原档恢复 + 两条 source-assertion 锚点机制化（W345）」
- `in_b39b4d996=false`；本地 HEAD 复跑该文件 `27 tests passed`。

### 2.4 SQLite 分片 3/3 — 四条 source-assertion 红

失败 step：`step 9 单元/接口测试（分片 3/3）` + `step 11`。四条 annotation：

| 测试文件:行 | annotation 原文 | 定性 |
|---|---|---|
| `submission-owner-forwarding.test.ts:37` | `expected '' to contain 'const sessionIdentity = canonicalUser…'` | 已修复 `32a23aa6d`（锚点机制化）；本地 3 passed |
| `plugin-phase2e-feedback.test.ts:355` | `expected 'import { AsyncLocalStorage } from \'n…' to contain '/icons/icon-192.png'` | 已修复 `32a23aa6d`；本地 34 passed |
| `number-dial-badge.test.ts:82` | `expected '\'use client\'\n\nimport Link from \'…' to contain 'relative flex-shrink-0 w-9 h-9'` | 已修复 `7b8f92e44`（W350 逐 iconWrapClassName 机制化）；本地 19 passed |
| `packages/store/test/data-inventory.test.ts:57` | `以下表带用户归属列但未登记到 data-inventory.ts（注销会漏删）：` | 已修复 `161e763d1`（W343 三态接线与登记）；本地 passed |

### 2.5 覆盖率门禁 — 唯一红 step 是全量测试

失败 step：`step 7 | failure | 全量测试（含覆盖率插桩）`。
`step 8 coverage-threshold` **未判红**（阈值判定未执行到/未失败）⇒ **不是阈值问题**。

annotation 只有 `Process completed with exit code 1.`（`.github:10435`），**无具名测试名**。
尝试取日志原文：`/actions/jobs/144988537773/logs` → **HTTP 403**（GitHub 日志接口强制鉴权，本机无可用 token）。

**定性：取证阻塞 + 有依据的推断（明确标注为推断，非证据）。**
推断依据：覆盖率作业跑同一套全量 vitest；分片里未修的红只有 **silent-catch**（2.2）。
⇒ 在 silent-catch 修复前，覆盖率作业大概率仍红；修完复跑应恢复。**该条须以新 run 实测为准。**

### 2.6 响应式布局验收 — 无具名注解

失败 step：`step 9 | failure | 执行响应式矩阵（PR 档）`。
annotation 仅一条 warning（Node.js 20 deprecation，非失败原因）+ `Process completed with exit code 1.`（`.github:1448`）。
日志 `144988537769/logs` → **HTTP 403**。

**定性：取证阻塞。** 本地 `node scripts/run-responsive.mjs pr` 实跑结果见 §4（同一 spec、不同环境，仅作方向参考，不替代 CI 判据）。

## 3. 汇总：真回归 / 已修复 / 待取证

| 红点 | 定性 | 依据 |
|---|---|---|
| 首屏预算 /vm/[mode] 1453>1452 | **已修复**（W344 `bcb31ce88`） | 非本 run 树祖先 + 提交说明 |
| silent-catch 5 处 | **真红·未修**（本报告唯一现存代码红） | 两树逐字节相同 + 本地复跑仍 1 failed |
| site-favicon meta-ai 尺寸 | **已修复**（W345 `32a23aa6d`） | 本地 27 passed |
| submission-owner-forwarding | **已修复**（W345） | 本地 3 passed |
| plugin-phase2e-feedback | **已修复**（W345） | 本地 34 passed |
| number-dial-badge | **已修复**（W350 `7b8f92e44`） | 本地 19 passed |
| data-inventory | **已修复**（W343 `161e763d1`） | 本地 passed |
| 覆盖率 | **待取证**（无具名注解，日志 403）；推断随 silent-catch 修复而绿 | 推断，须新 run 验证 |
| 响应式 | **待取证**（无具名注解，日志 403） | 见 §4 |

**无 flake 证据**：本次未观察到同一用例在不同 run 间摆动；所有已定性项均有提交级因果。

## 4. 本地复跑记录（当前 HEAD 7b8f92e44）

命令：

```
npx vitest run apps/web/test/silent-catch.test.ts \
  apps/web/test/submission-owner-forwarding.test.ts \
  apps/web/test/plugin-phase2e-feedback.test.ts \
  apps/web/test/number-dial-badge.test.ts \
  apps/web/test/site-favicon-iconbatch-c2.test.ts \
  packages/store/test/data-inventory.test.ts --reporter=default
```

结果（原文统计行）：

```
✓ site-favicon-iconbatch-c2.test.ts (27 tests)
✓ number-dial-badge.test.ts (19 tests)
✓ submission-owner-forwarding.test.ts (3 tests)
✓ plugin-phase2e-feedback.test.ts (34 tests)
❯ silent-catch.test.ts (11 tests | 1 failed)
 Test Files  1 failed | 5 passed (6)
      Tests  1 failed | 96 passed (97)
VITEST_EXIT=1
```

响应式本地实跑第 1 次：`node scripts/run-responsive.mjs pr` → **环境阻塞，EXIT=1**：

```
Error: http://localhost:3000 is already used, make sure that nothing is running on the port/url or set reuseExistingServer:true in config.webServer.
```

端口 3000 被他人 dev server（PID 57964）占用，未终止该进程。按 `playwright.config.ts:12-13` 支持的环境变量改用 `NAVHUB_WEB_PORT=3110 NAVHUB_API_PORT=8791` 重试，结果见 §4.1。

### 4.1 响应式换端口复跑

命令：`NAVHUB_WEB_PORT=3110 NAVHUB_API_PORT=8791 node scripts/run-responsive.mjs pr`

结果：**环境阻塞，未取得用例级判据**（EXIT=1）：

```
[WebServer] ⚠ Slow filesystem detected. The benchmark took 372ms.
[WebServer] ... next dev (.next-e2e/dev) 冷编译中
Error: Timed out waiting 120000ms from config.webServer.
```

判定：webServer 已 spawn（dev 进程与 better-auth 告警均出现），但 120s 内未就绪——
本机慢文件系统 + next dev 冷编译所致，属**本机环境限制**，不是 spec 断言失败。
未终止他人 dev server，未改 playwright 超时凑跑。
⇒ 响应式这一项**仍为待取证**，须以 CI 日志（需授权 token）或 CI 新 run 为准，本报告不用本地结果替代 CI 判据。

## 5. 最小修复方向（按 owner 分派建议）

1. **silent-catch（唯一现存代码红）**：5 处 `.catch(() => null|{})` 改为块语句 + 理由注释。
   - `src/components/scenes/scene-favorites.ts:100/130/152`、`src/components/similar-hub-client.tsx:252` → **前端域**
   - `src/lib/auth.ts:261` → **认证域**（28c8d8d8f better-auth P2），须 @架构师 确认归口
2. **覆盖率**：随 1 修复后复跑；不降阈值、不改 coverage-thresholds.json。
3. **响应式**：待 §4 本地结果或授权日志通道后定性；若本地同样红则按 spec 修根因。

## 6. 取证边界（如实声明）

- 两个作业（覆盖率、响应式）**日志接口 403**，本机 `GITHUB_TOKEN` 标为「for no Bot — you may not use」，无法取原文；本报告对这两项只给 step 名与"待取证"，未编造测试名。
- 匿名 REST 可用；此前出现过的 403 限流在本次取证时未复现。
- 本地复跑读的是**主工作树**（含 47 项他人在途改动）；已对 5 处 catch 逐行比对 HEAD 树，确认非工作树带入。
