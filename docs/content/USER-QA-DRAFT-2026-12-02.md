# 用户向问答草案集（2026-12-02）

> 性质：**内容草案**，把仓库现有 Runbook / 指南改写成面向用户的操作问答，供后续做内容栏目（问答/帮助）时取用。
> 本轮只产内容资产，**不接线上页面、不宣称任何功能已上线**；每条都标了来源 `file:line`，可逐条回溯。
> 来源文档状态均为「现行」（见 [INDEX.md](../INDEX.md)）；数字与命令抄自原文，不新造。
> 覆盖来源：`BACKUP-RUNBOOK.md`、`CI-DOCKER-SMOKE-RUNBOOK.md`、`wiki/09-run-and-test.md`。
> 场景词映射：备份/恢复、自托管部署、故障排查、运行配置——对应站内「开发运维 / 自托管 / 效率工具」类内容。

## 操作类问答（12 条）

**Q1 · 怎么给站点做一次备份？会中断服务吗？**
A：在仓库根执行 `pnpm backup`（默认备份 `data/navhub.db` 到 `data/backups/`，保留 35 份）。走 SQLite 在线备份 API，**不需要停服务**，WAL 中已提交事务会一并进入备份；备份后自动跑 `integrity_check`，失败退出码 1。
来源：[BACKUP-RUNBOOK.md:8-23](../BACKUP-RUNBOOK.md)（命令 :11、在线热备 :21、完整性 :23）。

**Q2 · 为什么默认保留 35 份备份，不是 30 份？**
A：35 份按日备份覆盖回收站的 30 天窗口（`purge_trash` olderThanDays=30），误删后一个月内仍能找回删除前快照。轮换只匹配 `navhub-YYYY-MM-DD_HH-mm-ss.db`，不会误删其它文件。
来源：[BACKUP-RUNBOOK.md:9-10](../BACKUP-RUNBOOK.md)、[:25](../BACKUP-RUNBOOK.md)。

**Q3 · 不想登服务器配 cron，有更省事的定时备份吗？**
A：有 compose 备份旁路：`docker compose --profile backup up -d` 多起一个备份容器，默认首次延后 120 秒、周期 24 小时、保留 35 份，备份写独立卷 `navhub-backups`（与数据卷分开防同卷同毁）。只对 lite（SQLite）模式有意义，standard（Postgres）不要开。
来源：[BACKUP-RUNBOOK.md:29-40](../BACKUP-RUNBOOK.md)。

**Q4 · 备份文件如何做到真正可恢复，而不只是"文件生成了"？**
A：三条缺一不可：自包含（备份后自动清 `-wal`/`-shm`）、`integrity_check=ok`、能真实恢复出数据。异地副本要在目标侧跑 `node scripts/db-backup-verify.mjs --file <那份.db> --require-manifest` 通过才算成立。
来源：[BACKUP-RUNBOOK.md:4](../BACKUP-RUNBOOK.md)、[:24](../BACKUP-RUNBOOK.md)、[:61-63](../BACKUP-RUNBOOK.md)。

**Q5 · 整库恢复的正确步骤是什么？直接 cp 备份文件行不行？**
A：不要直接覆盖。先停 API、把当前库改名为 `.before-restore` 留现场、清残留 `-wal`/`-shm`、放入备份并跑 `db-backup-verify --require-manifest --max-age-hours 0`、再启动并 `curl /api/health` 验证。校验清单哈希是为证明"拿到的是备份当时那份字节"。
来源：[BACKUP-RUNBOOK.md:65-93](../BACKUP-RUNBOOK.md)（步骤 :70-89、清单校验 :82-84）。

**Q6 · 我只想恢复分类和站点，不想动用户/令牌/插件，怎么做？**
A：用应用级冷备包恢复（不是整库替换）：管理端 `/admin/data/restore` 选文件 → 预演（不写库）→ 勾选确认 → 执行。它只写分类与站点；按 URL 归一化去重、已存在的 URL 跳过不覆盖；≤5000 条单事务、任一条失败整体回滚。
来源：[BACKUP-RUNBOOK.md:105-125](../BACKUP-RUNBOOK.md)。

