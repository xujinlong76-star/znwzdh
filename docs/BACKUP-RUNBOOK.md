# 备份与恢复 Runbook（SQLite）

> 脚本：`scripts/backup.mjs`；演练守卫：`scripts/backup-drill.test.ts`（2026-10-20 加入，CI 可重复执行）。
> 原则：**备份文件必须自包含、可打开、integrity_check=ok，并且真的能恢复出数据**；只看「备份文件生成了」不算备份成功。

## 1. 备份

```bash
# 默认：data/navhub.db → data/backups/navhub-YYYY-MM-DD_HH-mm-ss.db，保留 35 份
# （35 份按日备份覆盖 purge_trash 的 30 天回收站窗口：误删后一个月内仍能找回删除前快照）
pnpm backup

# 指定库与输出目录，保留 14 份
node scripts/backup.mjs --db /srv/navhub/data/navhub.db --out /srv/navhub/backups --keep 14

# 只备份、不轮换（演练/人工留档）
node scripts/backup.mjs --db ./data/navhub.db --out ./data/backups --no-rotate
```

- 路径解析：`--db` > `NAVHUB_SQLITE_PATH` > `NAVHUB_DB_PATH` > `data/navhub.db`。
- 在线热备：走 better-sqlite3 的 `backup()`（SQLite Online Backup API），**不需要停服务**，WAL 中已提交事务会一并进入备份。
- 只读打开源库（最小权限），不会写生产库。
- 备份完成后执行 `PRAGMA integrity_check`，失败退出码 1。
- 自动删除备份的 `-wal` / `-shm`，保证每个 `.db` 是自包含单文件。
- 轮换只匹配 `navhub-YYYY-MM-DD_HH-mm-ss.db`，不会误删其他文件。

### 定时任务（两种正规形态，二选一）

**形态 A：compose 备份旁路（推荐，A14 落地）**——跟着部署一起走，不用登服务器配 cron：

```bash
docker compose --profile backup up -d   # 多起一个 navhub-backup 容器
```

它用 api 镜像里的 `scripts/backup-loop.sh` 定时执行本节的 backup.mjs：默认首次
延后 120 秒（等中枢建库/迁移完）、周期 24 小时、保留 35 份，备份写独立卷
`navhub-backups`（与数据卷分开，防同卷同毁）。调参：`NAVHUB_BACKUP_KEEP` /
`NAVHUB_BACKUP_INTERVAL_SECONDS` / `NAVHUB_BACKUP_INITIAL_DELAY_SECONDS`。
单次失败只打日志、下一周期重试（不 crash-loop）；**只对 lite（SQLite）模式
有意义**，standard（Postgres）不要开这个 profile。

**形态 B：宿主机 cron**（不用 compose 备份服务时）：

```cron
# 每天 03:17 备份，保留 35 份（覆盖 30 天回收站窗口）
17 3 * * * cd /srv/navhub && /usr/bin/node scripts/backup.mjs --keep 35 >> /var/log/navhub-backup.log 2>&1
```

两种形态都要再加一条「备份文件数量/最新文件时间」告警，避免静默失败
（见 §3 待演练）。

### 异地副本（必须手工接，代码里没有替你传）

本地/同卷备份只防误删与库损坏，**不防整机磁盘丢失**。部署后请把
`navhub-backups` 卷（或宿主机备份目录）再同步一份到机器之外，任选其一：

1. 对象存储：`rclone sync /srv/navhub/backups remote:navhub-backups --include "navhub-*.db*"`（rclone 自行安装配置，凭据不进仓库）；
2. 另一台机器：`rsync -az /srv/navhub/backups/ user@backup-host:/srv/navhub-backups/`，配 ssh key 与 cron；
3. 至少做到：定期把最新一份 `.db` + `.sha256` 下载到本地电脑留存。

同步频率与备份周期对齐（每天一份即可）；**同步后抽查一次**：在目标侧跑
`node scripts/db-backup-verify.mjs --file <那份.db> --require-manifest` 能通过，
才算异地副本成立（RUNBOOK §3 待演练项）。

## 2. 恢复

恢复是破坏性操作，先确认要恢复的时间点。

