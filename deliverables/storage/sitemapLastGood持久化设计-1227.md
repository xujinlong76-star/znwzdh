# sitemap last-good 持久化只读设计与 `%TEMP%` 副本演练（W1082，2026-12-27）

- 结论：**PASS**（只读设计完成；双方案对比、原子写、过期/失效判据、重启恢复流程与副本演练五阶段全通过；未改任何源码/迁移/生成物/真实库/生产）
- worktree / 分支：`docs/dsh-sitemap-lastgood-design-1227` @ `C:/Users/88/Desktop/web/wt-dsh-sitemap-lastgood-design-1227`（基 `898b606c4`）。代码锚点核对 `github/main` 最新 `e4cd4090542e148f0a5f2ea38ab394cfcd058796`（含 PR #1700 last-good grace）。
- 上游依据：W1074《sitemapTTFB约18s缓存根因只读-1226.md》P1「last-good 现为进程内、容器重启即失」（`sitemap-deadline.ts:17`）。

## 一、代码锚点（含 PR #1700 最新口径）

| 锚点 | 文件:行号（`github/main @ e4cd40905`） | 现状语义 |
|---|---|---|
| 进程内兜底注释 | `apps/web-overlay/src/lib/seo/sitemap-deadline.ts:17` | 「这是第一步的进程内兜底（容器重启即失）；持久化快照（文件/DB 单行）与独立 cache tag、部署预热是后续步」 |
| 18s 总预算 | `sitemap-deadline.ts:22` | `SITEMAP_DEADLINE_MS = 18_000` |
| 尾部预留 | `sitemap-deadline.ts:25,53` | `SITEMAP_REQUEST_RESERVE_MS = 500`；`sitemapRequestTimeoutMs` 耗尽返回 0（禁止透传 `hubGet`） |
| 宽限与新鲜窗口 | `sitemap-deadline.ts:31,36,39,43` | `SITEMAP_LAST_GOOD_GRACE_MS = 1_500`；`SITEMAP_LAST_GOOD_FRESH_MS = 3_600_000`（1h）；`sitemapGraceMs(ageMs)` 新鲜→1.5s，否则 19s |
| 硬闸与空清单守卫 | `sitemap-deadline.ts:66,87,100` | `raceSitemapDeadline`；`createLastGoodStore` 存 `{entries, savedAt}`，`getWithAge`，`:100` 空清单不入存 |
| 分片生成与单飞 | `apps/web-overlay/src/lib/seo/sitemap-server.ts:267,278,304,311,317` | `lastGoodShards` (`:267`)；`inFlightShards` 单飞 (`:278`)；`buildSitemapShards` 用 `sitemapGraceMs(snapshot?.ageMs ?? null)` (`:304`)，超时/抛错回 `snapshot?.entries` (`:311,317`) |
| 生成层缓存与分片上限 | `sitemap-server.ts:67,68,170,171,186` | `SITE_LIMIT=1000` / `MAX_SITE_PAGES=20`；`cacheLife({stale:300,revalidate:300,expire:3600})` + `cacheTag(HUB_CACHE_TAG)`；构建期静态占位 `:186` |
| 路由缓存头 | `apps/web-overlay/src/app/sitemap.xml/route.ts:40`、`apps/web-overlay/src/app/sitemap/[shard]/route.ts:74-78`（PR #1656） | `s-maxage=300` / `3600` + `stale-while-revalidate=86400` |

### 1.1 现网只读复核（2026-12-27 10:2x，W1074 P0 已由并行会话落地）
```text
GET https://www.58q8.com/sitemap.xml
  -> 200 / 2659B / ttfb=3.381s / total=3.397s
  -> sha256=446dac2362cb9fe4753a230984cb57de2a391b2ac6bb6820e19b58f50a2af1ca
  -> <sitemapindex> 18 个 <sitemap>；cc=public, s-maxage=300, stale-while-revalidate=86400；xcache=STALE
GET https://www.58q8.com/sitemap/core.xml
  -> 200 / 2171B / ttfb=1.972s / total=1.985s / cc=s-maxage=300 / xcache=STALE
GET https://www.58q8.com/sitemap/taxonomy.xml
  -> 200 / 98117B / ttfb=2.197s / total=2.480s / cc=s-maxage=300 / xcache=STALE
```
对比 W1074（12-26）旧单文件 `802766B / max-age=0 / X-Cache: MISS`：分片 index 与 300s 共享缓存已生效，余下短板正是**进程内 last-good 重启即失**。

## 二、双方案对比与推荐

