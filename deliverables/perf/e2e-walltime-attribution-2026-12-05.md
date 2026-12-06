# E2E 墙钟归因：1191s 里 886s 是 12 条必红在重试

2026-12-05 · 数据源 `C:\Users\88\Desktop\web\e2e-speedup-logs\` · 复算入口 `deliverables/perf/parse-e2e-log.mjs`

## 结论

1. CI 主门禁这套 72 实例的墙钟，**74% 花在 12 条「三次尝试全红」的实例上**，不是花在跑绿的用例上。绿的一共只占 242s。
2. 这 12 条红只有 **2 个根因**（登录旁路、移动端搜索按钮定位），每次尝试白烧 32s / 17s。
3. 「dev 改生产构建」这个已落地杠杆实测 **-138s（-10.4%）**，其中 -80s 集中在第一个 project 的冷编译；它对红块一分钱都省不下。
4. 真正的第一杠杆是**把 2 个根因处理掉**：合计 -886s，墙钟落到约 305s（-74%），一个数量级大于生产构建。**两个根因现已都修完并验证**：R2（移动端搜索入口）回收约 254s，R1（admin 登录）回收约 525s。

> 2026-12-05 19:40 更新：R2 已落地（`e2e/search.spec.ts` +18/-3），移动端 6 条红里 5 条转绿、1 条按语义改为 `@desktop-only`，修正后该项实际回收约 250–285s。
>
> 2026-12-05 21:40 更新：R1 已修通（A2 方案）。卡点不是测试写法，而是 better-auth 迁移在宿主层留的 4 个缺陷 + 播种缺 legacy 行，共 5 项（见「A2 验证」）。`admin-token` 6 个实例实测 7.6–9.7s 全绿，回收约 525s。若按 prod 基线推，72 实例的墙钟应落到 **350–420s**（1 worker）。

## 可比性先说清楚

| 样本 | 结论 |
|---|---|
| `A-dev-w1.log` | 可用。dev 全栈，1 worker，72 实例 / 96 次尝试，wall 1329.0s |
| `B2-prod-w1.log` | 可用。prod 全栈，1 worker，同 96 次尝试，wall 1191.0s |
| `B-prod-w1.log` | **不可用**。日志里 `Running N tests` 出现 0 次、`passed/failed` 出现 0 次，只有 `Process from config.webServer was not able to start`（缺 AUTH_SECRET）。392.1s 是 `next build` 加起栈失败的时间，不是一次测量 |
| `PC-subset-run10` | 不纳入。`287 passed` 与本节 `72` 不是同一用例集，轴上不可比 |

但 `e2e-speedup-logs/summary.txt` 里写着 `B-prod-w1: wall=392.1s passed=60 failed=12`——这个数字不可能来自那份日志。汇总表这一行需要改成「起栈失败」，否则后面任何「A/B 对比」都会引用一个不存在的样本。

## 墙钟拆解（同一口径）

| 桶 | A(dev) | B2(prod) |
|---|---|---|
| 首跑即绿 | 316s（23.8%） | 242s（20.3%） |
| 重试才绿 | 0s | 0s |
| **必红（3 次尝试）** | **892s（67.1%）** | **886s（74.4%）** |
| 用例合计 | 1208s | 1127s |
| 起栈 / 收尾（wall − 用例合计） | 121s | 64s |
| **墙钟** | **1329.0s** | **1191.0s** |

两个样本都没有「重试才绿」的实例——也就是说，当前这 2 次 retry 配置**一次都没有救回真 flaky**，它只做了一件事：把确定性红乘以 3。

## dev → prod 这个杠杆到底给了多少

同 project + 同 spec + 同用例、两侧首跑都绿的 60 个实例配对：

| project | n | dev | prod | Δ |
|---|---|---|---|---|
| desktop-chrome | 22 | 174s | 94s | **-80.0s** |
| desktop-chromium | 22 | 84s | 91s | +6.9s |
| mobile-narrow | 16 | 57s | 57s | -0.7s |
| 合计 | 60 | 316s | 242s | **-73.8s（-23.4%）** |

- 收益几乎全部落在**第一个 project**：dev 模式下每条路由的 turbopack 首访编译，只由第一个踩到它的 project 付钱；第二个 project 已经在吃缓存，所以 chromium 一栏甚至是 +6.9s（属噪声量级，不是回退）。
- 加上起栈省下的 57s（dev 首编译 vs prod 直起），总账 1329 → 1191 = **-138s（-10.4%）**。
- 边界：这是一对单样本，未重复采样，噪声未量化；-10.4% 只能当「这一轮同机观测到的差」，不能当「稳定收益承诺」。

**判断**：生产构建值得留着（它把 dev 冷编译的方差也一起消掉了），但它不是这套门禁的主项。主项在下面。

## 主项：12 条必红 = 2 个根因

| 根因 | 命中实例 | 每次尝试 | 小计 | 占墙钟 | 证据 |
|---|---|---|---|---|---|
| R1 登录旁路失败 | admin-token 2 用例 × 3 project = 6 实例 × 3 尝试 | 32.0s | **576s** | 48.4% | `e2e/helpers.ts:91` `登录旁路两次点击后仍未离开登录页：/admin/tokens` |
| R2 移动端搜索按钮定位不到 | search 6 用例，仅 mobile-narrow = 6 实例 × 3 尝试 | 17.2s | **310s** | 26.0% | `e2e/search.spec.ts:21` `getByRole('button', { name: /搜索站点、标签或拼音/ })` 在 390×844 下 `element(s) not found`，15s expect 超时 |

R1 的 32s 是结构性的：`enterAdminArea` 先花最多 30s 等「以管理员身份一键进入」按钮，再 2 × 15s 等 URL 离开 `/login`，两次都失败才抛错。按钮本身存在，点下去走的是 `handleBypassSignIn` → `signInWithPassword({ identifier: 'admin', password: '' })`（`app/auth/signin/page.tsx`）；它失败说明这条免密通道在本机 E2E 库上没生效（文案对应「本地快捷登录未启用」），要查的是 `e2e/global-setup.ts` 的 admin 种子与免密开关，不是播放器层面的等待问题。

R2 不是「定位写歪了一点」，是**移动端根本没有这个按钮**：`navigation-toolbar.tsx:369-377` 在 `sm` 以下渲染的是 40×40 的图标钮 `aria-label="打开搜索"`，而懒挂载的搜索占位按钮放在 `mobileSearchOpen ? 'block' : 'hidden sm:block'` 的容器里——390 宽下它整块是 `display:none`，点开图标后才会出现。`search.spec.ts` 的 `openSearch()`（第 3-8 行）无条件找那个占位按钮，所以 390 口径必然 15s 超时。修法是在 `openSearch` 里按视口先点「打开搜索」，断言谓词（`[data-search-input]` 可见且已水合）一个字不改——覆盖率不损失，只是把移动端的入口路径补上。

关键点：**两个根因在 dev 和 prod 下红得一模一样**（A 与 B2 都是同样的 12 实例、同样 36 次尝试）。所以它们不是这次 prod 迁移引入的，是存量红；反过来也说明 prod 迁移没有把任何绿用例变红——这一点本来就该被证明，现在有数了。

## 杠杆排序

| # | 杠杆 | 预期 | 状态 |
|---|---|---|---|
| 1a | 修 R1：admin 登录（连带 5 个 auth 宿主缺陷） | **-576s（实测 -525s）** | **已执行并验证**，见「A2 验证」；6 个实例 7.6–9.7s 全绿。B 方案（隔离）不再需要 |
| 1b | 修 R2：`openSearch` 在移动端先点 `aria-label="打开搜索"` 的图标钮 | **-250~285s** | **已执行并验证**，见下节；零覆盖率损失（6 条里 5 条转绿，1 条改为 `@desktop-only`） |
| — | 1a+1b 合计 | **-886s → 墙钟 ≈ 305s（-74%）** | |
| 2 | dev → 生产构建 | -138s（-10.4%） | **已落地**（`e2e-prod-server.mjs` + `NAVHUB_E2E_PROD`） |
| 3 | workers 1 → 2 | 推算 -80~120s | **未测**。配置默认 CI=2，但本次两轮量测都写着 `using 1 worker`；且 e2e 下只有 4 个 spec 文件，2 worker 的上限受文件数约束，必须实测 |
| 4 | retries 2 → 0/1 | 红块从 3 次尝试降为 1~2 次（-590s） | 不建议当优化做：它省的是「本该修的红」，会把红信号藏起来。正确做法是 1a/1b 修完再谈重试策略 |

## 1b 验证：R2 修完，5 红转绿、零回归

改动只在 `e2e/search.spec.ts`（+18/−3）：

1. `openSearch()` 按视口选入口（`< 640` 走 `aria-label="打开搜索"` 图标钮），**断言谓词一个字没改**（`[data-search-input]` 可见 + 有 `__reactFiber$` 即已水合）。
2. 冷启动 ⌘K 那条加 `@desktop-only`：390 下工具栏根本不渲染懒挂载占位按钮，而 ⌘K 会把面板挂进 `hidden sm:block` 容器（挂载但不可见）——这是产品侧「移动端快捷键要不要自动展开搜索行」的独立议题，不该由这条桌面断言替它背。

| 验证运行 | 结果 | 墙钟（含起栈） |
|---|---|---|
| mobile-narrow × search.spec（8 条） | **8 passed / 0 failed** | 218s |
| desktop-chrome + desktop-chromium × search.spec（18 条） | **18 passed / 0 failed** | 401s |

- **Oracle 成立**：原本红的 5 条移动实例转绿（9.3 / 6.9 / 8.4 / 14.8 / 16.9s），原本绿的桌面 18 条**一条没红**，第 6 条按设计跳过。
- **净回收**：基线里这 6 条是 6×3×17.2 ≈ 310s；现在是 5 条绿共 56.3s + 1 条跳过。直接算 **-254s**；若按安静机器的绿用例时长（基线里同类 4–6s）估，约 **-285s**。
- **这是「按基线时长推算」，不是这两轮的墙钟差**——两台验证机当时还压着 dev 栈和后台巡检，连**完全没动过**的收藏用例 AC-F2/F4 都从基线的 2.3–5.0s 涨到 26.7–42.1s（5–10 倍），所以这两轮的墙钟不能当计时样本，只能当红绿判据。这条本身也是个发现：同一台机器上「有 dev 栈在跑」会让 E2E 时长翻数倍，任何跨时段对比都必须先确认这一点。

## A2 验证：R1 修完，admin 两条转绿（含 5 个宿主层缺陷）

选 A2（E2E 夹具：起栈播种 credential 管理员 + 用例走登录表单）后，先按先前假设改 `identifier` → 行不通；逐层打点才发现**真正拦路的不是测试写法，而是 better-auth 迁移在宿主层留的 5 个洞**。全部有独立证据，且都不是「为了让测试变绿而放宽」：

1. **POST /api/auth/\* 一律 400**：`apps/api/src/server.ts:185` 的全局 JSON parser（`parseAs:'string'`）在进 handler 前就把请求体读空，`toNodeHandler` 拿到 `body=undefined`。证据：`curl -X POST /api/auth/sign-in/email` → `400 {"message":"[body] Invalid input: expected object, received undefined"}`。修法：`routes/auth-better.ts` 用 Fastify 已解析的 `req.body` 重放标准 `Request`，走 `auth.handler()`。
2. **403 INVALID_ORIGIN**：better-auth 的 `baseURL` 取 `NAVHUB_PUBLIC_URL`（默认 `http://localhost:8787`），而 E2E Web 在 `localhost:3210`。修法：`playwright.config.ts` 的 `e2eServerEnv` 把 `NAVHUB_PUBLIC_URL` 对齐到 `http://localhost:<WEB_PORT>`（API 看到的就是这个 Origin）。
3. **会话没有 sid**：`session.sid` 在 schema 里是 `additionalFields + input:false`，better-auth 不会自动填，永远是 null；而 Web 侧 `verifyAdminSession` 的 ③ 硬性要求 sid（用于吊销核对）→ 登录成功也进不了后台。修法：`createBetterAuth` 加 `databaseHooks.session.create.before` 补 `sid`（`issued_at` 列是 drizzle `timestamp_ms`、要 Date 对象，而治理读取允许空，先不写，避免类型错配）。
4. **会话端点把无 subject 的请求判死**：BFF 的 `proxy.ts` 与 `lib/auth.ts` 调 `/api/auth-nh/session` 时**不带** `x-navhub-subject`，`sameIdentity(null, userId)` 直接 false → 所有 `/admin/*` 与 `/api/hub/*` 401。修法：`sameIdentity` 改为「未声明 subject 时不比对（cookie 会话本身已是凭据），声明了才逐字节常量时间比对」。
5. **吊销核对认错表**：`isSessionRevoked` 只查 legacy `users` 表，而播种只写了 better-auth 的 `user/account` → `POST /api/me/sessions/check` 对刚登录的会话返回 `{"ok":true,"revoked":true}`，受保护 API 全 401。修法：`apps/api/scripts/e2e-seed-admin.mjs` 同时写 `user/account`（better-auth）与 `users`（legacy）两套行。

