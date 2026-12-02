# 进化轮 2026-12-02 19:22 W1：真 DNS 巡检后复核

> 只读核查，未改任何代码，未碰 `~/workspace/znwzdh-evolve`，未占 :3000/:8787（仅只读查询 live SQLite 拷贝）。
> 核查时间：2026-12-02 19:22–19:30 CST。核查中途 VM 重启一次（/tmp 快照丢失），全部数字在重启后重新拷贝 live 库复核一致。

## 结论先行

**首轮真 DNS 巡检没有跑成——不是没到点，是跑了但失败了。**

- 2026-12-02 18:54:33 的 `health_check` 任务按时触发，但 PR #208 的 DNS 金丝雀自检失败，3 次重试全部超时，本轮直接失败，**零个站点被探活、零个站点被改状态**（按设计 fail-closed）。
- 因此 `lastPatrolAt` 仍停在旧 DNS 那轮 **2026-12-01 18:54:28**，broken 仍 **259**，198.18 残留仍 **259/259**，与 18:22 抽查完全相同。
- **真死链数：0 已确认**（不是“没有真死链”，是真 DNS 下一个站都没查过，无法确认；旧 DNS 数据不能作为真死链证据）。
- 根因判断：**巡检触发正常、金丝雀 transient 超时**。8.8.8.8 此刻可达（19:26 实测 `dig @8.8.8.8 example.com` 184ms、python.org 114ms），18:54–18:58 窗口内 API 日志除巡检告警外零错误，属短暂 UDP 出口抖动，非配置错误、非新误判路径、非代码回归。

## 数字

| 指标 | 数值 | 对比 18:22 |
|---|---|---|
| live 总站数（未删除） | 397 | — |
| broken | 259 | 不变 |
| active | 138 | 不变 |
| lastPatrolAt（max last_checked_at） | 2026-12-01 18:54:28 CST | 不变，仍是旧 DNS 轮 |
| broken 中 health_error 含 198.18 | 259 / 259（100%） | 不变 |
| 全库 health_error 含 198.18 | 378（259 broken + 119 active） | — |
| 从未被巡检过的站 | 18（全 active） | — |
| 12-01 旧 DNS 轮 | 240 站，0 成功，240 失败，全为 198.18 | — |
| 12-02 真 DNS 轮 | 0 站被查 | 首轮失败 |
| 已确认真死链 | 0 | 无法确认，非“无死链” |

## 证据

### 1. 12-02 巡检任务记录（live 库 `jobs` 表，DB 拷贝 `/tmp/w1-navhub-1922.db`，源库 `~/workspace/znwzdh-dev-stack/data/navhub.db`）

- 最新 `health_check` job：`status=failed`，`attempts=3`，`created_at=2026-12-02 18:54:33`，`updated_at=2026-12-02 18:58:10`，`payload={"limit":240}`，`duration_ms=5002`。
- `error` 全文：`健康巡检 DNS 金丝雀自检失败（DNS 解析失败: example.com（DNS 查询超时: example.com）），本轮直接失败，不探活、不标 broken`
- 前序各轮均为 `done`：12-01 18:54:27（787ms）、11-30 18:54:25、11-29 18:54:12、11-27 17:59:53、11-26/11-25 15:16。`health_check` 历史共 13 done / 1 failed——唯一 failed 就是今晚这轮。
- `system_states`：`cron:last_run:health_check = 2026-12-02 18:54:33`；调度器本身活着（`hotlist_refresh` / `recompute_rank` 19:16:39 正常 done）。

### 2. API 日志（`/home/hatch/logs/znwzdh-dev/api.log`，pid 163122）

- `[navhub-job-alert] 任务 health_check 连续失败 3 次，已停止重试：健康巡检 DNS 金丝雀自检失败（DNS 解析失败: example.com（DNS 查询超时: example.com）），本轮直接失败，不探活、不标 broken`（`attempts: 3`）。
- 18:54:33–18:58:10 窗口内 102 条日志，level ≥ 40 的为 0——除巡检本身外无其他子系统报错，故障孤立于金丝雀 DNS 查询。

