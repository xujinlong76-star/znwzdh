# 网站性能优化报告（2026-12-01）

方法：先测量、后优化。所有基线数字均来自**真库拷贝**（`data/navhub.db` 的副本，5096 站点 / 4807 存活 / 2258 标签 / 5527 标签关联 / 232 类目），
用 `NAVHUB_PORT=8799 NAVHUB_SQLITE_PATH=<拷贝> NAVHUB_EMBEDDING_MODEL=none node apps/api/src/main.ts` 起独立实例，
`scripts` 侧用自写的 `bench-api.mjs`（每端点 warmup 5 + 采样 15~30 次取 p50/p95）采样。**不碰线上 8787 进程，不碰线上库。**

---

## 一、基线（优化前，N=15）

| 端点 | 响应体积 | p50 (ms) | p95 (ms) |
|---|---:|---:|---:|
| `/api/health` | 0.6 KB | 8.7 | 32.2 |
| `/api/sites?limit=24` | 18.7 KB | 23.0 | 48.2 |
| `/api/sites?limit=24&sort=hot` | 18.7 KB | 29.6 | 79.7 |
| `/api/sites?limit=24&cursor=` | 18.7 KB | 27.1 | 41.4 |
| `/api/categories` | 91.6 KB | 29.4 | 77.1 |
| `/api/categories/counts` | 10.8 KB | 23.6 | 43.1 |
| **`/api/tags?limit=50`** | 16.5 KB | **75.2** | **208.9** |
| `/api/search?q=视频` | 39.9 KB | 86.4 | 147.8 |
| **`/api/search?q=github`** | 44.7 KB | **114.6** | **204.5** |
| `/api/stats` | 0.1 KB | 14.1 | 18.4 |

结论：读接口里 **标签云最慢（p50 75 / p95 209）**，搜索次之（p50 86~115）。`/api/categories` 不是延迟问题，是 **91.6 KB 的体积问题**（232 个类目 ≈ 395 B/个）。

> 采样机是开发机，同时跑着 web dev server 和多个并行会话的进程，绝对数字会抖动；同一轮内相对比较有效。

---

## 二、本轮落地的两项优化

### 1) 标签云 `/api/tags`：`listTagsWithCounts` 查询形状重写 + `limit` 下沉

**根因（EXPLAIN + 分段计时，均在真库上直接跑）**

旧 SQL 是 `tags ⟕ site_tags ⟕ sites` 三表直连再 `GROUP BY` 六个标签列：

```
SCAN t USING INDEX tags_name_uniq
SEARCH st USING INDEX site_tags_tag_idx (tag_id=?) LEFT-JOIN
SEARCH s USING INDEX sqlite_autoindex_sites_1 (id=?) LEFT-JOIN
USE TEMP B-TREE FOR ORDER BY
```

分段实测（同一进程、同一库、各跑 20~30 次）：

| 形状 | 耗时 |
|---|---:|
| `SELECT … FROM tags`（2258 行、6 列） | 11.2 ms |
| `site_tags GROUP BY tag_id` | 17.4 ms |
| `tags ⟕ site_tags`（计数） | 31.1 ms |
| ＋`ORDER BY cnt DESC, name` | 29.8 ms |
| **＋`LEFT JOIN sites` 存活过滤（= 旧写法）** | **114.6 ms** |
| 旧写法但 `GROUP BY t.id`（只 1 列） | 67.1 ms |

即：**约 48 ms 花在「GROUP BY 六个列（含长文本 description）→ 建 TEMP B-TREE」上**，
另约 36 ms 花在用宽表 `sites` 做存活过滤（5527 次按 id 回表只为判断 `deleted_at/enabled/status`）。
`site_tags` 本身只有 5527 行——慢的不是数据量，是形状。

> 顺带否掉了一条候选：给 `sites(id)` 建 partial index（`WHERE deleted_at IS NULL AND enabled=1 AND status='active'`）。
> 建后计划确实变成 `SEARCH s USING INDEX sites_alive_patrol`，但 164→150 ms，**收益不足，未采用**（不引入这个迁移）。

