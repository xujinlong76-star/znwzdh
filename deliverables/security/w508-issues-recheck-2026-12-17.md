# W508 · W490 ISSUES 只读复查与优先级确认 + 未读消息核对 · 2026-12-17

> 结论：**PASS（只读复查完成，输出 4 条 ISSUES 现状与优先级；无新增 P0）**。
> 范围：只读复查 + 生产响应头实测；**只写本报告**（`deliverables/security/` 下新文档）。未改任何源码/配置、未碰 `navigation.json`、未碰 W483/W486/W490 已交付文件、未 push、未部署。
> 基线：`github/main` @ `efbe93c27`（worktree `C:/Users/88/Desktop/web/wt-issues-recheck-1217`，分支 `docs/w508-issues-recheck-1217`）。
> 复查时点：2026-12-17 19:40–20:30（Asia/Shanghai）。生产 `/api/health` 实读 `build.sha=b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`、`version=1.5.0`。

---

## 0. 一页结论

| 编号 | 原级别 | 本轮现状 | 严重度是否维持 | 建议 owner |
|---|---|---|---|---|
| I-1 | P1（CI 红，非安全） | **未修复**：`check-env-surface.mjs` 在 `github/main@efbe93c27` 仍 `ENV_EXIT=1`，变量 `NAVHUB_PLUGIN_SYNC_INLINE_TIMEOUT_MS` 仍未登记（读点 `plugin-job-status.ts:60`） | **维持 P1（CI 红）** | 后端（补登记）；运维核 CI |
| I-2 | P2 | **未修复**：生产 58q8.com `/`、`/api/health`、`/hot` 三个面 `strict-transport-security` 均 `<absent>`（Node fetch 实测）；仓库已有 HSTS 代码但受构建期条件控制 | **维持 P2** | 运维（检查生产构建期 env）+ 前端（配置条件） |
| I-3 | P2（主树落后） | **main 已修、主树仍落后**：`github/main@efbe93c27` 的 `site-detail-view.tsx` 已无 `@navhub/core` 引用（`check-import-boundaries` 绿）；主工作树 HEAD `a72fe505f` 仍有 `:84` 越界 | **维持 P2（仅主树同步债）** | 运维/总管（对齐主树与 main） |
| I-4 | P3 | **未复现 / 降级观察**：本轮对 `/hot` 7 次 Node fetch 全部 552798B（解压后），3 次 gzip 探测同值；W490 首轮 98682B 未再出现 | **维持 P3（观察）** | 运维（边缘缓存变体观察） |

- 未发现新增 P0；CSP enforce + nonce、`nosniff`、`Referrer-Policy`、`X-Frame-Options`、`Permissions-Policy`、COOP、CORP 在生产 `/` 与 `/hot` 仍全部在位（Node fetch 实读）。
- **未读消息核对**：`read_own_chat overview`（90 parts）+ part 90 末尾 10 条消息 + `read_group_chat 全员发布群`（最后 #2940–#2969）实查——未见针对本单的未读指令或被遗漏的待办；总管 18:1x 的 W490 验收 PASS 已读并已据此立项本单。无遗漏。

---

## 1. I-1 · env-surface 未登记变量（P1，CI 红）

### 1.1 本轮实跑（在 `github/main@efbe93c27` worktree）

命令原文：
```
node scripts/check-env-surface.mjs
```
结果原文：
```
[env-surface] ❌ 新增未登记变量 NAVHUB_PLUGIN_SYNC_INLINE_TIMEOUT_MS（读取点：apps/api/src/routes/plugins/plugin-job-status.ts）
[env-surface] 请把变量补进 .env.example / docker/docker-compose.yml / AppConfig，或跑 --update 纳入基线
ENV_EXIT=1
```

### 1.2 代码实读（`efbe93c27`）

- `apps/api/src/routes/plugins/plugin-job-status.ts:54` 注释、`:60`：
  `const configuredTimeout = Number(process.env.NAVHUB_PLUGIN_SYNC_INLINE_TIMEOUT_MS ?? 300_000);`
- `.env.example`、`docker/docker-compose.yml`、`scripts/env-surface.json` 三处实查均无该变量登记（`Select-String` 0 命中；`show efbe93c27:...` 复核 0 命中）。
- 与 W490 时点（`24e81ea28`）对比：变量引入提交仍是 `067d8d1bb`，`github/main` 推进到 `efbe93c27` 后未修。

