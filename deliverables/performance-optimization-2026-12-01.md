# 网站性能优化报告（2026-12-01）

**结论**：两处查询形状重写已落地（`49fb999f`，已推 `github/main`）。真机 A/B（同一份库拷贝、同一台机、同一客户端、交替采样 30 次）：

| 端点 | 优化前 p50 / p95 | 优化后 p50 / p95 | 变化 |
|---|---:|---:|---:|
| `GET /api/tags?limit=50` | 31.7 / 39.7 ms | **17.1 / 31.0 ms** | −46% |
| `GET /api/tags?minCount=1`（全量 2213 条） | 55.0 / 91.8 ms | **47.8 / 57.3 ms** | −13% |
| `GET /api/search?q=github&limit=20` | 47.0 / 57.2 ms | **42.4 / 50.6 ms** | −10% |

标签云要 top-N 的调用方拿到的是最大一块收益；标签页要全量，所以只拿到 13%（聚合本身仍要算满 2258 个标签）。

---

## 一、方法与两套口径（重要）

测量分两层，绝对数字不能混用：

1. **HTTP A/B**（上面的表）：`node apps/api/src/main.ts` 起独立实例，指向**真库拷贝**，
   `NAVHUB_EMBEDDING_MODEL=none`；用同一份 `cmp-bench.mjs`，每个端点 warmup 6 + 采样 30，
   新旧代码各起一次实例（`git checkout c1e370a6 -- …` 回旧版，测完 `checkout 49fb999f` 还原）。
   两台库拷贝在同一时刻从 `data/navhub.db` 复制，互不干扰。
2. **SQL 形状探针**（`node:sqlite` 直连只读副本）：只用来定位「慢在哪一段」，**绝对值偏高**——
   探针没有 `mmap_size`，页缓存是默认 2 MB，而服务端走 better-sqlite3 且设了
   `mmap_size=256MB / cache_size=64MB / temp_store=MEMORY`（`packages/store/src/driver.ts:1687-1701`）。
   同一个查询，探针 143 ms、服务端 30 ms 量级，所以探针数字只可用于「同一探针内前后对比」。

本轮早期有一版数据是在开发机重载时（并行会话在跑 Playwright e2e + 多个 dev server）采的，
端点普遍被抬到 3 倍以上（`/api/tags` 曾测到 75 ms、`/api/search` 114 ms）。那些数字已废弃，
下表是本轮结束时（机器空载）重测的基线，可作为下次对比的锚点。

---

## 二、基线矩阵（优化前，空载，真库拷贝，N=30）

| 端点 | 体积 | p50 | p95 |
|---|---:|---:|---:|
| `/api/health` | 0.6 KB | 15.2 | 17.3 |
| `/api/sites?limit=24` | 18.7 KB | 15.7 | 23.3 |
| `/api/sites?limit=24&sort=hot` | 18.7 KB | 15.5 | 17.1 |
| `/api/sites?limit=24&cursor=` | 18.7 KB | 15.8 | 18.3 |
| `/api/categories` | 91.6 KB | 15.6 | 17.5 |
| `/api/categories/counts` | 10.8 KB | 15.8 | 22.2 |
| **`/api/tags?limit=50`** | 16.5 KB | **31.7** | 39.7 |
| `/api/search?q=视频&limit=20` | 39.9 KB | 31.9 | 61.8 |
| **`/api/search?q=github&limit=20`** | 44.7 KB | **47.0** | 57.2 |
| `/api/stats` | 0.1 KB | 15.4 | 16.0 |

（`/api/hot`、`/api/sites/count` 是探针里猜的路径，实测 404，与本轮无关。）

---

## 三、优化 1：标签云 `listTagsWithCounts`

### 根因

旧 SQL 是 `tags ⟕ site_tags ⟕ sites` 三表直连，再 `GROUP BY` 六个标签列（含长文本 `description`）：

```
SCAN t USING INDEX tags_name_uniq
SEARCH st USING INDEX site_tags_tag_idx (tag_id=?) LEFT-JOIN
SEARCH s USING INDEX sqlite_autoindex_sites_1 (id=?) LEFT-JOIN
USE TEMP B-TREE FOR ORDER BY
```

