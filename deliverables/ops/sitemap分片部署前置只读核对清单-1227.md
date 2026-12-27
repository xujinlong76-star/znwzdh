# sitemap 分片部署前置只读核对清单（#W1087，2026-12-27）

- 分支/worktree：`docs/dsh-sitemap-deploy-precheck-1227`，`C:\Users\88\Desktop\web\wt-dsh-sitemap-deploy-precheck-1227`，基 `898b606c44315106f16eafa3007243bb60aba5d5`
- 性质：**只读核对清单（只写文档，不部署、不改任何脚本/workflow/生产服务器/环境变量）**
- 依据：W1074 P0（部署 `github/main` web 包 + `NAVHUB_SITE_URL=https://www.58q8.com` + 清 Nginx 代理缓存）、W941/W1038/G0 方案 A `deploy.yml` 口径、W904 `scripts/sitemap-precheck.mjs`、W1008 `scripts/prod-readonly-probe.mjs`、W1048 总清单。

## 0. 权威口径与现网时点基线（本单实跑）

**唯一部署入口**：`.github/workflows/deploy.yml`（CD 安全改造版 2026-12-18）——`workflow_dispatch` + `dry_run=false` + `environment: production` + `BASELINE_CONFIRMED=true`/`DEPLOY_BASE_SHA` 基底门禁、低权 `navhub-deploy` + `DEPLOY_HOST_KEY` pin、`deploy-plan.mjs` 增量与现网比对、`deploy-accept-verdict.mjs` 三档判据。

**明确禁止**：不复活 `push live-sync-1204` 自动部署与 `root@8.140.52.52` 直连口径（G0 裁定方案 A，`chore/dsh-agents-deploy-spec-1225 @ f36e3a0a1` / PR #1619）；不把 apex `58q8.com` 当 canonical。

**本单只读实测现网基线（2026-12-27 10:18 CST，未做任何变更）**：
```
https://www.58q8.com/                 → HTTP 200 BYTES=858843  degradedCatalog=False
https://58q8.com/                     → HTTP 301 BYTES=0（apex→www 正常）
https://www.58q8.com/robots.txt       → HTTP 200 BYTES=200
https://www.58q8.com/sitemap.xml      → HTTP 200 BYTES=2659 LOC=18（sitemapindex）
  CC = public, s-maxage=300, stale-while-revalidate=86400
  18 个子片：core.xml、sites-ai-tools-1/2.xml、sites-{14 个一级分类根}.xml、taxonomy.xml、plugins.xml
https://www.58q8.com/api/health       → HTTP 200 BYTES=102
```
**与 W904 时点对比**：W904 曾实测 `sitemap.xml` HTTP 500/0B、`/sitemap/core.xml` 404（分片未部署）；本次实测已是 **18 片 sitemapindex 且首页完整页无降级标识**，说明分片部署/前置 P0 已在并行会话落地。本清单仍作为「分片部署前置」留档，**执行任何部署前须先按 §2 重跑只读脚本确认当前状态**，不可依据旧 500 数字直接操作。

## 1. 前置权限（只读）

| 权限 | 用途 | 核对命令 | 判据 |
|---|---|---|---|
| 仓库只读 / Git fetch | 核对 `github/main` 与目标 SHA | `git -c http.version=TLSv1.2 fetch github main && git rev-parse github/main` | 能取到最新 main SHA |
| 生产机只读 SSH（低权 `navhub-deploy`） | 只读核 `NAVHUB_SITE_URL` 存在性、盘容、Nginx 缓存与垃圾残留 | `ssh -o BatchMode=yes navhub-deploy@<host> 'printenv NAVHUB_SITE_URL >/dev/null && echo SET'`（仅报 SET/UNSET） | 只读；禁 root 直连、禁改文件 |
| 匿名 HTTPS GET | 运行 `sitemap-precheck.mjs` / `prod-readonly-probe.mjs` | `node scripts/sitemap-precheck.mjs --check` | 无需凭据，不打印密钥 |

## 2. 基线 SHA 与环境变量存在性核查（不打印值）

