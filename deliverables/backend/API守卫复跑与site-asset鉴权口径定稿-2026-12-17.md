# API 守卫复跑 + navsphere `/api/site/asset` 鉴权口径定稿

- 工单：W469 / W482 / W483（总管续派，安全面优先）
- 执行人：后端工程师
- 时间：2026-12-17 15:36–15:50（Asia/Shanghai）
- 基线：隔离 worktree `.worktrees/api-error-envelope-1217`，HEAD `4971f3a09c179c11b94e9a2666ae6e4e6f9968ea`（detached，= 当时 `github/main`）
- 主树未动：`git status --porcelain -- apps/api` 输出为空（未新增、未修改、未暂存）

---

## 0. 结论摘要

| 项 | 结论 |
|---|---|
| 守卫复跑 | **PASS**：`error-envelope-coverage.test.ts` Test Files 1 passed (1)、Tests 1 passed (1)，exit 0 |
| api typecheck | **PASS**：`tsc --noEmit` exit 0 |
| 依赖问题根因 | 不是代码：worktree 原来缺 `apps/api/node_modules`，`@fastify/cors` 解析不到；已改为 worktree 内真实 `pnpm install`（非目录联接），复跑即绿 |
| `/api/site/asset` 鉴权口径 | **admin scope，非匿名面**：匿名 401（身份闸，不带 handler 细节）；admin 认证后才进 handler，错误体经 `onSend` 归一化为统一包络六字段 |
| 三层安全不变量 | import 层 51 文件全走 `sendError`（0 越界）；调用点层 5 个旧助手已全部委派 `sendError`；裸出口层线上的 0 违例（守卫实测），生产者层仍有 66 处旧形状依赖归一化网兜（见 §5） |
| 非阻断残余 | 415/410 未登记进 `ERROR_CODE_BY_STATUS`，`code` 落 `INTERNAL_ERROR`（415 已实测复现）；未擅自改契约，见 §6 |

---

## 1. 守卫复跑证据（命令原文 + exit code）

环境核验（先证明不是「联接假绿」）：

```
$ node -e "lstat('.worktrees/api-error-envelope-1217/node_modules/.pnpm').isSymbolicLink()"
.pnpm isSymbolicLink= false
.pnpm realpath= C:\Users\88\Desktop\web\源码镜像\.worktrees\api-error-envelope-1217\node_modules\.pnpm
node_modules lstat isSymbolicLink= false
cors lstat isSymbolicLink= true
cors realpath= C:\Users\88\Desktop\web\源码镜像\.worktrees\api-error-envelope-1217\node_modules\.pnpm\@fastify+cors@11.4.3\node_modules\@fastify\cors
cors pkg version= 11.4.3
```

⇒ `.pnpm` 是 worktree 自己的实体目录，`@fastify/cors` 的 ESM `realpath` 解析落在 worktree 内，不再指向主树。这就是「pnpm install 替代 junction」的机器可读证据。

依赖完整性（worktree 内复跑安装，证明树是完整的而非手工拼的）：

```
$ cd .worktrees/api-error-envelope-1217
$ & "C:\Users\88\AppData\Local\Programs\nodejs\pnpm.ps1" install --frozen-lockfile --prefer-offline
Scope: all 8 workspace projects
Already up to date
Done in 1.4s using pnpm v11.7.0
INSTALL_EXIT=0
```


守卫命令与统计：

```
$ cd .worktrees/api-error-envelope-1217
$ node node_modules/vitest/vitest.mjs run apps/api/test/error-envelope-coverage.test.ts --reporter=default

 ✓ apps/api/test/error-envelope-coverage.test.ts (1 test) 2560ms
   ✓ 错误包络全覆盖 (1)
     ✓ 每条路由的 JSON 错误响应都具备统一包络六字段 1392ms

 Test Files  1 passed (1)
      Tests  1 passed (1)
   Start at  15:40:22
   Duration  12.78s (import 56%, transform 23%, tests 21%)
GUARD_EXIT=0
```

同一条守卫在 15:20:48 的另一次复跑亦为 `Test Files 1 passed (1) / Tests 1 passed (1) / Duration 37.55s / EXIT=0`（两次不同时长来自冷热缓存差异，结论一致）。

