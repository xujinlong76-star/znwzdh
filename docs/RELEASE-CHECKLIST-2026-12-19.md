# 上线 Release Checklist（目标 2026-12-19）

> **配套排期**：[`deliverables/qa/release-plan-2026-12-19.md`](../../deliverables/qa/release-plan-2026-12-19.md)（五批 A–E、12-18 冻结候选、12-19 用户审批）。
> **基线**：远端 main `785a16e11`（CI run 47495328535 = success）。
> **用法**：上线当次**逐项勾选**并贴证据。任何一项未勾不许上线；状态列写「实测值」不写「已确认」。
> **红线**：合并主分支 PR / 生产发布 / 改线上环境变量 → **必须先取得用户人工审批**。本清单只做核对，不代表授权。

## 0. 四项门槛（缺一不放行）

| # | 门槛 | 判据命令 / 核对方式 | 通过标准 |
|---|---|---|---|
| ① | CI 可信绿灯 | 取**真实 run id**，逐作业判定；不接受「本地能跑」 | `ci-passed` 作业 = success |
| ② | 首访信任 e2e | `pnpm test:e2e -- e2e/first-visit-*.spec.ts` | 全绿，且 PR #266/#276 合入后复跑仍绿 |
| ③ | SMTP readiness | 见 §3 键名核对（**不打印值**） | `NAVHUB_SMTP_HOST` + `NAVHUB_SMTP_FROM` 已配，transport 非 log 降级 |
| ④ | next-auth beta 清除 | `pnpm why next-auth`、lock 命中数、`src` 真 import 数 | 三者全 0（注释/反向断言/兼容路由名不计） |

## 1. 入口核对（部署前）

### 1.1 构建与类型

```bash
pnpm install
pnpm typecheck                    # 5 包；exit 0 才算过
node scripts/check-generated-all.mjs   # 四链：core 镜像 / hub 路由 / REST 契约 / overlay→web
pnpm build
```

- `pnpm typecheck` 走 `scripts/typecheck.mjs`，**覆盖 ai/api/core/mcp/store 五包，不含 `@navhub/mcp-app`**——MCP 生产入口必须另跑 `node apps/mcp/src/http.ts` 实跑验证（vitest 走 esbuild 会去重重复 import，测试绿不代表能启动）。
- 本地缺 vendored 底座时，`pnpm build` 前先 `pnpm vendor:web`。

### 1.2 服务编排（docker-compose）

三个服务：`navhub-api` / `navhub-web` / `navhub-data`。

- healthcheck / `depends_on` **必须指 `/api/ready`**，不是 `/api/health`：`/api/health` 是存活探针（刻意不依赖 DB，DB 故障仍返回 200），`/api/ready` 真 ping 数据库、失败返回 **503**（`apps/api/src/routes/health.ts:76`）。指错了容器会在 DB 断连时仍显示 healthy，restart 策略永不触发。
  - **现状已正确**：`docker-compose.yml:29` 的 healthcheck 就是 `curl -fsS http://127.0.0.1:8787/api/ready`。本条是**上线前复核项**，不是待修项——若有人改回 `/api/health` 必须拦下。
- 备份旁路（需备份时）：`docker compose --profile backup up -d`，只对 lite（SQLite）模式开启；standard（Postgres）不要开。

### 1.3 迁移与建表

- 新表（如 `news_items`）由迁移注册，**首次 `openDb` 时执行**。本地库 116 张表无 `news_items` 属正常（迁移未跑），重启 dev server 即生效。
- 上线前必须**用真实进程验证一次建表**：起服务后查库确认目标表存在，不要只看迁移文件写对了。

## 2. 监控核对（部署后 15 分钟内）

| 项 | 命令 | 健康判据 |
|---|---|---|
| 存活 | `curl -fsS $SITE/api/health` | HTTP 200，`ok:true`；**看 `warnings` 数组为空**（`sites=0` 会在此告警） |
| 就绪 | `curl -fsS -o /dev/null -w '%{http_code}' $SITE/api/ready` | **200**；503 表示 DB 不可用，编排层应摘流量 |
| 指标 | `curl -fsS $SITE/api/metrics` | scope=read；`/api/metrics` 自身不计入（防自反馈） |
| 失败率 | — | 首屏与 `/api/news` 无 5xx 尖峰 |

- `/api/health` 的 `warnings` 是空库/快照一致性唯一可见处（`health.ts:31-34`、`:43-55`）。**只看 `ok:true` 会漏掉空库**——曾有 `:8787` 空库 4 天无告警的先例。
- `embedding` 是可选能力（首次部署要下模型），不参与就绪判定。

## 3. SMTP readiness（门槛③）

**只看键名是否配置，不打印值。**

```bash
# 在部署平台确认以下键存在（有值与否，不要 echo 值）
NAVHUB_SMTP_HOST      # 缺失 → 退化为「日志投递」
NAVHUB_SMTP_FROM      # 缺失也会退化为日志投递
NAVHUB_SMTP_PORT=587
NAVHUB_SMTP_SECURE=false
NAVHUB_SMTP_USER
NAVHUB_SMTP_PASS
```

- 判据：`NAVHUB_SMTP_HOST` + `NAVHUB_SMTP_FROM` 均已配置，且**服务日志不再出现「日志投递」字样**（transport 非 log 降级）。
- 生产未配 SMTP 时**拒绝启动**已落地（`apps/api/src/config.ts` 的 `assertSecurityConstraints` 第 6 节），除非显式设置逃生开关。**这条与门槛③互为印证**：能起来不等于邮件能发，仍须核对上面两键。
- 自测：走一次找回密码/验证码流程，确认收到真实邮件（不是看日志里那行脱敏输出）。

## 4. SEO 提交（门槛④相关 + 批 D）