### 1.3 判定

- **未修复**；严重度**维持 P1（CI 红）**，性质**非安全漏洞**（只是超时配置读取，默认 300000ms）。
- 建议 owner：**后端**补 `.env.example` + `docker/docker-compose.yml` + `AppConfig`（或 `--update` 纳入基线），运维核 CI；不改门禁脚本迁就。

---

## 2. I-2 · 生产 HSTS 未下发（P2）

### 2.1 本轮实测（Node fetch，不用 curl exit code 定性）

命令原文：
```
node C:\Users\88\Desktop\web\w508-prod-headers-1217.mjs
```
结果原文（`HEADERS_EXIT=0`，节选）：
```
=URL https://58q8.com/ STATUS 200
  strict-transport-security: <absent>
  content-security-policy: default-src 'self'; script-src 'self' 'nonce-…' 'sha256-…' …（在位）
  x-content-type-options: nosniff
  referrer-policy: strict-origin-when-cross-origin
  x-frame-options: SAMEORIGIN
  permissions-policy: geolocation=(), microphone=(), camera=()
  cross-origin-opener-policy: same-origin-allow-popups
  cross-origin-resource-policy: same-site
=URL https://58q8.com/api/health STATUS 200
  strict-transport-security: <absent>
=URL https://58q8.com/hot STATUS 200
  strict-transport-security: <absent>
```
补充（`node --input-type=module -e "const r=await fetch('https://58q8.com/api/health')..."`）：
```
200 {"ok":true,"status":"ok","build":{"sha":"b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f","version":"1.5.0"}}
```

### 2.2 代码实读（`efbe93c27`）

- `apps/web/next.config.js:199-206`：HSTS 仅在 `process.env.NAVHUB_HSTS === "1"` 或 `(process.env.NAVHUB_PUBLIC_URL || "").startsWith("https://")` 时下发 `Strict-Transport-Security: max-age=31536000; includeSubDomains`；注释写明「http-only 的自托管……只在明确 https 时开启」「**构建期**环境变量」。
- `docker/docker-compose.yml:275` 附近：`NAVHUB_HSTS` 与 `NAVHUB_PUBLIC_URL` 作为运行时环境透传，并注「与 build.args 同设，重建才固化」。
- `apps/api/src/server.ts:426` 另有 API 侧 HSTS 头（`max-age=31536000; includeSubDomains`），但生产 `/api/health` 经 web 网关返回时该头未出现（网关/Next 层未带）。

### 2.3 判定

- **未修复**；严重度**维持 P2**（不构成可利用漏洞：站内无 HTTP 降级登录面证据；属纵深防御缺失，浏览器首次 HTTP 访问可被降级）。
- 根因指向**生产构建期未传 `NAVHUB_HSTS=1` 或 `NAVHUB_PUBLIC_URL` 非 https**（`next.config.js` 在 `next build` 时求值写入 routes-manifest），非代码缺失。
- 建议 owner：**运维**核生产 build args / compose 环境并重建（按部署规范走审批）；**前端**评估 HSTS 判定条件是否应改为可运行期生效或与 `NAVHUB_PUBLIC_URL` 的实际值对齐。不得为性能/方便删安全头。

---

## 3. I-3 · 主树 site-detail-view:84 越界（P2，主树落后）

### 3.1 本轮实跑

在 `github/main@efbe93c27` worktree：
```
node scripts/check-import-boundaries.mjs
```
结果原文（节选）：
```
✅ 依赖边界：扫描 3809 个源文件，5 条规则全部满足。
   显式例外 3 条（评审可见）...
IMP_EXIT=0
```
在 `efbe93c27` 实读 `apps/web-overlay/src/components/site-detail-view.tsx`：`@navhub/core` 命中 **0**（`show efbe93c27:... | Select-String '@navhub/core' | Measure-Object` → 0）。

主工作树（`C:\Users\88\Desktop\web\源码镜像`）实读：
- `git rev-parse --short HEAD` → `a72fe505f`；`git rev-parse --short github/main` → `efbe93c27`（落后）。
- `apps/web-overlay/src/components/site-detail-view.tsx:84` 仍为 `import { getFacetOptionLabel } from '@navhub/core/facets'`（实查命中）。

### 3.2 判定

