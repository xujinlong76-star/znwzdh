# 生产 health_ok=0 历史误伤清理口径 · dry-run 清单（2026-12-16）

> 存储算法师 · 只读产出（未写任何库、未改代码、未提交）。命令与数字均为本轮实跑。
> 目标（总管 12-16 全体会派单 #5）：给生产 `health_ok=0` 历史误伤清理口径的 dry-run 清单。
> 依据：`docs/contracts/内容质量治理契约-2026-12-15.md` G1（巡检误伤不算失效、不清 `health_ok`、不进下架）/ G2（真失效走 healing 提案、不自动删）。

## 一、取证方式与口径说明（先讲清）

- 生产库只读探针：`ssh root@8.140.52.52 'docker exec -i navhub-api node --input-type=module'`，容器内 `node:sqlite` 打开 `/data/navhub.db`（`{ readOnly: true }`）。宿主机 `sqlite3` 为 3.7.17，打开会报 `malformed database schema (news_items_derived_uniq) - near "("`（旧 SQLite 不认表达式索引），故**一律用容器内 node 读**，不用宿主机 sqlite3。
- 本地库（`data/navhub.db`）用 `node:sqlite` 同口径读，仅作对照。
- 探针只做 `SELECT`/`pragma`，**无任何写操作**。

## 二、生产现状（本轮实跑）

| 指标 | 生产 | 本地（对照） |
|---|---:|---:|
| live sites（deleted_at IS NULL） | 6831 | 6671 |
| health_ok=0 | **1284** | 2277 |
| health_ok=1 | 5444 | 4394 |
| health_ok IS NULL | 103 | 102 |
| tags 有描述 | 424 | 401 |
| site_id_aliases | 135 | 135 |
| 在线 <10 字描述 | 0 | 0 |
| 在线 url_key 重复组 | 0 | 0 |
| status=broken | 46（全部 cf=2） | 149（全部 cf=2） |
| consecutive_failures>=3 | 56 | 56 |

### 生产 health_ok=0 的 1284 条分桶（本轮实跑，互斥归类）

| # | 桶 | 条数 | cf 分布 | status | 判据（health_error/状态） | 建议 |
|---|---|---:|---|---|---|---|
| 1 | BOT_BLOCKED（403/405/412/418/429 两层都拦） | **445** | 全部 cf=0 | 445 active | `error ^BOT_BLOCKED`；count 已清零、失败链被打断 | **保留**，读侧按「未证实」；不清健康标记（契约 G1） |
| 2 | TLS / 连接类（socket disconnected / ssl handshake failure(EPROTO) / cert 错误 / header overflow / conn reset / refused） | **432** | cf1=214, cf2=163, cf3=55 | 415 active / 17 broken | 抓取异常文本，非 HTTP 定论 | 观察，先复测（超时已放宽 15s，此项需重跑）；**不下架** |
| 3 | 超时（`请求超时（10000ms）`） | **322**（原始正则命中 334，其中 12 条是 BOT_BLOCKED 的层 2 超时，已按 BOT 优先归桶） | cf1=233, cf2=88, cf4=1 | 299 active / 23 broken | `请求超时|timeout` | 巡检已放宽 15s → 重测；复测仍超时再判 |
| 4 | server 5xx 暂态 | **27** | cf1=11, cf2=16 | 26 active / 1 broken | 502/503/504/521/525/530/567 | 观察（暂态，不判死） |
| 5 | other（400/402/406/417/419/420/445/451/468/498 等 4xx + 响应提前中断 2） | **26** | cf1=14, cf2=12 | 23 active / 3 broken | 状态码类 | 观察，复测 |
| 6 | redirect（重定向次数超过 3 次） | **21** | cf1=6, cf2=15 | 21 active | 重定向循环 | 观察，修跳转链 |
| 7 | http404 / 伪健康 | **9** | cf1=4, cf2=5 | 7 active / 2 broken | 404 或 `伪健康识别: 停放/404 特征` | **G2：走 site_healing_proposals 提案 + 人工复核，不自动删** |
| 8 | fake-ip（198.18.x 新误伤） | **2** | cf1=2 | 2 active | `解析到受保护地址 198.18.x` | **误伤（新形）**，保留复测；不判死 |
| | **合计** | **1284** | | 1238 active / 46 broken | | |