| 维度 | 方案 A：SQLite 单行快照 | 方案 B：文件原子写（推荐） |
|---|---|---|
| 存储形态 | 独立 `data/sitemap-last-good.db`（或复用 api `navhub.db` 单行表）`sitemap_last_good(origin TEXT PRIMARY KEY, xml TEXT, sha256 TEXT, bytes INTEGER, entry_count INTEGER, saved_at INTEGER)` | `data/cache/sitemap-last-good-<originHash>.xml` + 同目录 `.meta.json`（或 XML 内嵌 `saved_at` 注释） |
| 原子性 | `BEGIN IMMEDIATE` + `INSERT OR REPLACE` 单事务，WAL 保证崩溃不半写 | 同目录临时文件写 → `fsync` → `rename()` 覆盖（同卷原子），读者要么旧版要么新版 |
| 读复杂度 | `SEARCH ... USING INDEX sqlite_autoindex_sitemap_last_good_1 (origin=?)`，O(log 1)，副本实测 0.813ms | `readFileSync` O(bytes)，副本实测 0.425ms；SHA 校验 O(bytes) |
| 写放大/并发 | 与 API 写库争抢 WAL/锁；多 web 副本共享 DB 需挂载同一卷 | 无 DB 锁，单文件 O(bytes) 覆盖；多 web 副本各自独立文件或共享卷 |
| Schema 治理成本 | **高**：按存储规范新表/新列需同步 `driver.ts` `DDL_SQLITE`/`DDL_PG`、`migrate.ts` `COLUMN_ALTERS`、版本化迁移与 `migration-source-manifest.json` | **零**：不涉及 DDL/迁移/manifest |
| 失效与回滚 | `DELETE FROM sitemap_last_good WHERE origin=?`；回滚需 DROP TABLE + 还原 manifest | `rm -f` 单文件；回滚零副作用 |
| 适用前提 | web 容器与 api 已有可写共享 DB 卷、需要多 origin 事务台账 | web 容器有可写持久化卷（或部署预热每副本写本地） |

**推荐方案 B（文件原子写）作为 P1 最小实现**：配合 `sitemap-deadline.ts` 现有 `getWithAge` / `sitemapGraceMs`，启动时把持久化快照 hydrate 进 `createLastGoodStore`（保留 `savedAt`），无需改动现有 18s deadline / 1.5s 宽限 / 单飞语义；若运维要求跨副本强一致台账，再选方案 A 并走完整迁移规范。

## 三、原子写、过期与失效判据、重启恢复流程

### 3.1 原子写协议（方案 B）
1. 生成成功且 `entries.length > 0` 才允许写（沿用 `sitemap-deadline.ts:100` 空清单守卫；构建期占位 `NEXT_PHASE==='phase-production-build'` 不写，沿用 `sitemap-server.ts:287`）。
2. `tmp = target + '.' + pid + '.tmp'` 写同目录 → `fsync(fd)` → `close(fd)` → `fs.renameSync(tmp, target)`；同卷 rename 原子，读者不会读到半文件。
3. 写入内容含 `sha256` 与 `saved_at`（`.meta.json` 或 XML 注释），读侧先验 SHA 再 hydrate；校验失败视为无快照（fail-closed，不把损坏清单冒充好版本）。
4. 写入失败保留旧文件，不删除、不覆盖；后台生成继续，由下一轮成功刷新。

### 3.2 过期与失效判据（与 PR #1700 对齐）
- **新鲜**：`ageMs <= SITEMAP_LAST_GOOD_FRESH_MS (3_600_000)` → `sitemapGraceMs = 1_500ms`，有快照时爬虫最多等 1.5s 即回旧清单 200，后台单飞继续刷新。
- **超龄**：`ageMs > 1h` → `sitemapGraceMs = 19_000ms`，等新鲜生成；若最终失败仍回超龄旧快照（避免整站 503），同时告警。
- **无快照**：`ageMs === null` → 19s，超 deadline 且无快照则路由 503 `retry-after:300`（`sitemap.xml/route.ts:27-33`）。
- **显式失效**：`origin` 变更、域名口径变更、sitemap 分片键/条目结构变更时删除持久化文件；`revalidateTag(HUB_CACHE_TAG)` 与 Nginx 代理缓存清理**只失效缓存、不删 last-good**（防止刷新窗口失去兜底）。
- **损坏/空清单**：SHA 不匹配或 `entry_count=0` 拒绝加载并保留旧文件至下一次成功覆盖。

### 3.3 重启恢复流程
1. `openDb`/模块初始化时从持久化介质读快照（方案 B 读文件+验 SHA，方案 A `SELECT` 单行），解析 `savedAt` 调 `createLastGoodStore().set(origin, entries, savedAt)`。
2. 首请求直接命中 `getWithAge(origin)`：若 fresh（≤1h）则 `sitemapGraceMs=1.5s`，即使 `'use cache'` 随容器重启清空，也不再同步等满 18–19s。
3. `startShardGeneration` 单飞触发后台重建，成功后原子覆盖持久化快照并更新内存 `savedAt`，形成自愈闭环。
4. 无持久化快照（首次部署/显式失效）保持现有 19s 快失败语义，不伪装有兜底。

## 四、`%TEMP%` 副本演练证据

自包含脚本 `node "$env:TEMP\w1082-drill.cjs"` → **EXIT=0**；副本目录 `%TEMP%\w1082-drill` 由真实 `data/navhub.db` readonly `backup()` 生成，跑完 `TEMP_DIR_DELETED=true`。脚本内从副本 1000 条活跃站点生成 core-shard XML 作为演练负载（**非生产 XML**，仅同量级）。