```bash
# 1) 停 API（避免恢复过程中仍有写入）
systemctl stop navhub-api

# 2) 保留现场（不要直接覆盖）
mv data/navhub.db data/navhub.db.before-restore
rm -f data/navhub.db-wal data/navhub.db-shm

# 3) 放入备份（确认同目录没有残留 -wal/-shm，且 .sha256 清单一起拷过来）
cp data/backups/navhub-2026-10-20_03-17-00.db        data/navhub.db
cp data/backups/navhub-2026-10-20_03-17-00.db.sha256 data/navhub.db.sha256

# 4) 恢复前先自检：清单哈希 + integrity_check + 必需表 + 自包含
#    --require-manifest：没有清单或哈希不一致直接失败（证明拿到的是备份当时那份字节，
#    而不是同库的另一份历史备份、或传输中被截断/改动的文件）
node scripts/db-backup-verify.mjs --file data/navhub.db --require-manifest --max-age-hours 0

# 5) 启动并验证
systemctl start navhub-api
curl -fsS http://localhost:8787/api/health
```

> 老备份没有 `.sha256` 时，第 4 步去掉 `--require-manifest` 仍可做其余检查；
> 新备份（`pnpm backup`）会自动在 `.db` 旁写同名 `.sha256`，随备份文件一起传输。清单位于
> 备份目录、与 `.db` 同源，能证明「这份字节没被换过」，但**不能**替代异地把备份分开存放。

验证数据（按业务选择）：

```bash
sqlite3 data/navhub.db "select count(*) from sites;"
sqlite3 data/navhub.db "select count(*) from categories;"
sqlite3 data/navhub.db "pragma integrity_check;"
```

恢复后建议立刻再跑一次 `pnpm backup`，把「恢复后的状态」留一份新备份。

> 导航文件同步（DS-04）：整库替换同样不碰 `navigation.json` 文件，恢复后文件仍是替换前的状态——同样先在管理端重新保存一次导航（以恢复后的库为准），确认一致后再改动，否则下一次保存会把旧文件状态推回库里。

## 2b. 应用级恢复（冷备包 `.nhbak.json`）

与上面的整库替换是两件事：整库替换是灾难恢复（连用户、令牌、插件一起回到某个时刻）；
冷备包恢复只写**分类与站点**，不碰用户数据、API 令牌、插件市场与看板。

入口：

- 管理端 `/admin/data/restore`：选文件 → 预演（不写库）→ 勾选确认 → 执行
- API：`POST /api/backup/restore?dryRun=true`（预演）/ `?dryRun=false`（写库）

包格式（v2 信封，2026-12-06 P1-5 线A）：导出为明文头（`schemaVersion/exportedAt/counts`）+
规范化载荷 `payloadSha256` + 载荷的信封；可选口令加密（AES-256-GCM，PBKDF2 派生，
`POST /api/backup/export`）。恢复前校验链：结构 → 版本 → 哈希（或 GCM 解密）→ counts
与数组长度比对，任一失败 400 且零写入——篡改/截断的包进不了预演。旧 v1 包仍可恢复，
响应申报 `integrity: "unverified-legacy"`（无哈希，不冒充已校验）；v1 的 stats 与数组
不一致同样拒绝。密钥轮换走 `POST /api/backup/rewrap`（验旧口令重加密，旧包仍可凭
旧口令恢复）。**加密口令服务端不保存，丢失即包不可恢复**，口令须与备份分开存放。

语义（与实现一致，勿凭印象）：

| 行为 | 说明 |
|---|---|
| 去重 | 按 URL 归一化后比对，**已存在的 URL 跳过，不覆盖** |
| 分类 | 按标题匹配复用；标题相同即视为同一分类 |
| 原子性 | **≤5000 条**：同步执行、单事务，任一条失败**整体回滚**，返回 409，响应只给 `reason` 类别（`duplicate_key` / `foreign_key` / `not_null` / `schema`），不回原始报错（可能含用户 URL）。**>5000 条**：转后台任务、每 2000 条一个事务，**中断时已提交的分片保留**，靠幂等重跑收口 |
| 上限 | 分类 2000 / 站点 50000；整包 JSON ≤ 4MB |
| 耗时 | 实测 1 万条约 7.4 秒（SQLite，本地），随条目线性增长 |
| 检索 | 恢复只写 `sites` / `site_tags`，**不建向量**；完成时会自动入队 `reindex` 补齐语义索引（此前要等 4 小时的定时任务） |
| 导航文件 | 恢复只写库，**不碰 `navigation.json`**；恢复后首次前端保存会把文件里的旧状态推回刚恢复的库，等于撤销恢复——**恢复后先在管理端重新保存一次导航（以恢复后的库为准），确认文件与库一致后再改动**。同步端点响应与 `backup_restore` 事件里带 `navigationSyncRequired`，完成页会直接提示这一步 |
| 幂等 | 可安全重跑：第二次全部命中「已存在」而被跳过 |

