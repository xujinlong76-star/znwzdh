# 部署手册（Deployment Runbook）

> 状态：**现行**（2026-12-14 建立，成熟度评估「部署断层」拆雷线）。
> 适用形态：单机 nginx 反代 + Next.js web + hub/api，SQLite（lite）或
> PostgreSQL（standard）。当前没有 CD：部署走增量流水线（半自动、人工审批），本手册把每一步
> 写成可重复、可核对、可回滚的清单。**合入 main ≠ 线上生效**，部署后
> 必须按 §5 复测销账，不许凭「应该上线了」汇报。

## 0. 铁律

1. **先备份、后部署**：没有一份刚做完且校验通过的备份，不许切换版本。
2. **删表类迁移先处置数据**：带 DROP 的迁移（如
   `20261211_drop_useless_features`）部署前必须导出存档或明确接受删表，
   见 §3。守卫会拦截无放行的删表并告警，但不要靠守卫兜底当流程。
3. **部署留痕**：每次部署记录日期、构建 SHA、操作者、备份文件路径、
   复测结果；给部署打 Tag（或至少在部署记录里写全 SHA），回滚才有锚点。
4. **密钥只进服务器环境**：真实密钥不进仓库、不进聊天、不进本手册；
   本手册只写变量名与用途。

## 1. 环境变量清单（部署前逐项核对）

构建期变量改完必须**重新构建**才生效；运行期变量改完重启进程。
「缺失后果」是历史事故口径，不是推测。

| 变量 | 时机 | 用途 | 缺失/错误后果 |
|---|---|---|---|
| `NAVHUB_PUBLIC_URL` | 构建+运行 | 对外公开地址（https 主域），HSTS 与绝对链接判定 | HSTS 不下发、分享链接指向错误域名 |
| `NAVHUB_HSTS` | 构建 | 生产构建默认下发 `Strict-Transport-Security`（2026-12-18 深测 N1 修订）；置 `1` 强制下发、置 `0` 关闭，显式 http 公开 URL 亦关闭 | http-only 自托管误下发会被浏览器强制升级，须置 `0` |
| `NAVHUB_CSP` / `NAVHUB_CSP_REPORT_ONLY` | 构建+运行 | CSP 档位：默认 enforce + nonce；report-only 仅观察期/回滚用（见 `CSP-ROLLOUT.md`） | 档位漂移：线上 `script-src 'unsafe-inline'` 无 nonce 即旧档形态 |
| `NAVHUB_CSP_NONCE` | 构建+运行 | 置 `0` 关闭 nonce 路线（过渡档）；默认开 | 构建/运行不一致时脚本被 CSP 拦截或回落过渡档 |
| `AUTH_SECRET`（或 `NEXTAUTH_SECRET`） | 运行 | NextAuth 会话密钥，生产必配 | 运行期抛错、登录不可用；轮换只能站长本人做 |
| `CRON_SECRET`（别名 `INTERNAL_JOB_TOKEN`） | 运行 + GitHub Actions secret 同值 | 定时采集端点鉴权（video-harvest 等） | 采集 cron 全败、内容停更且无告警（2026-12 停摆约 6 天的根因）；留空 = 定时端点关闭 |
| `NAVHUB_BUILD_SHA` / `NAVHUB_VERSION` | 运行（部署注入） | `/api/health` 回显 `build.sha` / `build.version`，部署后核对版本 | 无法确认线上版本，只能靠行为指纹反推 |
| `NAVHUB_NEWS_ITEMS_EXPORT_RECORD` | 运行（一次性） | 指向 `export-news-items.mjs` 的导出记录，放行 20261211 删表迁移 | 无放行时守卫跳过删表并告警，迁移不记账（数据保留，部署不阻塞） |
| `NAVHUB_ALLOW_DROP_USELESS_20261211` | 运行（一次性） | 置 `1` = 明确接受删除 news_items / exam_follows | 同上；删表完成后移除，勿长期留一次性开关 |
| `NAVHUB_DATABASE_URL` | 运行 | standard 模式 PG 连接串；缺失走 SQLite | 方言误判会连错库，部署前确认与备份方言一致 |
| `NAVHUB_SQLITE_PATH` / `NAVHUB_DB_PATH` | 运行 | lite 模式 SQLite 路径（默认 `data/navhub.db`） | 备份/导出脚本打到空库，假备份 |

www 与裸域：主域是 `www.58q8.com`（200），裸域 `58q8.com` 必须 301 到 `www`，
不许双份 200（SEO 与 cookie 域都会分裂）。nginx 层配置，部署后按 §5 验证。
旧站域名 `www.shanyanghu.com` 仍须首页 200。

## 2. 部署前（顺序不可换）

1. **确认目标版本**：记录要部署的 main 全 SHA，确认该 SHA 的 CI 全绿。
2. **整库备份**（与生产方言一致）：
   - SQLite：`node scripts/backup.mjs`（在线热备 + integrity_check + sha256 清单）
   - PostgreSQL：`node scripts/backup-pg.mjs`（或 `--docker <容器名>`）
   - 备份文件拷到部署机之外一份；只留在同机不算备份。
