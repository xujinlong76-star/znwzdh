# CSP 上线 Runbook（report-only → enforce）

> 目标：先把 CSP 当**观察工具**跑一周，用真实违规数据决定是否收源，再切 enforce。
> 代码事实源：`apps/web-overlay/next.config.js`（`CSP_DIRECTIVES`）；契约测试：`apps/web-overlay/test/security-headers.test.ts`。
>
> **2026-12-07 状态更新**：§6.1 实施线已补齐观察证据（nonce 档 enforce 实测零拦截 + report-only 采集零 CSP 违规，证据 `fix-61-csp-impl/stack/collect-prod-enforce5.json`），William 拍板**默认切 enforce + nonce 路线默认开**。下文 §2–§6 的观察期流程保留为新部署/回滚复盘的参考程序；当前默认档位见 §1 与 §7。

## 1. 当前档位

| 环境变量 | 产物 | 用途 |
| :--- | :--- | :--- |
| （都不设） | proxy 按请求下发 `Content-Security-Policy`（nonce 档，`report-uri /api/csp-report` + report-to） | **默认**：enforce 真正拦截；上报端点默认走内置 `/api/csp-report`，enforce 后仍持续收集违规 |
| `NAVHUB_CSP=off` | 不下发 CSP | 个人部署彻底关掉（逃生口） |
| `NAVHUB_CSP_REPORT_ONLY=1` | `Content-Security-Policy-Report-Only` | 只收集，不拦截（逃生门：回观察档） |
| `NAVHUB_CSP=1` | `Content-Security-Policy` | 真正拦截（与默认同效；dev 下用它强制 enforce） |
| 两者同时为 1 | 只下发 enforce | enforce 优先，避免同源策略双份报告 |
| `NAVHUB_CSP_REPORT_URI=https://…` | 两种档位都追加 `report-uri` | 指定收集端点（可选；不设时默认 `/api/csp-report`） |
| `NAVHUB_CSP_NONCE=0`（构建期+运行时同设） | 构建期下发静态策略（script-src 含 `'unsafe-inline'` 过渡档） | 关 nonce 路线：档位口径不变（默认仍 enforce），脚本信任回落构建期档，见 §7 |
| `NODE_ENV=development`（且未设 `NAVHUB_CSP=1`） | `Content-Security-Policy-Report-Only` | dev 默认观察档：Next dev HMR 依赖 eval，enforce 会打挂热更新 |

> **2026-12-05 行为变更（安全审计 R22）**：默认从「不下发」改为「默认 report-only」。
> 选 report-only 而不是默认 enforce 的依据：§6 要求观察期 ≥7 天、有效报告 ≥200 条、
> 核心路径各 ≥50 PV 且最后 3 天高危阻塞为 0——改动前没有任何一轮满足这些门槛的
> 观察数据，直接 enforce 等于跳过路线图。先默认 report-only 跑观察期、攒够数据
> 再切 enforce。旧默认「什么都不下发」仍可通过 `NAVHUB_CSP=off` 恢复。

> **2026-12-07 行为变更（默认 enforce）**：§6.1 实施线补齐观察证据——nonce 档
> enforce 隔离栈实测零拦截（11 页全 200、console 0、cspFailures 0）、
> report-only 采集零 CSP 违规、关键路径全过；William 拍板默认切 enforce 并
> 默认开启 nonce 路线（知晓 nonce 档路由动态化代价，见 §7）。回观察档用
> `NAVHUB_CSP_REPORT_ONLY=1`，彻底关闭仍用 `NAVHUB_CSP=off`。`REPORT_ONLY=0`
> 语义随之变为「明确不要观察档」即 enforce（旧口径默认观察档时 =0 为全关）。

> **关键：nonce 档（默认）下档位是运行时变量**（proxy 读 env，切档不需重构建）；关 nonce（`NAVHUB_CSP_NONCE=0`）后档位回构建期变量：Next 的 `headers()` 在 `next build` 时求值并写入 `routes-manifest.json`，`next start` 时改 env 不会生效，切换档位必须重新构建（Docker 用 `--build-arg`）。

enforce 与 report-only 共用同一份 `CSP_DIRECTIVES`，测试会断言两者逐字一致，防止「观察的策略」和「拦截的策略」漂移。

## 2. 本地验证（不上生产）

```bash
# 1) 复制 overlay 到 apps/web
node scripts/vendor-web.mjs

# 2) 默认构建即 enforce（nonce 路线默认开，档位运行时求值）；观察档构建：
NAVHUB_CSP_REPORT_ONLY=1 \
NAVHUB_CSP_REPORT_URI=/api/csp-report \
pnpm --filter navsphere build

# 3) 启动（默认档运行时切档不需重构建；构建期档 NAVHUB_CSP_NONCE=0 时
#    响应头已写入构建产物，启动不需再带 CSP env）
pnpm --filter navsphere start --port 4180

# 4) 看响应头
curl -sI http://localhost:4180/ | grep -i content-security-policy
# 期望（观察档）：Content-Security-Policy-Report-Only: default-src 'self'; …; report-uri /api/csp-report
# 期望（默认）：Content-Security-Policy: default-src 'self'; script-src 'self' 'nonce-…' …

# 5) 手工验证收集端点（返回 204，日志里出现 [csp-report]）
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://localhost:4180/api/csp-report \
  -H 'content-type: application/csp-report' \
  -d '{"csp-report":{"document-uri":"https://example.com/?t=1","blocked-uri":"inline","violated-directive":"script-src"}}'
```

Windows PowerShell：

```powershell
$env:NAVHUB_CSP_REPORT_ONLY='1'
$env:NAVHUB_CSP_REPORT_URI='/api/csp-report'
pnpm --filter navsphere build
pnpm --filter navsphere start --port 4180
```

> 2026-10-20 实测：不设 env 构建、再带 env 启动，响应头不会出现；`routes-manifest.json` 中也没有 CSP。改为构建时设置后头才出现。

## 3. 上线步骤（建议一周观察）

### 第 0 步：准备收集端点

`report-uri` 会收到浏览器上报的 `application/csp-report` JSON，包含 `document-uri`、`blocked-uri`、`violated-directive`。

- **内置收集端点（自建部署首选）**：`/api/csp-report`（`apps/web-overlay/src/app/api/csp-report/route.ts`）。
  构建时设 `NAVHUB_CSP_REPORT_URI=/api/csp-report` 即可，违规会打到应用自己的日志里：
  - 只接受 POST；请求体上限 64 KB（超限 413）；单 IP 60 次/分钟、全局 600 次/分钟（超限 429）；
  - 日志只写脱敏字段（URL 去掉 query/hash 并截断），不落原始请求体，也不做持久化；
  - 兼容 `report-uri`（`csp-report` 包装）与 `report-to`（`type: csp-violation`）两种格式。
- 可用外部服务（Sentry / Report URI / 自建网关）；
- 也可先指向一个只记日志的入口，**不要记录完整页面 URL 的敏感查询串**；
- **上报双通道（2026-12-07 §6.1）**：策略同时带 `report-uri` 与 `report-to csp-endpoint`，并下发 `Reporting-Endpoints` 头。report-to 是 Reporting API 的结构化通道（JSON 数组批量发送，收集端点已兼容数组形态并逐条落日志）；report-uri 保留兼容旧浏览器。观察期聚合用 `node scripts/csp-report-aggregate.mjs <日志文件>`（§6.2 指标自动计算），不要再手写一次性聚合命令。

### 第 1 步：打开 report-only（重新构建）

```bash
NAVHUB_CSP_REPORT_ONLY=1 \
NAVHUB_CSP_REPORT_URI=https://<collector>/csp \
pnpm --filter navsphere build
# 然后发布这次构建产物并重启服务
```

Docker：

