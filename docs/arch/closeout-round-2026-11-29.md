# 收口轮报告 · 2026-11-29

本轮目标：把 6 条门禁红清掉并收口已落库的验证成果。结论：**后端 5 文件已入库并推送；web 侧 6 处修复已在工作树完成且全绿，但因归属问题不随本轮提交。**

## 一、基线实测（由总管独立执行）

| 命令 | 结果 | exit |
|---|---|---|
| `node scripts/typecheck.mjs` | 5 包通过（14.1s，TS 7.0.2 native） | 0 |
| `node scripts/check-generated-all.mjs` | 4/4（core 镜像 / 路由策略 / REST 契约 / overlay→apps/web） | 0 |
| `npx vitest run packages/store/test` | 89 passed / 2 skipped，706 tests | 0 |
| `npx vitest run packages/mcp/test` | 13 files / 160 tests | 0 |
| `npx vitest run packages/ai/test` | 25 files / 404 tests | 0 |
| `npx vitest run packages/core/test` | 78 files / 1042 tests | 0 |
| `npx vitest run apps/api/test` | 249 passed / 2 failed（2438 tests） | 1 |
| `npx vitest run apps/web/test` | 678 passed / 4 failed（9427 tests） | 1 |
| 修后全量回归 `core+mcp+api+web` | **1024 files / 13064 tests + 4 todo** | 0 |

## 二、6 条红的真实归因

### 真缺陷 3 处（已修，在工作树）

- `apps/web-overlay/src/app/weather/weather-page.tsx:779` 错误条底色 `bg-destructive/10` 未提档，与同行 `text-destructive-text` 不配套（对比度不足）→ 改 `/15`。
- `apps/web-overlay/src/components/video-player-page.tsx:1511` 与 `:1567` 两处 `.catch(() => {})` 把重试失败吞成空操作 → 改为块体并写明「重试仍失败保留原提示与按钮、不清空 playlistIndex、当前播放不受影响」。
- 全 overlay 空 catch 残留：**修后 0 处**（`select-string '\.catch\(\(\) => \{\}\)'` = 0）。

### 断言过时 2 处（已修，在工作树；保留实现、按语义重写断言）

- `apps/web-overlay/test/growth-ux-redesign.test.ts:23` 原本硬钉一整串 class 字面量（`px-2 … md:px-2.5 lg:px-3`），实现已收紧为 `px-1.5 sm:px-2`（更符合 768–1280px 防截断意图）。改为 6 条语义正则 + 1 条 `w-[NNpx]` 固定宽度反例，断言覆盖反而扩大。
- `apps/web-overlay/test/favorites-sync.test.ts:265` 原锁 `since=500`。实现改为 `const since = local.length === 0 ? 0 : readSyncCursor(identity)`（useFavorites.ts:1817）。**裁决：保留实现。** 本机为空 = 清过缓存或新设备登录，沿用旧游标会让游标之前的云端老收藏永远拉不回来；本地无条目可被覆盖，`since=0` 走 `mergeCloudFavorites` 安全（useFavorites.ts:1943）。断言改 `since=0`，`ops` 与 `nextItems` 两条原样保留。

### 契约漏登记 1 处（已修并推送）

ADR-0010 落地时只在 `apps/api/src/jobs.ts` 注册了对账任务，三处登记表漏项。

## 三、已推送的提交

`869847d0 fix(jobs): 补齐 mcp_audit_reconciliation 的契约登记并加枚举守卫`
（5 files changed, 20 insertions(+), 5 deletions(-)）

- `packages/core/src/job-payloads.ts:102` 补 `JobPayloadSchemas` 项（windowStart/windowEnd 可选 + .strict）
- `packages/core/src/mcp-schemas.ts:240` 补 `RunJobInput.kind` 枚举第 19 项（按 jobs.ts:150 顺序置于 plugin_url_health 之后），同步 :241/:242 两处 describe
- `packages/core/test/job-payloads.test.ts` 18→19 项
- `apps/api/test/metrics-format.test.ts:72` kind 白名单补项（保留枚举校验，未放宽）
- `apps/api/test/job-payload-schema.test.ts` 补 MINIMAL_PAYLOADS 项 + 新增枚举守卫

**影响判定：** 每日 cron 自动对账不受影响（`jobs.ts:1099` 走 `enqueueJobIfAbsent` 绕过校验）。受影响的是 `POST /api/jobs`（`routes/jobs.ts:84`）与 MCP `run_job`（`handlers/jobs.ts:14`）——原本都提交不了这个 kind，运维无法手动补跑。

**守卫变异验证：** 注释掉枚举补项 → 新守卫与原用例一并变红（2 failed）；还原后 sha256 `49f77e09…` 一致。

## 四、为什么 web 侧 6 处修复不随本轮提交

提交时被 `check-commit-atomicity` 拦下，依赖链从 9 处扩到 11 处源码。核实结果：

- `weather-page.tsx` 整段错误条、`video-player-page.tsx` 整条播放列表重试链，**在 HEAD 里根本不存在**——是别的会话新写的，我只各加了一处修复/注释。
- 雪球里 `use-home-diy.ts` +941/−43、`navigation-content.tsx` +1061/−250，属于整块 DIY 功能域在途工作，不是本轮范围。
- 用户级开关 `NAVHUB_ALLOW_DIRTY_TEST_DEPS=1` 只适用于「确认脏依赖与本次测试无关」的后端那种情形（`context.ts` 仅 `import type` + 两行 SqliteVecStore 传参，不改 AppContext 定义）。web 侧这些是**真代码依赖**（`a11y-token-contrast.test.ts` 正是读 `site-card.tsx` 等做钉子断言），不能走放行。

**结论：** 硬提等于替别人做提交决策，违反文件所有权锁。修复留在工作树，等那批 DIY 工作收口时随行。401 项未提交里其余部分同理。

## 五、发现的两个门禁空洞（待办）

### 1. `apps/api/tsconfig.json` 不含 test

`include` 只有 `"src/**/*.ts"`（同 `packages/core/tsconfig.json`）。后果：`apps/api/test` 与 `packages/*/test` 下的类型错误根本不进 `typecheck` 门禁。本轮 `MINIMAL_PAYLOADS` 缺 key 本该是 `Record<(typeof JOB_KINDS)[number], ...>` 的编译期硬错误，只能靠运行时测试兜住。

### 2. 契约枚举与 JOB_KINDS 无比对守卫（本轮已补）

原 `job-payload-schema.test.ts:33` 只比对 `JOB_PAYLOAD_KINDS` vs `JOB_KINDS`，**没有任何测试比对 `RunJobInput.kind` 枚举与 `JOB_KINDS`**。契约少一个 kind，全部门禁不响，只能靠手动入队被 zod 挡掉才发现。已加：

```ts
expect([...RunJobInput.shape.kind.options].sort()).toEqual([...JOB_KINDS].sort())
```

并已用变异证明有效。

## 六、过程纠错记录

- 我第一次做枚举守卫的变异自检时，锚点字符串没匹配上（`MUT_EXIT=2 / ANCHOR_NOT_FOUND`），文件实际未被改动，那次「测试仍通过」是**假绿**。改用独立 Node 脚本重做才拿到真实结论。教训：变异自检必须先验证「文件确实变了」（对比 SHA256），再信测试结果。
- 首次提交使用了 PowerShell `Out-File -Encoding utf8` 生成 commit message，带入 BOM（`FIRST_CHAR_CODE=65279`）。已用 Node 写无 BOM 文件重新 amend 修正为 `869847d0`。