**改法**

- 先把 `site_tags × sites` 一次聚成「tag_id → 存活站点数」的子查询，外层 `tags LEFT JOIN 子查询 + COALESCE(cnt,0)`：
  消掉六列 GROUP BY 的 TEMP B-TREE，`cnt=0` 的语义（0 存活站点的标签仍返回）保持不变。
- `limit` 从「路由层取全量再 `slice`」改为**下沉到 SQL**（`LIST ?`）。此前 `apps/api/src/routes/tags.ts` 拿到 2258 条才截断，
  而标签页实际只要 top-N；`listTagsWithCounts(repo, minCount, group, limit?)` 新增第 4 参，路由直接透传。
- 三处既有调用（`repository.ts` 委托、`taxonomy-governance.ts` 两处取全量做长尾分析）不受影响，签名向后兼容。

**效果**

| 口径 | 优化前 | 优化后 |
|---|---:|---:|
| 裸 SQL（minCount=1，全量 2213 行） | 143–147 ms | **59 ms** |
| 裸 SQL + `LIMIT 50` | 131 ms | **55 ms** |
| HTTP `/api/tags?limit=50` p50 / p95 | 75.2 / 208.9 ms | **32.8 / 53.6 ms**（同实例重启前后；另一台受载实例上 42.6 / 72.9） |

**正确性**：`minCount=1` 与 `minCount=0` 两档，新旧 SQL 返回的 `id:cnt` 逐行完全相同（2213 / 2258 行）；
新增单测 `listTagsWithCounts 的 limit 下沉到 SQL 后与「取全量再截断」等价`，并覆盖 `group + limit` 组合。

### 2) 搜索的「相关推荐」`findRelationsByQuery`：小表驱动替代大表驱动

**根因**

```sql
SELECT sr.* FROM site_relations sr
  JOIN sites s ON s.id = sr.source_site_id
 WHERE (lower(sr.target_title) LIKE ? OR lower(sr.target_url) LIKE ?)
   AND s.deleted_at IS NULL
 ORDER BY … LIMIT ?
```

`site_relations` 真库只有 **33 行**，但计划是：

```
SEARCH s USING INDEX sites_patrol_idx (deleted_at=?)     ← 4807 个存活站点当驱动表
SEARCH sr USING INDEX site_relations_source_idx (source_site_id=?)   ← 每个站点回查一次
```

**4807 次索引探测，只为在一张 33 行的表里找 LIKE 命中**。实测 **18–22 ms/次**，而这段在每次搜索请求（`q.length ≥ 2`）里都会跑。

**改法**：从 `site_relations` 出发扫，存活判定改成 `EXISTS (SELECT 1 FROM sites s WHERE s.id = sr.source_site_id AND s.deleted_at IS NULL)`
（PK 点查，走 `sqlite_autoindex_sites_1`）；`ORDER BY` 末尾补 `sr.id ASC` 固定并列顺序
（真库 33 行里 31 行命中 `%o%` 且 `confidence` 全等，原来的「取哪 3 条」由执行计划决定，换计划就换结果）。

**效果**：**18–22 ms → 0.2–0.6 ms/次**（同库同进程直接计时；`%github%` 2 命中、`%视频%` 0 命中、`%figma%` 0 命中、`%a%` 3 命中，四组都测）。

**正确性**：去掉 `LIMIT` 后新旧 SQL 的**全量命中集逐行一致**（`%a%` 20 条、`%e%` 17 条、`%o%` 31 条、`%1%` 0 条）；
加 `LIMIT` 时只有「并列项取哪几条」变化，新增的 `sr.id` tiebreak 让结果第一次变成确定性的（对 ETag/缓存也更友好）。

---

## 三、发现但本轮未改（按收益/风险排序）