```bash
docker build -f docker/Dockerfile.web \
  --build-arg NAVHUB_CSP_REPORT_ONLY=1 \
  --build-arg NAVHUB_CSP_REPORT_URI=https://<collector>/csp \
  -t navhub-web:csp-ro .
```

确认响应头存在，且**没有** `Content-Security-Policy`（enforce）头。**只改运行时 env 并重启是无效的**——见第 1 节说明。

### 第 2 步：收集与分诊（7 天）

按 `violated-directive` 聚合，优先看：

1. `script-src`：Next 的内联 bootstrap、三方统计、插件沙箱；
2. `style-src`：组件库运行时注入、内联样式；
3. `img-src` / `connect-src`：站点图标、WebSocket、API 域名；
4. `frame-src`：视频播放器 / 嵌入内容。

每条都要回答：**是真实需要的源，还是可以去掉的内联**。不要为了清零报告直接把 `https:` 加进 `script-src`。

### 第 3 步：收敛依赖

按收益排序：

- 能改 nonce/hash 的内联脚本优先改（nonce 路线已建成，见 §7；hash 因 Next 动态内联脚本每请求不同而不可行）；
- 运行时注入样式的组件，尽量换成静态 CSS 或把 hash 加进 `style-src`；
- 明确不需要的三方域名，不加。

当前策略仍含：

- `script-src 'unsafe-inline'`（`unsafe-eval` 已随投机算术的纯解析器改造移除）
- `style-src 'unsafe-inline'`

在这两项收敛前，enforce 的收益主要是「挡住未知外链」，而不是完整的 XSS 防护。**不要因为报告清零就误以为已经安全**。

### 第 4 步：切 enforce（再次重新构建）

```bash
NAVHUB_CSP=1 \
NAVHUB_CSP_REPORT_URI=https://<collector>/csp \
pnpm --filter navsphere build
# 发布新产物并重启；不再传 NAVHUB_CSP_REPORT_ONLY
```

Docker：

```bash
docker build -f docker/Dockerfile.web \
  --build-arg NAVHUB_CSP=1 \
  --build-arg NAVHUB_CSP_REPORT_URI=https://<collector>/csp \
  -t navhub-web:csp-enforce .
```

确认：

- 响应头是 `Content-Security-Policy`（不是 Report-Only）；
- 首页、搜索、站点详情、市场、管理端、登录回跳各走一遍；
- 浏览器控制台无 `Refused to execute inline script` 类报错；
- E2E（CI 的 Playwright）保持绿。

### 第 5 步：回滚

回滚 = 重新部署**未开启 CSP 的上一版镜像**；或重新构建（不传任何 `NAVHUB_CSP*`）后发布。仅删除运行时 env 并重启不会移除已写入构建产物的响应头。

## 4. 验收清单

- [ ] report-only 头存在，enforce 头不存在
- [ ] 收集端点能收到 `application/csp-report`
- [ ] 7 天违规按 directive 聚合完成分诊
- [ ] 每条保留的源都有理由；每条去掉的内联都有替代
- [ ] enforce 后核心路径与 E2E 全绿
- [ ] 回滚步骤在预发环境演练过

## 5. 代码守卫

```bash
# overlay 的测试由 vendor 镜像到 apps/web/test 后再跑（vitest 只收集 apps/web/test）
pnpm exec vitest run apps/web/test/security-headers.test.ts apps/web/test/csp-report.test.ts apps/web/test/csp-policy.test.ts
node scripts/check-csp-headers.mjs
```

覆盖：默认不下发、enforce、report-only、`report-uri` 追加、双开关 enforce 优先、两种档位指令逐字一致、HSTS 仅 https 下发；以及上报解析（两种格式）、URL 脱敏、单 IP/全局限流、请求体上限与端点状态码。

## 6. enforce 判定标准（量化）

> 第 2 步「收集 7 天」只是时间下限，不是切换条件。下面每一条都是**可核对的门槛**，全部满足才切 enforce；任一条不满足就继续 report-only。
> 现状：`/api/csp-report`（`d19ac263`）与 `NAVHUB_CSP_REPORT_ONLY` 开关（`f51f8d80`）已落地，本节只补判定口径，未改 `next.config.js`。

### 6.1 观察期与样本量（前置）

| 门槛 | 阈值 | 为什么 |
| :--- | :--- | :--- |
| 观察时长 | ≥ 7 个自然日，且覆盖 1 个工作日峰值 + 1 个周末 | 懒加载路径只在真实访问里触发 |
| 有效报告总量 | ≥ 200 条 | 低于此说明「没观察到」，不等于「没问题」 |
| 核心路径覆盖 | 首页、搜索、站点详情、视频详情、市场、管理端各 ≥ 50 PV | 单页观察不到其他页面的违规源 |

核心路径覆盖不足时，用 E2E 遍历补齐（CI 的 Playwright 已覆盖上述路由），不要靠延长观察期硬等。

### 6.2 分诊指标（全部为 0 才能切）

日志里每条 `[csp-report]` 都是 `lib/csp-report.ts` 脱敏后的 JSON，按 `violatedDirective + blockedUri` 聚合即可核对：

| 指标 | 通过线 |
| :--- | :--- |
| 高危外部阻塞（`violatedDirective ∈ {script-src, script-src-elem, connect-src, frame-src}` 且 `blockedUri` 为 `http(s)://` 外域） | 观察期最后 3 天 0 条 |
| `eval` 类（`blockedUri = eval`） | 0 条（`unsafe-eval` 已移除，出现即为回归） |
| 新增白名单域名 | 最后 3 天 0 条；此前每条都在第 3 步有书面理由 |
| 功能异常 | 预演期间 0 例（控制台只有报告、无因拦截导致的功能不可用） |

聚合命令（日志为 JSON 行，可在本地或容器里执行）：

```bash
grep '\[csp-report\]' app.log | sed 's/.*\[csp-report\] //' | node -e "
let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{
  const m=new Map();
  for(const line of s.split('\n')){ if(!line.trim())continue;
    const r=JSON.parse(line); const k=r.violatedDirective+' | '+r.blockedUri;
    m.set(k,(m.get(k)||0)+1); }
  console.log([...m].sort((a,b)=>b[1]-a[1]).map(([k,v])=>v+'\t'+k).join('\n'));
})"
```

### 6.3 切 enforce 后 24 小时的回滚阈值

- 任一 `script-src` 拦截导致核心页面不可用 → 立即回滚（按第 5 步重新部署未开 CSP 的上一版）；
- 违规率（条/千 PV）> report-only 基线 2 倍，或出现观察期没见过的 `violatedDirective` 类别 → 回滚并复盘；
- 回滚后不要直接再切：先把新增违规分诊进 6.2 的表，重新满足门槛再切。

不满足时的唯一正确处理是继续 report-only。**禁止为了把报告清零往 `script-src`/`connect-src` 里加 `https:` 通配**——那会把「未知外链拦截」这一项唯一收益也一起放弃。


## 7. nonce 路线（默认开，2026-12-07 §6.1 建成并随默认 enforce 翻转）

构建期档的 `script-src` 含 `'unsafe-inline'`：它挡未知外链，但挡不住注入的内联脚本。nonce 路线把脚本信任从「同源+内联全放行」收紧为「同源构建产物 + 本请求 nonce/哈希命中的内联脚本才放行」：