| # | 检查项 | 命令原文 | 预期输出 / 判据 | Owner | 阻断级别 |
|---|---|---|---|---|---|
| 2.1 | 基线/目标 SHA | `git -c http.version=TLSv1.2 fetch github main && git rev-parse HEAD github/main` | 目标为 `github/main` 已合入分片能力的 SHA；`git diff --stat <base>..<head>` 与 deploy-plan manifest 一致 | 运维 | **P0** |
| 2.2 | 基底开关（只读） | `gh variable get BASELINE_CONFIRMED`；`gh variable get DEPLOY_BASE_SHA` | `BASELINE_CONFIRMED=true` 且 `DEPLOY_BASE_SHA` 与现网一致；不打印任何 secret | 总管/运维 | **P0** |
| 2.3 | `NAVHUB_SITE_URL` 存在且口径匹配（**不打印值**） | `ssh -o BatchMode=yes navhub-deploy@<host> '[ "${NAVHUB_SITE_URL:-}" = "https://www.58q8.com" ] && echo MATCH || echo MISMATCH_OR_UNSET'` | 仅输出 `MATCH`；`MISMATCH_OR_UNSET` 即阻断（此时 sitemap origin 503 或 canonical 错域） | 运维 | **P0** |
| 2.4 | 敏感变量仅核存在性（**不打印值**） | `for v in CRON_SECRET REGEN_DEPLOY_KEY DEPLOY_HOST_KEY; do printenv "$v" >/dev/null 2>&1 && echo "$v=SET" || echo "$v=UNSET"; done` | 只输出变量名 + SET/UNSET；**严禁 printenv/cat .env 输出值** | 运维 | **P1** |
| 2.5 | 分片前置只读脚本 | `node scripts/sitemap-precheck.mjs --check --base=https://www.58q8.com`（脚本位于 `chore/dsh-sitemap-precheck-1225 @ 3c147b015`，15437B/332 行） | `VERDICT=PASS EXIT=0`；若 `DEGRADED`/`FAIL`（500/503/0B/旧单文件/69 loc 静态占位/覆盖不足/破 1000 上限）立即停 | 运维 | **P0** |
| 2.6 | 旧链口径防回退 | `git show github/main:.github/workflows/deploy.yml \| Select-Object -First 22` | 确认 `workflow_dispatch` + `BASELINE_CONFIRMED`，无 `live-sync-1204`/`root@8.140.52.52` | 运维 | **P0** |

`sitemap-precheck.mjs` 退出码语义：`0=PASS`、`1=DEGRADED/FAIL`（不得推进部署）、`2=UNKNOWN`（参数/样本/网络不可判定）；支持 `--json`、`--offline`、`--min-shards=2`、`--min-loc=100`、`--min-site-locs=100`、`--min-category-locs=10`；输出经 `safeText()` 脱敏，URL 凭证一律替换为 `***REDACTED***`。

## 3. 部署中关键对齐项（只列命令，不执行）

| # | 检查项 | 命令原文 | 判据 | Owner | 阻断级别 |
|---|---|---|---|---|---|
| 3.1 | 真部署输入 | 查 Actions run inputs：`dry_run=false`、`base_sha`、`target`、`confirm_deletions`、`confirm_live_compare` | 与基底/增量审批一致；`environment: production` | 总管 | **P0** |
| 3.2 | 隔离构建与指纹 | 构建日志 `BUILD_EXIT:0`、TS 0 错误；`static/chunks/` 含 `_nhp=`、`marketplace-manager-trigger`、`site-hero-decision-card`、`similar-algo-lab-toggle` | 缺标志即停 | 运维 | **P0** |
| 3.3 | 原子切换与清缓存 | `scripts/ops/deploy-atomic.sh` 日志；`rm -rf /www/server/nginx/proxy_cache/navhub/*` | `/tmp/*.tar.gz` → `.next-stage` → 原子 `mv`；当场删 `.next-bak*` 与 `/tmp/*.tar.gz`；Nginx 缓存立刻清 | 运维 | **P0** |

## 4. 部署后 4 项强制验收（缺一不可）

