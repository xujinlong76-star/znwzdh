# 快讯首批 10 条 · 审核入库可执行步骤（批 A）

> 委派：总管 2026-12-05 傍晚 · 明天批 A 直接跑。
> 产出：`scripts/ops/news-pilot-seed.mjs`（可执行，`node --check` EXIT=0）。
> 边界：脚本只调两个 HTTP 端点，不碰数据库文件、不碰源码、不 commit、不 push。

## 1. 鉴权方式（本次实读核实，不是推断）

| 事实 | 出处 |
|---|---|
| admin 面唯一凭据 = 环境变量 `NAVHUB_ADMIN_TOKEN` | `apps/api/src/config.ts:627`（`process.env.NAVHUB_ADMIN_TOKEN?.trim()`） |
| 以 `Authorization: Bearer <token>` 提交 | `apps/api/src/server.ts:630`（`bearerOf(req)`） |
| 命中后挂 `kind:"static"`、`scopes:["read","write","admin"]` | `apps/api/src/server.ts:642-653` |
| `bootstrapToken` 等价可用（同一比对分支） | `apps/api/src/server.ts:643` |
| `NAVHUB_SESSION_SECRET` **不得**当 admin Bearer | `apps/api/src/server.ts:639-641` 明确禁止 |

**为什么一条 admin token 能同时完成"投递"和"审核"**：
`POST /api/news` 是 `scope:"public"` + 处理器内身份闸（`routes/news.ts:60-70`），要求 `identityTrusted` 与 `requestIdentityOf` 都非空。持 adminToken 的请求在 `server.ts:650` 被挂上 `kind="static"` + 全量 scopes，`requestIdentityOf` 回落到 `identityOf(req)` 得到 `actor="admin_token"`（非空）→ 通过。无需额外的登录会话。

⚠️ **token 由用户亲手注入环境变量**，脚本不询问、不打印、不落盘。若用户在部署侧已配好，本机调试可用 `NAVHUB_API_BASE` 指向线上（需用户批准，属对外动作）。

## 2. 三步执行

### 步骤 0 · 前置：确认 news_items 表已在目标库建好
本地 `data/navhub.db` 116 张表里无 `news_items`——总管已裁定：迁移注册正确、等下次 `openDb` 执行。**先重启 dev server 让迁移跑一次**：
```
pnpm dev            # 或 node apps/api/src/main.ts
# 起来后确认建表：
node -e "const{DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('data/navhub.db',{readOnly:true});console.log(d.prepare(\"SELECT name FROM sqlite_master WHERE type='table' AND name='news_items'\").all());d.close()"
```
期望输出：`[ { name: 'news_items' } ]`。空数组 = 迁移没跑，**停下**，不要继续投递。

### 步骤 1 · dry-run 预演（不发任何写请求）
```
NAVHUB_API_BASE=http://127.0.0.1:8787 node scripts/ops/news-pilot-seed.mjs --dry-run
```
本次已实跑（服务未起也验过）：EXIT=0，打印 10 条"将投递 / 将审核(投递后)"。

### 步骤 2 · 真实执行（用户亲手注入 token）
```
# Windows PowerShell（token 只在当前进程，不落壳历史）
$env:NAVHUB_API_BASE="http://127.0.0.1:8787"
$env:NAVHUB_ADMIN_TOKEN="<由用户在此输入>"
node scripts/ops/news-pilot-seed.mjs --apply
Remove-Item Env:NAVHUB_ADMIN_TOKEN
```
脚本行为：逐条 `POST /api/news`（写 pending）→ 逐条 `POST /api/admin/news/:id/review {decision:"approved"}` → 收尾 `GET /api/news` 复核 10 条都在列表里。

**只差审核**（内容已在库）：加 `--review-only`，跳过投递只审核。

## 3. 幂等与重跑

| 场景 | 行为 |
|---|---|
| 服务端 id 与本地 id 不同 | 投递成功后取响应里的真实 id 去审核（服务端生成 `news-user-<ts>-<rand>`） |
| 重跑整脚本 | 先 `GET /api/news?limit=50` 取已存在条目，已存在则跳过投递 |
| 二次审核同一条 | 审核端点自身幂等：只改 `status='pending'` 的行，二次返回 `note:"该条目已不在待审状态"`、不改终态 |

隔离库实证（本次实跑，临时库已清理，主库未触碰）：
```
建表+索引: OK（sqlite 方言 time=INTEGER，对齐 news-items.ts:19）
插入 10 条 pending: OK
首次审核 changes=1（期望 1）；二次 changes=0（期望 0，幂等保留）
approved 列出 n4；pending 残留 9
```

## 4. 验收判据（批 A 跑完后核）

1. 脚本 EXIT=0，收尾复核 10 条全部 `✓`。
2. `GET /api/news?limit=50` 返回 10 条，全部 `status="approved"`、`derivedFrom=null`。
3. `publishedAt` 顺序：n1<n2<n3<n4<n5<n6<n8<n9<n10<**n7**（N7 末位，产品经理裁定）。
4. 无 `pending` 残留（否则前端 tab 看不到该条）。

## 5. 已知风险与不做的事

- **不做**：不为首批写审核 UI（总管已定，10 条调 10 次 API 可接受）。
- **不做**：不把 `NAVHUB_SESSION_SECRET` 当 token（server.ts 明确禁止）。
- **风险**：`POST /api/news` 限流 10 次/分钟（`routes/news.ts:62`），10 条连发会正好卡在边界上，若第 10 条 429，等 60 秒重跑即可（幂等保证已入库的不会重复）。
- **风险**：审核限流 60 次/分钟，足够。