1. **搜索每次请求同步写事件 ≈ 22 ms**（同一实例、同一库：`HEAD /api/search` min 49.2 ms vs `GET` min 71.1 ms；
   HEAD 走 `isProbe` 分支跳过 `recordEvent` / `recordSearch`）。这是 WAL 提交落盘的代价，在 `recordEvent` 上是纯分析数据。
   建议：事件写改为进程内批量队列（如 50 ms / 200 条 flush），失败仍走既有 `recordSearchWriteFailure` 计数。
   **风险**：进程崩溃会丢最后一批事件；且 `apps/api/src/routes/telemetry.ts` 正被他人在途修改，本轮不动。
2. **搜索 `exact` 通道 26 ms**（响应里的 `channelTimings`: `exact 26 / fts 14 / pinyin 12`，`tookMs 42`）。
   `channelExact` 用 `UNION` 分支 + 排序键里两条相关 `EXISTS` 子查询，是下一个可挖的点，但需要先把这个查询单独拉出来做 profile。
3. **两条冗余索引**（真库实测，`dbstat` 页数）：
   - `tags_name_idx` = `tags_name_uniq`（同表同列，14 页）；
   - `site_tags_site_idx(site_id)` 是 `site_tags_unique_idx(site_id, tag_id)` 的**前缀**（68 页）。
   删掉后 `site_tags` 每次写少维护一个索引（4→3）；VACUUM 后 `dbstat` 页总量 133.2 MB → 130.6 MB。收益偏小、需迁移与回归，列入待办。
4. **前端两条预算线**（沿用既有研究，不重复做）：
   - bundle 首屏：`/vm/[mode]` 1,449 KB / 预算 1,452 KB，**只剩 ~3 KB 余量**，任何首页同步依赖新增都会红；
   - HTML：`/` 约 3.6 MB，SVG 精灵化估省 ~0.78 MB，属独立立项（`deliverables/engineering-assurance/bundle-budget-slimming-research-2026-11-30.md`）。
   > 注意：`.next` 产物构建于 2026-11-30 15:17 且有 overlay 脏文件，**不能拿它当基线**，要重跑构建再谈数字。
5. `/api/categories` 91.6 KB（232 类目）—— 体积问题不是延迟问题；可用 `fields=` 瘦身或让首屏只取 `level ≤ 2`。

---

## 四、验证与门禁

| 项目 | 结果 |
|---|---|
| `pnpm typecheck` | 5 个包通过（214.0 s） |
| `packages/store/test/tags-taxonomy.test.ts` + `tag-related.test.ts` | **13 passed**（tags-taxonomy 9，含新增 limit 等价性用例；tag-related 4） |
| `packages/store/test/semantic-taxonomy.test.ts` | 6 passed（覆盖 `findRelationsByQuery`） |
| `pnpm lint:backend` | **失败：12 个 `no-unused-vars`，全部在 `apps/api/src/routes/crawl-operations.ts`**——该文件是并行会话的在途改动（`git status` 里 `M`），非本轮改动；本轮 5 个文件单独 lint 无 error |
| 线上 8787 | 未重启（旧代码进程，前序已确认无法从当前会话 kill）；本轮改动需用户在原终端重启后生效 |

---

## 五、复现命令

```powershell
# 起一台只读基线实例（用真库拷贝，别指向线上库）
$env:NAVHUB_PORT="8799"; $env:NAVHUB_SQLITE_PATH="<拷贝>\navhub.db"; $env:NAVHUB_EMBEDDING_MODEL="none"
node apps/api/src/main.ts     # 预热约 30 s（向量/FTS），健康检查循环留足 60 s

node bench-api.mjs http://127.0.0.1:8799 15          # 端点 p50/p95
node probe-tags-sql.mjs data\navhub.db               # 标签查询计时 + EXPLAIN
node test-tags-rewrite.mjs data\navhub.db            # 新旧形状对比 + 结果集一致性
node test-relations-rewrite.mjs data\navhub.db       # 相关推荐新旧形状对比
```

测量脚本与库拷贝在 agent workspace 的 `scan\` 下（非仓库交付物，不提交）。