| # | 验收项 | 命令原文 | 判据 | Owner | 阻断级别 |
|---|---|---|---|---|---|
| 4.1 | 核心路由与接口 200 | `node scripts/prod-readonly-probe.mjs --site=https://www.58q8.com --json`（7100B/190 行，`chore/dsh-prod-readonly-probe-1225 @ 5802c2d15`） | `/`、`/api/health`、`/api/health?strict=1`、`/sitemap.xml`、`/feed.xml`、`/brief`、`/drama` 全 200 且无降级标识；并核 `/marketplace`、`/site/nav-13c7322f7903`、`/api/similar?q=cp.baidu.com` 200 | 运维 | **P0** |
| 4.2 | CSS chunk 200 | 抽首页/市场/详情页 HTML 中所有 `/_next/static/chunks/*.css` 逐个 GET | 全部 HTTP 200 | 运维 | **P0** |
| 4.3 | 真浏览器与 sitemap 分片 | 浏览器实测本次特性与关键功能；`node scripts/sitemap-precheck.mjs --check --base=https://www.58q8.com` | **0 控制台/水合报错**；`VERDICT=PASS EXIT=0`（index ≥2 片、每片 ≤1000 loc、core/taxonomy/sites-* 族齐、总 loc >69、/site/ ≥100、/category/ ≥10） | 测试+运维 | **P0** |
| 4.4 | 盘容与零垃圾 | `df -h /`；`ls -1d /www/wwwroot/www.58q8.com/*.bak-* /www/wwwroot/www.58q8.com/web.failed-* /tmp/*.tar.gz 2>/dev/null` | 盘容安全；无遗留临时包/备份垃圾；`ulimits: core: 0` 在位 | 运维 | **P1** |

## 5. 回滚与升级路径

| 场景 | 命令 / 动作 | 判据与升级 |
|---|---|---|
| `NAVHUB_SITE_URL` 为 `MISMATCH_OR_UNSET` | 停止部署；持权方按 deploy.yml 口径在服务端 env 设为 `https://www.58q8.com`（**不打印值**） | 重跑 §2.3 得 `MATCH` 后再继续；升级总管 |
| `sitemap-precheck.mjs` 判 `DEGRADED`（500/503/0B/69 loc 占位） | 停止部署；核 `api/health`、中枢 `/api/sites?status=active`、18s deadline 与 last-good 状态 | 附命令原文+exit 升级总管/后端；**不宣称已修复** |
| 部署后 `VERSION_BAD` | `deploy.yml` 自动回滚 + 建 Issue | 升级总管/后端定位 |
| 部署后 `INCONCLUSIVE` | 重试，不误回滚，人工核查 | **INCONCLUSIVE 禁写通过**；升级总管 |
| 需手工回滚 web 包 | `git revert <部署对应提交>` 或按 `deploy.yml` rollback job；**禁 force push / reset** | 对照 `deploy-atomic.sh` 备份与盘容回读 |

## 6. 引用原始证据路径与规格

| 文件 | 字节 / 行数 | 来源分支 / PR |
|---|---|---|
| `deliverables/ops/sitemap分片部署前检查清单-1225.md` | 见 `chore/dsh-sitemap-precheck-1225` | PR #?（`3c147b015`） |
| `scripts/sitemap-precheck.mjs` | **15437B / 332 行** | `chore/dsh-sitemap-precheck-1225 @ 3c147b015` |
| `scripts/prod-readonly-probe.mjs` | **7100B / 190 行** | `chore/dsh-prod-readonly-probe-1225 @ 5802c2d15` · PR #1632 |
| `deliverables/ops/生产只读巡检清单-1225.md` | 6325B / 97 行 | `chore/dsh-prod-readonly-probe-1225` · PR #1632 |
| `deliverables/ops/生产部署与巡检门禁总清单-1225.md` | 15400B / 100 行 | `docs/dsh-ops-master-checklist-1225 @ 0d906d3b3` · PR #1648 |
| `deliverables/ops/部署前preflight规范对齐审计-1225.md` | 11861B / 99 行 | `chore/dsh-deploy-preflight-audit-1225` · PR #1603 |
| `deliverables/ops/Preflight合入main最小切片方案-1225.md` | 12732B / 141 行 | `docs/dsh-preflight-g0-plan-1225` · PR #1613 |
| `deliverables/chief/G0deployPreflight口径裁定-1225.md` | 2242B / 17 行 | 总管裁定（方案 A） |
| `deliverables/ops/生产7天分面采集与只读巡检SOP-1225.md` | 10004B / 116 行 | `docs/dsh-probe-sop-1225` · PR #1641 |

**红线确认**：只新增本清单；未改任何脚本/workflow/生产服务器/环境变量，未触发部署，未打印密钥/Token/.env 值，未调用 compress/acp_status。取数时 `github/main = e4cd4090542e148f0a5f2ea38ab394cfcd058796`，本分支按工单字面基 `898b606c4` 建立。
