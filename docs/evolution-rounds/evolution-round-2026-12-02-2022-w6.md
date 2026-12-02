# 进化轮 2026-12-02 20:22 W6：真 DNS 巡检下一轮就绪复核 + 1922 分支 bundle 门禁复核

> 只做核查与记录，未触发巡检、未改代码、未提交、未占 :3000/:8787。
> 核查时间：2026-12-02 20:25–20:30 CST。金丝雀 `dig` 实测、live 库只读拷贝、只读 `gh api`。

## 结论先行

1. **金丝雀已恢复：12-02 18:54 的失败是短暂抖动，不是持续问题。** `dig @8.8.8.8 example.com` 连续 10 次全部成功，耗时 39–184ms（首问 184ms 冷启动，后续 39–93ms）。
2. **下一轮 12-03 18:54:33 CST 会准时触发（±约 1 分钟），触发机制完好。** 调度器活着（API 健康、20:16 hotlist_refresh 正常 done），水位锚点存库、重启不漂移。
3. **1922 分支的 bundle 回收数字未测出——无数据、无结论。** 分支无 PR、CI 零运行，bundle 门禁从未跑过；要数字只能开 PR 跑 CI（本轮不执行）。
4. **建议手动补跑一次巡检（给判断，不执行，需 William 拍板）。** 金丝雀已通、手动触发不扰动自动水位、再等要丢 ~22.5 小时且明日再抖又丢一天。

## 1. 金丝雀实测

| 次数 | 时间（UTC） | 结果 | 耗时 |
|---|---|---|---|
| 1–5 | 12:25:08–09 | NOERROR | 184 / 61 / 67 / 58 / 80 ms |
| 6–10 | 12:25:33 | NOERROR | 93 / 60 / 39 / 63 / 54 ms |

- 10/10 成功，A 记录正常返回。12-02 18:54 金丝雀 3 次超时（A+AAAA 两路同时超时，5 秒超时门）与此刻状态对比，判定为**短暂 UDP 出口抖动**。
- 对照：`dig @1.1.1.1 example.com` 仍超时——**只有 8.8.8.8 一个外部门口通**，与既往结论一致；金丝雀单解析器、无备用的单点风险仍在（登记，不改代码）。

## 2. 巡检触发机制（只读确认）

- 排期定义（live 栈 `apps/api/src/jobs.ts:201`）：`health_check`，`intervalMs: 86_400_000`（每日一次），`payload: { limit: HEALTH_CHECK_LIMIT }`；`HEALTH_CHECK_LIMIT` 默认 240（env `NAVHUB_HEALTH_LIMIT` 可配）。
- 到期判定（`checkRecurringSchedules`，jobs.ts 约 1099 行）：独立排期定时器每 60 秒（`CRON_TICK_DEFAULT_MS = 60_000`，±20% jitter）读 `system_states` 的 `cron:last_run:health_check`，`now - lastRun >= 86_400_000` 即 `enqueueJobIfAbsent` 入队并把水位推进到 now。
- 水位现值：`cron:last_run:health_check = 1796208873234`，即 **2026-12-02 18:54:33 CST**（与失败那轮的 created_at 一致——失败轮次照样推进了水位，所以没有“失败重排”，下一轮就是 +24h）。
- **下一轮到期：2026-12-03 18:54:33 CST**，触发窗口约 ±1 分钟（cron tick 周期 + jitter）。
- 锚点稳固性：水位存在 DB 里，API 重启不改变锚点；若 18:54:33 时 API 正好宕机，恢复后下一 tick 即补触发（条件是 `now - lastRun >= 24h`，是追赶不是跳过）。唯一丢轮场景是 API 在 18:54 前后持续宕机超过一个 tick 周期——届时仍会在恢复后第一时间触发，只是晚几分钟。
- 调度器存活证据（20:26 实测）：`GET /api/health` 返回 `ok:true`；`GET /api/jobs` 最新 `hotlist_refresh` done 于 20:16:43 CST；`plugin_governance` done 于 19:36；`recompute_rank` done 于 19:16。

### 现库状态（只读拷贝 `/tmp/w6-navhub-2022.db`，源库 `~/workspace/znwzdh-dev-stack/data/navhub.db`）

| 指标 | 数值 | 对比 19:22 W1 |
|---|---|---|
| 非删除总站数 | 397 | 不变 |
| active / broken（非删除） | 138 / 259 | 不变 |
| broken 中 health_error 含 198.18 | 259 / 259（100%） | 不变 |
| MAX(last_checked_at) | 2026-12-01 18:54:28 CST | 不变，仍是旧 DNS 轮 |
| 已删除站 | 1（remove.bg，软删，deleted_at 约 12-01 15:15） | — |
| 已确认真死链 | 0（真 DNS 下 0 站被查过） | 不变 |

- 注意：不加 `deleted_at IS NULL` 过滤时 broken 会数出 260——多出的 1 条就是已软删的 remove.bg，不是新增翻站。

### 手动触发方式（只查，不触发）

- `POST /api/jobs`，body `{"kind": "health_check", "payload": {"limit": 240}}`，`scope: write`，限流 30/min，入队写 audit 日志（`routes/jobs.ts` 约 81–118 行）。
- **手动触发不碰 `cron:last_run` 水位**：它走路由直接 `enqueueJob`，不经过 `checkRecurringSchedules`，所以补跑是额外一轮，**不会打乱 12-03 18:54:33 的自动轮次**，也不会把自动轮次推迟到 12-04。
- 两个待确认点（不影响单次补跑的安全性）：
  - 手动路由用 `enqueueJob` 而非自动路径的 `enqueueJobIfAbsent`，同 kind 待处理任务去重语义本轮未在 repo 层证实；但当前无 pending/running 的 `health_check`，单次触发只会产生一个任务。
  - 任务 `timeoutMs: 240_000`，handler 内金丝雀先行——若补跑时金丝雀再抖，仍会整轮 fail-closed、零探活，不产生误判。

