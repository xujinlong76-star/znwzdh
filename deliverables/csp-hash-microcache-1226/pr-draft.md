# PR 草稿：feat(web): CSP hash 档 + 首页 15 秒微缓存 + 四旅程真栈补证工具与 CI 工作流

> 状态：**已基于 `github/main@89062e1ee`（含 `#1854` 方案 B2）干净 rebase 收口，剔除 `docs/docs-index.json` 与 `docs/metrics.json`（`B2_CHECK_EXIT=0`），已清零 CodeQL #378 / 棘轮 +1 行 / fullscan 2 条写侧命中；未合并、未部署（停等独立审核）**
> 分支：`feat/csp-hash-microcache-1226` → `main`（PR [#1710](https://github.com/xujinlong76-star/znwzdh/pull/1710)）
> 红线：不合并、不部署、不改服务器现网 Nginx 配置（仅交仓库内模板与落位/回滚说明）。

## 变更摘要

为匿名零 Cookie/身份头的 GET/HEAD `/` 引入进程内 15 秒微缓存与填充期精确 `sha256` hash CSP（无 `'unsafe-inline'`、无 `'strict-dynamic'`），避免 2 核 2G 小机在分面机器人洪峰下每请求重渲染首页导致降级与 TTFB 飙升；同时把非敏感 query 合并至规范 `/` 槽位、保留个性化请求 per-request nonce 零串旁路、落地降级页拒缓存与 `unavailable` 全集 60s 熔断。本次返修补齐四旅程真栈探针（新增 `--expect-degraded`、真实 `identity/gzip/br` 载荷与 `HIT` 延迟采样、内联脚本 sha256 逐段审计及未命中前缀采样、`--dump-headers`、`--screenshot-dir`，并清零 CodeQL `#374` 移除 `--out`/`writeFileSync` 统一走 stdout 重定向）以及手动触发的 Linux CI 真栈补证工作流 `.github/workflows/csp-microcache-live-verify.yml`。

## 变更类型

- [x] `feat` 新功能
- [x] `fix` 缺陷修复
- [x] `perf` 性能
- [x] `test` 只改测试
- [x] `docs` 只改文档
- [x] `build` / `ci` 构建与流水线

## 影响域

- [x] `apps/web-overlay`（前端事实源；含 `src/lib/dev-sw-cleanup-script.ts`、`src/app/layout.tsx`、`src/lib/home-micro-cache.ts`、`src/proxy.ts`、`test/home-micro-cache-1226.test.ts`）
- [x] `scripts/`（`probe-home-microcache.mjs`、`probe-home-microcache.test.mjs`、`check-csp-microcache-inprocess.mjs`、`check-csp-browser-route-guard.mjs`）
- [x] `.github/workflows/csp-microcache-live-verify.yml`（支持 `push: feat/csp-hash-microcache-*`、`pull_request` 受限路径与 `workflow_dispatch`，合并前可真跑；已修复子 shell `exec`、独立端口 `3000/3001/3002` 与 `wait_http` 非 5xx/存活判定）
- [x] `deploy/nginx/58q8-home-microcache-{http,location}.conf`（仓库内 15s 首页微缓存模板：20s `proxy_cache_lock`、`use_stale`、`background_update`、同源 bypass/no-cache 护栏，不改现网）
- [x] `docs/CSP-ROLLOUT.md`、`docs/DEPLOYMENT-RUNBOOK.md`、`deliverables/csp-hash-microcache-1226/pr-draft.md`、`deliverables/csp-hash-microcache-1226/live-verify-51924881484/`、`deliverables/csp-hash-microcache-1226/live-verify-52135473918/`
- [ ] `GLOBAL_FILES`（未改动）

## 实跑验证证据（2026-12-26，Windows 隔离 worktree）

- [x] 零回环守卫全绿：`node scripts/check-csp-microcache-inprocess.mjs --browser --json` → exit `0`（`PASS`）
- [x] 探针先红后绿 + CI 门禁回归：`pnpm exec vitest run scripts/probe-home-microcache.test.mjs scripts/check-ci-gate.test.ts` → 红灯 `5 failed | 2 passed (7)` → 绿灯 `2 passed (2)` / `37 passed (37)`
- [x] 探针反向变异（仓外临时目录）：`MUTATIONS_CAUGHT=3/3`（`accept-HIT-in-degraded` / `drop-missing-hash` / `drop-mutex-throw`）
- [x] 核心 CSP/微缓存单测：`pnpm exec vitest run apps/web/test/home-micro-cache-1226.test.ts apps/web/test/home-degraded-banner-guard.test.ts apps/web/test/csp-policy.test.ts` → `3 passed (3)` / `29 passed (29)`
- [x] 前端类型检查：`node scripts/check-frontend-typecheck.mjs` → exit `0`（错误 `0` 个）
- [x] 完整真栈 HTTP 四旅程日志 / 真实 `next build` payload / 1920 与 390 首页截图：**已全绿取证并入仓**（Actions run `51924881484`，`887eff088`，详见 `deliverables/csp-hash-microcache-1226/live-verify-51924881484/`）。
- [x] **最新合流 `1ef2bcecb` + Nginx 真机补证（run `52135473918` / `52135479596`，`7aa156d70`）**：`A_healthy_bypass=0 B_unavailable=0 C_degraded=0 NGINX_live=0`（`nginx -t` 成功、`NGINX_LIVE_PASS`、`DIRECT MISS→HIT`、`NGINX MISS→HIT→coalesced HIT→Cookie BYPASS(nonce)→16s STALE→+1s HIT`、降级 `MISS→MISS` 绝不 `HIT`），详见 `deliverables/csp-hash-microcache-1226/live-verify-52135473918/`。
- [x] Nginx 守卫先红后绿：`scripts/nginx-home-microcache-config.test.mjs` 红灯 `2 failed (2)` → 绿灯 `2 passed (2)`（含 6 项反向变异全抓）；其余 8 个 CSP 套件 `94 passed (94)`。
- [x] 官方 `pnpm run typecheck`：`[typecheck] 通过：6 个包（72.4s，TypeScript 7.1.2 native）`；`frontend-typecheck`：`错误 0 个`（含 `7aa156d70` pre-push 物化 HEAD 校验）。
- [ ] PR 主 CI 终局（建 PR 后盯全绿，不合并）
- [ ] PG 相关用例：不涉及

```text
[probe-home-microcache] self-test PASS
{"status":"INCONCLUSIVE","reason":"回环/目标不可达 (ECONNREFUSED)","baseUrl":"http://127.0.0.1:3000"}
Test Files  2 passed (2) / Tests  37 passed (37)   # probe-home-microcache.test.mjs + check-ci-gate.test.ts
Test Files  3 passed (3) / Tests  29 passed (29)   # home-micro-cache-1226 + degraded-banner-guard + csp-policy
MUTATIONS_CAUGHT=3/3
[frontend-typecheck] 前端 tsc 通过：错误 0 个（阈值 0）
check-csp-microcache-inprocess.mjs --browser --json -> status: PASS (exit 0)
```

## 返修闭环与三 Phase 真栈全绿证据（run `51924881484`，2026-12-26）

1. **run `51916940244`（`4ecde35bb`）artifact 逐段定性**：解压 `csp-microcache-live-evidence.zip`（SHA-256 `fa5f950d082fb6a8afe31556e455f0ff23dffc47e8a8e6063d2ac6764da85cb5`）确认 `web-phase-a.log` 实报 `unknown=1`（此前 7 段 `self.__next_s`、2 段 React 流式引导、3 段 `self.__next_f` 均已覆盖）；唯一未命中段为 Next.js 16 Turbopack 的 `(globalThis["TURBOPACK"] || (globalThis["TURBOPACK"] = [])).push({"otherChunks":[...]})`。此外发现工作流子 shell 未 `exec` 导致 Phase B/C 撞 `EADDRINUSE` 误打 Phase A 残留进程，且 CI `pnpm seed`（1,649 站）健康首页 446KB 低于生产默认 550KB。
2. **首轮返修（`85af6bfcc` → run `51923120827`）**：新增 `isValidTurbopackChunkPush()` 与 `isValidNextFlightScript()` 严格 JSON 校验（拒绝数组模块工厂/任意 JS 拼接/尾随语句/越界路径/未知 tuple）；对齐 Phase C 降级信号优先于软熔断（显式 `degraded-catalog`/`degraded-banner` + 软熔断时拒缓存并强制回落 per-request nonce CSP，绝不开 60s 熔断误拦恢复；硬故障仍熔断）；工作流改 `exec node` + 独立端口 `3000/3001/3002` + `wait_http` 非 5xx/存活判定 + `DB_PATH` 移出 artifact + CI `NAVHUB_HOME_MIN_BYTES=300000`；探针加 `--expect-circuit-reason csp-too-large` 与大小写无关 `hasVaryToken`。run `51923120827` 达成 `inlineAudit: missingHashes=[]`、Phase B 真 `csp-too-large` exit `0`、Phase C 真 `BYPASS-degraded-catalog` exit `0`，并抓出真实 Chromium 下 2 条延迟脚本拦截：`dev-sw-cache-cleanup`（`afterInteractive`）与 `baidu-auto-push`（`lazyOnload`）。
3. **二轮返修（`887eff088` → run `51924881484` 全绿）**：抽取 `DEV_SW_CACHE_CLEANUP_SCRIPT` 至 `apps/web-overlay/src/lib/dev-sw-cleanup-script.ts`（与 `baidu-auto-push.ts` 同构，零静态抄 hash），在 `home-micro-cache.ts` 拼接已校验 `[1, string]` flight 分片并按实际命中动态实算 `sha256` 放行。
   - **run `51924881484`**：`Success`（`3m 2s`），`SEED_EXIT=0`、`A_healthy_bypass=0 B_unavailable=0 C_degraded=0`，step 12 跳过；
   - **Phase A**：`MISS → HIT`、`HEAD` 空体、`coalesced`、Cookie/Auth/敏感 query 旁路独立 nonce、`/sites` 伪造头剥离、`inlineAudit: { totalInline: 15, execInlineCount: 13, ldJsonCount: 2, ldJsonInvalid: 0, missingHashes: [], ldJsonLeakedIntoCsp: [] }`、`payloadMetrics: { identityBytes: 441116, gzipBytes: 86906, brBytes: 42339, cspHeaderBytes: 1980, wireContentEncoding: "gzip" }`（`local-recompressed`）、10 次 `HIT` `min=4.066 / p50=5.342 / p95=8.076 / mean=5.743 ms`、双视口截图 `home-1920.png` & `home-390.png` 均 `200 / HIT / hash / 0 consoleError / 0 cspViolation / overflow=false`；
   - **Phase B**：真触发 `BYPASS-csp-too-large` → `BYPASS-circuit-open`（`circuit=open`, `reason=csp-too-large`）；
   - **Phase C**：连续两次 `BYPASS-degraded-catalog`（`circuit=closed`, `Vary: Cookie, Authorization, RSC, Next-Router-State-Tree, Accept-Language, Accept-Encoding`）；
   - **证据目录**：`deliverables/csp-hash-microcache-1226/live-verify-51924881484/`（artifact ID `17903476313`，`sha256:d3caa1ddca421d8ddbbabca9784c37005e7e7ac3da26a6ca86f88554e0908807`）。
4. **行号核实**：经核 `vitest.config.ts` 共 `175` 行（`github/main` `172` 行），第 `92` 行确为 `"scripts/**/*.test.mjs",`（`179` 超出文件行数上限），已确认保持 `vitest.config.ts:92` 不改。
5. **`Vary` 口径说明**：直出响应（`MISS`/`HIT`/`HEAD`/`coalesced`/`BYPASS-degraded-catalog`）完整保留 `Cookie, Authorization, RSC, Next-Router-State-Tree, Accept-Language, Accept-Encoding`；`NextResponse.next()` 旁路（`cookie-*`/`auth`/`sensitive-query`/`forged-headers-sites`）经 Next 16.5.3 `invokeRender` 管线后 `Vary` 被框架写为 `rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch, Accept-Encoding`，但 `Cache-Control: private, no-store, max-age=0, must-revalidate` 均完整保留，防共享缓存串话。

## 静态审计与真实复现历史（run `51906443923`，2026-12-26）

- 已通过本地 `next build --webpack` + 进程内 Fastify 6,760 站快照 + 真实 `x-csp-mode: hash` `/` 内部填充复现 `unknown-inline-script`（`unknown=9`，`CAPTURED_BYTES=960579`，`COLD_FILL_MS=2429.1`，`hasNonce=0`）：
  - 7 段 `(self.__next_s=self.__next_s||[]).push([0,{"children":"...","id":"<prepaint-id>"}])`（Next 16 `beforeInteractive` 封装）；
  - 1 段 `requestAnimationFrame(function(){$RT=performance.now()});`；
  - 1 段 `$RB=[];$RV=function(a){...};\n$RC=function(a,b){...};$RC("B:0","S:0")`。
- 已在 `apps/web-overlay/src/lib/home-micro-cache.ts` 做密码学严格最小修复：`self.__next_s` 仅解包双键 `{ children, id }` 且实算 `sha256(children)` 必须命中 `PREPAINT_SCRIPT_HASHES`；`$RT` 与 `$RB=[];$RV=;$RC` 采用逐字精确匹配 + 受限 `$RC("X:n","Y:n")` 尾部；伪造样本全部拒绝。
- 对真实 `real-hash-home.html` 复核达成 `totalInline=14` / `execInline=12` / `ldJson=2` / `hasNonce=0` / `unknown=0`（`local-recompressed` 口径：`identity=960,579 B`、`gzip6=239,869 B`、`brQ5=115,008 B`）。
- `.github/workflows/csp-microcache-live-verify.yml` 新增 `if: failure()` 诊断摘要步（不打印 secrets）；待推送重跑 Actions 验证三阶段真绿并回收 `csp-microcache-live-evidence`。

## 真栈补证执行方式（Linux runner / GitHub Actions）

1. 推送 `feat/csp-hash-microcache-1226` 分支（`push: branches: ['feat/csp-hash-microcache-*']`）或在 PR 命中受限路径时自动触发 `csp-microcache-live-verify`；亦可手动 Run workflow。
2. 工作流串行执行：
   - Phase A（健康中枢）：匿名 `MISS → HIT`、`coalesced`、`HEAD` 空体、Cookie/Auth/敏感 query 旁路、`/sites` 伪造头剥离、真实 `identity/gzip/br`（**本地重压缩口径**：`node:zlib` 对解码后响应体压缩，非 wire `Content-Encoding` 字节）与 `HIT` 延迟分位、`home-1920.png` / `home-390.png` 截图（断言 `x-home-cache` 为 `HIT`/`MISS`、`private, no-store` 且 CSP 为 hash 档）；
   - Phase B（健康中枢 + 超 8192B `NAVHUB_CSP_REPORT_URI`）：真实触发 `csp-too-large` → `circuit-open` → `BYPASS-circuit-open`；
   - Phase C（不可达中枢 `http://127.0.0.1:1` + 清 `.next/cache`）：连续两次降级 `BYPASS-*`（绝不入缓存）。
3. 探针单测 CI 覆盖确认：`vitest.config.ts:92` 已 `include: ["scripts/**/*.test.mjs"]`，`.github/workflows/ci.yml:240` 运行 `pnpm test --shard=${{ matrix.shard }}/3`，故 `scripts/probe-home-microcache.test.mjs` 已被主 CI 自动覆盖。
4. 下载 artifact `csp-microcache-live-evidence`（`if: always()`，保留 14 天），将实跑 JSON 日志与 `home-1920.png` / `home-390.png` 入仓并补跑 PR 检查后再转 Ready。

## 本仓特别字段（6 项必答）

1. **是否改动 `GLOBAL_FILES`？** 否
2. **是否含仅 CI 验证的 PG 用例？** 否
3. **overlay 是否双镜像同步？** 是（本次返修涉及的 11 个分支文件 SHA-256 逐一 `SAME`；既有 3 处合入前漂移 `next.config.js`、`app/page.tsx`、`lib/storage-adapter.ts` 已在 `docs/CSP-ROLLOUT.md` §8.1 登记，未顺手改动）
4. **是否跳过 pre-commit？** 否（待提交回执核实）
5. **暂存区是否已核对无他人文件？** 是（隔离工作树 `wt-csp-hash-microcache-1226` 仅含本次 5 个路径，以 `git add -- <exact 5 paths>` 定点暂存，且与 `int11` / `A6` 零文件重叠）
6. **新增 overlay 目录是否已登记 `@source`？** 不涉及（未新增 overlay 目录）

追加两项：

7. **是否含双方言 SQL？** 否
8. **新增测试的层级与实测成本？** 探针单测 L1 ×5（`probe-home-microcache.test.mjs` 7 用例总计 `2.10s`）+ 现有零回环守卫 `check-csp-microcache-inprocess.mjs --browser` 总计 `40.1s`（含真实 Chromium `page.route`）。

## 风险与回滚

- **风险等级**：高（涉及首页渲染路径与 CSP 响应头；须完成真栈四旅程 + 截图 + PR CI 全绿后走上线评审）
- **回滚方式**：运行时设 `NAVHUB_HOME_MICRO_CACHE=0` 即刻关闭微缓存并全量回落 per-request nonce 路线（不改 `Cache-Control` / `Vary`）；代码层直接 revert 本 PR 即可。
- **迁移**：无

## 审查者核对

- [x] 读过 diff 全文，确认 `NEXT_STREAM_HELPER_RE` / Turbopack push / `__next_f` / 延迟脚本在真栈 Next 16.5.3（run `51924881484`）下无误伤且伪造样本全拒
- [x] 已回收 Linux CI artifact `csp-microcache-live-evidence`（run `51924881484`，入仓 `deliverables/csp-hash-microcache-1226/live-verify-51924881484/`）
- [x] 确认未修改 `int11` / `A4` 文件
- [ ] 确认 `security-headers.test.ts:317` 仅因 `apps/web/next.config.js` 既有漂移所致（`vendor-web.mjs` 对齐后通过）
- [ ] 残余风险知情签收：若启用 `GA_ID`（根布局 `layout.tsx:297` 实读 `process.env.GA_ID`，非 `NEXT_PUBLIC_GA_ID`），启用前须复核并将 `google-analytics` `afterInteractive` 脚本纳入 `DEFERRED_LAYOUT_SCRIPTS` 动态哈希；同时确认已知 `Vary` 在 `NextResponse.next()` 旁路下由 Next 16.5.3 管线覆写（靠 `Cache-Control: private, no-store` 兜底）

## 2026-12-29 收口补强证据（Muse 审计 8 项逐条闭环，基于 `68674b4f3` 最小收口，零搜索/详情页重叠）

1. **单层互斥微缓存（审计 #1）**：`deploy/nginx/58q8-home-microcache-http.conf` 默认 `$navhub_edge_microcache_enabled=0`（`$navhub_home_edge_disabled=1` 接入 `proxy_cache_bypass` 与 `proxy_no_cache`），默认只保留应用层 15s 微缓存（防 15s+15s≈30s 叠加陈旧）；`navhub_home_x_cache_uncacheable` 仅放行新鲜 `"MISS"`（禁用 `"HIT" 0;`）。
2. **#1691 2GiB 容量账（审计 #2）**：PR #1691（`fb2d749c2`）已在分支祖先链中；真实 `apps/api` RSS 量测（副本 `179.06 MB` 主库 + `50.24 MB` WAL，3×9 热接口，Windows WorkingSet）：小档 `#1691`（`heap=320m / cache=16MB / mmap=64MB`）冷 WAL 峰值 `334.3 MB`、热态峰值 `263.6 MB`（距 `mem_limit: 640m` 余量 `305.7–376.4 MB`）；默认档（`cache=64MB / mmap=256MB`）热态峰值 `283.6 MB`。完整 2GiB 容量账与服务器手工步见 `docs/CSP-ROLLOUT.md` §8.6。
3. **降级页阈值校准与全判据默认生效（审计 #3）**：`HOME_MICRO_CACHE_MIN_BYTES` 由 `550_000` 上调至 **`650_000`**（高于生产降级页 601KB）；`HOME_MICRO_CACHE_MIN_SITE_COUNT = 1_000` 默认启用且缺数 fail-closed（注：`extractSiteCountSignal()` 对 flight 内全部 `totalCount` **求和**；2026-12-30 实测生产 `www.58q8.com` 981,664 B 含 612 处 `totalCount`、求和为 **`34,852`**，1,649 站种子库之和约 `3,298`，故建议 `.env` 配 `NAVHUB_HOME_MIN_SITE_COUNT=10000`，非笔误）；`HOME_DEGRADED_BANNER_MARKERS` 统一 4 条降级特征串；`175/1018` 兜底组合（`fallback-count-pair`）默认拒缓存、健康 `180/1294` 放行；登录态/个性化全量旁路不进共享缓存。
4. **安全头去重 + report-only 先行 + HSTS 保留 + `nginx -t` + 残余 XSS 风险明示（审计 #6）**：`proxy_hide_header X-Content-Type-Options / Referrer-Policy / Strict-Transport-Security` + `map $scheme $navhub_home_hsts_header`（HTTP 省略、HTTPS 单次输出），零重复 `Content-Security-Policy`；Stage 1 `NAVHUB_CSP_REPORT_ONLY=1` 先行（Nginx fail-closed 不缓存未 enforce 响应）→ Stage 2 enforce；明确明示 hash 模式 SSR 注入残余 XSS 风险与 `GA_ID`（非 `NEXT_PUBLIC_GA_ID`）说明。
5. **workflow PR 路径分类补全（审计 #7）**：`.github/workflows/csp-microcache-live-verify.yml` 的 `pull_request.paths` 按 4 类补全（含 `deploy/nginx/**`、`scripts/nginx-home-microcache-config.test.mjs`、`docker/docker-compose.yml`、`scripts/prod-memory-budget.test.mjs`），真机验 Mode B（`3080`）+ Mode A 默认 `BYPASS` + 11 安全头零重复 + Linux `/proc/<pid>/status` RSS。
6. **合并最新 `main` 与 CI 归因（审计 #4/#5）**：合流最新 `github/main` 后重跑定向测试与真栈四旅程，新 head SHA 与 CI 红项逐项归因（分支引入 vs 存量）见交付回执与 PR 评论。
7. **台账如实登记（审计 #8）**：`CHANGELOG.md` 已标注「未合并、未部署，待独立审核」（`58q8-开发进度总表.md` 在仓内未检出，标未证实）。
- **慢窗口对比与边界**：应用进程内 `HIT` `p50=3.275ms`（真栈 run `52135473918` 10 次 `HIT` `p50=5.911ms`、`p95=8.515ms`、冷 `MISS=621.953ms`），对照生产慢窗口首页 TTFB 最高 `45.86s`；生产未部署，真实 Linux `docker stats`/`MemAvailable`/`Swap`/`OOMKilled` 需落位后 24h 回读确认。

## 待回填台账草稿行（未直接修改主树未跟踪台账）

- `58q8-开发进度总表.md` 建议行：`| 2026-12-26 | CSP hash微缓存返修与三Phase真栈补证 | feat/csp-hash-microcache-1226 | DONE（待主CI终局审核） | run 51924881484 A/B/C全0、missingHashes=[]、1920&390 HIT+hash+0 CSP违例并入仓deliverables |`
- `CHANGELOG.md` 建议行：`- fix(csp): 严格校验Turbopack push与__next_f载荷、按flight命中动态实算dev-sw/baidu延迟脚本sha256、对齐Phase C降级优先级并完成run 51924881484三Phase真栈全绿入仓`