分段计时（同一探针、同一库）：

| 形状 | 探针耗时 |
|---|---:|
| `SELECT … FROM tags`（2258 行 6 列） | 3.6–11.2 ms |
| `site_tags GROUP BY tag_id` | 17.4 ms |
| `tags ⟕ site_tags` 计数 | 31.1 ms |
| ＋`ORDER BY cnt DESC, name` | 29.8 ms |
| **＋`LEFT JOIN sites` 存活过滤（旧写法）** | **48.7–114.6 ms** |
| 旧写法但只 `GROUP BY t.id` | 67.1 ms |

结论：一半成本在「六列 GROUP BY 建 TEMP B-TREE」，另一半在用宽表 `sites` 逐行判存活
（5527 次按 id 回表）。`site_tags` 只有 5527 行——慢在形状，不在数据量。

### 改法

1. 先把 `site_tags × sites` 聚成「tag_id → 存活站点数」的子查询，外层 `tags LEFT JOIN 子查询 + COALESCE(cnt,0)`：
   消掉六列 GROUP BY 的临时 B-TREE，`cnt=0` 语义不变。
2. `/api/tags` 的 `limit` 从「取全量再 `slice`」改成**下沉进 SQL**（`LIMIT ?`）。
   `listTagsWithCounts(repo, minCount, group, limit?)` 新增第 4 参，三处既有调用不受影响。

### 结果

- HTTP A/B：top-N 31.7 → 17.1 ms（−46%）；全量 55.0 → 47.8 ms（−13%）。
- 探针同口径：49.6 → 25.1 ms（旧/新同一脚本同一库）。
- 正确性：`minCount=1` 与 `minCount=0` 两档，新旧 SQL 的 `id:cnt` 逐行完全一致（2213 / 2258 行）；
  新增单测覆盖 `limit` 与「全量再截断」等价、`group + limit` 组合。

---

## 四、优化 2：搜索相关推荐 `findRelationsByQuery`

### 根因

```sql
SELECT sr.* FROM site_relations sr JOIN sites s ON s.id = sr.source_site_id
 WHERE (lower(sr.target_title) LIKE ? OR lower(sr.target_url) LIKE ?) AND s.deleted_at IS NULL
 ORDER BY … LIMIT ?
```

`site_relations` 真库只有 **33 行**，但计划是「`sites_patrol_idx(deleted_at)` 驱动 4807 个存活站点 →
逐站回查 `site_relations`」= **4807 次索引探测只为在一张 33 行的表里找 LIKE 命中**。
这段每次搜索（`q.length ≥ 2`）都会跑。

### 改法

从 `site_relations` 出发扫，存活判定改 `EXISTS (SELECT 1 FROM sites s WHERE s.id = sr.source_site_id AND s.deleted_at IS NULL)`
（PK 点查）；`ORDER BY` 末尾补 `sr.id ASC` 固定并列顺序（原本 33 行里 31 行 `confidence` 全等，
「取哪 3 条」由执行计划决定，换计划就换结果）。

### 结果

- 探针：18–22 ms → **0.2–0.6 ms**（四组查询词都测）。
- 真机：`/api/search?q=github` p50 47.0 → 42.4 ms（−10%）——服务端本来就有 64 MB 页缓存，
  旧计划没探针那么惨，所以端到端只省 4.6 ms。
- 正确性：去掉 `LIMIT` 后新旧全量命中集逐行一致（`%a%` 20 条、`%e%` 17 条、`%o%` 31 条、`%1%` 0 条）。

---

## 五、试过但否掉的（有数据，避免下次重复试）

| 候选 | 结果 | 判断 |
|---|---|---|
| `sites` 上加 partial index `WHERE deleted_at IS NULL AND enabled=1 AND status='active'` | 计划确实变成 `SEARCH s USING INDEX sites_alive_patrol`，但 164→150 ms（−9%） | 收益不足，不做迁移 |
| `listRelatedTags`：`COUNT(DISTINCT site_id)` 改 `COUNT(*)` + 只 `GROUP BY t.id` | 10.1 → 8.4 ms（−16%），200 个标签抽查结果全等 | 改动面不小、收益小，不做 |
| `channelExact` 的 trigram 分支单独执行 | 单跑 230–385 ms（计划退化成「扫 sites 再探 FTS」），但**服务端实际路径只有 14 ms**（`id IN (…)` 的 UNION 让规划器走了另一条路） | 探针陷阱，别据此改代码 |