- **下发方式**：`src/proxy.ts` 按请求生成唯一 nonce，响应头下发 `script-src 'self' 'nonce-…' 'sha256-…'（预绘脚本哈希） https://www.googletagmanager.com`，其余指令与构建期策略逐字一致（`src/lib/csp-policy.ts` 单一事实源，守卫测试断言同源）。不用 `'strict-dynamic'`：2026-12-07 enforce 实测证伪——PPR 预渲染静态壳的框架 chunk 脚本拿不到每请求 nonce，strict-dynamic 使 'self' 对脚本失效，全站 chunk 被拦、水合失效（证据 `fix-61-csp-impl/stack/collect-prod-enforce2.json`，298 次拦截）；'self' 放行同源 chunk、nonce+哈希管内联脚本，是 PPR 兼容的等价收紧。布局预涂脚本靠哈希放行，插件隔离盾、GA、JSON-LD 经 `x-nonce` 请求头显式挂 nonce；srcdoc 沙盒（代码演练/不透明源沙盒）经 `<meta name="csp-nonce">` 把父页 nonce 注入 harness，harness 插入用户代码脚本时透传同一 nonce（隔离边界仍是 iframe sandbox 属性，nonce 只满足 srcdoc 的策略继承）。
- **开关纪律**：nonce 路线**默认开**，构建期与运行时同口径（都不设即开）；关 nonce 须**构建期与运行时同设** `NAVHUB_CSP_NONCE=0`——构建期设 0 让 `next.config.js` 下发静态 CSP，运行时设 0 让 proxy 停手，只设一边会双下发或无 CSP。nonce 档下 `NAVHUB_CSP` / `NAVHUB_CSP_REPORT_ONLY` / `NAVHUB_CSP_REPORT_URI` 为**运行时**求值（proxy 读 env），切 enforce/report-only 不再需要重新构建——这是与构建期档唯一的语义差别。Docker 链路：build-arg 与 compose environment 已同名透传（默认空即默认开）。
- **代价（写明，不假装没有）**：nonce 每请求唯一，带 nonce 的 HTML 不可静态缓存——nonce 档下页面按请求渲染，静态壳/ISR 的 HTML 缓存收益让位于脚本信任收紧。实现：根布局在 nonce 档（`cspNonceEnabled`，默认开）调用 `connection()` 切动态渲染（PPR 静态壳里的框架流式内联脚本 $RC/flight 载荷拿不到每请求 nonce，不切动态 enforce 下会被拦、水合失效，2026-12-07 实测 collect-prod-enforce4）；Cache Components 下该 blocking 访问须根布局 `export const instant = false` 放行（segment config 只收字面量无法按 env 条件化）。instant=false 的实测副作用（2026-12-07 默认构建路由表比对）：50 条路由由 ◐（部分预渲染）变 ○（全静态）——这些路由的动态洞本就只含可静态解析的缓存数据，instant=false 允许预渲染 blocking 解析后整页静态化；含请求期数据（cookies/headers/searchParams 服务端读取）的路由仍为 ◐/ƒ，不存在把请求数据烤进静态 HTML 的路径。默认构建关键路径（搜索/收藏/登录/插件市场）已实测全过（证据 keypath2-default.json）。合入评审时请复核这一渲染形态变化是否可接受。ISR 线上抽查门禁（scripts/check-isr-routes.mjs --live）已按此取舍双档化：按响应头逐页判定档位，nonce 档断言每请求 nonce 唯一且 script-src 无 'unsafe-inline'（状态码与技术面契约照旧），非 nonce 档断言 s-maxage，两档混杂判失败——门禁守的是「这一档该有的契约」，不是无条件要求整页 HTML 缓存。nonce 档还有一处已实测的连带形态：整页流式渲染下壳先流出，洞内 notFound 落成软 404（200 + NEXT_HTTP_ERROR_FALLBACK;404 标记），分页族的越界页码即此形态；门禁只在 nonce 档把这一标记按 404 裁决，ISR 档出现同标记照旧红灯。软 404 只影响不存在的 URL（分页族本就 noindex），真实页面的状态码与契约不受影响。Cache Components 的数据缓存（'use cache'）不受影响，受影响的是整页 HTML 的静态生成。是否值得，取决于部署对 XSS 面与首屏缓存的取舍；2026-12-07 William 已拍板默认走 nonce enforce（§6.1 实测零拦截为据），部署方可经 `NAVHUB_CSP_NONCE=0` + `NAVHUB_CSP_REPORT_ONLY=1` 回构建期观察档。
- **style 不随 nonce 收紧**：`style-src-elem` 保留 `'unsafe-inline'`（组件库运行时注入 `<style>`，如 chart；样式注入面远小于脚本），`style-src-attr` 单独成策（React 行内 style 属性，nonce 机制管不到属性）。elem 收敛（逐个注入点挂 nonce/hash）留作后续单独批次，不与脚本 nonce 捆绑上线。
- **验证**：`apps/web/test/csp-policy.test.ts` 守卫 nonce 构建（去 unsafe-inline、禁 strict-dynamic、两档除 script-src 外逐字一致）；隔离栈实测证据见 `~/workspace/verify-logs/frontend-upgrade-1207/fix-61-csp-impl/`（report-only 采集聚合 + enforce 关键页逐项功能验证）。

### 8.6 收口增强：单层互斥微缓存、安全头去重、报告型先行、降级阈值校准与 2GiB 容量账（2026-12-29）

1. **单层互斥微缓存（修复双层 15s+15s≈30s 叠加陈旧，Muse 审计 #1）**：
   - 默认模式 **Mode A（保留应用层，推荐默认）**：`deploy/nginx/58q8-home-microcache-http.conf` 新增 `map $host $navhub_edge_microcache_enabled { default 0; }` 与派生态 `$navhub_home_edge_disabled`（default `1`），接入 `proxy_cache_bypass` 与 `proxy_no_cache`。默认状态下 Nginx 边缘层全量绕过（`X-Edge-Cache: BYPASS`），仅应用层 15s 进程内微缓存生效，**最大陈旧时间严格 ≤ 15s**。
   - 兜底模式 **Mode B（仅限运维显式切换，严禁双开）**：手动将 `$navhub_edge_microcache_enabled` 置 `1` 后，Nginx 边缘缓存激活（含 `proxy_cache_lock on` / `20s`、`use_stale`、`background_update on`）；同时 `navhub_home_x_cache_uncacheable` 收紧为**仅放行新鲜 `"MISS"`（禁用 `"HIT" 0;`）**，防止把应用层已命中的 `"HIT"` 再叠缓存 15s。注意：若关闭应用层（`NAVHUB_HOME_MICRO_CACHE=0`），上游改发 per-request `nonce` CSP，Nginx 的 `navhub_home_csp_weak` / `navhub_home_csp_missing_hash` 会自动拒缓存防跨用户 nonce 泄漏；故 Mode B 仅在能产出纯 hash CSP `MISS` 的上游场景可用。
2. **安全头去重与 HSTS 保留（修复 run `52135473918` 实测双份头，Muse 审计 #6）**：
   - 根因：run `52135473918` 的 `curl-headers-nginx.txt` 实测所有 `[NGINX-*]` 响应均出现 `X-Content-Type-Options` ×2、`Referrer-Policy` ×2（Next.js 上游与 Nginx `add_header` 叠加）。
   - 修复：`deploy/nginx/58q8-home-microcache-http.conf` 新增 `map $scheme $navhub_home_hsts_header`（HTTP 空串自动省略、HTTPS 输出 `max-age=31536000; includeSubDomains`）；`deploy/nginx/58q8-home-microcache-location.conf` 先 `proxy_hide_header X-Content-Type-Options; proxy_hide_header Referrer-Policy; proxy_hide_header Strict-Transport-Security;`，再由 Nginx `always` 统一输出一次（兼顾 Nginx 502/503/504 错误页、HTTPS 单次保留 HSTS 与 200 零重复）；严禁在 Nginx 重复下发 `Content-Security-Policy`。
   - 守卫与 CI：`scripts/nginx-home-microcache-config.test.mjs` 增补互斥开关 default 0、禁 `"HIT" 0;`、`proxy_hide_header`、`$navhub_home_hsts_header`、禁重复 `add_header`、禁 Nginx CSP 断言与反向变异；`.github/workflows/csp-microcache-live-verify.yml` `pull_request.paths` 按 4 类补全（含 `deploy/nginx/**`、`docker/docker-compose.yml` 等，Muse 审计 #7），并真机验 **Mode B（`3080`）+ Mode A 默认仓库态（`BYPASS`）** + 11 个安全头 count ≤ 1（`x-content-type-options`/`referrer-policy` === 1、HTTP 下 HSTS === 0）+ Linux `/proc/<pid>/status` `VmRSS`/`VmHWM`。