3. **处置破坏性迁移**：查本次部署包含的新迁移里有没有 DROP/删列。
   有则先导出受影响表（§3 为 news_items 实例），或由站长明确接受删除
   并记录在案。没有处置记录，不许进入切换步骤。
4. **核对环境变量**：按 §1 逐项核对服务器环境；构建期变量
   （`NAVHUB_HSTS`、CSP 档位、`NAVHUB_PUBLIC_URL`）在构建前就位。
5. **构建**：注入 `NAVHUB_BUILD_SHA=<目标 SHA>`（运行期注入亦可，
   但必须与实际部署代码一致，不许手填一个「大概的」SHA）。

## 3. news_items / exam_follows 删表处置（20261211 迁移，一次性）

背景：`20261211_drop_useless_features` 已合入 main，服务启动即跑迁移。
守卫逻辑（`packages/store/src/migrations/drop-useless-20261211.ts`）：
表里有行且无放行 → 跳过删表、告警、台账不记账，服务照常启动；
空表/无表 → 直接删/no-op 并记账。

站长二选一（部署前拍板，记录在案）：

**A. 导出存档后删表（推荐）**

```bash
# 在生产机、部署新版之前，对现行生产库执行（方言自动判定）
node scripts/export-news-items.mjs
# 产物：data/exports/news-items/news-items-export-<时间戳>.json
#       + .sha256 清单 + news-items-export-record.json 导出记录
# 脚本自检行数与校验和，失败非零退出；把导出文件拷出部署机存档
export NAVHUB_NEWS_ITEMS_EXPORT_RECORD=<导出记录绝对路径>
# 然后部署新版并重启；启动日志应无守卫告警，迁移记账完成
```

注意：导出后若旧版仍在写入 news_items，记录行数覆盖不了新行，
守卫会拒绝放行——重新导出一次即可，不要改记录文件凑数。

**B. 明确接受删表**

```bash
export NAVHUB_ALLOW_DROP_USELESS_20261211=1
# 部署新版并重启；删表完成后从服务器环境移除该变量
```

两种方式完成后都要验证：`news_items` / `exam_follows` 表已不存在、
`_schema_migrations` 含 `20261211_drop_useless_features`、启动日志无
`[drop-useless-20261211] 守卫拦截` 告警。随后移除一次性环境变量。

## 4. 切换

1. **增量同步**：只上传本次变更的文件（web 的 `.next` 走 tar→解压 `.next-stage`→原子 `mv`；api 同步变更后的 `main.mjs`），
   **禁止整树覆盖**（旧代码/旧分支快照覆盖会回退已上线功能）。容器用 `docker compose up -d --force-recreate --no-deps web`（或 `api`），
   随后清理 Nginx 代理缓存 `/www/server/nginx/proxy_cache/navhub/*`。
2. 启动日志检查：迁移执行结果、守卫告警、数据库方言与路径、
   采集/定时任务装配状态。日志里有守卫拦截 = §3 没做完，回 §3。
3. 本机先探活再放流量：`curl -s localhost:8787/api/health`（web 为 3000），
   确认 `ok=true`、`build.sha` 等于目标 SHA。

## 5. 部署后复测清单（逐项打勾，全过才算部署完成）

- [ ] 打包走 `node scripts/deploy-pack.mjs pack`（standalone + `.next/static`
      + `public` 全量，文件数与源不一致或缺 favicon 等必需文件直接失败；
      2026-12-16 整树部署漏 public 致 favicon/logo/sw.js 整组 404 事故后固化，
      禁止再用临时脚本手工拼包）
- [ ] 部署后 `node scripts/deploy-pack.mjs verify --url https://58q8.com`
      全过（首页 + `/favicon.ico`、PWA 图标、logo、OG 图、sw.js、manifest
      全 200；只看首页 200 不算部署完成）
- [ ] `GET /api/health` 200，`build.sha` == 目标 SHA，`status=ok`
- [ ] `GET /api/sites` 200（正确出口；旧部署 404 是未部署指纹）
- [ ] 法律页 `/about`、`/privacy`、`/terms` 均 200（旧部署 404）
- [ ] `/categories` 200；首页、`/tags`、`/hot`、`/brief` 200 且无骨架卡死
- [ ] 响应头：`Strict-Transport-Security` 存在；CSP 为 enforce 形态
      （`Content-Security-Policy` 且 script-src 带 nonce，非
      `'unsafe-inline'` 过渡档，除非有记录在案的回滚决定）
- [ ] 双域名回读：`https://www.58q8.com` 200、`https://58q8.com` 301 到 `www`（跟随 301 后 200），`https://www.shanyanghu.com` 首页 200
- [ ] 手机端全站复测：首页滚动、搜索回车、分类/详情、登录/注册空提交
      校验、触控目标、iOS 输入聚焦不放大（历史断裂清单逐项过）