---

## 六、仍未做（按收益/风险排序）

1. **搜索的 `exact` 通道 14 ms**（响应里的 `channelTimings`：`exact 14 / fts 7 / pinyin 6`，`tookMs 23`）。
   其中 pinyin 分支对 ≥3 字符的词走 `LIKE '%词%'` 全表扫（约 10 ms）。注意**不能直接删**：
   用户输入 `shipin` 这类纯拼音时，标题里没有拉丁串，只能靠 pinyin_full 命中。
   真要优化得给 pinyin 建 trigram 索引（迁移 + 写入放大），属独立立项。
2. **搜索每次请求写一行事件**：真机 GET 比 HEAD（`isProbe` 跳过写）约多 5–10 ms；单条 INSERT 在 WAL+`synchronous=NORMAL` 下只要 0.22 ms，
   其余是同进程内的调度开销。收益有限，且 `routes/telemetry.ts` 正被并行会话改动，本轮不动。
3. **两条冗余索引**：`tags_name_idx` 与 `tags_name_uniq` 同表同列（14 页）；`site_tags_site_idx(site_id)`
   是 `site_tags_unique_idx(site_id, tag_id)` 的前缀（68 页）。删掉后 `site_tags` 每次写少维护一个索引，
   VACUUM 后 `dbstat` 页总量 133.2 → 130.6 MB。收益偏小，需迁移与回归，列待办。
4. **前端两条线**（沿用既有研究，不重复做）：bundle 首屏 `/vm/[mode]` 1,449 KB / 预算 1,452 KB，只剩 ~3 KB；
   HTML 侧 SVG 精灵化估省 ~0.78 MB，属独立立项
   （`deliverables/engineering-assurance/bundle-budget-slimming-research-2026-11-30.md`）。
   `.next` 产物已过期（2026-11-30 15:17 构建）+ overlay 有脏文件，谈 bundle 数字前必须先重跑构建。

---

## 七、验证与门禁

| 项目 | 结果 |
|---|---|
| `pnpm typecheck` | 5 个包通过（214.0 s） |
| `tags-taxonomy.test.ts` + `tag-related.test.ts` | 13 passed（含新增 `limit` 等价性用例） |
| `semantic-taxonomy.test.ts` | 6 passed（覆盖 `findRelationsByQuery`） |
| 单文件 eslint（本轮 5 个文件） | 0 error（test 文件在 apps/api 的配置作用域下报 1 条「无匹配配置」warning） |
| `pnpm lint:backend` | 失败：12 个 `no-unused-vars` 全在 `apps/api/src/routes/crawl-operations.ts`（并行会话在途文件，非本轮改动） |
| 线上 8787 | 未重启（旧代码进程），本轮改动需在原终端 Ctrl+C 后 `node apps/api/src/main.ts` 才生效 |

---

## 八、复现命令

```powershell
# 真机 A/B：起独立实例（指向真库拷贝，别指线上库）
$env:NAVHUB_PORT="8799"; $env:NAVHUB_SQLITE_PATH="<拷贝>\navhub.db"; $env:NAVHUB_EMBEDDING_MODEL="none"
node apps/api/src/main.ts     # 预热约 30 s，健康检查循环留足 60 s

node cmp-bench.mjs                                  # 三端点 warmup6 + 30 次采样（p50/p95）
node probe-tags-sql.mjs <db>                        # 标签查询分段计时 + EXPLAIN
node test-tags-rewrite.mjs <db>                     # 新旧形状 + 结果集一致性
node test-relations-rewrite.mjs <db>                # 相关推荐新旧形状 + 全量命中集比对
node probe-exact-branches.mjs <db>                  # exact 通道各分支耗时与净增量
```

测量脚本与库拷贝在 agent workspace 的 `scan\` 下（非仓库交付物，不提交）。