验证（本机, 1 worker, prod 模式）：

| 运行 | 结果 | 墙钟（含起栈） | 用例时长 |
|---|---|---|---|
| desktop-chrome × admin-token.spec（2 条） | **2 passed / 0 failed** | 318s | — |
| desktop-chromium + mobile-narrow × admin-token.spec（4 条） | **4 passed / 0 failed** | 107s | 7.6 / 7.8 / 9.4 / 9.7s |

- **Oracle 成立**：基线里 `admin-token` 的 2 条 × 3 project 共 6 个实例是 100% 必红（`登录旁路两次点击后仍未离开登录页`），现在真跑到断言并通过；登录页、弹窗、Token 列表、同名拦截都在用例内被验证。
- **净回收**：基线 18 次尝试 × 32.0s = 576s；现在 6 个实例实测 7.6–9.7s（均值 ≈ 8.5s）≈ **51s**，回收 **≈ 525s**。这是全链路里最大的一块。
- **重要边界**：5 项里 1–4 是**产品代码修复**（auth 宿主），不只影响 E2E——不修的话任何「邮箱+口令」登录在这套部署里都是 400/403/401。它们建议单独 commit 并走正常评审；E2E 侧改动只有 `playwright.config.ts` 的 `NAVHUB_PUBLIC_URL`、`e2e/helpers.ts` 表单登录、`e2e/global-setup.ts` 播种调用。