- [ ] 采集 cron：手动触发或等一轮定时，确认不再 503/鉴权失败，
      内容 `publishedAt` 有当日增量（`CRON_SECRET` 两侧同值）
- [ ] 登录、收藏、投稿核心链路各走一遍；错误日志无新增 500 刷屏
- [ ] 部署记录落盘：日期、SHA、备份路径、复测结果、遗留问题

任一项不过：先判断是回滚（§6）还是带病观察并记录；不许默默放着。

## 5.1 静态预压缩与 HTML 缓存口径（2026-12-16 容量专项）

- 打包期预压缩：`node scripts/precompress-static.mjs apps/web/.next/static apps/web/public`
  生成 `.gz`（gzip level 9）与 `.br`（brotli quality 11，2026-12-24 起）；
  nginx 静态 location 加 `gzip_static on;` 后零 CPU 直出。服务器
  nginx 无 Brotli 模块、现压 level 4，预压实测首页 HTML
  162205B（level 4）→ 154337B（level 9）。
- Brotli 分层（2026-12-24，SEO 审计「无 brotli」）：API 响应已由
  `apps/api/src/http-compression.ts` 代码侧协商 br（quality 5，
  同 q 优先 br、gzip 回落），不依赖 nginx 模块，部署 api 即生效，
  验收 `curl -sI -H 'Accept-Encoding: br' <api 大 JSON 端点>` 看
  `content-encoding: br`。Web HTML/静态仍走 nginx gzip；要全站
  br 须给宝塔 nginx 装 ngx_brotli（宝塔软件商店 nginx 编译参数
  加 brotli 模块或换带模块的构建，属生产变更、单独窗口执行），
  装后静态 location 加 `brotli_static on;`（.br 已随打包预生成）、
  HTML location 加 `brotli on; brotli_comp_level 5; brotli_types
  text/html text/css application/javascript application/json
  image/svg+xml;`，`nginx -t` 过才 reload，验收
  `curl -sI -H 'Accept-Encoding: br' https://www.58q8.com/` 看
  `content-encoding: br` 且首页完整；回滚删 brotli 指令 reload
  即可（.br 文件闲置无害）。未装模块前禁止写 brotli 指令，
  nginx 会因 unknown directive 拒绝启动。
- **HTML 不进 nginx proxy_cache**：CSP nonce 按请求生成，缓存 HTML
  会共享 nonce（抓缓存页即可学到），削弱 XSS 防护。上游
  `private, no-store` 使现有 proxy_cache 配置永不命中（X-Cache
  恒 MISS）——这是安全口径的必然结果，不要用
  `proxy_ignore_headers Cache-Control` 强开缓存；要缓存 HTML
  必须先把 CSP 改到哈希档并经安全复核。
- **2026-12-18 实测纠正**：现网曾出现 `Cache-Control: private,
  no-store` 与 `X-Cache: HIT` 并存，证明生产 nginx 强开了 HTML
  缓存（忽略上游 Cache-Control），降级兜底页因此被持续命中。
  处置口径：HTML location 删除 `proxy_ignore_headers
  Cache-Control`（或加 `proxy_no_cache`/`proxy_cache_bypass`
  对 no-store 上游），改后 `nginx -t` + reload，验收
  `curl -sI https://www.58q8.com/` 不再 HIT 且首页完整无横幅；
  静态资源缓存不受影响。代码侧降级结果短 cacheLife
  （home-cache-life）与此分层叠加，任一层单独都不算根治。

## 6. 回滚

1. **代码回滚**：切回上一个部署 SHA 的构建并重启（§0.3 的记录是锚点；
   没有记录就没有可靠回滚，这正是要留痕的原因）。
2. **数据回滚**：仅当新版迁移已改动/删除数据且业务不可接受时，
   用 §2.2 的部署前备份恢复（流程见 `BACKUP-RUNBOOK.md`）；
   恢复会丢弃备份点之后的新数据，执行前站长拍板。
   news_items 单表恢复用 §3 的导出 JSON 重建表后导入。
3. 回滚后重跑 §5 清单（build.sha 应回到旧 SHA），并记录回滚原因。

## 7. 已知缺口（诚实清单，不在本手册内假装解决）

- 无 CD、无自动部署、无部署记录系统：部署走增量流水线（半自动：人工审批 + 只同步变更文件 + 部署后回读），全自动 CD 另行立项。
- 无外部 uptime 监控与告警闭环：`/api/health` 已可探活，但没人轮询它
  就等于没有监控（采集停摆 6 天靠人工发现即例）。
- 备份恢复演练无实证：工具有、runbook 有（`BACKUP-RUNBOOK.md`），
  恢复演练要定期真跑并留记录。
- 版本管理未常态化：Tag/Release 仍靠人工，`NAVHUB_VERSION` 注入与否
  取决于部署者是否按 §2.5 执行。