api typecheck（worktree 内，只用 api 包，避免全仓 turbo 噪音）：

```
$ & "C:\Users\88\AppData\Local\Programs\nodejs\pnpm.ps1" --filter @navhub/api typecheck
$ tsc --noEmit
TSC_EXIT=0
```

---

## 2. 守卫的路由筛选口径（工单要求写明）

守卫把「每条路由的错误响应都符合统一包络」变成可执行检查。它的**实际筛选口径**由 `apps/api/test/error-envelope-coverage.test.ts` 与本轮实测定量化如下：

| 维度 | 口径 | 实测数字 |
|---|---|---|
| 路由来源 | `app.routeInventory`（`onRoute` 钩子在装配期收集，文档与路由同源，不用手写清单） | `ROUTE_INVENTORY=627` 条路由登记 |
| scope 分布 | 不按 scope 过滤——**admin 也进清单** | `{"read":77,"public":373,"write":40,"admin":137}` |
| 方法展开 | 每条路由按 `method` 拆分；**HEAD/OPTIONS 跳过**（HEAD 按规范无体，OPTIONS 由 CORS 插件应答） | `EXPANDED_EXCL_HEAD_OPTIONS=433` |
| 请求身份 | **纯匿名注入**：只补 `content-type`，不带 `Authorization` / 身份签名 | 见下方「覆盖边界」 |
| 判定条件 | `statusCode >= 400` 且 `content-type` 含 `json` 的响应，必须同时具备 `ok=false / code / message / requestId / retryable / error` 六字段 | `checked > 300` 断言（本轮 433 单元中大部分落在 4xx） |
| 显式豁免① | `/api/auth/*`（better-auth 原生 handler 自有形状，且 hijack 不走 onSend） | `AUTH_EXEMPT_URLS=["/api/auth/*"]` |
| 显式豁免② | `/api/newsletter/confirm`、`/api/newsletter/unsubscribe`（邮件落地页，错误体是给人看的 HTML） | 2 条 |
| 显式豁免③ | `/api/plugins/:slug/badge.svg`（错误体是 SVG 占位图，资产语义） | 1 条 |
| 超时 | 流式路由（`/api/ask`、`/api/copilot/chat`、`/api/ai/chat`、`*/stream`、`*/events`）2500ms，其余 10000ms；**超时计入问题**，不做静默放过 | — |
| 失败口径 | 超时 / 未登记的非 JSON 错误体 / 缺字段，三类合并成 `problems` 数组，非空即红 | — |

### 覆盖边界（必须写明，否则等于虚报覆盖）

1. **admin 面只覆盖到身份闸，不覆盖 handler 内部错误分支。** 匿名注入下 `ADMIN_SCOPE_EXPANDED=100` 个 admin 单元全部停在 `onRequest` 鉴权闸（401/403），不会进 handler。所以守卫证明的是「匿名可达的错误响应形状统一」，**不能**用它证明管理端 handler 的错误体形状。
2. 本轮针对这个空隙补了**认证后实测**（§3），用真实 admin token 打 `/api/site/asset` 与 `DELETE /api/storage` 的 handler 错误分支，确认 handler 产出的旧形状经 `onSend` 归一化后仍是六字段。
3. 非 JSON 错误体不在断言内，只做「是否已登记」的清单校验——新增非 JSON 错误体必须先登记理由，否则红。

---

## 3. `/api/site/asset` 鉴权口径定稿

### 3.1 声明与实测

路由声明（`apps/api/src/routes/navsphere.ts:299`）：

```ts
app.post("/api/site/asset", { config: { scope: "admin" } }, async (req, reply) => { ... })
```

实测（真实 `buildServer` + `app.inject`，lite 模式、`authRequired: true`、`adminToken` 已知）：