3. **报告型先行 → 零违规 → enforce 两阶段推进 + 残余 XSS 风险明示（Muse 审计 #6）**：
   - **Stage 1（观察档 `NAVHUB_CSP_REPORT_ONLY=1`）**：应用层 15s 进程内微缓存仍以纯 hash 档下发 `Content-Security-Policy-Report-Only`（无 `'unsafe-inline'`、无 `'nonce-'`、无 enforce 头重复），`/api/csp-report` 持续采集违规并由 `node scripts/csp-report-aggregate.mjs <log>` 聚合（达成 §6.2 高危外部阻塞 = 0、`eval` = 0）。**Nginx 边缘层在此阶段保持 fail-closed**：因 `$upstream_http_content_security_policy` 为空，Nginx 不缓存未 enforce 响应（匿名 `/` 仍由进程内 15s 微缓存 ~5ms 承接）。
   - **Stage 2（拦截档，取消 `NAVHUB_CSP_REPORT_ONLY`）**：应用层切换仅下发 `Content-Security-Policy`（纯 hash 档、无 Report-Only 头重复）；如需切 Mode B 边缘兜底须先 `nginx -t` 验收。
   - **残余 hash 模式 XSS 风险（明示签收）**：DOM 型注入（不在源 HTML 内）仍被 hash CSP 完全拦截；但**服务端渲染期（SSR）**若被注入一段伪装合法 `self.__next_f.push([` 或 `$R[CBVM](` 前缀且不含 `<script` 的内联脚本，填充期 hash 会一并计算并放行（安全等级弱于 per-request nonce，属可接受性需由审核拍板的风险边界）；此外 `style-src` / `style-src-elem` / `style-src-attr` 仍保留 `'unsafe-inline'`。
   - **勘误**：根布局实际读取环境变量为 `process.env.GA_ID`（`apps/web-overlay/src/app/layout.tsx:297`），非 `NEXT_PUBLIC_GA_ID`。若生产未设 `GA_ID` 则不会下发 `google-analytics` 脚本；启用 `GA_ID` 前须先将其初始化脚本抽为共享常量并纳入 `DEFERRED_LAYOUT_SCRIPTS` 动态哈希。
4. **降级页拒缓存阈值校准与全判据默认生效（Muse 审计 #3）**：
   - `HOME_MICRO_CACHE_MIN_BYTES` 由 `550_000` 上调至 **`650_000`**（高于生产降级页 ~601KB，低于健康生产首页 813KB–981KB；CI 1,649 站种子库仍通过 env `NAVHUB_HOME_MIN_BYTES=300000` 显式校准）；
   - `HOME_MICRO_CACHE_MIN_SITE_COUNT` **`1_000` 默认启用**（`inspectHomeHtml()` 与 `getOrFillHomeMicroCache()` 均 fail-closed：缺 `totalCount` 或低于阈值一律 `'low-site-count'` 拒缓存；注：`extractSiteCountSignal()` 对 flight 内全部 `totalCount` **求和**——2026-12-30 实测生产 `www.58q8.com` 981,664 B 含 612 处 `totalCount`、求和为 **`34,852`**，1,649 站种子库之和约 `3,298`，故生产 `.env` 建议上调 `NAVHUB_HOME_MIN_SITE_COUNT=10000`，介于两者之间，并非笔误；**2026-12-31 已裁定选 A：维持求和口径与生产建议 `10000`，不改 `max` 语义**）；
   - `apps/web-overlay/src/lib/degrade.ts` 导出单一事实源 `HOME_DEGRADED_BANNER_MARKERS`（主横幅 + `下方内容可能不完整` / `未取回最新数据` / `服务未启动或网络不可达`）；`home-micro-cache.ts` 全量匹配并默认启用 `HOME_FALLBACK_COUNT_PAIR_RE` 拒缓存兜底组合 `175/1018`（允许标签/空格/千分位逗号分隔，排除 `1750/10180` 与健康 `180/1294`，信号 `'fallback-count-pair'` 归入 `DEGRADED_CATALOG_SIGNALS` 不误开 60s 熔断）。
5. **2GiB 容量预算合流账（PR #1691 `fb2d749c2` 已在本分支祖先链中，Muse 审计 #2）**：
   - **本轮真实 `apps/api` RSS 量测**（Windows `process.memoryUsage()`，副本自 `源码镜像/data/navhub.db`：`179.06 MB` 主库 + `50.24 MB` WAL，`NAVHUB_JOBS_ENABLED=0`、无 embedding 模型，连打 3 轮 × 9 条热接口）：

| 档位 | 状态 | 启动耗时 | Idle RSS | Idle heapUsed/Total | 热态峰值 RSS | 热态 heapUsed/Total |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| 小档 `#1691`（`heap=320m`，SQLite `cache=16MB / mmap=64MB`） | 冷 WAL 恢复 | 4,237.2 ms | 297.0 MB | 79.4 / 143.0 MB | **334.3 MB** | 120.7 / 166.6 MB |
| 小档 `#1691`（`heap=320m`，SQLite `cache=16MB / mmap=64MB`） | 热库 | 1,489.1 ms | **211.4 MB** | 90.6 / 128.4 MB | **263.6 MB** | 108.1 / 160.8 MB |
| 默认档（无 heap 封顶，SQLite `cache=64MB / mmap=256MB`） | 热库 | 684.5 ms | 217.2 MB | 85.1 / 131.6 MB | 283.6 MB | 129.1 / 169.4 MB |

   - **与 2GiB（2,048 MiB）总容量账对账**（2026-12-26 生产异常基线：`web+api ≈ 970 MB`、`available = 253 MB`、`Swap = 733 MB`、`iowait = 29%`、`api 块读 177 GB/6h`）：

| 组件 | 稳态估算 | 峰值估算 | Compose 硬上限 / 关键参数 | 防 OOM 循环依据 |
| :--- | ---: | ---: | :--- | :--- |
| `api` | ~260–350 MiB | ~350–450 MiB | `mem_limit: 640m` / `heap 320m` / SQLite `16MB+mmap64MB` | 实测冷 WAL 峰值 `334.3 MB` 距 `640m` 余量 `305.7 MB`；`mmap 64MB` 属可驱逐页缓存非 anon heap；embedding 失败已由 PR #1784 熔断 |
| `web` | ~420–550 MiB | ~550–650 MiB | `mem_limit: 1024m` / `heap 384m` / `cacheMaxMemorySize: 32m` / 单槽微缓存 ≤ 2 MB | 保留 `1024m` 防重演 2026-12-12 `761 MB` 撞 `768m` OOM 循环；微缓存仅单槽规范 `/` 不随爬虫参数膨胀 |
| `nginx` | ~25–40 MiB | ~40–50 MiB | `keys_zone=navhub_html:20m`（RAM 元数据），`max_size=800m`（磁盘） | 边缘 15s 微缓存拦截匿名洪峰，避免击穿 `web`→`api` |
| OS / dockerd / sshd / 面板 | ~250–300 MiB | ~300–350 MiB | — | 上线前须在宿主 `ps aux --sort=-rss` 确认无额外常驻大户 |
| **合计（不含 OS 页缓存）** | **~955–1,240 MiB** | **~1,240–1,500 MiB** | **硬上限之和 `1,664 MiB`（`web 1024 + api 640`）** | 稳态留给 OS 页缓存/`available` 约 **`808–1,093 MiB`**，峰值仍留 **`548–808 MiB`**（目标 `available ≥ 512 MiB`、Swap 回落至低位） |

   - **口径声明**：本轮 `apps/api` 量测为 Windows WorkingSet（无 Linux cgroup slab/file-cache 计账、无后台 jobs 与 embedding），不等价生产 Linux RSS；切勿盲目下调 `web mem_limit`。**服务器侧落位与回读手工步**：
     1. 先只读查宿主 `free -m`、`docker stats --no-stream`、`ps aux --sort=-rss | head -n 20`（确认是否有 MySQL/面板等非 NavHub 内存大户）；
     2. 落位 PR #1691 compose 参数（`api mem_limit: 640m` / `heap 320` / `SQLite 16384/64`，`web mem_limit: 1024m` / `heap 384` / `cacheMaxMemorySize: 32MB`）；
     3. 先设 `NAVHUB_CSP_REPORT_ONLY=1` 观察零高危违规与 `eval=0` 后，切 enforce 并按 §8.5 落位 Nginx 片段（确认不重复声明 `proxy_cache_path`、去重安全头）；
     4. 部署后连续观察 24h `MemAvailable`、`SwapUsed`、`iowait`、`api` 块读、首页 TTFB 与 `docker inspect` `OOMKilled` 计数，确认 `web` 峰值持续 `< 650 MiB` 后再评估是否把 `web mem_limit` 收紧到 `896m`。