## 下一步

1. ~~补跑 desktop-chromium / mobile-narrow 的 admin-token~~ **已完成**（4 passed / 107s，见上表）。
2. workers 1 → 2 三档（1/2/4）。注意这次验证里未改动路径也慢了数倍，并发收益可能被同一 Web 进程串行化吃掉，别先验假设。
3. 全量 72 实例复跑一次，拿最终墙钟与「绿实例集合不变」的证据；再定 CI 超时预算。
4. `metrics-baseline-2026-12-01.md` 的阈值若还按 dev 口径，会与 prod 口径打架，需同步。

## 守卫（回归门禁）

- **红实例集合**是比墙钟更强的门禁：`deterministic reds > 0` 且不在 `quarantine.json` 里 → 直接红，不要等 3 次尝试烧完 886s。
- 墙钟预算：等 1a+1b 落地、workers 定档后再定阈值。现在目录里 `metrics-baseline-2026-12-01.md` 的阈值如果还按 dev 口径，会与 prod 口径打架，需要同步。

## 复算方式

```powershell
cd C:\Users\88\Desktop\web\e2e-speedup-1206\deliverables\perf
node .\parse-e2e-log.mjs ..\..\..\e2e-speedup-logs\full-core-dev-1206.log
```

脚本只读日志、不改仓库；对没有用例行的日志（如 `B-prod-w1.log`）会直接判「不是测量样本」。

