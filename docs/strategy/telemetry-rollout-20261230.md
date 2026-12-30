# 量测落地审计与 William 一键配置清单（2026-12-30，核心列车 3/3）

## 1. GA4 `gtag` 埋点与 env 生效路径核验（零读/零写密钥值）

### 线上实测快照（2026-12-30，只读抓取公开 HTML）

| 站点 | HTTP | 字节数 | CSP | 放行 GA 域名 | `csp-nonce` meta | `gtag.js` / `config` / `preconnect` |
|---|---|---|---|---|---|---|
| `https://www.58q8.com/` | `200` | `859,771` | `enforce` | `script-src` 与 `connect-src` 已放行 | 有 | **无（生产未配 `GA_ID`）** |
| `https://www.shanyanghu.com/` | `200` | `194,559` | `none` | 无 CSP 头 | 无 | 无（独立/旧宿主页面形态） |

### 源码与部署链路核验（`github/main@89062e1ee` → 本 PR）

- `apps/web-overlay/src/app/layout.tsx`：读取 `process.env.GA_ID`，经 `resolveGaId`（本 PR 补 `.trim()` 并保持 `^G-[A-Z0-9]+$` 白名单防 XSS）校验后，仅在合法时渲染 `preconnect` + `<Script nonce={nonce} src="https://www.googletagmanager.com/gtag/js?id=...">` + `buildGtagConfigScript` 初始化片段。
- `apps/web-overlay/src/lib/csp-policy.ts` 与 `apps/web-overlay/next.config.js`：**无条件**放行 `script-src https://www.googletagmanager.com` 及 `connect-src https://www.googletagmanager.com https://www.google-analytics.com https://region1.google-analytics.com`。
- **缺口修复**：`github/main@89062e1ee` 的 `docker/Dockerfile.web` 与 `docker/docker-compose.yml` `web.build.args` 缺失 `GA_ID`（仅 `web.environment` 运行时透传）。默认 nonce 档下 `layout.tsx` 调用 `await connection()` 走动态渲染，运行时 env 重启即生效；若切换非 nonce 档（`NAVHUB_CSP_NONCE=0`），静态页在 `next build` 期固化，缺失 `build.args.GA_ID` 会静默失效。本 PR 已补齐 `ARG GA_ID=` 与 `build.args.GA_ID`。

### William 侧一步配置清单（不进仓库、不贴进聊天）

1. 在 GA4 控制台新建/复用 Web 媒体资源，取得衡量 ID（形态：`G-XXXXXXXXXX`，大写字母数字）。
2. SSH 登录生产机（`/www/wwwroot/www.58q8.com`），在部署 `.env` 写入 `GA_ID=G-XXXXXXXXXX`（可选：同文件可设 `NAVHUB_SEARCH_TELEMETRY_SALT=<随机长串>` 作为搜索日盐 UV 独立密钥，留空自动回退 `NAVHUB_IDENTITY_SECRET` 或进程级随机值）。
3. **默认 nonce 档生效（无需重构建）**：
   ```bash
   cd /www/wwwroot/www.58q8.com && docker compose up -d --force-recreate --no-deps web
   ```
   若显式设过 `NAVHUB_CSP_NONCE=0`，则需先带 `GA_ID` 重建 web 镜像再重启容器。
4. 验收（两条命令即可）：
   - `curl -sS https://www.58q8.com/ | grep -oE 'googletagmanager\.com/gtag/js\?id=G-[A-Z0-9]+'` 应命中一致的衡量 ID；
   - 打开 GA4 实时报表（Realtime）确认收到 `page_view`，且浏览器控制台 0 条 CSP 拦截。
5. 注：`www.shanyanghu.com` 当前响应无 Next `csp-nonce` 头（独立宿主形态），如需同样挂载 GA4 需在其对应站点层单独配置。

## 2. 80 条搜索金标集与周跑脚本

- 金标集：`scripts/fixtures/search-golden-80.json`（80 条不重复真实意图，全部预期 `host`/`title` 经 `apps/web-overlay/src/navsphere/content/navigation.json` 程序化核验存在，零编造）。
- 周跑脚本：`scripts/run-search-golden-weekly.mjs` + `scripts/lib/search-golden-eval.mjs`
  - 离线确定性实跑：`node scripts/run-search-golden-weekly.mjs --from-content --k 10`（或 `--db data/navhub.db` 拷副本只读运行）
  - 线上只读探测：`node scripts/run-search-golden-weekly.mjs --base-url https://www.58q8.com --k 10`（强制 `record=0&nocorrect=1`，零污染热榜/量测）
- 定时工作流：`.github/workflows/search-golden-weekly.yml`（每周三 04:17 UTC 归档 JSON report artifact，不入 `ci-passed.needs`）。

### 首期离线实测基线（2026-12-30，`--from-content`，1,649 真实站点，关语义/关纠错/关个性化）

| 指标 | 实测值 |
|---|---|
| Top1 命中率 | `58/80 (72.50%)` |
| Top3 命中率 | `64/80 (80.00%)` |
| Top10 命中率 | `71/80 (88.75%)` |
| 零结果率 | `2/80 (2.50%)` |
| MRR@10 | `0.7755` |

分桶：`brand_en` (16) Top1/Top3 `100%/100%`；`brand_zh` (16) `100%/100%`；`pinyin` (12) `83.33%/91.67%`（Zero `8.33%`，`bilbili` 关纠错为空）；`category_task` (16) `43.75%/68.75%`；`description_longtail` (12) `25.00%/25.00%`；`alias_variant` (8) `75.00%/87.50%`（Zero `12.50%`，`B站` 缺别名映射）。后续可据此优先治理别名（`B站 → 哔哩哔哩`）与任务/长尾排序权重（另单推进，不混入本 PR）。

## 3. 轻量搜索量测端点（日盐哈希 UV、不存 IP 明细）

- 核心模块：`apps/api/src/search-telemetry.ts`（零 DB 迁移，复用既有 `events` 表 `meta` 字段）
- 隐私与安全契约：
  - 日盐：`HMAC-SHA256(baseSecret, "navhub:search-uv-salt:v1:" + YYYY-MM-DD)`（UTC 日桶轮换；`baseSecret` 优先 `NAVHUB_SEARCH_TELEMETRY_SALT`，其次 `NAVHUB_IDENTITY_SECRET`，最后进程级 CSPRNG 随机值，绝无硬编码盐）。
  - UV 哈希：24 位小写十六进制截断 HMAC；`req.ip` 仅在调用栈内参与一次同步 HMAC 后丢弃，**不落库、不入日志、不出响应**；关闭遥测（`telemetryEnabled=false`）的用户不计算也不写入 `uvHash`。
  - 聚合读端点：`GET /api/telemetry/search/summary?days=7&limit=20`（`scope: "read"`，60 次/分钟，返回总量、零结果量、零结果率、`daily-sum` 口径 UV、分日曲线、Top 零结果词与 Top 搜索词；响应恒含 `privacy: { uvMethod, uvScope, storesIp: false, exposesHashes: false, exposesIdentity: false }`）。
