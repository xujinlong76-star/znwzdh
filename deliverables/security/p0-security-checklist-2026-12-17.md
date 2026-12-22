# P0 安全检查表（只读红队基线）· 2026-12-17

> 结论：**PASS（无新增 P0 可利用漏洞）**，另附 2 条非 P0 门禁/配置 ISSUES 供后续排期（见 §4）。
> 范围：只读核查 + 生产响应头实读 + 4 套安全测试实跑；**未改任何业务代码、未改 `navigation.json`、未碰他人在途文件、未 push 未部署**。
> 基线：`github/main` @ `24e81ea28`（worktree `C:/Users/88/Desktop/web/wt-lcp-spec-1217`，分支 `docs/lcp-spec-redteam-1217`）。
> 原则：无新增漏洞即如实写「未发现」，不编造数字；未能在本机复跑的检查项明确标注「未执行」及原因。

---

## 1. 生产面实读（2026-12-17，`https://58q8.com`）

### 1.1 `/api/health`（Invoke-WebRequest GET，HTTP 200）

```
HTTP 200
Cache-Control: no-store
body: {"ok":true,"status":"ok","build":{"sha":"b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f","version":"1.5.0"}}
```
- 构建 SHA 非空 → 部署身份可追溯（`b3c421dcf`）。

### 1.2 `/` 响应安全头（Invoke-WebRequest HEAD，HTTP 200）

| 头 | 实测值 | 判定 |
|---|---|---|
| `Content-Security-Policy` | `default-src 'self'; script-src 'self' 'nonce-<每请求唯一>' 'sha256-…' …` | 在位（nonce enforce 档） |
| `X-Content-Type-Options` | `nosniff` | 在位 |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | 在位 |
| `X-Frame-Options` | `SAMEORIGIN` | 在位 |
| `Permissions-Policy` | `geolocation=(), microphone=(), camera=()` | 在位 |
| `Cross-Origin-Opener-Policy` | `same-origin-allow-popups` | 在位 |
| `Cross-Origin-Resource-Policy` | `same-site` | 在位 |
| `Cache-Control` | `no-store, must-revalidate, no-cache, max-age=0, private` | 设计如此（CSP nonce 每请求唯一，`docs/CSP-ROLLOUT.md` §7 已记代价） |
| `Strict-Transport-Security` | **<absent>** | **未下发**（见 §4 I-2，P2，不构成可利用漏洞） |

### 1.3 不可利用性说明（为什么不构成 P0）

- HTML 的 `Cache-Control: private, no-store` 是 CSP nonce 方案的必要代价，不是敏感数据缓存泄漏；API 侧关键响应（`/api/health` `no-store`；公开聚合端点各自声明 `cache`）独立控制，不随 HTML 头走。
- 生产头均为实读（无猜测）；未做公网端口/内网穿透扫描（本机无相应授权与工具，如实标为未执行）。

---

## 2. 代码面只读核查（`github/main` @ `24e81ea28`）