**Q7 · 大备份（>5000 条）提交后能关掉页面吗？失败会怎样？**
A：可以关，任务在服务端跑，jobId 存 sessionStorage（24h 内有效），回来自动接上。失败不会回滚——已提交分片保留，页面会如实说明，点"重跑"即可（按 URL 去重、不产生重复）。页面盯满 10 分钟会自动转后台，不是失败。
来源：[BACKUP-RUNBOOK.md:140-145](../BACKUP-RUNBOOK.md)。

**Q8 · 恢复任务卡在 running，是不是失败了？能取消吗？**
A：任务在 `running` 超过 15 分钟才会被 `reapStaleJobs` 回收；在那之前 status 只如实报 `running`，别自行判失败或重复提交。可以取消（页面按钮或 `POST /api/jobs/:id/cancel`），粒度是 2000 条分片边界——取消在当前分片写完后生效，已写入分片保留。
来源：[BACKUP-RUNBOOK.md:151-161](../BACKUP-RUNBOOK.md)。

**Q9 · 管理员令牌忘了怎么找回？需要重置数据库吗？**
A：没有"找回"，恢复=换新：在部署目录 `.env` 里把 `NAVHUB_ADMIN_TOKEN` 改成新的 ≥32 字符随机串，重启 api，旧令牌立即失效，**不需要动数据库**。注意 `/admin/tokens` 里的库内 API Token 不依赖 ADMIN_TOKEN 明文，换它不会让那些令牌失效。
来源：[BACKUP-RUNBOOK.md:259-267](../BACKUP-RUNBOOK.md)。

**Q10 · 部署时怎么防止数据库备份连会话密钥一起泄露？**
A：用 `NAVHUB_SESSION_SECRET_FILE` 把密钥放独立文件/卷（compose 默认 `/secrets/.session-secret`，独立卷 `navhub-secrets`），与 `navhub-backups` 数据备份卷分离。备份外传时只传 `.db` + `.sha256`，不传 `.env`。
来源：[BACKUP-RUNBOOK.md:242-257](../BACKUP-RUNBOOK.md)。

**Q11 · CI 里镜像冒烟（docker-smoke）报"容器起不来"，先看什么？**
A：先看是不是缺 `NAVHUB_IDENTITY_SECRET`。生产镜像里 `NODE_ENV=production`，中枢配置 `authRequired` 默认跟随生产（即默认开鉴权），触发对身份签名密钥的硬要求；冒烟脚本若只注入了 session secret 而漏了 identity secret，api/web 两侧都缺就会启动失败。这是配置缺口，不是镜像构建坏了。
来源：[CI-DOCKER-SMOKE-RUNBOOK.md:7-23](../CI-DOCKER-SMOKE-RUNBOOK.md)（现象 :9、根因 :16-23）。

**Q12 · 本地开发怎么起中枢和前端？播种要注意什么？**
A：仓库根执行 `pnpm install` → `pnpm seed`（**必须在仓库根**，库路径默认是 cwd 相对的 `./data/navhub.db`；子包脚本会写错库）→ `pnpm --filter @navhub/api start:ts`（中枢 :8787）与另开终端 `pnpm dev:web`（前端 :3000）。首次 seed 会下载约 24MB embedding 模型。
来源：[wiki/09-run-and-test.md:12-24](../wiki/09-run-and-test.md)（seed :20、cwd 说明 :19、双终端 :56-64）。

## 场景词映射（供内容栏目归类用）

| 场景词（可映射站内标签） | 对应问答 | 说明 |
|---|---|---|
| 自托管 / 部署 | Q3、Q10、Q11 | 面向自己搭服务的人 |
| 数据安全 / 备份恢复 | Q1、Q2、Q4、Q5 | 高频运维诉求 |
| 故障排查 | Q7、Q8、Q11 | "卡住了/红了怎么办" |
| 内容管理 | Q6 | 只导数据不动用户 |
| 账号凭据 | Q9 | 令牌遗失 |
| 本地开发 / 效率工具 | Q12 | 开发者入门 |

> 说明：以上问答是**草案**，措辞面向终端用户，但结论与命令全部来自上表"现行"来源文档；
> 若来源文档更新，本草案须同步修订（同 [INDEX.md:7-8](../INDEX.md) 的现行文档维护约定）。