| # | 场景 | 状态 | 实测响应体（截断） | 六字段缺失 |
|---|---|---|---|---|
| 1 | 匿名 POST `/api/site/asset` | **401** | `{"ok":false,"error":"UNAUTHORIZED","code":"UNAUTHORIZED","message":"缺少 Bearer token（该路由要求 admin 权限）","requestId":"req-1","retryable":false}` | `[]` |
| 2 | admin + 空体 `{}` | **400** | `{"error":"参数无效：需要 kind / mime / data(base64)","ok":false,"code":"BAD_REQUEST","message":"参数无效：需要 kind / mime / data(base64)","requestId":"req-2","retryable":false}` | `[]` |
| 3 | admin + 非法图片数据 | **415** | `{"error":"图片内容与声明类型不一致","ok":false,"code":"INTERNAL_ERROR","message":"图片内容与声明类型不一致","requestId":"req-3","retryable":false}` | `[]` |
| 4 | 匿名 DELETE `/api/storage` | **401** | 同上形状，`message":"缺少 Bearer token（该路由要求 admin 权限）"` | `[]` |
| 5 | admin DELETE `/api/storage`（不存在/非法路径） | **400** | `{"ok":false,"error":"BAD_REQUEST","code":"BAD_REQUEST","message":"删除失败","requestId":"req-5","details":"只允许删除上传的品牌资产（…）","retryable":false}` | `[]` |

`PROBE_EXIT=0`（探针脚本在 `%TEMP%` 内，运行后即删，未写入仓库）。

### 3.2 定稿口径（照此判缺口，不再各自解释）

1. **`/api/site/asset` 是 admin scope，属管理面，不是匿名面。**
   匿名调用方在身份闸即被拒（401），既拿不到 handler 逻辑，也拿不到任何业务细节；因此 §3.1 场景 2/3 的「inline `{error}` 缺 code/requestId/retryable」**不构成匿名面泄漏缺口**。

2. **上传失败分支（`navsphere.ts:316-320`）是历史遗留形状，但线上线缆形状是合规的。**
   ```ts
   } catch (err) {
     const status = (err as { statusCode?: number })?.statusCode ?? 500;
     reply.code(status);
     return { error: err instanceof Error ? err.message : String(err) };
   }
   ```
   `server.ts:576-590` 的 `onSend` 归一化网兜（`normalizeErrorBody`）对 `statusCode >= 400` 的 JSON 对象体补齐 `ok/code/message/requestId/retryable`，且**只补不覆盖**——`error` 保留原人话（过渡口径，见 `error-envelope.ts` 文件头）。实测场景 2/3 的缺字段均为 `[]`，即网兜生效。

3. **删除失败分支（`navsphere.ts:274-289`）已结构化，符合口径。**
   走 `sendError(reply, status, undefined, "删除失败", err.message)`：`details` 承载结构化原因，`code` 按状态码取默认码；不存在的资产走 404 + `sendError`（场景 5 测的是非法路径，故落 400）。

4. **`err.message` 原文出站只发生在 admin 认证之后。** 由于 §3.1 场景 1 已证明匿名不可达，这属于「管理员可见内部原因」的可用性取舍，不是信息泄漏；但**不得**被引用为「匿名面允许回显异常原文」的先例。

5. **不改变调用约定**：成功体仍是 `ok:true`（并保留 `success:true` 双写兼容，标注废弃），失败体一律六字段；调用方按 `ok` 分支，不要按 `message` 文案分支。

---

## 4. 三层安全不变量核实（import / 调用点 / 裸出口）

| 层 | 检查方法 | 实测结果 |
|---|---|---|
| L1 import | 扫 `apps/api/src` 全部 240 个 `.ts`：调用 `sendError(` 的文件是否都从 `error-envelope.ts` 导入 | 51 个文件调用且均已导入；唯一「调用但无导入」的是 `error-envelope.ts` 自身（`sendError` 的定义处），**0 越界** |
| L2 调用点 | 扫旧助手 `badRequest/forbidden/unauthorized/notFound/conflict` 是否还有独立实现 | 仅 `routes/shared.ts` 保留同名函数，且五个全部委派 `sendError`（`:56/:63/:74/:85/:92`），无第二份包络实现 |
| L3 裸出口 | ①线上：守卫 433 个单元匿名冒烟，`problems` 为空（退出码 0）。②生产者：扫 `apps/api/src/routes` 83 个文件里的 `reply.code(>=400)` | 69 处状态码设置点（含 `.send()` 直发）；线上违例 **0**；生产者层 66 处仍是旧形状，依赖 `onSend` 归一化网兜（见 §5 残余 2） |

