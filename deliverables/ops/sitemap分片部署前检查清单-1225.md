# sitemap 分片部署前只读检查清单 + NAVHUB_SITE_URL 核查（#W904）

- 分支/基准：`chore/dsh-sitemap-precheck-1225`，基 `github/main 898b606c44315106f16eafa3007243bb60aba5d5`
- 性质：**纯只读核查，不部署、不改生产配置、不触发 CI 写操作**。全部检查为匿名 GET / 本地离线 XML 样本；脚本不打印任何密钥或 URL 凭证。
- 依据：W841/W849/W892 转述的「69 loc / 500 降级」口径 + main `898b606c` 源码实证（下方逐项行号）。

## 1. 源码依据（分片/降级机制）

| 机制 | 文件:行号 | 事实 |
|---|---|---|
| 分片上限 | `apps/web-overlay/src/lib/seo/sitemap-shards.ts:21` | `MAX_SHARD_ENTRIES = 1000`；族 `core` / `sites-{rootSlug}` / `taxonomy` / `plugins`（`sitemap-server.ts:209-240`） |
| 片名规则 | `sitemap-shards.ts:29-35`、`src/app/sitemap/[shard]/route.ts:17` | 仅小写字母/数字/连字符，`^[a-z0-9][a-z0-9-]*\.xml$`；非法片名 404 |
| index 路由 | `src/app/sitemap.xml/route.ts:12-42` | origin 只认 `configuredSiteOrigin()`（即 `NAVHUB_SITE_URL`），缺配置回 **503**；取数失败回 **503 + retry-after:300**，不缓存不完整 index；成功 `s-maxage=300` |
| 子片路由 | `src/app/sitemap/[shard]/route.ts:12-65` | 未知片 404；`core`/`taxonomy` `s-maxage=300`，其余 `3600` |
| 站点口径 | `src/lib/seo/sitemap-server.ts:122-158` | `/api/sites?status=active&limit=1000&view=sitemap`，每批 4 路、最多 20 页；任一页失败返回 `null` → 运行期抛错回 503 |
| 18s deadline + last-good | `src/lib/seo/sitemap-deadline.ts:22,31,66-76`、`sitemap-server.ts:248-269` | 整份生成 18s 截止；超时/抛错先回进程内 last-good 快照 200，无旧快照才 503 |
| 构建期静态占位 | `sitemap-server.ts:179-186` | `sites === null` 且 `NEXT_PHASE=phase-production-build` 时仅产 `core` 静态占位（~69 loc 级降级特征）；运行期禁止用此快照覆盖好版本 |
| 分类/标签门槛 | `sitemap-server.ts:224-231` | `MIN_SITES_FOR_TAG_INDEX` / `MIN_SITES_FOR_CATEGORY_INDEX`，分类根用 `descendantSiteCounts` 聚合 |
| 生产域名口径 | `AGENTS.md` / `docs/DEPLOYMENT-RUNBOOK.md` | `www.58q8.com` 为主域，apex `58q8.com` 永久 301→www |

## 2. 部署前只读检查清单（阈值与判定）

| # | 检查项 | 通过条件 | 降级/失败判定 | 默认阈值 |
|---|---|---|---|---|
| 1 | `NAVHUB_SITE_URL` 口径 | 纯 origin、`https://www.58q8.com`、无路径/query/hash/凭证 | 含 `@` userinfo/token 直接 FAIL（脱敏报出）；非 www 主域告警 | 严格纯 origin |
| 2 | apex 301 → www 200 | `GET https://58q8.com/?sitemap-precheck=1` 返回 301/308 且 Location host=`www.58q8.com`；首页 200 | 非 301/308 或跳错 host → FAIL | 301/308 |
| 3 | robots.txt | 200 且声明 `${base}/sitemap.xml` 与 `/videos/sitemap.xml` 同源 | 缺声明 warn；异 host FAIL | 2 条 Sitemap |
| 4 | `/sitemap.xml` HTTP 与形态 | 200、非空、`<sitemapindex>` | **500/0B**（旧单文件冷生成失败）、**503**（origin 缺失/取数失败刻意不缓存）、**`<urlset>` 单文件**（旧版未切片或 69 loc 静态占位回退）→ **DEGRADED，不得推进部署** | HTTP 200 + sitemapindex |
| 5 | 分片数量 | index `<loc>` ≥ 2 个 | ≤1 片（构建期静态占位）→ DEGRADED | `--min-shards=2` |
| 6 | 片名与 host | 全部同 `base.host`、片名 `^[a-z0-9][a-z0-9-]*\.xml$`、无重复 | 异 host / 非法片名 / 重复 → FAIL | 0 例外 |
| 7 | 单片上上限 | 每个子片 `<url>` ≤ 1000 | 超 1000 → FAIL（破 `MAX_SHARD_ENTRIES`） | 1000 |
| 8 | 总 loc 下限 | 去重后总 loc ≥ 100 且 > 69 | ≤69 → DEGRADED（静态占位/空库特征） | `--min-loc=100`、`--degraded-loc-threshold=69` |
| 9 | 分片族覆盖 | 同时存在 `core`、`taxonomy`、`sites-*` | 缺族（仅 `core` 占位）→ DEGRADED | 3 族齐全 |
| 10 | 站点与分类覆盖 | `/site/` ≥ 100 条、`/category/` ≥ 10 条 | 低于下限 → DEGRADED（仅静态页不会覆盖详情/分类） | `--min-site-locs=100`、`--min-category-locs=10` |
| 11 | 子片可达性 | 所有 index 子片 200 + `<urlset>` | 任一 500/503/404/0B → DEGRADED | 0 失败片 |