### 4.1 IndexNow

```bash
# 1) key 由用户在部署平台配置（不在仓库）
NAVHUB_SITE_URL=https://<正式域名>      # 纯 origin，不带路径与尾斜杠
NAVHUB_INDEXNOW_KEY=<key>              # 8–128 位字母数字/连字符

# 2) 验 key 托管可访问
curl -fsS $SITE/indexnow-key.txt        # 应返回 key 原文

# 3) 先 dry-run 看清单，再真推
NAVHUB_SITE_URL=... NAVHUB_INDEXNOW_KEY=... node scripts/indexnow-submit.mjs --dry-run
NAVHUB_SITE_URL=... NAVHUB_INDEXNOW_KEY=... node scripts/indexnow-submit.mjs
```

- 缺 `NAVHUB_SITE_URL` 或 `NAVHUB_INDEXNOW_KEY` 时 `indexnow.yml` **优雅跳过且不报错**——「绿但空转」，必须核对真回执。
- `indexnow.yml` 周 cron：每周一 03:23 UTC（北京 11:23）；另支持 `workflow_dispatch` 手工触发。
- **已知红点（等用户确认）**：`video-harvest` run 47495768568 报「采集端点返回 HTTP 301」——POST 被部署域名重定向，根因多半是 `NAVHUB_SITE_URL` 规范写法（www / https）未定。修好前 IndexNow 运行时链是坏的，配了 key 也不生效。
- 快讯属首页 tab 非独立 URL，本批**不推 IndexNow**（SPEC §6）。

### 4.2 sitemap / robots

```bash
curl -fsS $SITE/sitemap.xml | head
curl -fsS $SITE/robots.txt
```

- 确认 sitemap 内 URL 全部指向正式域名（非 localhost、非预览域）。

## 5. 回滚预案

### 5.1 判定何时回滚

| 现象 | 处置 |
|---|---|
| `/api/ready` 持续 503 | 立即回滚上一镜像版本 |
| 首屏 5xx 尖峰或白屏 | 立即回滚 |
| `/api/health` 的 `warnings` 出现 `sites=0` | **不回滚服务**，先查库与迁移（空库不是代码故障） |
| 快讯 tab 渲染异常 | 关闭 tab 开关（不改主结构），服务不回滚 |

### 5.2 回滚粒度（按改动脉络切）

1. **单批回滚**：按 `release-plan` 的批 A–E，每批独立提交，回滚只回该批。**不允许整体带病上线，也不允许整体回滚**。
2. **服务回滚**：compose 切回上一镜像 tag（`navhub-api` / `navhub-web` 分别可控）。
3. **数据回滚**：
   - 迁移**不回退表结构**（删表会丢内容）。`news_items` 等新表删表前**必须先导出**。
   - 备份恢复走 [`BACKUP-RUNBOOK.md`](BACKUP-RUNBOOK.md)，恢复前先 `pnpm backup:verify` 验备份文件完整性。
   - 保留期清理（`data-retention.mjs`）默认 `dryRun=true`，误跑前先看 dry-run 清单。

### 5.3 回滚后必做

```bash
curl -fsS $SITE/api/health   # ok:true 且 warnings 为空
curl -fsS -o /dev/null -w '%{http_code}' $SITE/api/ready   # 200
```

回滚后在群里贴：回滚的 commit / 镜像 tag、`/api/ready` 状态码、`/api/health` 的 `warnings` 原文。

## 6. 上线当次勾选表

| # | 项 | 命令 / 依据 | 结果（贴实测） | 状态 |
|---|---|---|---|---|
| 1 | typecheck | `pnpm typecheck` | exit __ | ☐ |
| 2 | 生成物四链 | `node scripts/check-generated-all.mjs` | exit __ | ☐ |
| 3 | 构建 | `pnpm build` | exit __ / BUILD_ID __ | ☐ |
| 4 | CI 真实 run | run id __ | `ci-passed` = __ | ☐ |
| 5 | 首访 e2e | `pnpm test:e2e -- e2e/first-visit-*.spec.ts` | __ passed | ☐ |
| 6 | SMTP 键 | 键名核对（不打印值） | HOST/FROM = __ | ☐ |
| 7 | 生产启动验证 | `node apps/mcp/src/http.ts` 等入口 | 起来 / 建表 __ | ☐ |
| 8 | 存活探针 | `/api/health` | 200，warnings=__ | ☐ |
| 9 | 就绪探针 | `/api/ready` | __ | ☐ |
| 10 | IndexNow key 托管 | `/indexnow-key.txt` | 200 / 内容匹配 | ☐ |
| 11 | IndexNow 真提交 | `indexnow-submit.mjs` | 回执 __ | ☐ |
| 12 | 回滚预案就位 | 上一镜像 tag 记录 | __ | ☐ |
| 13 | 用户人工审批 | 群内审批原文 | — | ☐ |

**12-18 冻结候选，12-19 用户审批上线。** 本表 13 项任一未勾，不上线。

## 7. 当前挂账（截至 2026-12-05）

| 挂账 | 阻塞谁 | 解除条件 |
|---|---|---|
| `video-harvest` HTTP 301 | 批 D、门槛④ | 用户确认 `NAVHUB_SITE_URL` 规范写法（www / https） |
| `DIY Layout Playwright E2E` run 47495328802 红 | 批 E | 匿名 API 403 限流后重新取证 |
| 快讯首批 10 条仍 pending | 批 A | admin 审核通道逐条 approve |
| 本地 `live-sync-1204` 落后 main 181 提交 | 全部代码工作 | 后续一律在基于 main 的干净 worktree 上做 |
| 覆盖率 / 响应式 | 已随 main CI run 47495328535 转绿 | 无需再单独取证 |