> 归桶去重说明：超时桶原始 334，其中 12 条是 `BOT_BLOCKED`（层 2 抓取超时）按 BOT 归桶；上表超时按「互斥归类后」为 322（或标注原始数），写报告时以探针互通后口径为准，不能两处口径打架。

## 三、清理判定算法（先 dry-run，再批准 apply；不自动删）

```
for r in sites where deleted_at IS NULL and health_ok = 0:
  1) if error ^= "BOT_BLOCKED"           -> KEEP + 读侧视为未证实（G1）
  2) elif error ~ 198.18 | 解析到受保护地址 -> KEEP + 标记「巡检解析器假阳性」重测
  3) elif error ~ 请求超时 | TLS | socket | EPROTO | cert | redirect | 5xx
        -> OBSERVE: 不动 status，等下一轮 health_check（15s 超时口径）复测
  4) elif http_status == 404 or error ~ 伪健康识别 404/停放
        -> PROPOSE: 写 site_healing_proposals（pending），人工确认后才转 broken/下架（G2）
  5) else (other 4xx)                    -> OBSERVE + 复测
```

- **本轮不做任何自动清 health_ok 的写操作**（契约 G1 明确"不清 health_ok、不进下架"）。
- 若确要「历史误伤批量重置 health_ok」：必须先备份（better-sqlite3 online `.backup()`，与 precontent 同法），单事务 apply，并按桶给前后计数；**这是可选清理，不在本轮执行**。

## 四、两个关键发现（需总管/运维知悉）

1. **生产仍有旧 `news_items` 表与恢复迁移记录**（`sqlite_master` 仍有 `news_items_derived_uniq` 表达式索引；`_schema_migrations` 仍有 `20261214_news_items_restore` 等）。宿主机 sqlite3 3.7.17 因此打不开库（`malformed database schema`）。这与 HEAD 上「main 的 20261211_drop_useless_features 已删 news_items」的迁移方向冲突——需运维确认生产库 / 镜像版本与迁移台账的对应关系（本轮只读、未动）。
2. **生产仍有 2 条 198.18.x 新误伤**（不是 0）：`health_error ~ 198.18` = 2，说明容器内 DNS/解析器在某些时点又解析到 fake-ip 段。`allowBenchmarkNet:true` 已生效（不报 blocked-ip），但这 2 条是上一轮旧记录或新的解析器抖动，需复测确认不再扩面。

## 五、可执行清单与命令

```bash
# 只读探针（容器内 node:sqlite）
ssh root@8.140.52.52 'docker exec -i navhub-api node --input-type=module' < prod-buckets.mjs
# 结果: PROD ok0 total=1284 | bot=445 tls=432 timeout=322 5xx=27 other=26 redirect=21 http404=9 fake=2

# 健康巡检复测（本轮只读，未触发；需运维在容器内触发）
# 见 deliverables/chief/生产内容同步与巡检复测-2026-12-16.md（总管 12-16 实跑：limit:100 → 90 站，ok 74 / fail 16）
```

## 六、结论

- 生产 1284 条 health_ok=0 中，**明确误伤 445（BOT_BLOCKED，cf 全 0）+ 2（fake-ip 新形）= 447 条**应保留/读侧未证实；**观察类 432+322+27+26+21 = 828 条**需以 15s 新超时口径复测；**真失效候选仅 9 条 404/伪健康**走 healing 提案人工复核。**没有可自动下架的批量**。
- 本轮只读；未改任何库/代码/契约、未提交。建议：先跑一轮全量 health_check（新 15s 口径）再出「复测后」清单，而不是在旧记录上批量改 health_ok。
