# ADR-0006 · 定时任务单写者不变量：租约 + runToken fencing 已闭环

- **状态**：accepted（2026-11-27，架构裁定；无代码改动）
- **问题**：工单写「定时任务新旧 Runner 双跑抢写」，要求架构性收口。

## 事实核查：不存在两个 Runner

- 全仓只有一个 Runner 类：`apps/api/src/jobs.ts:750`（`export class JobRunner`）。
- 生产入口只实例化一次：`apps/api/src/main.ts:50-57`（`const runner = jobsEnabled ? new JobRunner(ctx, {...}) : null; if (runner) runner.start();`）。
- 其余 `new JobRunner(...)` 全部在 `apps/api/test/**`，是测试夹具，不参与运行时。

所以「新旧双跑」在当前代码里不成立。真正需要回答的是：**多实例 / 多进程（docker 副本、dev 与 prod 共用一库、CI 并行）会不会双写。** 答案是不会，靠四层防护。

## 四层防护（证据）

1. **全局租约（实例级互斥）**
   - SQLite：sidecar 独立租约，TTL 120s（`LOCK_TTL_MS = 120_000`，jobs.ts:273），抢租约 :1136 `acquireJobRunnerLease`，续期 :1245 `renewJobRunnerLease`，释放 :1175。
   - PG：会话级 advisory lock（`PG_LOCK_KEY = 728_501_001` :285，`pg_try_advisory_lock` :1116，`pg_advisory_unlock` :1167），加锁与解锁必须在同一独占连接上（:1103-1181）。
   - 租约实现：`packages/store/src/repository/jobs.ts:16-133`，仓储出口 `repository.ts:1939-1953`。
2. **锁心跳 + 丢失即停手**：`setInterval(() => renewLock(), lockHeartbeatMs)`（:942，默认 TTL/3 见 :275），续不上即 `markLockLost()`（:1184-1200）→ `requestJobAbort(reason="lock_lost")`（`JobAbortReason` 定义 :374-375，注释原文：*「旧执行体必须停手，不能继续与新 Runner 双跑」*）。
3. **任务级 fencing（执行体级互斥）**：每次认领发新 `runToken = randomUUID()`（repository/jobs.ts:245，写入 :254/:270），所有写回都带 `AND status='running' AND run_token=?`——进度 :165、完成/失败 :298/:304、心跳 :337、取消结算 :455/:489、重试 :576。旧执行体即使还活着，也写不进已经被新执行体接管的行。
4. **排期去重（周期级互斥）**：cron 已从消费 tick 里拆出独立定时器（jobs.ts:884-905，`cronChecking` 防重入 :895-904），入队走 `enqueueJobIfAbsent`（repository/jobs.ts:194-220：PG 用 `INSERT ... WHERE NOT EXISTS` 单语句，SQLite 在事务内查重）。注释如实记录残留：两个实例仍可能同时判定「没有」，最多多一条重复任务，不会更差。

## 残留（不是安全项，是可观测性/吞吐）

串行 tick、PG 未按 kind 并发、缺队列深度/时长指标——见 `docs/BACKEND-OPTIMIZATION-PLAN-2026-10-30.md:283-310`。我核过 `docs/` 全文，没有"双跑"相关的既有文档，这条工单描述本身就是误报。

## 候选方案

- **A（采用）维持现状**：租约 + 心跳 + fencing 已是完整的不变量闭环，改动收益为零、风险为正。
- **B（暂不）拆独立 worker 进程/服务**：多一个部署单元与运维面，换来的只有吞吐；在单体 lite 约束（ADR-0001）下不成立。
- **C（后续独立 ADR）PG 按 kind 的并发 lane**：动 `claimNextJob` 语义（`ClaimJobOptions.kinds` 已预留，repository/jobs.ts:222-224），需要双跑与 fencing 测试同步改，属独立批次。

## 硬判据（写进不变量）

> 任何新增的、会写 `jobs` 表的路径，必须走 `run_token` 条件写；任何新增的周期入队，必须走 `enqueueJobIfAbsent`。违反即视为破坏单写者不变量，评审直接打回。

- **代价**：串行吞吐上限（见上）。
- **回滚**：无代码改动。
- **影响面**：后端工程师新增 job kind / 新周期任务时必须遵守；不影响存储层 DB 语义。
- **证据**：本 ADR 全部为只读核查；`pnpm check:boundaries` exit 0；未修改任何业务源码。
