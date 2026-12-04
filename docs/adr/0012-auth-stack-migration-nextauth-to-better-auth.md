# ADR-0012 · 认证栈迁移：next-auth@5.0.0-beta.32 → better-auth

> 作者：架构师 ｜ 状态：**Implemented（2026-12-04 收尾）** ｜ 双签人：架构师 + 山羊胡网总管 ｜ 日期：2026-12-02
> 性质：契约冻结，不含实施。不改代码、不动 pnpm-lock.yaml、不 commit/push。实施另立工单。
> 上位依据：`docs/security-notes.md:6-34`（next-auth v5 beta 线 CVE 状态）、上线门槛④。

---

## 0. 结论先行

以 **better-auth** 替换 `next-auth@5.0.0-beta.32`。决策不变，但**迁移方式定为「一次性切换，不做双栈并行」**——理由是 `session-governance.ts` 直接绑 `next-auth/jwt` 的 `getToken` 与 Auth.js 的 cookie 名/加盐派生格式（见 §2），双栈并行期要么两套 cookie 同时存在（攻击面翻倍），要么必须实现跨库 token 互认（等于重写一遍 JWT 兼容层，收益为负）。

**前置阻断**：better-auth 目前全仓零引入（`grep better-auth` = 0 命中），未在任何 package.json / lock 中出现。迁移第一阶段必须先完成「引入 + 最小登录跑通」，才谈替换。

---

## 1. 迁移面清单（本次实测，2026-12-02）

### 1.1 口径说明：任务书数字与实测不符，以实测为准

派单写「overlay 15 处 import / 13 文件」，实测为 **15 处 import / 11 文件**（`lib/auth.ts` 单文件占 4 处 import）。镜像侧派单未给数，实测 **21 处 / 14 文件**，比派单暗示的「同名文件」多 3 个文件。两树不一致本身就是缺口（AGENTS.md：源码测试双份镜像须逐字节一致）。

测量方法（两种独立交叉，结果一致）：
- 方法 A：ripgrep 工具 `from\s*['\"]next-auth` 逐树匹配；
- 方法 B：Node `fs` 递归 walk 两树 src，正则 `/from\s*['\"]next-auth/` 逐行计，并按文件去重。

### 1.2 apps/web-overlay/src（事实源）：15 imports / 11 文件

| 文件:行 | 引用的符号 | 迁移动作 |
|---|---|---|
| `lib/auth.ts:3` | `NextAuth`（默认导出） | 换为 better-auth 实例工厂 |
| `lib/auth.ts:4` | `GithubProvider`（next-auth/providers/github） | 换为 better-auth `socialProviders.github` |
| `lib/auth.ts:5` | `CredentialsProvider`（providers/credentials） | 换为 `emailAndPassword` 或自建 credential 插件 |
| `lib/auth.ts:6` | `NextAuthConfig`, `Session`（type） | 换为 better-auth 类型；`Session` 形状需适配层 |
| `lib/auth.config.ts:1` | `NextAuthConfig`, `Session`（type） | 同上 |
| `lib/session-governance.ts:2` | `Session`（type） | 同上 |
| `lib/session-governance.ts:3` | **`getToken`（next-auth/jwt）** | **迁移最高风险点，见 §2** |
| `proxy.ts:1` | `NextAuth`（用于 `auth()` 包装） | 换为 better-auth `getSession`/中间件校验 |
| `app/admin/layout.tsx:2` | `NextAuth` | 换为服务端 `auth.api.getSession` |
| `app/admin/AdminLayoutClient.tsx:6` | `signOut`（next-auth/react） | 换为 better-auth client `signOut` |
| `app/auth/signin/page.tsx:3` | `signIn`（next-auth/react） | 换为 client `signIn` |
| `app/providers.tsx:6` | `SessionProvider`（next-auth/react） | 删除（better-auth 无 Provider 概念）或换 `authClient` |
| `components/ai/llm-usage-card.tsx:10` | `getSession`（next-auth/react） | 换为 `authClient.getSession` |
| `components/user-center/me-data-danger-zone.tsx:22` | `signOut`（next-auth/react） | 换为 client `signOut` |
| `types/next-auth.d.ts:2` | `DefaultSession`（type 增强） | 换成 better-auth 类型增强或删除 |

路由壳（无 next-auth import，但路由语义绑定）：`app/api/auth/[...nextauth]/route.ts` → `{ GET, POST } from '@/lib/auth'`，`runtime = 'nodejs'`。**目录名 `[...nextauth]` 与端点路径 `/api/auth/*` 是外部契约**，浏览器与反代已按此配置，改路径属破坏性变更，须单独评估。

### 1.3 apps/web/src（镜像，测试运行时读它）：21 imports / 14 文件