```text
PAYLOAD={"entryCount":1000,"bytes":128054,"sha256":"448b22f9d45a329e5626dcaae741109ae754cc08853c1315e534699be82cce9f","indexBytes":430}
EXPLAIN=["SEARCH sitemap_last_good USING INDEX sqlite_autoindex_sitemap_last_good_1 (origin=?)"]
STEP {"stage":"S0_before_write","restoreMs":0.234,"sqliteHit":false,"fileHit":false}
STEP {"stage":"S1_atomic_write","sqliteWriteMs":3.639,"fileWriteMs":3.925,"integrity":"ok"}
STEP {"stage":"S2_restore_same_process","sqliteRestoreMs":1.213,"fileRestoreMs":0.425,
      "sqliteBytes":128054,"sqliteShaEqual":true,"fileBytes":128054,"fileShaEqual":true,"xmlEqual":true}
STEP {"stage":"S3_restart_recovery","restoreMs":0.813,"sqliteShaEqual":true,"fileShaEqual":true,
      "bytes":128054,"ageMs":4109,"graceMs":1500,"integrity":"ok"}
STEP {"stage":"S4_expiry_and_invalidation","staleAge":3600001,"staleGrace":19000,"freshGrace":1500,
      "emptyRejectedBy":"createLastGoodStore.set / INSERT guard entries.length > 0","corruptionDetected":true}
STEP {"stage":"S5_rollback","sqliteTableExists":false,"fileExists":false,"integrity":"ok"}
TEMP_DIR_DELETED=true
```

| 阶段 | 字节 | SHA-256 | 恢复耗时 | EXPLAIN / 判据 |
|---|---|---|---|---|
| S0 写前 | 0（命中 false） | — | 0.234ms | 无快照 |
| S1 原子写 | 128,054 | `448b22f9...` | SQLite 3.639ms / 文件 3.925ms | `integrity_check=ok` |
| S2 同进程恢复 | 128,054 | 两方案 `shaEqual=true`、`xmlEqual=true` | SQLite 1.213ms / 文件 **0.425ms** | `SEARCH sitemap_last_good USING INDEX sqlite_autoindex_sitemap_last_good_1 (origin=?)` |
| S3 模拟重启恢复 | 128,054 | 两方案 `shaEqual=true` | SQLite **0.813ms** / 文件读取同 S2 | `ageMs=4109 ≤ 1h` → `graceMs=1500`；`integrity_check=ok` |
| S4 过期/损坏 | — | `corruptionDetected=true` | — | 超龄 `3600001ms` → `staleGrace=19000`；空清单拒绝入存 |
| S5 回滚 | 0 | — | — | 表/文件均不存在，`integrity_check=ok` |

## 五、回滚与验证命令（本单未执行写操作于真实介质）

```text
# 回滚（方案 B）
rm -f /www/wwwroot/www.58q8.com/data/cache/sitemap-last-good-*.xml*
# 回滚（方案 A，须先在线备份）
node -e 'const D=require("better-sqlite3");const db=new D("data/sitemap-last-good.db");db.backup("data/backups/sitemap-last-good-rollback.db")'
sqlite3 data/sitemap-last-good.db "DROP TABLE IF EXISTS sitemap_last_good; PRAGMA integrity_check;"

# 部署后 3 连 GET 验收（首字节/完整响应/字节/Cache-Control/X-Cache/SHA）
GET https://www.58q8.com/sitemap.xml            -> 200, <sitemapindex>, s-maxage=300, X-Cache HIT/STALE 后收敛
GET https://www.58q8.com/sitemap/core.xml       -> 200, s-maxage=300, ≤1000 条
GET https://www.58q8.com/sitemap/taxonomy.xml   -> 200, s-maxage=300, ≤1000 条

# 重启恢复验收（部署窗口）
重启 web 容器后立即 GET /sitemap.xml 与 /sitemap/core.xml：
  -> 200 且 total < 2s（命中持久化 last-good 1.5s 宽限），不出现 19s 冷等或 503

# 源码守卫（实施阶段）
node node_modules/vitest/vitest.mjs run \
  apps/web-overlay/test/sitemap-deadline.test.ts \
  apps/web-overlay/test/sitemap-sharding.test.ts \
  apps/web-overlay/test/sitemap-active-inventory.test.ts \
  apps/web-overlay/test/sitemap-failure.test.ts
```

## 六、边界与未验证项

- 本单仅新增设计报告与 `%TEMP%` 副本脚本（已删），**未改源码/迁移/生成物/真实库/生产**；演练负载由本地旧库副本生成（1000 条 / 128054B），不等同生产 18 个分片 XML。
- 方案 A 的 `CREATE TABLE` 与方案 B 的 `fsync/rename` 均为设计建议，尚未实施；实施须通过独立代码单 + 全量测试与审核流水线。
- 生产 web 容器持久化卷挂载与 `NAVHUB_SITE_URL` 配置属仓库外，未读取未改动。