## 8. 首页 15 秒微缓存 + 填充期精确 hash 档（2026-12-26）

针对 2 核 2G 小机在分面机器人洪峰下每请求重渲染首页导致降级与 TTFB 飙升的根因，匿名零 Cookie/身份头的 GET/HEAD `/` 在 **`NODE_ENV=production`** 下开启应用内单条目 15s 微缓存（`src/lib/home-micro-cache.ts`）：

- **脚本信任（无 `'unsafe-inline'`、无 `'strict-dynamic'`）**：填充请求由 `proxy.ts` 携带进程内随机令牌 `x-home-fill-token` 经 `127.0.0.1` loopback 发起并置 `x-csp-mode: hash`（外部请求伪造的 `x-csp-mode` / `x-home-fill-token` / `x-nonce` / `x-navhub-html-lang` 一律无条件剥离）。`getCspNonce()` 返回 `undefined`，填充期逐段提取可执行内联脚本并实算 `sha256`（`application/ld+json` 仅校验 `JSON.parse()`，不占 `script-src` 体积），与 HTML 字节配对缓存并原样下发。
- **共享缓存禁串话 + 逃生门零侵入**：命中/未命中/暖态响应头一律为 `Cache-Control: private, no-store, max-age=0, must-revalidate` + `Vary: Cookie, Authorization, RSC, Next-Router-State-Tree, Accept-Language`（严禁 `public`/`s-maxage`，防共享反代误缓存串话）。逃生门 `NAVHUB_HOME_MICRO_CACHE=0` 与非 `production` 关闭态不修改 `Cache-Control` 与 `Vary`。
- **unavailable 全集负缓存熔断（防双渲染）**：`manifest-unavailable`（`PREPAINT_SCRIPT_HASHES` 缺失/空/含非法哈希，首请求前置熔断零回环填充）、`partial-script-unavailable`（未闭合 `<script` 或部分脚本哈希异常）、`hash-failed`（WebCrypto 摘要异常）、`fill-timeout`（等待超时立即 `AbortController.abort()` 并熔断）、`fill-failed`、`status-*`、`set-cookie`、`non-html`、`csp-too-large`、`unknown-inline-script`、`nonce-present`、`too-many-hashes` 任一命中即清空缓存条目（绝不共享旧模板）、递增 `generation` 并开启 **60s 负缓存熔断**；冷却期内短路直回 per-request nonce SSR（`Cache-Control: private, no-store, max-age=0, must-revalidate`、`X-Home-Cache: BYPASS-circuit-open`、`X-Home-Cache-Circuit: open`、`X-Home-Cache-Circuit-Reason: <受控枚举>`，零用户数据泄漏）。冷却期满或 `invalidateHomeMicroCache()` 后自动重探，恢复成功打 `X-Home-Cache-Circuit: recovered` 并记恢复日志/计数。真实栈探针：`node scripts/probe-home-microcache.mjs --base-url http://127.0.0.1:3000`（回环不可达诚实输出 `INCONCLUSIVE` exit 2）。
- **零串话与分面机器人隔离**：任何 Cookie、`Authorization`、反代身份头（`x-forwarded-user` / `x-auth-request-*` / `cf-access-*` / `x-navhub-session` 等）、RSC 头或敏感 query（`code`/`state`/`token`/`preview`/`nocache`/`callbackUrl` 等）均 bypass 回现行 nonce 路线并带 `Cache-Control: private, no-store, max-age=0, must-revalidate`；非敏感跟踪/分面/随机爬虫 query 全部合并到单一规范 `/` 槽位（`X-Home-Cache-Query: coalesced`），`/` 固定 `zh-CN` 不按 `Accept-Language` 旁路。
- **降级页绝不入缓存 + 健康恢复自动失效**：多信号守卫（`degradedCatalog:true`、`HOME_DEGRADED_CATALOG_MESSAGE` 同源常量与 `navigation-content.tsx` 共用、体积下限 `NAVHUB_HOME_MIN_BYTES` 缺省 550KB、截断、超限、`Set-Cookie`、非 200、未知内联脚本、残留 nonce）任一命中即拒缓存；暖态保留未过期好模板至 TTL 到期（不续命），冷态透传降级页且 `private, no-store`，健康恢复后下一请求立即入缓存；`invalidateContentCache` 与 `/api/hub` 写成功后同步标 dirty 并递增 `generation` 防在途旧填充回写。
- **逃生门**：运行时设 `NAVHUB_HOME_MICRO_CACHE=0` 即刻关闭微缓存并全量回落 per-request nonce 路线（不改 `Cache-Control`/`Vary`）。
- **残余风险（如实声明）**：DOM 型注入（不在源 HTML 内）仍被完全拦截；服务端渲染期若被注入一段伪装 `self.__next_f.push([` 前缀且不含 `<script` 的脚本，填充期 hash 会一并放行（弱于 per-request nonce）。若复核不接受该残余风险，可改用 `feat/home-cache-arch-1225` 的模板 nonce 重签方案。

### 8.1 零回环进程内守卫补证（2026-12-26）

- 补证基点：`3c4af5fbb0dd57fcbc61bcc4a567a2e2fbc25ce5`（对比 `main@f8cbe58c700622f66399249bf2ea11f6a55214a9`，共同基点 `ca479c8719cf990e0c762f3421f5549592be78c4`，零文件重叠）。
- 执行通道：**进程内 handler / 中间件直调 + 零回环 Playwright `page.route()`（不依赖 `127.0.0.1` 监听，不修改 Clash/防火墙，不修改产品代码）**。
- 宿主阻塞背景：Windows 宿主 `127.0.0.1` / `::1` / `localhost` 监听建连全线 `ETIMEDOUT`（`curl.exe` exit `28`、`next build` Turbopack worker 29 处 `ETIMEDOUT`），WSL2 `Ubuntu-24.04` 虚拟磁盘缺失（`ERROR_FILE_NOT_FOUND`），无 Docker / 无 `gh`。

#### 新增 CI 可跑零回环守卫（由 3 个补证脚本改造）