## 3. 分支 `fix/favorites-cloud-sync-lazy-2026-12-02` 的 bundle 门禁

### verdict：从未跑过，无数字

| 项 | 结果 |
|---|---|
| PR | 无（`gh pr list --head` 为空） |
| CI 运行 | 零（`gh run list --branch`、`/commits/:ref/check-runs`、`actions/runs?branch=` 均为空） |
| bundle 门禁 verdict | **无——门禁从未执行** |
| 回收数字（KB） | **未测出** |

### 为什么零运行：CI 触发条件就不包含裸分支推送

`ci.yml` 的 `on:` 只有三条：`push` 到 main/master、`pull_request` 到 main/master、`workflow_dispatch`。无 PR 的分支推送不触发任何工作流。分支 HEAD `760c60a13`（2026-12-02 11:59:22Z，末提交仅为 19:22 轮次笔记文档）推送后 CI 从未启动过。

### 分支改动内容（`compare main...branch`，ahead 4 / behind 2）

- 核心改动（19:22 轮 W7 方案 A）：711 行云同步引擎从 `hooks/useFavorites.ts` 拆到新建 `lib/favorites-cloud-sync.ts`；首屏只留 `dynamic import` 包装，引擎 chunk 在首次调用同步时才下载，匿名用户永不下载。`useFavorites.ts` +40/−664。
- `favorites/page.tsx`（+20/−6）：chunk 加载失败兜底（W9：失败返回带重试按钮的结果，横幅不卡“同步中”）；另有 4 个收藏测试文件改动。
- 文件头自述基线：11-24 定基线后功能增长 +74,098 B 吃光 headroom，PR #285 收藏迁移批 +4,696 B 是压垮 1,486,848 B（= 1452 KB）预算的最后一根稻草。
- **预期回收 = 引擎 chunk 移出首屏，但具体 KB 数未测出。** 门禁是前端门禁 job 内的 `node scripts/check-bundle-budget.mjs`（阈值 `scripts/bundle-budget.json`），只有开 PR 跑 CI 才能拿到实测数。

### 两个关键区分（别把结论说错）

1. **本分支 ≠ 覆盖 #287 的 /vm 缺口。** main CI 当前唯一红项是 `/vm/[mode]` 1455 KB > 1452 KB（超 3 KB），而 `/` 路由 1448 KB 已通过（W3 19:22 数据）。本分支瞄准的是经 FavoriteButton 进首页首屏的 chunk（即 `/` 路由的 headroom），`/vm/[mode]` 是否同步受益**未验证**——不能说本分支已覆盖 bundle 修复。
2. **开 PR 后可能复现 #287 的同款阻塞。** 本分支也改了 `favorites/page.tsx`——正是 #287 CI 里 raw palette 棘轮 70→74 的同一文件。若 palette 门禁先于 budget 判红，bundle 数字又测不出来。开 PR 前值得先本地跑一次 palette 检查（本轮只读核查，未跑）。

## 4. 是否建议手动补跑（判断，不执行）

**建议补跑，需 William 一句拍板后由主聊执行 `POST /api/jobs {"kind":"health_check","payload":{"limit":240}}`。**

- 支持补跑：金丝雀 10/10 通、调度器活、库状态冻结在 12-01 旧轮、broken 259 全是 198.18 误判残留、真死链仍为 0 已确认；补跑是额外一轮，不扰动 12-03 18:54 自动轮次；失败则 fail-closed，不产生误判，最坏结果是白跑一轮。
- 反对补跑的唯一理由是零干预偏好：等明日 18:54 自动轮次亦可。但代价是再丢 ~22.5 小时窗口，且明日若金丝雀再抖，又丢一整天（已连续丢过 12-02 一轮）。
- 判断：补跑收益 > 风险，建议补跑。补跑成功后 broken 应从 259 大幅回落（240/轮配额下 397 站约需 2 轮全覆盖，首轮回落分两天体现）；补跑后复核 `lastPatrolAt` 是否翻到 12-02、198.18 残留是否减少。
- 若 William 选择不等补跑：下一复核点仍是 12-03 18:54 之后，复核项不变（`lastPatrolAt`、broken 回落、198.18 残留、MCP 第二条路径是否仍翻 broken）。

## 给下一轮的复核清单

1. 若已补跑：查补跑任务状态（done/failed）、`lastPatrolAt` 是否翻到 12-02、broken 回落数、198.18 残留数。
2. 若未补跑：12-03 18:54:33 前后复核自动轮次；**若连续两轮因金丝雀失败，升级为系统性问题**（超时策略/备用解析器/失败后延迟补跑），不再只等。
3. 1922 分支 bundle：开 PR 后才能拿到实测回收数字；开 PR 前先确认 palette 门禁（favorites/page.tsx）能否通过，否则 budget 又测不出来。
4. 240/轮配额下 397 站需约 2 轮全覆盖；首轮真 DNS 成功后 broken 回落分两天体现，不要误判为“只回落一半”。
5. 119 个 active 站 health_error 仍含 198.18：真 DNS 轮跑过后应随复查自动洗掉，若仍残留需另查。

---
*核查时间：2026-12-02 20:25–20:30 CST；来源：`dig @8.8.8.8` ×10、live 库只读拷贝、live 栈 jobs.ts / routes/jobs.ts 只读、只读 `gh api`（分支 / compare / actions runs / ci.yml）。本轮执行风险检查拦过一次含 `git fetch` 的命令，后续核查改用只读 `gh api`，未进任何克隆目录。*