**降级回退判定规则**：
- 部署前检查出现任何 `DEGRADED` 或 `FAIL` → **停止部署推进**，先核对 `NAVHUB_SITE_URL`、中枢 `/api/health` 与 regen/部署链；`503` 是路由刻意保护（不缓存不完整索引），不可用「重试到绿」掩盖；`500/0B` 与 `69 loc` 均属已知降级态。
- 上线后若进程内 last-good 生效，可能出现「index 200 但内容为旧清单」；判据是 index 子片列表与 `/api/sites?status=active` 计数是否同频（300s 缓存窗口内允许短暂滞后，超 3600s 未刷新属异常）。

## 3. 脚本用法与退出码语义

脚本：`scripts/sitemap-precheck.mjs`（纯 Node 原生，无第三方依赖，只读 GET / 离线文件，脱敏输出）。

```powershell
# 在线只读核查（默认 base=https://www.58q8.com，apex=https://58q8.com）
node scripts/sitemap-precheck.mjs --check
node scripts/sitemap-precheck.mjs --check --base=https://www.58q8.com --min-shards=2 --min-loc=100 --json

# 离线只读样本核查（不发起任何网络请求）
node scripts/sitemap-precheck.mjs --check --offline --index-file=scripts/fixtures/sitemap-precheck/ok-index.xml --shard-dir=scripts/fixtures/sitemap-precheck
node scripts/sitemap-precheck.mjs --check --offline --index-file=scripts/fixtures/sitemap-precheck/degraded-69.xml

# 环境变量口径（等价 --base）
$env:NAVHUB_SITE_URL='https://www.58q8.com'; node scripts/sitemap-precheck.mjs --check
```

| 退出码 | VERDICT | 语义 |
|---|---|---|
| `0` | `PASS` | 全部硬项通过（可带 warn），可按流程进入部署审批 |
| `1` | `DEGRADED` 或 `FAIL` | 500/503/0B、旧单文件、69 loc 静态占位、覆盖不足、破 1000 上限、配置口径不符；**不得推进部署** |
| `2` | `UNKNOWN` | 参数错误、离线样本不可读或网络层不可判定（重试 1 次仍超时），不把网络抖动误判成代码失败 |

所有输出经 `safeText()` 脱敏：URL 中 userinfo/token 一律替换为 `***REDACTED***`；遇到含凭证的 `--base` 只报告「含 userinfo/凭证」，绝不回显原值。

## 4. 只读样本实跑输出（命令 + exit code + 原文）

样本目录：`scripts/fixtures/sitemap-precheck/`（`ok-index.xml` + `core.xml`/`sites-ai-tools.xml`/`taxonomy.xml`/`plugins.xml` 正常 165 loc；`degraded-69.xml` 69 loc 降级 urlset）。以下均为本次实跑（2026-12-25 09:56–10:02 CST）。

### 4.1 在线生产只读样本（200 配置 + 500 降级判定）→ DEGRADED，exit 1

