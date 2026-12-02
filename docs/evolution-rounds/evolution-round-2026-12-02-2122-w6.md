# W6 巡检就绪核实 — 2026-12-02 21:22 自主进化轮

核查时间：2026-12-02 21:25–21:37 CST（UTC 13:25–13:37）。只读核查，未改配置、未提交、未推送、未重启服务、未碰 `znwzdh-evolve` / `znwzdh-deploy`。

## 结论（先说）

1. **12-02 18:54 首轮真 DNS 巡检已触发，但未完成探活**：站内 JobRunner 按 24h 周期准时触发（18:54:33 CST），跑的是已含 PR #208 的新代码，但 DNS 金丝雀自检 3 次尝试全部超时，本轮按设计直接失败——**不探活、不标 broken**。`health_checks` 表 12-02 全天 0 条新记录。
2. **broken 未回落**：当前 active 138 / broken **259** / 总计 397，与 12-01 的 259 完全相同；259 个 broken 的 `health_error` **全部**含 `198.18`（259/259），误判特征 100% 仍在。
3. **12-03 18:54 下一轮调度就绪，但前置条件刚经历一次重启**：21:25 CST 机器重启，`/etc` 单元被清空；守护恢复 cron（每 5 分钟）21:25:06 轮次成功、21:30:06 轮次执行中；核查结束时（约 21:36）6 个单元已回 `/etc`，`:3000` 与 `:8787` 均返回 200。下一轮能否成功取决于届时 API 进程存活 + 金丝雀 5 秒内通过——12-02 的金丝雀失败是瞬时超时（现测 8.8.8.8 正常），无备用解析器，失败则再等 24h。

## 1. 首轮真 DNS 巡检是否已跑（证据）

### 触发了，失败在金丝雀

`navhub.db` 的 `jobs` 表（只读查询 `~/workspace/znwzdh-dev-stack/data/navhub.db`）：

| kind | status | attempts | created (UTC) | finished (UTC) | duration_ms | error |
|---|---|---|---|---|---|---|
| health_check | **failed** | 3 | 2026-12-02 10:54:33（= 18:54:33 CST） | 10:58:10 | 5002 | 健康巡检 DNS 金丝雀自检失败（DNS 解析失败: example.com（DNS 查询超时: example.com）），本轮直接失败，不探活、不标 broken |
| health_check | done | 1 | 2026-12-01 10:54:27 | 10:54:28 | 787 | —（旧 DNS 轮次） |

对照：`health_checks` 表按小时统计（UTC）：11-25 07:00 100 条、11-26 07:00 100 条、11-27 09:00 100 条、11-29/11-30/12-01 各 10:00 240 条；**12-02 10:30–12:30 UTC 窗口 0 条**；全表最新一条为 2026-12-01 10:54:28 UTC（= 12-01 18:54:28 CST）。

`api.log`（`/home/hatch/logs/znwzdh-dev/api.log`，行 37310 起）同一告警：

> `[navhub-job-alert] 任务 health_check 连续失败 3 次，已停止重试：健康巡检 DNS 金丝雀自检失败（DNS 解析失败: example.com（DNS 查询超时: example.com）），本轮直接失败，不探活、不标 broken`

### 代码侧确认（只读，均在 `znwzdh-dev-stack`，该克隆 HEAD 已含 PR #208）

- `git merge-base --is-ancestor 7b5d79a54 HEAD` → 是；`7b5d79a54` = "Merge pull request #208 from xujinlong76-star/fix/health-patrol-real-dns-2026-11-26"。
- `apps/api/src/jobs/tasks/health-check.task.ts:117-125`：`patrolDns` 时用 `createExternalDnsResolver()`（8.8.8.8）+ `verifyPatrolDnsResolver()` 金丝雀；金丝雀失败即抛错，本轮直接失败，不探活、不标 broken。
- `packages/ai/src/ssrf.ts:78-80,607`：`PATROL_DNS_TIMEOUT_MS = 5_000`；金丝雀查 `example.com`，5 秒超时或解析到受保护网段（`198.18/15`）即失败。
- `apps/api/src/jobs.ts:199-201`：`DEFAULT_CRON_SCHEDULES` 中 `{ kind: "health_check", intervalMs: 86_400_000 }`——站内 JobRunner 24h 周期，无 Muse cron、无外部定时任务负责巡检（`cron.list` 全量核对过，无 18:54 巡检任务）。