### 2c. 大备份：自动转后台任务（>5000 条）

页面按**预演算出的将写入站点数**判断（不是包里的原始条数——重复率高的包会算出很小的数）。
超过 5000 条时改走：

```
POST /api/backup/restore/async        → 202 { jobId, accepted, skipped, statusUrl }
GET  /api/backup/restore/status/:id   → { status, progress:{done,total}, error, retryable }
```

请求只做四件事：结构校验、条目上限、算计划、写 staging。**耗时与数据量无关**，
所以不会再出现「504 但数据已落库」这类最恶劣的失败。

操作上要知道的：

- **可以关掉页面**。任务在服务端跑；回来自动接上（jobId 存在 sessionStorage，24h 内有效）。
  页面盯满 10 分钟会自动转后台，不是失败。
- **失败不会回滚**。已提交的分片留在库里，页面上会明说「已处理 N 条、已写入的那部分会保留」。
  直接点「重跑」——恢复幂等（分片写前按 URL 去重），不会产生重复。
- **不要并发恢复**。任务未结束时页面会禁用文件输入，**服务端也会拒绝**：
  已有 `pending/running/retrying` 的任务时返回 `409 CONFLICT_RESTORE_RUNNING`
  并带上在跑那个任务的 `jobId` / `statusUrl`。心跳超过 15 分钟的任务视为僵尸，不再阻塞。
- **全都已存在时不会建任务**：返回 `200 + nothingToDo`（不是 202），
  并给出跳过了多少分类与站点。这样不会出现「进度条卡在准备中、最后报恢复 0 条」。
- **任务卡在 `running` 超过 15 分钟**会被 `reapStaleJobs` 回收（进程被杀的情况）。
  在那之前 status 只会如实报 `running`——**别自己推断成失败**，也不要重复提交。
- **恢复成功会入队一个 `reindex`**（后台、不影响恢复结果）。它的范围是「本次写入的站点」：
  全新库导入上万条时是全量（几分钟），补录几条时是几百毫秒。看 `GET /api/jobs?kind=reindex`
  的 `payload.siteIds` 长度就能判断这次是增量还是全量（没有该字段即全量）。
- **可以取消**（页面「取消任务」按钮，或 `POST /api/jobs/:id/cancel`）。
  粒度是**分片边界**：一片 2000 条是一个事务，中途喊停没有意义，所以取消会在
  当前分片写完后生效。已写入的分片**保留**（取消不等于撤销），staging 也保留，
  因此取消后仍可用 `retry 重跑` 接着补完（已存在的 URL 会被跳过）。
  支持取消 `pending` / `running` / `retrying` 三种状态——退避中的任务不取消，
  用户就要干等最多 4 分钟才会再试一次。
- 取消能在分片之间生效，依赖任务在每片开头**让出事件循环**（`setImmediate`）。
  `better-sqlite3` 是同步驱动，不让出的话整片期间 HTTP 处理全停：
  进度查询卡住、取消请求也进不来。这条约束改动任务循环时必须保留。
- `data/restore-staging/` 里失败留下的文件会保留（复盘/重跑用），
  每次提交新的异步恢复时会顺手清掉 **24 小时前**的残留（`sweepStaleStaging`），
  但**仍被非终态任务引用的文件不会被删**（否则那份任务重跑时读不到计划）。
  磁盘吃紧时可以手工清空该目录，但要先确认没有正在跑的任务。

接口契约速查：

| 场景 | 状态码 | 说明 |
|---|---|---|
| 提交成功 | `202` | 带 `Location`（status 地址）与 `Retry-After: 2` |
| 备份非法 / 超限 | `400` / `413` | 请求内拒绝，不入队、不写 staging |
| 已有恢复在跑 | `409` | `CONFLICT_RESTORE_RUNNING`，带在跑任务的 jobId |
| 无事可做 | `200` | `nothingToDo: true` |
| 查询进度 | `200` | 未终态带 `Retry-After` 与 `retryAfterMs`；终态不带 |

体积与规模的上限（实测约 **187 字节/站点**）：

| 环节 | 上限 | 折合条数 | 说明 |
|---|---:|---:|---|
| BFF 代理 `/api/hub/*` | 1MB | ~5,400 | 恢复路径单独放宽到 **16MB**；其它接口仍是 1MB |
| 中枢全局 bodyLimit | 4MB | ~2.1 万 | 两个恢复端点路由级放宽到 **16MB** |
| `RESTORE_MAX_SITES` | 50,000 条 | 约 9.27MB | 放宽后**才真正可达**（此前会先撞 4MB/1MB） |