| 检查项 | 方法（实读/实测） | 结果 |
|---|---|---|
| SSRF 三层防护实现在位 | `Test-Path` 实查 `apps/web-overlay/src/lib/ssrf-guard.ts`、`packages/ai/src/ssrf.ts`、`apps/api/src/routes/archive.ts` 均存在；实读 `ssrf-guard.ts` 有 `assertUrlShape`(106)、`isBlockedIp`(231)、`resolveAndCheck`(376)、`pinnedLookup`(400)、`guardedFetch`(818)；`packages/ai/src/ssrf.ts` 有 `isBlockedIp`(420)、`isBlockedIpv4`(433) | 在位 |
| SSRF 三处实现一致性回归 | `node node_modules/vitest/vitest.mjs run scripts/ssrf-consistency.test.mjs …`（本机主树实际执行，见 §3） | 通过 |
| LLM 额度闸门（reserve → finally settle，fail closed） | 只读扫描 `apps/api/src` 中 `reserveLlmQuota(`/`settleLlmQuota(` 调用点：`llm-quota.ts` 导出 `reserveLlmQuota`(163) / `settleLlmQuota`(216)；`llm-gateway.ts` 69→107、137→156 均在 `try/finally`；`ask.ts` 224→302、`ai-find.ts` 74→226、`crawl-operations.ts` 757→790 `finally`、`metadata-refetch.task.ts` 32→49 `.finally`；`llm-quota.test.ts` 24 例通过（含「并发：判定与占位在同一个事务里」4 例） | 在位且测试通过 |
| 生产启动安全闸（fail closed） | 实读 `apps/api/src/security-readiness.ts`：`MIN_IDENTITY_SECRET_LENGTH=32`（29）、生产缺密钥且未显式 `allowOpenMode` 时 `throw`（59-76）；`security-readiness.test.ts` 30 例通过 | 在位 |
| JSON-LD / 内联脚本 XSS 面 | 实读 `json-ld.tsx:6-8`（站点标题过 `jsonLdScript()` 防 `</script>` 越狱）、`layout.tsx:278-282`（`GA_ID` 经 `^G-[A-Z0-9]+$` 白名单才注入）；生产页 CSP nonce + sha256 在位 | 在位 |
| 归档 HTML 净化 | `apps/api/src/routes/archive.ts` 在 HEAD 存在（`sanitizeSnapshotHtml` 为第一层、前端 `sanitize.ts` 第二层，AGENTS.md 约定）；本单未改，未做行为级红队复测（如实标注） | 未见回归（未做行为级复测） |
| `apps/web-overlay/src` 不安全 HTML 写入扫描 | grep `dangerouslySetInnerHTML|\.innerHTML\s*=` 共 16 处命中，逐点复核均为：JSON-LD（`jsonLdScript` 包装）、静态 prepaint 常量脚本、`layout.tsx` 的 dev SW 清理/GA 模板（GA 值白名单）、`site-decision-kit.tsx:361-374` JSON-LD FAQ（走 `jsonLdScript`）；**未发现用户输入直出 HTML** | 无新增 XSS 面 |
| 消息队列/后台任务租约（历史已修禁回退项） | 本单未触碰 `scene-resolve.ts`/`schema-migrations.ts`/`identity-signature.ts`/`jobs.ts`；只读确认这些文件在 `github/main` 存在（未做 diff 复核，按 AGENTS.md 禁回退清单不在此单职责内） | 未触碰 |

---

## 3. 门禁与测试实跑（本单本次执行，命令 + exit code）

### 3.1 4 套安全测试（主树 `C:\Users\88\Desktop\web\源码镜像`，本机已装 vitest 实跑）

命令原文：
```
node node_modules/vitest/vitest.mjs run scripts/ssrf-consistency.test.mjs apps/api/test/security-readiness.test.ts apps/api/test/llm-quota.test.ts apps/api/test/vitals.test.ts --reporter=default
```
结果（原文尾部）：
```
 Test Files  4 passed (4)
      Tests  77 passed (77)
   Start at  17:10:27
   Duration  17.89s
VITEST_EXIT=0
```

### 3.2 CSP 双档位契约门禁（在 `github/main` worktree 执行）

命令原文：
```
node scripts/check-csp-headers.mjs
```
结果：`[csp-contract] 12/12 通过`，`CSP_EXIT=0`。

### 3.3 依赖边界门禁（`github/main` worktree 执行）

命令原文：
```
node scripts/check-import-boundaries.mjs
```
结果（原文）：
```
✅ 依赖边界：扫描 3808 个源文件，5 条规则全部满足。
   显式例外 3 条（评审可见）...
IMP_EXIT=0
```
> 对照说明：主工作树（`live-sync-1204` @ `914f10f34`，落后 `github/main`）同一命令报 1 处越界 `apps/web-overlay/src/components/site-detail-view.tsx:84 → @navhub/core/facets`（`IMP_EXIT=1`）——该文件在 `github/main` @ `24e81ea28` 已不含该 import（`git show HEAD:…` 实查无 `@navhub/core` 命中），判定为「主树落后于 main 的时点差」，非 main 回归。按只读纪律未改主树该文件。