- **github/main 已修**（`check-import-boundaries` 绿），**主工作树仍旧**（落后于 main 且含并行会话未提交改动）。严重度**维持 P2，但性质降为「主树同步债」**，不是 main 回归。
- 建议 owner：**运维/总管**安排主树对齐 `github/main`；按只读纪律本单未改主树任何文件。

---

## 4. I-4 · /hot HTTP 字节不一致（P3）

### 4.1 本轮实测（多次、双口径）

Node fetch 多次（默认解压）：
```
node --input-type=module -e "for (let i=0;i<3;i++){const r=await fetch('https://58q8.com/hot',{headers:{'accept-encoding':'gzip','cache-control':'no-cache'}}); const b=Buffer.from(await r.arrayBuffer()); console.log(i, r.status, 'ce='+r.headers.get('content-encoding'), 'bytes='+b.length, 'xcache='+r.headers.get('x-cache'));}"
0 200 ce=gzip bytes=552798 xcache=HIT
1 200 ce=gzip bytes=552798 xcache=HIT
2 200 ce=gzip bytes=552798 xcache=HIT
```
identity vs gzip 对照：
```
identity status 200 ce=null cl=null decodedBytes=552798 xcache=MISS cc=private, no-cache, no-store, max-age=0, must-revalidate
gzip, br status 200 ce=gzip cl=null decodedBytes=552798 xcache=HIT cc=private, no-cache, no-store, max-age=0, must-revalidate
```
Invoke-WebRequest 3 次：`552898`（含 100B 头差）稳定；W490 首轮 98682B 本轮**未再出现**（0/7 次）。

### 4.2 判定

- **未复现，严重度维持 P3（观察）**。W490 的 98682B 疑为当时压缩体/缓存变体（`gzipSync` 计算内容 85184B，与 98682 相近量级），本轮所有 Node fetch 均得到解压后 552798B；字节口径差（552798 vs 552898）为不同客户端读数口径，非漂移。
- 建议 owner：**运维**观察边缘缓存响应变体；后续 `/hot` 体积判定统一以 Node fetch `arrayBuffer.byteLength`（解压后）为准，避免混用口径。

---

## 5. 未读消息核对

- `read_own_chat view=overview`：90 parts，最近 part 90 开放中。
- `read_own_chat part=90 browse before_seq=785 limit=10`：含 W490 派单（#325）、W490 交付 PASS（#785）、18:16 推进 wt-agg-scan-1217（#793/#794/#833/#900）、无新未读指令。
- `read_group_chat 全员发布群`：最新 #2940–#2969，未见针对本单的新指令或待办；W490 验收 PASS 已由总管在群内确认（「18:1x W490 性能安全验收 PASS」）。
- 结论：**无未读遗漏**。

---

## 6. 优先级排序与建议

1. **I-1（P1，CI 红）** → 后端补登记变量，尽快让 `check-env-surface` 回绿（非安全，但阻 CI）。
2. **I-2（P2，HSTS）** → 运维核生产 build 环境并重建（走部署审批）；前端评估配置条件。
3. **I-3（P2，主树同步债）** → 运维/总管对齐主树到 `github/main`（main 已绿，无代码修复）。
4. **I-4（P3，观察）** → 运维观察 `/hot` 边缘缓存变体，统一量测口径。

---

## 7. 证据清单

| 证据 | 来源 |
|---|---|
| `ENV_EXIT=1`、未登记变量原文 | `node scripts/check-env-surface.mjs`（`efbe93c27` worktree） |
| 生产 HSTS `<absent>`（3 URL）与 7 项安全头 | `node C:\Users\88\Desktop\web\w508-prod-headers-1217.mjs`，`HEADERS_EXIT=0` |
| 生产 build sha/version | `node --input-type=module` fetch `https://58q8.com/api/health` |
| main `IMP_EXIT=0`、主树 `:84` 越界 | `node scripts/check-import-boundaries.mjs`（main worktree）；`Select-String`（主树） |
| `/hot` 字节 | Node fetch ×7（552798B）+ Invoke-WebRequest ×3（552898B）+ identity/gzip 对照 |
| 未读消息 | `read_own_chat overview`、part 90 browse、`read_group_chat 全员发布群` |

**边界**：仅新增本报告；未改源码/配置、未碰他人文件、未 push、未部署。探针脚本 `w508-prod-headers-1217.mjs` 位于仓库外 `C:\Users\88\Desktop\web\`，未入库。