镜像 = overlay 的 11 文件全部同名残留（21 处 import 中含 `lib/auth.ts` 4 处）+ **额外 3 个 overlay 没有的文件**：

| 额外文件:行 | 说明 |
|---|---|
| `app/api/auth/[...nextauth]/auth.ts:1-2` | 镜像独有的旧实现副本 |
| `app/api/auth/[...nextauth]/config.ts:1-3` | 镜像独有的旧实现副本 |
| `components/admin/user-nav.tsx:14` | 镜像独有的 `signOut`/`signIn` 调用点 |

**这三处是 overlay→镜像的孤儿文件**（overlay 已迁走但镜像还留着）。迁移实施时必须一并清理，否则 `check:overlay` 漂移检查与「改一边假绿」风险同时存在。

---

## 2. cookie / session 兼容策略（迁移成败关键点）

### 2.1 现状事实

`lib/session-governance.ts:6` 硬编码：
```
const SESSION_COOKIE_NAMES = ['__Secure-authjs.session-token', 'authjs.session-token'] as const
```

`:22-28` 用 `getToken({ req, secret: authSecret, salt: cookieName, cookieName, secureCookie })` 解密。这些参数揭示了 Auth.js v5 的 cookie 内部格式：
- **cookie 名**：`authjs.session-token`（生产前缀 `__Secure-`）——这是 Auth.js v5 的命名，不是 v4 的 `next-auth.session-token`；
- **salt = cookieName**：Auth.js v5 用 cookie 名作为 JWE 派生的 salt 分量；
- **加密而非签名**：v5 的 `getToken` 走 JWE（A256CBC-HS512），密钥由 `secret` + `salt` 经 HKDF 派生。

`getToken` 的结果被用于：`token.sub !== session.user.id` 校验（`:29`）→ `sessionGovernanceFromToken(token)`（`:30`）→ 取治理字段（如 `sid`）。`auth.ts:8-13` 与 `auth.config.ts` 也依赖 `authSecret`、`sessionGovernanceFromToken`。

### 2.2 两个候选方案

| | 方案 A：一次性切换（推荐） | 方案 B：双栈并行 + cookie 互认 |
|---|---|---|
| 做法 | 部署窗口内清空登录会话，better-auth 单独接管 | 两套 cookie 共存，better-auth 需能解 next-auth 的 JWE |
| 会话影响 | 所有用户强制重新登录一次；存量账号一次性保 id 搬迁（部署窗口执行、须用户人工审批） | 理论上用户无感 |
| 实现代价 | 低：删 15+21 处 import、重写 `session-governance.ts` 的取 token 逻辑 | **高**：需在 better-auth 侧实现 Auth.js v5 的 HKDF+JWE 解密，并映射 sub/sid 语义；等于维护一份跨库兼容层 |
| 攻击面 | 单一 cookie 面，迁移后旧 cookie 立即失效 | 双 cookie 并存期，任一实现漏洞都可被利用；旧 beta 的 CVSS 9.1 面在整个并行期继续存在 |
| 回滚 | 保留上一版镜像 + 恢复 next-auth 依赖，用户再登一次 | 回滚需处理两套会话状态 |
| 判据 | **推荐**：安全目标（消除 CVSS 9.1）要求旧实现尽早下线；并行期越长，风险窗口越大 | 仅当「用户零感切换」是硬性业务要求时才考虑，而本仓无此要求 |

**决策：方案 A。** 依据：① 安全目标是**消除** beta 依赖，并行期与目标直接冲突；② 本仓为导航站，用户重登一次代价可接受，无 SLA 承诺——账号数据完整性由一次性搬迁保证，不引入重注册；③ 方案 B 需要重写 JWE 兼容层，属「为迁移而引入一层架构」，违反「能删的抽象优先删」。

### 2.3 `session-governance.ts` 的替代实现方向（不含代码）

better-auth 的 session 取法走 `auth.api.getSession({ headers })`，返回结构化对象，**不含** Auth.js 的 JWE token。因此：
- `readRequestSessionGovernance` 的入参从「解 cookie 拿 token」改为「直接读 better-auth session 对象的扩展字段」；
- 治理字段（`sid` 等）需在 better-auth 的 `session.additionalFields` 或 `databaseHooks` 里落库，**不再依赖 `sessionGovernanceFromToken(token)` 的解析路径**；
- `SESSION_COOKIE_NAMES` 常量与 `getToken` 调用整段删除；
- **红线**：`auth.config.ts:53` 的固定管理员判定（`id === 'admin'` / `email === 'admin@navhub.local'`）与 `isAdminAccessAllowed` 白名单矩阵是**唯一权限口径**，迁移不得改动其语义，只改数据来源。