处理时长（实测，`duration_ms`，不含排队）：

| 场景 | 恢复自身 | 收尾 reindex | 说明 |
|---|---:|---:|---|
| 5 万条**全部新增** | 22.6s | **148.7s** | 写入超过 5000 条，退回全量重建 |
| 5 万条库上**补录 100 条** | 78ms | **108ms** | 增量，只重建这 100 条 |
| 重跑（**0 条新增**） | ~0 | **不入队** | 索引没变 |
| 断点续跑后成功 | 视剩余量 | 全量 | 前置尝试写入的 id 已丢失，只能全量 |

> **收尾 reindex 是按需的**（2026-10-25 起）：只重建本次真正写入的站点。
> 「补录几条」从 66 秒降到 0.2 秒；只有「全新库导入上万条」才会触发全量重建。
>
> ⚠️ 行为变化：以前每次恢复都顺带全量重建索引，等于**顺带修复历史脏行**
> （早期写入时 fts_tokens/拼音过期的那批）。现在不做了。需要全库修复时显式入队：
>
> ```bash
> curl -X POST /api/jobs -d '{"kind":"reindex","payload":{"vectors":true}}'   # scope: write
> ```

> 同步端点仍然保留：小备份（≤5000 条）走它更快、更简单，且事务语义更干净。

## 3. 演练记录

### 2026-11-11（本地隔离环境，全量真实数据，A14）

- 场景：冷启动基线导入出的完整库（334 站 / 6007 条视频 / 61 个导航类目（一级 14 + 二级 47），25.58 MB），
  API 在线运行中（WAL 模式）直接热备；其间库里含一条经 API 改名的运营数据。
- 命令：`node scripts/backup.mjs --db <full.db> --out <backups> --keep 35`
  → 完成 25.58 MB、耗时约 2 秒、`integrity_check=ok`、`.sha256` 清单生成；
  `node scripts/db-backup-verify.mjs --file <备份> --require-manifest --max-age-hours 0`
  → 通过（清单一致、fk 违例 0、必需表 7/7）。
- 恢复：按 §2 步骤把备份落成新库文件并启动中枢 → 站点 334、视频 6007、
  视频影子表 6007、基线标记可读、运营改名的标题原样保留。**全量恢复流程打通**。
- 同日另验：compose 备份旁路与密钥分离目前只做到配置与脚本层（本机无 Docker
  守护进程，未做容器级实跑）——上线后请在服务器上 `docker compose --profile backup up -d`
  并看 `docker logs navhub-backup` 出现首份备份，再把这一项勾掉。

### 2026-10-20（本地，临时库）

- 场景：WAL 模式、写入 50 行后**不关闭连接**（最新提交仍在 WAL，模拟在线服务）。
- 命令：`node scripts/backup.mjs --db <tmp>/navhub.db --out <tmp>/backups --no-rotate`
- 结果：
  - 备份成功，输出含 `integrity_check=ok`；
  - 备份目录仅 1 个 `.db`，无 `-wal` / `-shm`；
  - 以只读方式打开备份，`integrity_check=ok`，`select count(*)` = **50**（WAL 数据完整）；
- 自动化守卫：`pnpm exec vitest run scripts/backup-drill.test.ts` → 2 条测试通过（热备完整性 + 源库缺失退出码 1）。

### 待演练（需要预发/生产环境）

- [x] 真实数据量下的备份耗时与磁盘占用（2026-11-11 全量库演练：25.58 MB、约 2 秒/份；35 份 ≈ 0.9 GB）
- [x] 完整恢复流程（停服 → 替换 → 启动 → 核心接口验证）（2026-11-11 本地隔离环境全量库打通；生产首恢仍建议按 §2 逐步留痕）
- [ ] 备份文件异地/对象存储传输后的可恢复性（§1 异地副本步骤，部署后在目标侧跑 verify 确认）
- [ ] cron / 备份旁路失败告警（建议：监控 navhub-backups 卷内最新文件 mtime，超过 48 小时无新备份即告警）

## 3b. 密钥与凭据保管（A14）

**Session secret 与数据库分离**（2026-11-11 起）：

- 机制：`NAVHUB_SESSION_SECRET_FILE` 指定密钥文件路径。未显式设置
  `NAVHUB_SESSION_SECRET` 时，api 入口在该文件不存在时生成随机值落盘，
  web 入口读同一文件，两边签名密钥一致。