```
$ node scripts/sitemap-precheck.mjs --check --base=https://www.58q8.com
✓ [origin-config] 纯 origin 口径合法（host=www.58q8.com，无路径/query/凭证）
✓ [origin-canonical] 生产规范主域为 www.58q8.com，当前 www.58q8.com
✓ [apex-redirect] apex HTTP 301 → host=www.58q8.com（期望 301/308 → www.58q8.com）
✓ [home-status] 首页 HTTP 200，529057B
✓ [robots-sitemap] robots.txt 200，声明 2 条 Sitemap（主 sitemap 2 条）
✖ [sitemap-index-status] sitemap.xml HTTP 500，0B（500/0B=冷生成失败；503=origin 缺失或取数失败刻意不缓存不完整版）

VERDICT=DEGRADED EXIT=1（fail=0, degraded=1, unknown=0）
ONLINE_EXIT=1
```
独立只读对照（同轮 GET）：`https://58q8.com/` → HTTP 301；`https://www.58q8.com/` → HTTP 200；`https://www.58q8.com/sitemap.xml` → HTTP 500 / 0B；`https://www.58q8.com/sitemap/core.xml` → HTTP 404（分片尚未部署）。即：**NAVHUB_SITE_URL 与 apex 301/www 200 口径正确，但生产 sitemap.xml 仍为旧单文件且处于 500/0B 降级态，分片部署前必须先排除此降级**。

### 4.2 离线正常样本（200/index 判定）→ PASS，exit 0

```
$ node scripts/sitemap-precheck.mjs --check --offline --index-file=...\ok-index.xml --shard-dir=...
✓ [origin-config] 纯 origin 口径合法（host=www.58q8.com，无路径/query/凭证）
✓ [mode] OFFLINE 只读样本（未发起网络请求）
✓ [shard-count] index 子片 4 个（下限 2；≤1 片属构建期静态占位降级）
✓ [shard-host] index 子片同 host=www.58q8.com：异 host 0 条
✓ [shard-name] 片名合规且无重复（非法 0，重复 0）
✓ [shard:core] HTTP 200，733B，10 loc（≤1000），异 host 0
✓ [shard:sites-ai-tools] HTTP 200，8270B，120 loc（≤1000），异 host 0
✓ [shard:taxonomy] HTTP 200，1160B，15 loc（≤1000），异 host 0
✓ [shard:plugins] HTTP 200，1630B，20 loc（≤1000），异 host 0
✓ [loc-total] 去重后总 loc=165（下限 100，降级阈值 ≤69）
✓ [shard-families] core=true taxonomy=true sites-*=true（族数 4；缺族属静态占位降级）
✓ [site-coverage] /site/ 详情 loc=120（下限 100；仅靠静态页会低于此值）
✓ [category-coverage] /category/ 分类 loc=15（下限 10；分类门槛见 MIN_SITES_FOR_CATEGORY_INDEX）
✓ [shard-errors] 失败子片 0 个

VERDICT=PASS EXIT=0（fail=0, degraded=0, unknown=0）
OFFLINE_OK_EXIT=0
```

### 4.3 离线 69 loc 降级样本 → DEGRADED，exit 1

```
$ node scripts/sitemap-precheck.mjs --check --offline --index-file=...\degraded-69.xml
✓ [origin-config] 纯 origin 口径合法（host=www.58q8.com，无路径/query/凭证）
✓ [mode] OFFLINE 只读样本（未发起网络请求）
✖ [sitemap-index-format] 离线样本返回 urlset 单文件（旧版/降级回退，如 69 loc 静态占位），非分片 index

VERDICT=DEGRADED EXIT=1（fail=0, degraded=1, unknown=0）
OFFLINE_DEGRADED_EXIT=1
```

### 4.4 凭证脱敏负例 → FAIL，exit 1（未回显凭证）

```
$ node scripts/sitemap-precheck.mjs --check --base='https://user:***@www.58q8.com'
✖ [origin-config] NAVHUB_SITE_URL/--base 含 userinfo/凭证（已脱敏，禁止写入配置）

VERDICT=FAIL EXIT=1（fail=1, degraded=0, unknown=0）
REDACT_EXIT=1
```

## 5. 部署前执行顺序（只读，不含部署动作）

1. 确认 `NAVHUB_SITE_URL=https://www.58q8.com`（仓库变量/服务端 env 两侧同值，纯 origin、无凭证）。
2. 运行 `node scripts/sitemap-precheck.mjs --check --json`，要求 `VERDICT=PASS` / `EXIT=0`；若为 `DEGRADED`（如本次生产 500/0B）则停止推进并回报总管。
3. 如需复核脚本逻辑不依赖网络，运行 §4.2 / §4.3 两条离线样本命令。
4. 部署审批与执行归总管/持权方；本单未改生产配置、未触发部署/CI 写操作。

## 边界确认

- 只读核查；未改生产配置、未触发部署或 CI 写操作、未合并 main、未碰干净树 `源码镜像-main-1223`（PR #1330）、未手写任何生成物。
- 新增文件仅：本清单、脚本 `scripts/sitemap-precheck.mjs`、离线只读样本 `scripts/fixtures/sitemap-precheck/*.xml`（均在本独立 worktree 分支内）。