| 文件 | 作用 | 依赖回环 TCP |
| :--- | :--- | :--- |
| `apps/web-overlay/test/csp-microcache-inprocess-guard.test.ts`（镜像至 gitignored `apps/web/test/`，SHA-256 `abcb96799b49a4bf574a333b5788025e64072f5a5988457f08c6752213276dff`） | 直调 `proxy(NextRequest)`、`home-micro-cache`、`csp-policy`、`degrade`，覆盖 CSP hash 一致性、15s 微缓存命中/失效/合并/旁路/逃生门/60s 熔断/载荷字节与延迟、降级页不缓存与 `STALE-GOOD` 恢复 | 否 |
| `scripts/check-csp-microcache-inprocess.mjs` | 纯 Node 24 CI 运行器，串跑 Vitest 进程内守卫、`probe-home-microcache.mjs --self-test`、`check-csp-headers.mjs` 及可选 `--browser` | 否 |
| `scripts/check-csp-browser-route-guard.mjs` | Playwright `page.route('https://www.58q8.com/', ...)` 在真实 Chromium（1920x1080 / 390x844）下发 hash 档 HTTP CSP 响应头，实测放行匹配 hash 脚本、拦截未授权内联脚本、无横向溢出 | 否 |

#### 实跑命令、退出码与原始数字

- `node scripts/check-csp-microcache-inprocess.mjs --browser --json` → exit `0`（`status: "PASS"`, `mode: "in-process-zero-loopback"`, `timestamp: "2026-12-26T03:50:00.920Z"`）
  - `vitest-inprocess-guard`：exit `0`，`3804ms`
  - `probe-self-test`：exit `0`，`161ms`
  - `csp-headers-contract`：exit `0`，`167ms`（12/12 通过）
  - `browser-route-csp-guard`：exit `0`，`4766ms`
- **① CSP hash 一致性**（`[csp-inprocess-metrics]`）：
  - `prepaintHashes=9`、`totalInline=14`、`execInlineCount=13`、`ldJsonCount=1`、`ldJsonInvalid=0`、`missingHashes=0`、`ldJsonLeakedIntoCsp=0`、`manifestPreflightFillCalls=0`、`cspBytes=1386`。
  - 三档策略（`hash` / `nonce` / `transition`）除 `script-src` 外逐字一致；伪造 `x-csp-mode` / `x-home-fill-token` / `x-nonce` 在 `/sites` 被剥离；合法内部令牌通路保留 `x-csp-mode: hash` 并剥离 `cookie`/`authorization`/`x-home-fill-token`。
  - Chromium `page.route`（`zero-loopback-route-intercept`）：`1920x1080` 与 `390x844` 均为 `status=200`、`xHomeCache="HIT"`、`cacheControl="private, no-store, max-age=0, must-revalidate"`、`allowed=1`、`blocked=null`、`cspErrorSeen=true`、`consoleErrorCount=1`、`overflow=false`。
- **② 15s 微缓存命中 / 失效 / 熔断与载荷统计**：
  - `ttlMs=15000`（`+14999ms` HIT，`+15000ms` MISS 重填，`ttlBoundaryFills=3`）、`cooldownMs=60000`。
  - `fillCallsForColdWarmCoalHead10Hits7Bypasses=1`（冷 `MISS` + 热 `HIT` + 非敏感 query 合并 `coalesced` + `HEAD` 空体 + 10 次连续 `HIT` + 7 类个性化/敏感旁路均只触发 **1** 次填充）。
  - `unknownScriptCircuitFills=2`（未知内联脚本首跳 `BYPASS-unknown-inline-script` + `x-home-cache-circuit: open` + 冷却期短路 `BYPASS-circuit-open` 零双渲染；60s 到期后自动恢复 `MISS` + `x-home-cache-circuit: recovered`）。
  - 逃生门 `NAVHUB_HOME_MICRO_CACHE=0` 与 `NODE_ENV=development` 关闭态零侵入；`apps/web-overlay/src/app/api/hub/[...path]/route.ts` 与 `apps/web-overlay/src/lib/github.ts` 语义正则确认均 import 并调用 `invalidateHomeMicroCache()`；在途旧填充遇失效不回写、`dirty=true`。
  - 载荷字节（模拟完整首页形态 HTML）：`identity=605235 B`、`gzip=2708 B`、`br=1528 B`。
  - 进程内连续 10 次 `HIT` 延迟（ms）：`min=1.525`、`p50=2.923`、`p95=6.85`、`max=6.85`、`mean=3.148`。
- **③ 降级页不缓存 + `STALE-GOOD` + 恢复**：
  - `degraded-catalog` / `degraded-banner` / `low-volume` / `truncated` 连续两次均回 `BYPASS-<reason>` 且 `fills=2`（绝未入缓存）。
  - 暖态好模板遇降级回 `STALE-GOOD`（不续命），满 15s 后再遇降级立即转为 `rejected`（`warmStaleGoodThenExpiredRejectFills=3`）；冷态降级后健康页立即 `MISS → HIT`。
- **其余定向校验**：
  - `pnpm exec vitest run apps/web/test/csp-microcache-inprocess-guard.test.ts apps/web/test/home-micro-cache-1226.test.ts apps/web/test/home-degraded-banner-guard.test.ts apps/web/test/csp-policy.test.ts apps/web/test/security-headers.test.ts scripts/probe-home-microcache.test.mjs` → exit `1`，`5 passed / 1 failed (6)`、`62 passed / 1 failed (63)`；唯一失败为既有镜像漂移 `apps/web/test/security-headers.test.ts:317`（见下）。
  - `node scripts/check-frontend-typecheck.mjs` → exit `0`（`错误 0 个`）。

#### 既有镜像漂移登记（未顺手修改）

`node scripts/check-web-overlay.mjs`（于 `3c4af5fb` 基线执行，exit `1`，`3 个漂移，0 个缺失`）：

1. `apps/web/next.config.js` vs `apps/web-overlay/next.config.js`（缺 `https://zz.bdstatic.com`，导致 `security-headers.test.ts:317` 单条失败；临时对齐时该套件 29/29 通过）。
2. `apps/web/src/app/page.tsx` vs `apps/web-overlay/src/app/page.tsx`（合入前已有差异）。
3. `apps/web/src/lib/storage-adapter.ts` vs `apps/web-overlay/src/lib/storage-adapter.ts`（合入前已有差异）。

注：CI / Docker 的 `node scripts/vendor-web.mjs` 会以 `apps/web-overlay/` 覆盖 `apps/web/`；本次未修改以上 3 个文件。

#### 证据边界说明（如实标注）

- **已证（零回环，CI 可直接复跑）**：上述三项核心行为、全部 60s 熔断短路/恢复、`hub`/`github` 写失效接线、真实 Chromium 对 hash 档 HTTP `Content-Security-Policy` 响应头的放行/拦截与 1920/390 零溢出、前端 tsc 0 错。
- **未在本宿主取得（待可回环 Linux CI runner 补齐）**：完整 `API + next build/start` HTTP 线协议响应头原文、真实生产构建首页 1920/390 全页截图、真实构建 HTML 字节数与网络 TTFB（现成探针 `scripts/probe-home-microcache.mjs` 可直接在 Linux runner 上执行）。

### 8.2 四旅程探针升级、Linux CI 补证工作流与复核阻塞记录（2026-12-26）