## 2. broken 当前数与趋势

只读查询 `sites` 表（`deleted_at IS NULL`）：

- active **138**，broken **259**，总计 **397**。与 12-01 报告的 259 一致，**零回落**。
- `status='broken' AND health_error LIKE '%198.18%'` → **259**；broken 且有 error → 259；broken 且无 error → 0。**198.18 误判特征仍覆盖 100% 的 broken 站**。
- `health_checks` 全表 1020 条，`ok` 之和为 0，1019 条 error 含 `198.18`；最近一次写入仍是 12-01 18:54 的旧 DNS 轮次。

趋势：自 12-01 20:35 PR #208 合入后，尚无任何一轮真 DNS 巡检成功写回——回落尚未开始，不是缓慢回落。

## 3. 12-03 18:54 下一轮就绪状态

- **调度**：就绪。JobRunner 24h 锚点约 18:54（上次尝试 12-02 18:54:33）；`jobs` 表当前无 pending 的 health_check 作业——属正常，到期时才建。
- **服务**：核查中途遇整机重启（`uptime` 仅 1 分钟，约 21:25 CST），`/etc/systemd/system/` 下 znwzdh 单元一度全部消失，`:3000`/`:8787` 均无响应。守护恢复 cron `znwzdh-dev-guardian-recovery`（每 5 分钟，`cron.status`：21:25:35 成功，下一轮 21:30:06；`cron.runs`：21:20/21:15/21:10 三轮此前全绿）已把服务拉回：核查结束时 6 个单元（api/web/ensure/rss-watch + 2 timer）均在位，`curl :3000/` 200、`curl :8787/api/health` 200。`znwzdh-dev-up.log` 末条 13:24:44 UTC（21:24:44 CST）三处探活全通，随后即重启。
- **DNS 通道现测**：`dig @8.8.8.8 example.com` → NOERROR 有应答；`dig @1.1.1.1 example.com` → 超时（与既往结论一致：只有 8.8.8.8 可用）。即 12-02 18:54 的金丝雀超时是当时瞬时失败，现在通道是通的。
- **风险**：金丝雀 5 秒超时、无备用解析器；若 12-03 18:54 再遇瞬时超时，本轮同样作废、再等 24h。且下一轮的前提是届时 API `:8787` 进程存活（本机约 2 小时一重启、web 每 10–30 分钟重启是已知常态）。

## 证据缺口（未猜的部分）

1. 金丝雀 3 次尝试各自的精确时间戳拿不到：`api.log` 告警行是多行文本块、无内嵌时间戳；只有 `jobs` 表的起止时间（18:54:33–18:58:10 CST）。
2. 12-02 18:54 当时 8.8.8.8 是否可达无法事后复核，只能证明现在可达；当时的超时原因（瞬时抖动 / 负载 / 出口波动）未定位。
3. 守护恢复 21:25 轮次的 `result_summary` 为空，未写明是否执行了重装；恢复已发生的证据是 `/etc` 单元重新出现 + 服务 200，而非该轮次的自述。
4. 12-01 的 done 轮次仅 787ms 就写了 240 条记录，耗时与写入量不匹配，未深究（与本次结论无关）。
5. 查了但无结果的位置：`crontab` 不存在（OS cron 本就无）；`~/workspace/cron.d/` 只有 2 个非巡检任务；`znwzdh-dev-guardian` 内无巡检脚本（巡检在站内 JobRunner，不在守护层）。