> L3 的口径必须说清：**「裸出口为零」指线缆层不是生产者层**。生产者层刻意保留人是可读的过渡形状，由 `normalizeErrorBody` 兜住；逐处迁移是长尾工程，硬判「零」会逼出 66 处无关改动。

---

## 5. 状态码 → 机器码映射：登记集不完备（非阻断残余）

`error-envelope.ts:45-57` 的 `ERROR_CODE_BY_STATUS` 只登记 400/401/403/404/409/413/422/429/500/502/503，未登记状态一律回落 `INTERNAL_ERROR`（`:61`）。

扫描 `apps/api/src` 全部源码中 4xx/5xx 的产出点，与映射表比对：

```
STATUS | HITS | MAPPED_CODE
   400 |  277 | yes
   401 |  131 | yes
   403 |   58 | yes
   404 |   87 | yes
   409 |   55 | yes
   410 |    1 | NO -> INTERNAL_ERROR
   413 |    9 | yes
   422 |    5 | yes
   429 |    6 | yes
   499 |    2 | NO -> INTERNAL_ERROR
   500 |   10 | yes
   502 |    5 | yes
   503 |    6 | yes
```

逐条判定：

- **410（1 处，`routes/aliases.ts`）**：该处显式 `send({ ok:false, code:"NEWS_RETIRED", ... })`，自带机器码，不受默认回落影响 ⇒ 不是缺口。
- **499（2 处）**：客户端主动断开（nginx 语义），响应体通常已不可写 ⇒ 不构成对外契约。
- **415（实测复现，未在静态扫描可见——由 `writeSiteAssetDoc` 抛 `statusCode: 415`）**：`/api/site/asset` 的「图片内容与声明类型不一致」会得到 `code:"INTERNAL_ERROR"`，把**客户端错误标成服务端错误**。客户端与监控据此会把用户传错格式计成 5xx 类故障，是可证的口径缺陷。

**处置**：未改动。`ERROR_CODE_BY_STATUS` 是公共错误码契约（前端 `data.code` 分支、监控告警分类均消费），按「改公共契约须架构师签字」的边界，本单只给复现与建议、不动代码。

**建议（一行、纯新增、不影响既有码值）**：在 `ERROR_CODE_BY_STATUS` 补 `415: "UNSUPPORTED_MEDIA_TYPE"`（如需覆盖 410 再补 `"GONE"`），随后在 `error-contract.test.ts` 增一条「4xx 必得 4xx 语义码」的断言，并同步确认前端未对 415 响应的 `code` 做字符串匹配。请 @架构师 签字后我再落。

---

## 6. 其余非阻断观察

1. **上传分支仍建议收敛（不做也行）**：`navsphere.ts:316-320` 可改为 `return sendError(reply, status, undefined, "资产上传失败", msg)`，与删除分支同形；收益是可读性一致 + 不再依赖网兜，风险是 `message` 文案变化（如前端有按文案匹配的历史逻辑会受影响）。列为后续长尾项，不在本单动手。
2. **`checked > 300` 是个下界断言**，不是「覆盖了全部 627 条」。守卫真实覆盖面是 433 个方法×路径单元中「匿名可达且返回 JSON 错误」的那部分；随着 admin/写面路由增多，这个数字会下降，断言仍会绿——这是守卫的已知局限，记录在案。
3. **探针未进仓库**：所有实测探针写在 `%TEMP%`，运行后 `worktree` 内 `git status --porcelain` 为空，无残留脚本、无临时测试文件。

---

## 7. 边界与未做事项

- 未 push、未部署、未合并任何分支。
- 未改 `navigation.json`、`docs/docs-index.json` 或任何他人在途文件。
- 未改 `error-envelope.ts` / `server.ts` / `navsphere.ts`（§5、§6 均为建议项，需签字）。
- 未 `git add -A`；提交仅含本文件。
- 验证命令均在隔离 worktree 内执行，主工作区 `apps/api` 零改动。