- **本机回环复测（2026-12-26）**：`127.0.0.1` 监听成功但 `http.get` 返回 `ETIMEDOUT`、`curl.exe` exit `28`（`Connection timed out after 5015 milliseconds`）；`::` 监听成功但 `fetch http://localhost:<port>/` 返回 `UND_ERR_CONNECT_TIMEOUT`；`wsl -l -v` 无发行版，无 Docker，无 `gh` CLI，`git ls-remote github "refs/pull/*"` 无本分支 PR。真栈 HTTP 四旅程日志、真实 `next build` payload 与 1920/390 生产构建首页截图均**严禁以合成夹具冒充**，须由可回环 Linux CI runner 补齐。
- **探针与守卫升级（先红后绿）**：
  - `scripts/probe-home-microcache.mjs`：增加 `--expect-degraded`（严格要求双 `200` + `BYPASS-degraded-*`/`low-volume`/`truncated` 等，拒绝 `HIT`/`MISS`/`STALE-GOOD`/`circuit-open`）、真实响应体 `identity`/`gzip`/`br`/`cspHeaderBytes`、连续 `HIT` 延迟分位、`HEAD` 空体、内联脚本 `sha256` 逐段审计（含未命中脚本 120 字符前缀采样）、`--dump-headers` 脱敏响应头线协议快照、stdout JSON 输出（后续为清零 CodeQL `js/http-to-file-access` 移除 `--out`/`writeFileSync`，改由调用方 `>` 重定向）与可选 `--screenshot-dir`（真栈 Chromium 1920×1080 / 390×844 全页截图）；CLI 入口改为 `isMainModule()` 保护，支持纯函数单测导入。
  - `scripts/probe-home-microcache.test.mjs`：先红 `5 failed | 2 passed (7)` → 绿 `7 passed (7)`；仓外临时目录反向变异 `3/3` 全抓（`accept-HIT-in-degraded`、`drop-missing-hash`、`drop-mutex-throw`）。
- **Linux CI 真栈补证工作流与 PR 草稿（返修单 2 已合流 `main@429b06da`）**：
  - `.github/workflows/csp-microcache-live-verify.yml`（支持 `push: ['feat/csp-hash-microcache-*']`、`pull_request` 受限路径与 `workflow_dispatch`，合并前可自动真跑；已修正头注释 Phase B/C 顺序）：在 `ubuntu-latest` 依次跑 Phase A（健康中枢 + 四项契约 + 真实 payload 本地重压缩口径 `compressionNote` + 1920/390 截图强断言 `x-home-cache` 为 `HIT`/`MISS` 且 CSP 为 hash 档）、Phase B（健康中枢 + 超 8192B `NAVHUB_CSP_REPORT_URI` 触发真实 `csp-too-large` 熔断）、Phase C（不可达中枢 `http://127.0.0.1:1` 验证降级不入缓存），`if: always()` 上传 `csp-microcache-live-evidence`。
  - 探针单测 CI 覆盖：`vitest.config.ts:92` 含 `scripts/**/*.test.mjs`，`.github/workflows/ci.yml:240` 执行 `pnpm test --shard=${{ matrix.shard }}/3`，已自动覆盖 `scripts/probe-home-microcache.test.mjs`。
  - PR 草稿：`deliverables/csp-hash-microcache-1226/pr-draft.md`。
- **Next.js 16.5.3 静态审计风险（待 Linux CI 首轮实测核实，未盲改产品代码）**：
  - `apps/web/node_modules/next/dist/compiled/react-dom/cjs/react-dom-server-legacy.node.production.js` 含 `$RX=`（:6610）、`$RB=[];$RV=`（:6615）、`$RM=new Map;$RR=`（:6626），`react-dom-server.browser.production.js` 含 `requestAnimationFrame(function(){$RT=performance.now()});`（:2494），`create-server-inserted-metadata.js` 含 `document.querySelectorAll('body link[rel="icon"], body link[rel="apple-touch-icon"]')`（:17），而 `apps/web-overlay/src/lib/home-micro-cache.ts` 当前 `NEXT_STREAM_HELPER_RE` 未覆盖上述前缀；Linux CI Phase A 产出的 `missingHashes[].preview` 可直接定性。

### 8.3 Actions run `51906443923` 根因定性与最小化白名单修复（2026-12-26）

- **远端运行核查**：`https://github.com/xujinlong76-star/znwzdh/actions/runs/51906443923`（`f3564f0`，`push` 触发，`3m 1s`）状态 `Failure`：步 11 退出码 `1`，已产出 `5.03 MB` 的 `csp-microcache-live-evidence` artifact；GitHub 未登录态不可展开步 11 日志/下载 artifact，REST API 对匿名 IP 限流（403），且无关联 PR。
- **本地真栈复现（`next build --webpack` + 进程内 Fastify 6,760 站快照 + 真实 `x-csp-mode: hash` `/` 内部填充）**：
  - 旧实现实跑触发 `[home-micro-cache] circuit opened reason=unknown-inline-script cooldownMs=60000 unknown=9`（`CAPTURED_BYTES=960579`、`COLD_FILL_MS=2429.1`），`hasNonce=0` 正常生效；
  - 9 段失配脚本确认为：7 段 Next.js 16 `<Script strategy="beforeInteractive">` 的 `(self.__next_s=self.__next_s||[]).push([0,{"children":"...","id":"<prepaint-id>"}])` 封装、1 段 `requestAnimationFrame(function(){$RT=performance.now()});`、1 段 `$RB=[];$RV=function(a){...};\n$RC=function(a,b){...};$RC("B:0","S:0")`。
- **最小化密码学严格修复**：
  - `apps/web-overlay/src/lib/home-micro-cache.ts`：新增 `extractPrepaintScriptFromNextS()`（严格限制 `{ children, id }` 双键且 `id` 属于 7 个预绘白名单，并在 `inspectHomeHtml()` 实算 `sha256(children)` 校验命中 `PREPAINT_SCRIPT_HASHES`）；`$RT` 与 `$RB=[];$RV=;$RC` 采用逐字精确匹配 + 受限 `$RC("X:n","Y:n")` 尾部；伪造内容/多余键/拼接代码一律拒缓存。
  - `.github/workflows/csp-microcache-live-verify.yml`：新增 `if: failure()` 诊断摘要步（打印 `summary.txt`、`failures[]`、`payloadMetrics`、`inlineAudit` 与 `web-phase-*.log` 末尾 20 行，零 secrets）。
- **验证证据（已合流 `github/main@aa1a9bef6`）**：
  - 先红：`apps/web/test/home-micro-cache-1226.test.ts` → `1 failed | 16 passed (17)`；
  - 绿灯：6 个定向套件 `71 passed (71)`（`4.65s`）；`check-frontend-typecheck` 错误 `0`；工作流 YAML 解析 `12 steps`；
  - 真实 `real-hash-home.html` 复核：`totalInline=14`、`execInline=12`、`ldJson=2`、`hasNonce=0`、`unknown=0`、`identityBytes=960579`、`offlineGzip6Bytes=239869`、`offlineBrQ5Bytes=115008`（`local-recompressed` 口径）。

### 8.4 Actions run `51916940244` → `51923120827` → `51924881484` 三 Phase 真栈全绿闭环（2026-12-26）

- **run `51916940244`（`4ecde35bb`）artifact 实证**：`web-phase-a.log` 实报 `unknown=1`（7 段 `self.__next_s`、2 段 React 流式引导、3 段 `self.__next_f` 均已命中），唯一未命中为 Next.js 16 Turbopack `(globalThis["TURBOPACK"] || (globalThis["TURBOPACK"] = [])).push({"otherChunks":[...]})`；另发现工作流子 shell 未 `exec` 引发 Phase B/C `EADDRINUSE` 误打 Phase A 残留进程（导致 Phase B 假绿、Phase C 未真跑），以及 CI `pnpm seed`（1,649 站）首页 446KB 低于生产默认 550KB。
- **修复与合流（`85af6bfcc` → `887eff088`，已合入 `github/main@b8577b19d`）**：
  - `apps/web-overlay/src/lib/home-micro-cache.ts`：新增 `isValidTurbopackChunkPush()` 与 `isValidNextFlightScript()` 严格 JSON 校验（拒绝数组模块工厂、越界路径、尾随语句与未知元组）；对齐 Phase C 显式降级信号（`degraded-catalog`/`degraded-banner`）优先于软熔断（拒缓存且回落 per-request nonce CSP，硬故障仍熔断）；抽取 `DEV_SW_CACHE_CLEANUP_SCRIPT` 至 `apps/web-overlay/src/lib/dev-sw-cleanup-script.ts`，拼接已校验 `[1, string]` flight 分片并按实际命中动态实算 `dev-sw-cache-cleanup` / `baidu-auto-push` 的 `sha256`（零静态抄 hash；若生产开启 `NEXT_PUBLIC_GA_ID`，上线前需同步确认 `google-analytics` `afterInteractive` 动态放行）。
  - `.github/workflows/csp-microcache-live-verify.yml`：子 shell 改 `exec node`、独立端口 `3000/3001/3002`、`wait_http` 改非 5xx 与 PID 存活检查、`DB_PATH` 移出 artifact、CI 传入 `NAVHUB_HOME_MIN_BYTES=300000`（生产默认保持 `550_000`）、Phase B 加 `--expect-circuit-reason csp-too-large`。
  - `scripts/probe-home-microcache.mjs`：新增 `--expect-circuit-reason` 与大小写无关 `hasVaryToken()`。