---

## 3. 四层回归清单

每层列出**现有测试面**（迁移后必须仍绿）与**迁移后需新增的断言**。现有 auth 测试文件（两树同名，实测）：`apps/web-overlay/test/{auth-guard,auth-session-version,admin-auth-source-guard,cron-auth}.test.ts`，镜像 `apps/web/test/` 同名四个。

### 层 1 · 登录流
- 现有：`auth-guard.test.ts`（14 用例锁 middleware/admin 守卫/session secret 行为）、`auth-session-version.test.ts`；
- 迁移后新增：GitHub OAuth 回调落 session、Credentials 登录成功/失败、`signIn`/`signOut` 客户端调用后 cookie 状态；
- 判据：登录成功后 `/admin` 可达、登出后 307 回登录页。

### 层 2 · session 治理
- 现有：`auth-session-version.test.ts`（session 版本/治理字段）；
- 迁移后新增：`readRequestSessionGovernance` 在「无 cookie / 过期 / sub 不匹配 / 字段缺失」四种输入下的返回值（现 `:32-34` 是 fail-closed 返回 `{}`，新实现必须保持同语义）；
- **关键**：`:29` 的 `token.sub !== session.user.id` 防串号校验必须有等价断言，否则等于丢失一道越权防线。

### 层 3 · middleware / proxy
- 现有：`auth-guard.test.ts` 中 `/admin/:path*` 未登录 307 用例；
- 迁移后新增：`proxy.ts:48-55` 的分流逻辑（`/` 不进 auth、`/admin` 进守卫）在 better-auth 下的等价行为；
- 判据：`resolveHomeViewModeRewrite` 的 `/` 零会话开销优化**不得回退**——这是 P0-6 的既有性能决策。

### 层 4 · admin API
- 现有：`admin-auth-source-guard.test.ts`（鉴权来源守卫）、`cron-auth.test.ts`；
- 迁移后新增：`verifyAdminSession` 的 fail-closed 矩阵（`auth.ts:397/408/423/427` 四处 401 分支）；
- 判据：非白名单用户访问任何 `/api/admin/*` 必须 401/403，开发环境放行口径不变（`IS_NON_PRODUCTION`）。

---

## 4. 分阶段落地顺序与回滚位

| 阶段 | 内容 | 验证 | 回滚位 |
|---|---|---|---|
| **P0 引入** | `pnpm add better-auth`；建最小实例与健康检查端点；**不接任何现有路由** | 依赖树出现 better-auth、`pnpm why better-auth` 有结果、构建通过 | 删依赖 + 删新文件，无业务影响 |
| **P1 双写准备** | 在 `auth.config.ts` 抽出「身份→权限」纯函数（`isAdminAccessAllowed` 已具备，只确认不依赖 next-auth 类型）；`session-governance` 的消费方改接口 | 四层测试在 next-auth 下仍全绿 | `git revert` 该 commit |
| **P2 切换** | 替换 11 文件 import（overlay）+ 同步镜像 14 文件；重写 `session-governance`；删 `types/next-auth.d.ts`；`providers.tsx` 去 `SessionProvider` | 四层回归全绿 + e2e 首访/登录流；**宿主位置：better-auth 实例运行在 `apps/api`**（该包已依赖 `@navhub/store`，`apps/api/package.json:22`，`repo.drizzleOrm()` 直接可用）；`apps/web` 的 `/api/auth/*` 为透明转发，**不新增任何依赖**（`apps/web/package.json:82` 仅 `@navhub/core`，overlay 内 `@navhub/store` 唯一命中在注释 `growth.ts:2330`） | 恢复上一版镜像与依赖，用户重登 |
| **P3 清残留** | 删锁内 beta、删镜像孤儿三文件（`[...nextauth]/auth.ts`、`config.ts`、`components/admin/user-nav.tsx` 的旧调用）、删路由壳或重命名 | §5 三条命令全达标 | 同 P2 |

**顺序不可颠倒**：P2 之前必须完成 P1 的接口抽离，否则切换时改的是「实现 + 接口」两层，出问题无法分辨是架构还是实现错。

