# PR 草稿：feat(web): CSP hash 档 + 首页 15 秒微缓存 + 四旅程真栈补证工具与 CI 工作流

> 状态：**草稿（Draft / 待真栈 Linux CI 补证后转 Ready）**
> 分支：`feat/csp-hash-microcache-1226` → `main`（共同基点 `ca479c8719cf990e0c762f3421f5549592be78c4`）
> 创建入口（本机无 `gh` CLI）：https://github.com/xujinlong76-star/znwzdh/compare/main...feat/csp-hash-microcache-1226?expand=1
> 补证工单要求：不合并、不部署、不强推、不碰 `int11` / `A6` 文件。

## 变更摘要

为匿名零 Cookie/身份头的 GET/HEAD `/` 引入进程内 15 秒微缓存与填充期精确 `sha256` hash CSP（无 `'unsafe-inline'`、无 `'strict-dynamic'`），避免 2 核 2G 小机在分面机器人洪峰下每请求重渲染首页导致降级与 TTFB 飙升；同时把非敏感 query 合并至规范 `/` 槽位、保留个性化请求 per-request nonce 零串旁路、落地降级页拒缓存与 `unavailable` 全集 60s 熔断。本次返修补齐四旅程真栈探针（新增 `--expect-degraded`、真实 `identity/gzip/br` 载荷与 `HIT` 延迟采样、内联脚本 sha256 逐段审计及未命中前缀采样、`--dump-headers`、`--out`、`--screenshot-dir`）以及手动触发的 Linux CI 真栈补证工作流 `.github/workflows/csp-microcache-live-verify.yml`。

## 变更类型

- [x] `feat` 新功能
- [x] `fix` 缺陷修复
- [x] `perf` 性能
- [x] `test` 只改测试
- [x] `docs` 只改文档
- [x] `build` / `ci` 构建与流水线

## 影响域

- [x] `apps/web-overlay`（前端事实源；含 `apps/web/src/components/navigation-content.tsx`、`apps/web/src/lib/github.ts`）
- [x] `scripts/`（`probe-home-microcache.mjs`、`probe-home-microcache.test.mjs`、`check-csp-microcache-inprocess.mjs`、`check-csp-browser-route-guard.mjs`）
- [x] `.github/workflows/csp-microcache-live-verify.yml`（支持 `push: feat/csp-hash-microcache-*`、`pull_request` 受限路径与 `workflow_dispatch`，合并前可真跑）
- [x] `docs/CSP-ROLLOUT.md`、`deliverables/csp-hash-microcache-1226/pr-draft.md`
- [ ] `GLOBAL_FILES`（未改动）

## 实跑验证证据（2026-12-26，Windows 隔离 worktree）

- [x] 零回环守卫全绿：`node scripts/check-csp-microcache-inprocess.mjs --browser --json` → exit `0`（`PASS`）
- [x] 探针先红后绿 + CI 门禁回归：`pnpm exec vitest run scripts/probe-home-microcache.test.mjs scripts/check-ci-gate.test.ts` → 红灯 `5 failed | 2 passed (7)` → 绿灯 `2 passed (2)` / `37 passed (37)`
- [x] 探针反向变异（仓外临时目录）：`MUTATIONS_CAUGHT=3/3`（`accept-HIT-in-degraded` / `drop-missing-hash` / `drop-mutex-throw`）
- [x] 核心 CSP/微缓存单测：`pnpm exec vitest run apps/web/test/home-micro-cache-1226.test.ts apps/web/test/home-degraded-banner-guard.test.ts apps/web/test/csp-policy.test.ts` → `3 passed (3)` / `29 passed (29)`
- [x] 前端类型检查：`node scripts/check-frontend-typecheck.mjs` → exit `0`（错误 `0` 个）
- [ ] 完整真栈 HTTP 四旅程日志 / 真实 `next build` payload / 1920 与 390 首页截图：**本机阻塞未取证**（见下），须在 GitHub Actions `csp-microcache-live-verify` 运行后回收 artifact 入仓。
- [ ] `pnpm verify`（未全量执行：本机 `127.0.0.1` / `::1` 回环监听建连全线 `ETIMEDOUT`、`curl` exit `28`、无 WSL 发行版、无 Docker、无 `gh`）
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

## 静态审计与真实复现修复（Actions run `51906443923`，2026-12-26）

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

- [ ] 读过 diff 全文，确认 `NEXT_STREAM_HELPER_RE` 在真栈 Next 16.5.3 首轮运行后无误伤
- [ ] 已回收 Linux CI artifact `csp-microcache-live-evidence`（四旅程 HTTP 线协议日志 + 真实 payload + `home-1920.png` / `home-390.png`）
- [ ] 确认未修改 `int11` / `A6` 文件及既有 3 处镜像漂移
- [ ] 确认 `security-headers.test.ts:317` 仅因 `apps/web/next.config.js` 既有漂移所致（`vendor-web.mjs` 对齐后通过）
- [ ] 残余风险知情签收：服务端渲染期若被注入伪装 `self.__next_f.push([` 前缀且不含 `<script` 的脚本，hash 档会一并放行（详见 `docs/CSP-ROLLOUT.md` §8）

## 待回填台账草稿行（未直接修改主树未跟踪台账）

- `58q8-开发进度总表.md` 建议行：`| 2026-12-26 | CSP hash微缓存真栈补证返修 | feat/csp-hash-microcache-1226 | BLOCKED（真栈待 Linux CI） | 零回环守卫+探针四旅程升级+workflow_dispatch+PR草稿已推，待 GitHub Actions 回收四旅程日志/真实 payload/1920&390 截图 |`
- `CHANGELOG.md` 建议行：`- test(csp): 升级 probe-home-microcache 四旅程/载荷/内联脚本审计/截图参数并新增手动 Linux CI 真栈补证工作流与 PR 草稿（待 Linux runner 实跑补齐截图与真实载荷）`
