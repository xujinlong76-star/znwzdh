# 慢站 CSP Hash + 单层 15s 微缓存：Report-Only 分级部署准备清单

> **状态声明**：仅准备清单，**未合并、未部署、未修改现网**。执行窗口须获 William / Muse 明确放行且前置 PR 按核心序（`#1828 → #1834 → #1829 → #1710`）推进完成。
>
> **基线证据**：PR [`#1710`](https://github.com/xujinlong76-star/znwzdh/pull/1710)（`feat/csp-hash-microcache-1226`），`441a7ecf5` 真栈 run [`52795039955`](https://github.com/xujinlong76-star/znwzdh/actions/runs/52795039955)（artifact `18258248558`），归档基线 `deliverables/csp-hash-microcache-1226/live-verify-52714661271/`。

## 0. 默认冻结决策

| 决策项 | 当前锁定值 | 说明 |
| :--- | :--- | :--- |
| CSP 首阶段档位 | **Stage 1: Report-Only**（`NAVHUB_CSP_REPORT_ONLY=1`） | 先观察收集违规，达标后再切 Stage 2 enforce；期间不缓存未 enforce 响应到 Nginx |
| 双层微缓存互斥 | **Mode A（默认仅应用层 15s）** | `$navhub_edge_microcache_enabled default 0`，Nginx 全量 `BYPASS`，最大陈旧严格 `≤ 15s` |
| `minSiteCount` 口径 | **裁定 A：求和口径 + 生产 `.env` 建议 `10000`** | `extractSiteCountSignal()` 求和：1,649 站种子 `~3,298`、生产实测 `34,852`（`981,664 B` / `612` 处 `totalCount` / `max=1,294`），默认 `1_000`，不改 `max` 语义 |
| `minBytes` 阈值 | **默认 `650_000`** | 高于生产降级页 ~601KB，低于健康生产首页 813KB–981KB |
| 降级兜底判据 | **默认全启用** | `HOME_DEGRADED_BANNER_MARKERS`（4 串）+ `175/1018`（`fallback-count-pair`）+ `low-site-count` fail-closed |
| `GA_ID` 前置门 | **未启用（2026-12-31 实测 HTML 0 埋点脚本）** | 生产 `https://www.58q8.com/` 仅含 2 处收录卡片 `google-analytics`；启用 `GA_ID` 前须先抽离 `layout.tsx:246` 内联初始化脚本入 hash 白名单，否则 hash 档填充期会判 `unknown-inline-script` |

## 1. 上线前 Preflight（只读）

1. 同步远端并核对镜像 0 漂移：`node scripts/deploy-preflight.mjs`（确认 `HEAD..github/live-sync-1204` 提交差 `0`、`apps/web-overlay/` 与 `apps/web/` 0 漂移）。
2. 服务器基线快照（只读）：
   ```bash
   free -m
   df -h /
   docker stats --no-stream
   ps aux --sort=-rss | head -n 20
   nginx -T | grep -nE 'proxy_cache_path|location = /|Strict-Transport-Security'
   ```
   确认无非 NavHub 常驻大户；确认 `/www/server/nginx/proxy_cache/navhub` 与 `keys_zone=navhub_html:20m` 是否已在 `58q8-cache-zone.conf` 声明（若已声明，**仅合入 `map` 块，勿重复声明 `proxy_cache_path`**）。
3. 备份现网 Nginx 配置与 `.env`（完成后遵循零垃圾铁律，验收通过仅留回滚必需单份）。
4. 数据库在线备份（如涉及部署窗口联动）：`better-sqlite3` `.backup()`。
5. 核对 `docker-compose.yml` 保留 `api`/`web` 的 `ulimits: core: 0` 与 PR `#1691` 容量档（`api mem_limit: 640m / heap 320m / SQLite 16MB+mmap64MB`；`web mem_limit: 1024m / heap 384m / cacheMaxMemorySize: 32m`）。

## 2. Stage 1：Report-Only + Mode A（默认单层应用微缓存）

1. 环境变量配置（生产 `.env` / compose environment）：
   ```env
   NAVHUB_CSP_REPORT_ONLY=1
   NAVHUB_CSP_REPORT_URI=/api/csp-report
   NAVHUB_HOME_MIN_BYTES=650000
   NAVHUB_HOME_MIN_SITE_COUNT=10000
   # 逃生门保持未设（默认开启应用层 15s 微缓存）；紧急回退设为 0
   # NAVHUB_HOME_MICRO_CACHE=0
   ```
2. 按 `AGENTS.md` 规范隔离构建前端、指纹校验、原子切换 `.next`、`docker compose up -d --force-recreate --no-deps web` 并清 Nginx 代理缓存 `rm -rf /www/server/nginx/proxy_cache/navhub/*`。
3. 落位仓库 Nginx 片段（保持默认 `$navhub_edge_microcache_enabled default 0`）：
   - `http {}`：合入 `deploy/nginx/58q8-home-microcache-http.conf`（仅 `map` 块若 `proxy_cache_path` 已存在）。
   - `server {}`：合并 `deploy/nginx/58q8-home-microcache-location.conf`，确认无重复 `location = /`。
   - 执行 `nginx -t && nginx -s reload && rm -rf /www/server/nginx/proxy_cache/navhub/*`。
4. **Stage 1 即时验收（4 项全过才进入观察期）**：
   - 匿名连续两次 `curl -sSD - -o /dev/null https://www.58q8.com/`：
     - `HTTP 200`
     - `X-Edge-Cache: BYPASS`（Mode A 互斥生效）
     - `X-Home-Cache: MISS → HIT`（应用层 15s 生效）
     - 仅出现 `Content-Security-Policy-Report-Only`（含 `'sha256-`，无 `'unsafe-inline'`/`'nonce-'`/`'strict-dynamic'`/`'unsafe-eval'`），**无 enforce `Content-Security-Policy` 头**
     - `X-Content-Type-Options` / `Referrer-Policy` / `Strict-Transport-Security` 各恰为 **1 次**（HTTPS 保留 HSTS）
   - 带 Cookie 请求 `curl -sSD - -o /dev/null -H 'Cookie: test=1' https://www.58q8.com/`：`X-Edge-Cache: BYPASS`、返回 per-request `'nonce-'`、`Cache-Control: private, no-store, max-age=0, must-revalidate`。
   - 既有路由与镜像站点：`/`、`/marketplace`、`/site/nav-13c7322f7903`、`/api/health`、`/api/similar?q=cp.baidu.com` 及 `https://www.shanyanghu.com` 均 `HTTP 200`，引用 CSS 全部 `200`。
   - 真浏览器验收首页/搜索/详情/市场/管理端，0 控制台/水合报错，0 盘容垃圾残留。

## 3. 观察期与晋级门槛（7 天）

每天用 `node scripts/csp-report-aggregate.mjs <web容器日志>` 聚合 `[csp-report]`，参照 `docs/CSP-ROLLOUT.md` §6.1–§6.2 全部满足才允许进 Stage 2：

- 观察时长 `≥ 7` 个自然日（覆盖 1 个工作日峰值 + 1 个周末）
- 有效报告总量 `≥ 200` 条；核心路径（首页、搜索、站点详情、视频详情、市场、管理端）各 `≥ 50 PV`
- 最后 3 天高危外部阻塞（`script-src` / `script-src-elem` / `connect-src` / `frame-src` 外域）= `0`
- `eval` 类违规 = `0`
- 最后 3 天新增白名单域名 = `0`；功能异常 = `0`
- 系统健康：`MemAvailable ≥ 512 MiB`、Swap 回落至低位、无 `OOMKilled`、首页 TTFB 热态稳定

## 4. Stage 2：Enforce（+ 可选 Mode B 边缘兜底）

1. 移除 `NAVHUB_CSP_REPORT_ONLY=1` 并重启 `web`（hash 档为运行时变量，**无需重构建**）。
2. 验收：匿名 `/` 仅下发 enforce `Content-Security-Policy`（纯 hash 档，无 Report-Only 重复），核心路径真浏览器 0 拦截、0 控制台错误。
3. **24h 观察回滚阈值**（任一命中即回滚回 Stage 1）：
   - 任一 `script-src` 拦截导致核心页面不可用；
   - 违规率（条/千 PV）> report-only 基线 2 倍，或出现未分诊的新 `violatedDirective` 类别。
4. **Mode B（可选，严禁双开）**：仅在明确需要 Nginx 边缘兜底且确认上游输出新鲜 `X-Home-Cache: MISS` + enforce hash CSP 时，才经审批把 `$navhub_edge_microcache_enabled` 置 `1`、`nginx -t && nginx -s reload` 并复验 `X-Edge-Cache: MISS → HIT` 与安全头单次输出。

## 5. 回滚命令（分钟级）

1. **回退到 Stage 1（观察档）**：重新设置 `NAVHUB_CSP_REPORT_ONLY=1` 并重启 `web`。
2. **彻底关闭应用层微缓存（回落 per-request nonce）**：设置 `NAVHUB_HOME_MICRO_CACHE=0` 并重启 `web`。
3. **回退 Nginx 片段**：恢复备份的 `nginx.conf` / 站点配置并执行：
   ```bash
   nginx -t && nginx -s reload && rm -rf /www/server/nginx/proxy_cache/navhub/*
   ```

## 6. 残余风险签收提示

- hash 模式防 DOM 型注入完整有效，但若 SSR 渲染期被注入伪装合法 `self.__next_f.push([` 或 `$R[CBVM](` 前缀且不含 `<script` 的内联脚本，填充期 hash 会一并放行（弱于 per-request nonce）；`style-src` / `style-src-elem` / `style-src-attr` 仍含 `'unsafe-inline'`。
- 启用 `GA_ID` 前必须同步完成 `layout.tsx:246` 内联初始化脚本抽离与 hash 白名单登记，并在 Stage 1 重新观察确认零拦截。