### 3. `health_checks` 表：12-02 零行

- `MAX(checked_at) = 2026-12-01 18:54:28`；按日分组：11-25/26/27 各 100 行、11-29/30、12-01 各 240 行，**每轮 ok=0**（旧 DNS 下 SSRF 守卫在 fetch 前即拦截，240 站 1 秒内全败，与误判形态一致）。
- 12-01 轮抽样错误：`hub.docker.com 解析到受保护网段 198.18.188.37`、`www.python.org 解析到受保护网段 198.18.188.38` 等。

### 4. 代码侧确认（只读，live 克隆 `~/workspace/znwzdh-dev-stack`）

- live 栈 HEAD `74ec98d6c`（2026-12-02 17:43 +0800），历史含 `7b5d79a54 Merge pull request #208`，PR #208 代码已在运行代码中。
- 金丝雀逻辑 `packages/ai/src/ssrf.ts`：`PATROL_DNS_TIMEOUT_MS = 5_000`，`PATROL_DNS_CANARY_HOST = "example.com"`，`PATROL_DNS_SERVERS = ["8.8.8.8"]`；`verifyPatrolDnsResolver` 失败即整轮抛错（`health-check.task.ts:122-125`，注释明言“不探活、不标 broken”）。`createExternalDnsResolver` 用已连接 dgram 直连 8.8.8.8:53，A+AAAA 并行查询，两路都超时才报失败——今晚是两路同时超时。
- 巡检调度：`jobs.ts:203`，`health_check` 每日一次（`intervalMs: 86_400_000`，DAILY），近三轮固定在 18:54 触发。

### 5. 8.8.8.8 此刻可达（19:26 实测，只读诊断）

- `dig @8.8.8.8 example.com A`：NOERROR，`104.20.23.154 / 172.66.147.243`，Query time 184ms。
- `dig @8.8.8.8 python.org A`：NOERROR，114ms。
- 说明 18:54 的超时是短暂抖动，不是 8.8.8.8 被封、不是解析器配置错。

## 根因判断

**巡检跑了、金丝雀 transient 超时、fail-closed 按设计兜住。**

- 不是“巡检没跑”：任务 18:54:33 准时触发，3 次重试打满（约 18:54 → 18:56 → 18:57:42，18:58:10 停止重试）。
- 不是“新误判路径”：金丝雀在任何探活之前就失败了，没有产生新的 broken 判定；broken 259 全是 12-01 及更早的旧 DNS 误判残留，无新增。
- 不是“真死链爆发”：真 DNS 下 0 站被查，无法得出任何真死链结论。
- 风险点（登记，不改代码）：金丝雀是单点硬门——5 秒超时、单解析器（仅 8.8.8.8，无备用）、失败即整轮作废且当日不再补跑，下一次机会是明日 18:54。一次数分钟的 UDP 抖动就吃掉一整天窗口。是否放宽（延长超时 / 失败后延迟补跑 / 备用解析器）需下一轮或用户拍板，本轮只登记。

## 下一轮建议

1. **最高优先：等 12-03 18:54 下一轮**，复核 `lastPatrolAt` 是否翻到 12-03、broken 是否从 259 大幅回落、198.18 残留是否清零。若再因金丝雀失败，连续两轮失败即升级为系统性问题（解析器路径或超时策略），不应再只等。
2. **补跑选项（需拍板，非本轮动作）**：是否手动触发一次 `health_check`（单次任务重跑）提前验证真 DNS 链路，而不是干等到明日 18:54。金丝雀此刻已通，补跑大概率成功，可提前一天拿到真死链清单。
3. 复核时顺带确认：240/轮的配额下，397 站需约 2 轮才能全覆盖；首轮真 DNS 成功后 broken 回落会分两天体现，不要误判为“只回落一半”。
4. 119 个 active 站 health_error 仍含 198.18（上次检查失败但连续失败未达阈值）：真 DNS 轮跑过后应随复查自动洗掉，若仍残留需另查。
5. MCP 的 `health_check` 仍是第二条翻站路径（未动），本次复核未涉及；若明日主巡检回落但 MCP 路径仍翻 broken，需单独排查。