- compose 部署默认 `/secrets/.session-secret`（独立卷 `navhub-secrets`）：
  数据库备份（navhub-backups 卷）外流时不会连带 session 签名密钥；
  销毁/轮换密钥只需处理 secrets 卷，不必动数据卷。
- 从老部署升级：老密钥在 `/data/.session-secret`。升级后入口只看新路径，
  首次启动会在 secrets 卷生成**新**密钥——效果等同一次密钥轮换：已有登录
  session 全部失效（用户重新登录即可），数据不受影响。若想保住 session，
  升级前先把老文件拷进新卷：`docker run --rm -v navhub-data:/data -v navhub-secrets:/secrets alpine cp /data/.session-secret /secrets/.session-secret`（卷名以实际部署为准）。
- 分开保管口令：部署用的 `.env`（含 ADMIN_TOKEN、LLM 密钥）不要与数据库
  备份放在同一处；备份外传时只传 `.db` + `.sha256`，不传 `.env`。

**管理员令牌（NAVHUB_ADMIN_TOKEN）遗失恢复**：

1. 它就是最高凭据本身，没有「找回」一说——恢复 = 换新：在服务器部署目录的
   `.env` 里把 `NAVHUB_ADMIN_TOKEN` 改成新的 ≥32 字符随机串；
2. 重启 api（`docker compose up -d api`），旧令牌立即失效、新令牌生效，
   **不需要动数据库**，库内数据与用户不受影响；
3. 注意区分：`/admin/tokens` 里管理的是库内签发的 API Token（校验走库内
   哈希，不依赖 ADMIN_TOKEN 明文），换 ADMIN_TOKEN 不会让它们失效；
   部署私密 env 文件（部署方自备的那份）里若存了旧令牌，记得同步更新。

## 4. 退出码

| 退出码 | 含义 | 处理 |
| :--- | :--- | :--- |
| 0 | 备份 + 完整性校验成功 | 正常 |
| 1 | 源库不存在 / 无法加载 better-sqlite3 / 备份失败 / 校验失败 | 看日志；不要删除旧备份 |

## 5. 恢复演练：周期、验证点与记录模板（2026-12-14 补齐）

已有实证：2026-10-20 临时库热备演练、2026-11-11 全量真实数据备份→恢复打通
（见 §3），且 `scripts/backup-drill.test.ts` 在 CI 重复执行热备完整性守卫。
缺的是**周期化**与**生产侧留痕**，按下面执行：

- **周期**：每月至少一次隔离环境恢复演练（用最新一份生产备份的副本，不碰
  生产库）；每次大版本发布前加演一次。备份新鲜度由
  `node scripts/backup-freshness.mjs --dir <备份目录> --max-age-hours 48 --require-manifest`
  每日检查，失败即告警（cron/workflow 接线见 `docs/OBSERVABILITY.md` §6）。
- **验证点（逐项打勾，缺一不算演练通过）**：
  1. `db-backup-verify --require-manifest` 通过（清单哈希 + integrity_check +
     必需表 + 自包含无 -wal/-shm）；
  2. 恢复出的库能启动中枢，`/api/health` 匿名面 `ok/status` 正常；
  3. 核心计数与备份时点对账：sites / categories / videos 行数记录在案；
  4. 抽查一条已知运营数据（如近期改名的站点标题）原样存在；
  5. 演练耗时与备份体积记录在案，估算生产恢复窗口。
- **PostgreSQL（standard 模式）恢复**：备份为 `scripts/backup-pg.mjs` 产出的
  `navhub-pg-<时间戳>.dump`（pg_dump -Fc）。恢复：
  `pg_restore --clean --if-exists -d <目标库> <dump 文件>`，先在隔离库演练，
  验证点同上（计数对账 + health）；生产恢复前先停 api 并保留现场库改名留存，
  口径与 §2 SQLite 一致。
- **记录模板**（每次演练复制一份填进 §3 演练记录，倒序）：

  ```markdown
  ### YYYY-MM-DD（环境：隔离/预发，备份时点：____）
  - 备份文件：____（体积 ____，清单校验：通过/失败）
  - 恢复命令与耗时：____
  - 验证点：verify ☐ / 启动+health ☐ / 计数对账（sites=__ categories=__ videos=__）☐ / 抽查数据 ☐
  - 结论：通过 / 不通过（卡点：____）
  - 操作人：____
  ```

- **仍待生产侧完成**（代码侧无法代做）：异地副本传输后可恢复性、备份旁路
  容器级实跑、失败告警通知到人——完成一项在 §3 待演练清单勾一项并留记录。