**P2 阶段硬条款（双签）**：
- **verify 桥时序不泄露**：旧 scrypt 与 better-auth 两条 verify 路径都必须跑完整比较、不短路，复用 `apps/api/src/auth.ts:96-100` 的 `secureEqual`（内部 `timingSafeEqual`）范式（长度不等也走哑比较）；
- **verify 桥 lazy rehash + 硬期限**：旧格式用户登录成功后即以 better-auth 格式重算覆盖；**90 天后旧格式一律拒绝**，走改密流程；
- **搬迁回滚纪律**：down 只删本次插入行，不得删用户原有数据。
- **转发 cookie 属性保真**：`apps/web` → `apps/api` 的 `/api/auth/*` 转发必须逐字节透传 `Set-Cookie`，`__Secure-` 前缀与 `SameSite`/`Domain` 属性不得被中间层剥离或重写；验收含「转发后 Set-Cookie 与源端逐字节比对」——前缀丢失的表现是登录成功即掉线，最难定位；
- **verify 桥随宿主迁 `apps/api`**：理由三条（依赖成立／常量时间范式已在 api 侧／验证逻辑跟随密码存储=单一真源），Web 侧副本于 P2 删除，不搞双份维护；

---

## 5. CVSS 9.1 消除判据（三条命令，全绿才算完成）

依据 `docs/security-notes.md:15`：2026-07 公告含两个 CVSS 9.1，其中一个为 fail-open 认证绕过，仅影响 v5 beta 线。消除判据 = 依赖树 + lock + 代码三处全清：

```
# ① 依赖树：不应有 next-auth
pnpm why next-auth          # 期望：无输出（当前：next-auth@5.0.0-beta.32 └── navsphere@0.1.0）

# ② lock：不应出现 beta 版本
Select-String -Path pnpm-lock.yaml -Pattern 'next-auth'   # 期望：0 命中（当前：3 处，另 5 处 5.0.0-beta）

# ③ 代码：两树 src 均无 next-auth import
#    期望：两树各 0 命中（当前 overlay 15 / 镜像 21）
```

**附加判据**：`node_modules/.pnpm/next-auth@*` 目录不存在（当前存在 `next-auth@5.0.0-beta.32_nex_...`）；`apps/web/package.json` 与 `apps/web-overlay/package.json:62` 同批删除该行。

---

## 6. 影响面与风险

- **破坏性**：所有在线用户的 next-auth 会话失效，需重新登录一次（方案 A 的既定代价）；
- **外部契约**：`/api/auth/*` 路径与 `[...nextauth]` 目录名若保留，反代与客户端零改动；若重命名则属破坏性变更，须单独评估；
- **既有安全资产不得回退**（逐条来自 `docs/security-notes.md:20-27` 与实测）：`verifyAdminSession` fail-closed、`authorized` 回调白名单、生产无 secret 拒绝启动、默认口令生产关闭。迁移是「换实现」，不是「放松校验」；
- **未消除项**：本 ADR 只冻结契约。按当前实测（beta 依赖在树、lock 5 处 beta、两树 36 处 import、better-auth 零引入），门槛④「替换完成」仍为**未达标**，实施完成后才能重判。

---

## 7. 本次读取的文件（证据）

`apps/web-overlay/src/lib/auth.ts`、`lib/auth.config.ts`、`lib/session-governance.ts`、`proxy.ts`、`app/api/auth/[...nextauth]/route.ts`、`apps/web-overlay/package.json`、`apps/web/package.json`、`pnpm-lock.yaml`、`docs/security-notes.md`、`docs/adr/`（编号枚举 0001-0011）。测量脚本见 §1.1。未改任何代码 / lock，未 commit/push。

---

## 8. 实施完成记录（2026-12-04 补记）

迁移已分阶段落地（P0 引入 better-auth、P2 宿主迁 apps/api、Web 侧只做转发与会话核对），本节按 §5 消除判据逐项回读：

- **依赖树**：`next-auth` 已不在任何 package.json（web/overlay/api/store 均只有 `better-auth 1.7.29`）；lock 无 next-auth（2026-12-04 依赖清理线复核）。
- **代码 import**：overlay + api + packages 全仓 `from 'next-auth'` 0 命中；`[...nextauth]` 目录名按 §6 保留（对外路径契约不变），其 route.ts 为 better-auth 转发实现。
- **vendor 残留收尾**：上游 tarball 仍带 `[...nextauth]/auth.ts`、`config.ts`、`components/admin/user-nav.tsx`、`types/next-auth.d.ts` 四个 import next-auth 的死文件（0 引用者），此前是前端 tsc 11 个错误的全部来源。2026-12-04 已加入 `scripts/vendor-web.mjs` 修剪清单（与 middleware.ts 同机制），vendor 重建后四文件不再生成，tsc 归零；eslint `VENDOR_ONLY_FILES` 中对应的 config.ts 登记同步移除。
- **残留文字提及**：overlay 代码注释中仍有 next-auth 字样（迁移对照说明，如 auth-client.ts、auth.config.ts 的类型别名注释），属文档性提及、非代码依赖，保留。
- 门槛④「替换完成」据此重判为**达标**（依赖、lock、代码、vendor 产物四处全清）。