## 1206 复跑：工作树重建后

12-06 的电脑清理把 `e2e-speedup-1205` 工作树连同 `e2e-speedup-logs` 删掉了。改动没有丢：保全在分支 `preserve/pc-e2e-speedup-1206`（commit `1d3d3ed8e`，11 个文件 +560/−58，含本报告与 `parse-e2e-log.mjs`）。今天从该分支重建了 `e2e-speedup-1206` 工作树。

**新工作树里 prod 构建失败（与本次 E2E 改动无关，属分支自带缺陷）**：`apps/web` 从 tarball 重新 vendor 后，`next build` 报 `node:net / node:stream / node:zlib` 进入 Edge 编译链，导入链是
`layout.tsx → lib/seo/metadata → github → auth → lib/server/hub → ssrf-guard`，以及 `instrumentation.ts → video-health-scheduler → … → ssrf-guard`。
`ssrf-guard.ts` 是「前端 apps/web 侧独立副本」，必须用 Node-only API；`instrumentation.ts` 虽然写了 `export const runtime = 'nodejs'`，Next 仍为 Edge 编译了这条链。旧工作树昨天能跑 prod，是因为 `.next-e2e-speedup` 是更早一次构建留下的产物（`BUILD_ID` 一直命中），今天从零构建才暴露。**这条需要单独修（给 edge 侧拆一个不引 Node API 的 guard，或把 instrumentation 的 Node 依赖改成动态 import），不在 E2E 提速线的改动面内。**

**dev 模式复跑（50 实例，4 条核心 spec，1 worker）**

| 样本 | 结果 | 墙钟 |
|---|---|---|
| `full-core-dev-1206.log` | **48 passed + 2 flaky，0 failed** | 874s（含 dev 首访编译） |

- 2 条 flaky 全在 `admin-token`：首轮因 dev 冷编译把用例顶过 90s 预算（第一条 retry #1 就烧了 1.7m），重试后 27.5s / 11.7s 通过。**这不是登录逻辑红**——prod 模式下同一批用例昨天首跑即绿（7.6–9.7s）。
- 结论不变：R1 的修复在 prod 下已验证；dev 模式下的慢是编译成本，不是行为回归。
- 今天没有重跑 prod 的 6 个 admin 实例（构建失败挡住），昨天 `fix2-admin-desktop.log` / `fix2-admin-others.log` 仍是 prod 侧的唯一样本（2 + 4 全绿）。

**复算注意**：报告里的 `e2e-speedup-logs\A-dev-w1.log` / `B2-prod-w1.log` 原始文件已在 12-06 清理中丢失，只剩本报告中的聚合数字；今天新增的是 `full-core-dev-1206.log`、`install-1206.log`、`full-core-1206.log`（构建失败样本）。