- **终局实证（run `51924881484`，`Success`，`3m 2s`）**：
  - `A_healthy_bypass=0 B_unavailable=0 C_degraded=0`（step 12 跳过），artifact ID `17903476313`（`676,683` B，`sha256:d3caa1ddca421d8ddbbabca9784c37005e7e7ac3da26a6ca86f88554e0908807`）已入仓 `deliverables/csp-hash-microcache-1226/live-verify-51924881484/`。
  - Phase A：`MISS → HIT`、`HEAD` 空体、`coalesced`、Cookie/Auth/敏感 query 旁路独立 nonce、`/sites` 伪造头剥离、`inlineAudit: missingHashes=[]`（15/13/2）、`identityBytes=441116 / gzipBytes=86906 / brBytes=42339 / cspHeaderBytes=1980`（`local-recompressed`）、10 次 `HIT` `p50=5.342ms / p95=8.076ms`、`home-1920.png` & `home-390.png` 均 `200 / HIT / hash / 0 consoleError / 0 cspViolation / overflow=false`。
  - Phase B：真触发 `BYPASS-csp-too-large` → `BYPASS-circuit-open`（`open` / `csp-too-large`）。
  - Phase C：连续两次 `BYPASS-degraded-catalog`（`closed`、`Vary` 含 `Cookie` 与 `RSC`）。
  - `Vary` 备注：直出响应（`MISS`/`HIT`/`HEAD`/`coalesced`/`BYPASS-degraded-catalog`）均含完整 `Cookie, Authorization, RSC, Next-Router-State-Tree, Accept-Language, Accept-Encoding`；`NextResponse.next()` 旁路（`cookie-*`/`auth`/`sensitive-query`/`forged-headers-sites`）被 Next 16.5.3 管线覆写 `Vary`，由 `Cache-Control: private, no-store, max-age=0, must-revalidate` 兜底禁共享缓存。

### 8.5 仓库内 Nginx 15s 微缓存防击穿配置与落位/回滚步骤（2026-12-27）

- **交付文件（仅入仓库，不直改服务器现网 Nginx）**：
  - `deploy/nginx/58q8-home-microcache-http.conf`（`http {}` 上下文：`proxy_cache_path /www/server/nginx/proxy_cache/navhub`、`keys_zone=navhub_html:20m` 与现网 `58q8-cache-zone.conf` 对齐，附请求旁路/上游拒缓存 `map`；若现网已声明同路径 `proxy_cache_path`，仅合入 `map` 块避免 `nginx -t` 冲突）；
  - `deploy/nginx/58q8-home-microcache-location.conf`（`server {}` 内 `location = /`：`proxy_cache_valid 200 15s`、`proxy_cache_key "$scheme$proxy_host/"`、`proxy_cache_lock on`、`proxy_cache_lock_timeout 20s`、`proxy_cache_lock_age 20s`、`proxy_cache_use_stale error timeout updating http_500 http_502 http_503 http_504`、`proxy_cache_background_update on`、剥离外部伪造头、`X-Edge-Cache` 可观测头）；
  - 守卫测试：`scripts/nginx-home-microcache-config.test.mjs`（动态解析 `home-micro-cache-classify.ts` 单一事实源 + 反向变异 6 项）。
- **与安全口径的配合关系**：应用层仍下发 `Cache-Control: private, no-store, max-age=0, must-revalidate`（浏览器与下游 CDN 永不缓存）；Nginx `proxy_ignore_headers Cache-Control` **仅**配合全量 `proxy_cache_bypass`（非 GET/HEAD、Cookie、Authorization、7 个反代身份头、7 个 RSC 头、21 个敏感 query）与全量 `proxy_no_cache`（要求 `X-Home-Cache ∈ {HIT,MISS}`、`X-Home-Cache-Circuit ∈ {closed,recovered}`、无 `Set-Cookie`、`script-src` 必含 `'sha256-` 且禁 `'unsafe-inline'/'nonce-'/'strict-dynamic'/'unsafe-eval'`）使用——降级页、熔断页、个性化页与 4xx/5xx 均绝不入缓存。
- **人工落位步骤（仅获批上线窗口执行）**：
  1. 先备份现网 Nginx 主配置与 `www.58q8.com` 站点配置（含旧 `location = /` 规则）。
  2. 将 `deploy/nginx/58q8-home-microcache-http.conf` 与 `deploy/nginx/58q8-home-microcache-location.conf` 同步到 `/www/wwwroot/www.58q8.com/deploy/nginx/`（确保 `proxy_cache_path` 目录 `/www/server/nginx/proxy_cache/navhub` 属主与 Nginx worker 一致）。
  3. 在 `nginx.conf` 的 `http { ... }` 加入 `include /www/wwwroot/www.58q8.com/deploy/nginx/58q8-home-microcache-http.conf;`（**若现网 `58q8-cache-zone.conf` 已声明 `/www/server/nginx/proxy_cache/navhub` 与 `navhub_html:20m`，仅合并 `map` 块，勿重复声明 `proxy_cache_path`**）。
  4. 在 `www.58q8.com` 的 `server { ... }` 加入 `include /www/wwwroot/www.58q8.com/deploy/nginx/58q8-home-microcache-location.conf;`，保留/合并原有 `HSTS` 等 `add_header`（Nginx location 内定义 `add_header` 后不会继承 server 级 `add_header`），确认无重复 `location = /`。
  5. 执行 `nginx -t && nginx -s reload && rm -rf /www/server/nginx/proxy_cache/navhub/*`。
  6. 验收：`nginx -t` 必须通过；**默认 Mode A（`edge=0` 仅留应用层 15s 微缓存）**下 `curl -sSD - -o /dev/null https://www.58q8.com/` 连打两次应见 `X-Edge-Cache: BYPASS`、`X-Home-Cache: MISS → HIT`、`script-src` 无 `'unsafe-inline'`/`'nonce-'`、安全头（`X-Content-Type-Options`/`Referrer-Policy`/`Strict-Transport-Security`）各仅出现 1 次且 HTTPS 保留 HSTS；带 `-H 'Cookie: test=1'` 应见 `X-Edge-Cache: BYPASS` 与 `'nonce-'`；`https://www.shanyanghu.com` 首页 `200`。若切换 Mode B 边缘兜底（显式把 `$navhub_edge_microcache_enabled` 置 `1`），须先确认上游返回新鲜 `X-Home-Cache: MISS` + 纯 hash CSP，并复验 `X-Edge-Cache: MISS → HIT` 与零双份头。
- **回滚步骤**：
  1. 注释/移除上述两行 `include`（或恢复步骤 1 备份）。
  2. 执行 `nginx -t && nginx -s reload && rm -rf /www/server/nginx/proxy_cache/navhub/*`。
  3. 如需同时关闭应用进程内微缓存：环境变量设 `NAVHUB_HOME_MICRO_CACHE=0` 并重启 `web` 容器（立即全量回落 per-request nonce 路线）。