### 3.4 环境变量登记棘轮（`github/main` worktree 执行）

命令原文：
```
node scripts/check-env-surface.mjs
```
结果（原文）：
```
[env-surface] ❌ 新增未登记变量 NAVHUB_PLUGIN_SYNC_INLINE_TIMEOUT_MS（读取点：apps/api/src/routes/plugins/plugin-job-status.ts）
ENV_EXIT=1
```
> 实读 `apps/api/src/routes/plugins/plugin-job-status.ts:54,60` 确有读取 `process.env.NAVHUB_PLUGIN_SYNC_INLINE_TIMEOUT_MS`，来自 `067d8d1bb`（fix(jobs): 内联插件同步加 deadline…）。**不是安全漏洞**（默认 300000ms 的配置读取），但 CI 该门禁在 `github/main` 为红，见 §4 I-1。

### 3.5 未执行项（如实列出）

| 检查 | 未执行原因 |
|---|---|
| `load:baseline` 压测（API 并发 P95） | 需要隔离 API 栈与种子库（工单只读范围，未起服务；且共享端口 8787 有他人开发栈，不得污染） |
| 生产全量 SSRF 红队 PoC | 本单为规格交付，不做主动出网攻击探测；SSRF 回归以仓内一致性测试覆盖（§3.1） |
| INP 实测 | 需要真实用户交互与 RUM 数据（`NEXT_PUBLIC_RUM=1` 默认关） |
| `check-import-boundaries` 在 main 主树口径 | 主树落后 main 且含他人未提交变动，按只读纪律不清理；已在 main worktree 复核绿 |

---

## 4. 非 P0 问题（ISSUES，供排期）

| 编号 | 级别 | 证据 | 建议责任方 |
|---|---|---|---|
| I-1 | P1（CI 红） | `github/main` @ `24e81ea28` 跑 `node scripts/check-env-surface.mjs` → `ENV_EXIT=1`，新增未登记变量 `NAVHUB_PLUGIN_SYNC_INLINE_TIMEOUT_MS`（读取点 `apps/api/src/routes/plugins/plugin-job-status.ts:60`，引入提交 `067d8d1bb`） | 后端把变量补进 `.env.example`/`docker-compose.yml`/AppConfig 或 `--update` 纳入基线；运维核 CI |
| I-2 | P2 | 生产 `/` 响应无 `Strict-Transport-Security`（`<absent>`），其余基础安全头齐全 | 运维评估在 Nginx 加 HSTS（需确认双域名与子域策略后，按部署规范审批） |
| I-3 | P2 | 主树 `live-sync-1204` @ `914f10f34` 与 `github/main` 差一代：主树 `site-detail-view.tsx:84` 仍有 `@navhub/core/facets` 越界（`IMP_EXIT=1`），`github/main` 已修（`IMP_EXIT=0`） | 运维/总管安排主树对齐 main；本单只读未动 |

---

## 5. P0 判定汇总

- **未发现新增 P0 可利用漏洞**（未授权者可触发、影响面明确的项：0 条）。
- P0 级检查项中：CSP enforce + nonce 在位、基础安全头在位、`/api/health` 构建身份可追溯、LLM 额度闸门 reserve→finally settle 在位、SSRF 三层实现与一致性回归通过、生产启动 fail-closed 闸在位。
- 没有为了性能删任何安全校验；本单未改代码，无「已防护」类新宣称。

---

## 6. 来源

- 生产 `/api/health`、`/` HEAD 响应头：本单 2026-12-17 Invoke-WebRequest 实读。
- 测试结果：本单 2026-12-17 17:10 主树 vitest 实跑（4 文件 77 tests）。
- 门禁结果：本单 2026-12-17 在 `wt-lcp-spec-1217`（`github/main` @ `24e81ea28`）实跑 `check-csp-headers.mjs`、`check-import-boundaries.mjs`、`check-env-surface.mjs`。
- 代码引用均指向 `github/main` @ `24e81ea28` 的 worktree 实读行号。
