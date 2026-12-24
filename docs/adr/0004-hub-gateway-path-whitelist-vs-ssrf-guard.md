# ADR-0004 · hub 网关：路径白名单与 SSRF guard 不等价，且不应等价

- **状态**：accepted（2026-11-27，架构裁定；落地项待排期）
- **问题**：工单点名「架构/BFF Bot 确认 hub path 白名单等价性」——把「/api/hub/* 弃用 guardedFetch 改原生 fetch」当作既定事实，要求判断 `decideHubRequest` 的 path 白名单与 SSRF guard 是否等价、是否存在路径逃逸。
- **先纠正前提（一手证据）**：当前事实源与 HEAD 都不是原生 fetch。
  - HEAD 与工作树的 `apps/web-overlay/src/app/api/hub/[...path]/route.ts` 都是 `buildPinnedHubUrl(...)` + `guardedFetch(...)`（route.ts:288、:289-304）。
  - 代码注释里的「不用默认 guardedFetch」指的是**不套默认 guard 选项**，而是 `hubGuardOptions(normalizedBase)` 把 host/端口钉死（route.ts:282-287、ssrf-guard.ts:981-989）。
  - 真正还在裸 fetch 的是生成镜像 `apps/web/src/app/api/hub/[...path]/route.ts:75`（字符串拼接）与 `:277`（`fetch(target, ...)`）——这是镜像未同步，不是事实源设计（见 ADR-0005）。
  - `git ls-files`：`apps/web` 只有 19 个受控文件，其余被 `.gitignore` 忽略（`.gitignore:36-84`）。把镜像当事实源读，是本轮所有误判的来源。

## 结论

**不等价，也不应该等价。** 两者判的不是同一件事：

| 层 | 判什么 | 凭据 | 失败语义 |
|---|---|---|---|
| `decideHubRequest(path, method)` | 这个调用方**有没有这个业务能力**（路由 × 方法 × scope） | 枢纽 `config.scope` 生成物 | 未收录一律 deny → 403 `HUB_ROUTE_UNCLASSIFIED`（route.ts:87-93） |
| `guardedFetch` + `hubGuardOptions` | 服务端**能连到哪里**（协议 / host / port / 重定向逐跳 / 私网段） | env 里的 `HUB_BASE` | `SsrfBlockedError` → 403 `hub_upstream_redirect_blocked`（route.ts:356-365） |

hub 代理的 host 来自服务端 env，用户只能改 path 与 query。所以 SSRF 面本来就不是「任意 URL」，而是**重定向逃逸**与**路径段改写 URL 结构**这两条。白名单顶不住这两条，guard 也顶不住「匿名直达管理面」——职责不可互换。

## 当前三道防线（串联顺序即攻击面收敛顺序）

1. **能力判决**：`decideHubRequest`（hub-route-policy.ts:46-71）。字面量路由优先（:52，防 `/plugins/taps` 被 `/plugins/:slug` 抢成 public）、方法精确命中（:56）、同路径取最严 scope（:60-68）、未收录 deny（:70）。
2. **路径拼装**：`buildPinnedHubUrl`（ssrf-guard.ts:1013-1025）。`assertHubPathSegment` 先拒空段 / `.` / `..` / 反斜杠 / `?` / `#`（:992-1003），再逐段 `encodeURIComponent`，拼完断言 hostname 未变。
3. **出口守卫**：`guardedFetch`（route.ts:289-304）用 `hubGuardOptions`（:981-989：`allowPrivateNetworks: true` + `allowedHosts: [HUB_BASE 的 hostname]` + `allowedPorts`）钉死首跳与每一跳，重定向跨 host 即拦。

## 实测（2026-11-27，直接 import 事实源做的动态探针）

```
buildPinnedHubUrl('http://localhost:8787', segs)
  ['admin','..','sites']      -> SsrfBlockedError
  ['..'] ['.'] ['']           -> SsrfBlockedError
  ['a','b','..','..','admin','backup'] -> SsrfBlockedError
  ['plugins','taps']          -> http://localhost:8787/api/plugins/taps
  ['admin%2Faudit']           -> .../api/admin%252Faudit   （编码后不再有分隔符语义）
  ['%2e%2e','admin']          -> .../api/%252e%252e/admin  （同上）
  ['x\\y'] ['x?y'] ['x#y']     -> SsrfBlockedError
hubGuardOptions -> {"allowPrivateNetworks":true,"allowedHosts":["localhost"],"allowedPorts":[8787,80,443]}
```

**路径逃逸不成立。** 编码只可能减少路径的结构含义，不会增加；`%2e%2e` 被二次编码正是反证。`hub-route-policy.test.ts:93` 也锁定了 `decideHubRequest(['admin','..','sites'],'GET') === deny`。

## 结构脆弱性（要承认的那一半）

判决对象是 `path.join('/')`（未编码原值，hub-route-policy.ts:48），请求对象是逐段 `encodeURIComponent` 后的 URL。**两者不是字节级同一个映射**。今天安全，靠的是「`assertHubPathSegment` 与 `encodeURIComponent` 只会收窄」这一条单点性质。一旦有人放宽段校验、或改成先 decode 再拼，判决与请求就会分叉，而测试未必跟着红。

## 候选方案

- **A（采用）维持分层，补共享校验**：把段校验提到判决与拼装共用的位置（或让 `forward()` 在判决前先做一次与拼装同规则的规范化），使「判的就是发的」成为结构性事实而非约定；补一条回归测试。
- **B（否决）判决后置**：先拼 URL 再拿 `url.pathname` 去判决。缺点：把安全判决绑到 URL 序列化细节，还要处理 `/api` 前缀差异；判决数据来自枢纽 route 声明，对齐成本高、失败模式更隐蔽。
- **C（否决）回到原生 fetch**：会丢重定向逐跳校验（中枢一个 302 就能把响应带离 host），并且 `SsrfBlockedError` 的 fail-closed 403 语义消失。方向与安全红线相反。

## 代价 / 回滚 / 影响面

- **代价**：一次小重构（共享段校验）+ 一条回归测试；不引入新依赖、不改契约。
- **回滚**：单 commit revert；无数据迁移、无配置项。
- **影响面**：`apps/web-overlay/src/app/api/hub/[...path]/route.ts`、`apps/web-overlay/src/lib/hub-route-policy.ts`、`apps/web-overlay/src/lib/ssrf-guard.ts`；改完必须 `pnpm mirror:web` 同步 `apps/web`（ADR-0005）。不触碰 `rest-contracts.generated.ts` 与 `hub-route-policy.generated.ts`，`pnpm check:rest-contracts` 不受影响。
- **证据**：`pnpm check:rest-contracts` → exit 0（`[rest-contracts] OK 契约覆盖率达标`）；`pnpm check:boundaries` → exit 0（3058 文件 / 5 规则）；`vitest run apps/web/test/hub-route-policy.test.ts apps/web/test/ssrf-parity.test.ts` → 39 passed。
