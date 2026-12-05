# ADR-0013 · 开放模式 Scope 授予不变式

> 作者：架构师 ｜ 状态：**Accepted · 架构师 + 山羊胡网总管双签（2026-12-05）** ｜ 日期：2026-12-05
> 性质：契约冻结，不改代码、不 commit/push。实施层面的注释修正（jobs.ts/backup.ts/agents.ts）须与本 ADR 同口径，以远端 0f8669b11 的 OPEN_MODE_SCOPES 为真源。
> 依据：R04 连带回归（2026-12-05）、运维实测回执、总管仲裁。

---

## 0. 一句话不变式

**开放模式（`authRequired=false`）下的权限，只在 `server.ts` 的 onRequest hook 里由 `OPEN_MODE_SCOPES` 显式授予；handler 内二次判权只读 `req.auth.scopes`，**不得**自行判 `ctx.config.authRequired`（`identity.ts:88` 的自带守卫属历史写法，保持但不扩散）。

---

## 1. 背景与反例（R04 回归）

**R04（2026-12-05 安全审计）** 将 `ANONYMOUS_IDENTITY.scopes` 从全量 `["read","write","admin"]` 收窄为 `[]`，并**删除**了 `server.ts` hook 里的三元表达式：

```diff
- const auth = { ...ANONYMOUS_IDENTITY, scopes: ctx.config.authRequired ? [] : ANONYMOUS_IDENTITY.scopes };
+ const auth = { ...ANONYMOUS_IDENTITY };  // scopes = [] (R04 后的常量)
```

R04 之后，**三元被彻底删除**，开放模式分支（`!ctx.config.authRequired`）直接 `return`，不再判 `config.scope`。但 `jobs.ts` 三处、 `backup.ts` 两处、 `agents.ts` 一处 handler 内二次判权仍用 `scopeSatisfies(req.auth.scopes, requiredScope)`，**绕过了开放模式分支的 `return`**，而 `req.auth.scopes` 已被 R04 清空 → `scopeSatisfies([], "write")` 恒 false → **6 个判权点全部 403**。

**症状与根因距离远**：表现是 11 条测试 403，但改动在 `server.ts`，测试红点在 `jobs.ts`/`backup.ts`/`agents.ts`。

---

## 2. 不变式（冻结）

### 2.1 授予口径（唯一真源）

```ts
// auth.ts —— 常量定义（R04 后）
export const ANONYMOUS_IDENTITY: AuthIdentity = {
  actor: "api", kind: "anonymous", tokenId: null,
  scopes: [],        // 安全的默认值：默认无任何 scope
  ownerIdentity: null,
};

export const OPEN_MODE_SCOPES: readonly ApiScope[] = ["read", "write", "admin"];
```

```ts
// server.ts onRequest —— 唯一授予点
const auth = { ...ANONYMOUS_IDENTITY,
  scopes: ctx.config.authRequired ? [] : [...OPEN_MODE_SCOPES]
};
req.auth = auth;
```

**只有这一处**把开放模式的 scope 写入 `req.auth.scopes`。

### 2.2 Handler 二次判权（只读）

```ts
// jobs.ts / backup.ts / agents.ts —— 只读，不写 authRequired
if (!scopeSatisfies(req.auth.scopes, requiredScope)) {
  return forbidden(reply, ...);
}
```

**不得**写 `ctx.config.authRequired && ...` 或 `!ctx.config.authRequired` 等部署模式判定。**只有 `identity.ts:88` 的自带守卫（`ctx.config.authRequired && ...`）保持现状，不扩散。

---

## 3. 隐式依赖点清单（6 点，逐条钉死）

| 文件 | 行号（R04 树） | 判权描述 | 原注释是否陈旧 |
|---|---|---|---|
| `apps/api/src/routes/jobs.ts` | 100 | 入队写幂等 | 是（旧指向 ANONYMOUS_IDENTITY） |
| `apps/api/src/routes/jobs.ts` | 206 | 取消判权 | 是 |
| `apps/api/src/routes/jobs.ts` | 277 | 重试判权 | 是 |
| `apps/api/src/routes/backup.ts` | 523 | 只读列表 | 是 |
| `apps/api/src/routes/backup.ts` | 576 | 写入判权 | 是 |
| `apps/api/src/routes/agents.ts` | 241 | write 判权 | 是 |

> 说明：行号以 R04 树（`785a16e11`）为准；注释均指向 `ANONYMOUS_IDENTITY`，须同批改为指向 `server.ts` 的 `OPEN_MODE_SCOPES`。

---

## 4. 反例（R04 回归）

- **现象**：开放模式下 `npx vitest run apps/api/test/job-tiers.test.ts` → `11 failed | 18 passed`，全部 `expected 403 to be 2xx`。
- **根因链**：R04 删三元 → `ANONYMOUS_IDENTITY.scopes = []` → hook 里 `scopes: []` → handler 内 `scopeSatisfies([], "write")` 恒 false → 403。
- **症状与根因距离**：红点在 `jobs.ts`/`backup.ts`/`agents.ts`（6 个 handler），改动在 `server.ts` hook + `auth.ts` 常量。

---

## 5. 正确写法 vs 例外

### 正确写法（handler 二次判权）
```ts
// jobs.ts:99-100
const requiredScope = jobEnqueueScope(parsed.data.kind, payload.payload);
// 本处判权依赖 hook 已按部署模式装配 scopes，开放模式见 server.ts 的 OPEN_MODE_SCOPES
if (!scopeSatisfies(req.auth.scopes, requiredScope)) {
  return forbidden(reply, ...);
}
```

### 历史例外（保持、不扩散）

`apps/api/src/routes/identity.ts:88`：
```ts
if (ctx.config.authRequired && !scopeSatisfies(auth?.scopes ?? [], "write")) {
```
这是**唯一**显式判 `authRequired` 的点，属历史写法；**保持原样，不扩散到新代码**，新代码只读 `req.auth.scopes`。

---

## 6. 判据与检查清单（Code Review Checklist）

新增 handler 二次判权或修改既有判权时，**必须同时满足**：

1. **不读 `ctx.config.authRequired`**（除 `identity.ts` 这一处）；
2. **只读 `req.auth.scopes`**，用 `scopeSatisfies(req.auth.scopes, required)`；
3. 注释写明：`// 本处判权依赖 hook 已按部署模式装配 scopes，开放模式见 server.ts 的 OPEN_MODE_SCOPES`；
4. 同批提交跑 `npx vitest run apps/api/test/job-tiers.test.ts`、`apps/api/test/backup-async-api.test.ts`、`apps/api/test/dashboard.test.ts`、`apps/api/test/job-abort-boundary.test.ts` 全绿；
5. 不在 `identity.ts` 之外新增 `ctx.config.authRequired` 读取。

---

## 7. 影响面与回滚

- **不破坏**：鉴权模式（`authRequired=true`）不受影响，仍按 token scopes 走 `scopeSatisfies`；
- **回滚**：删 `OPEN_MODE_SCOPES` 常量、恢复 `server.ts` 的三元表达式、注释回滚。无数据迁移。
- **容量**：零运行时开销；常量在模块加载时创建。

---

## 8. 签署栏

| 角色 | 状态 |
|---|---|
| 架构师（公共契约终裁） | 已签（2026-12-05） |
| 山羊胡网总管 | 已签（2026-12-05，授权架构师代落） |

---

## 9. 实际读取的文件（证据）

`apps/api/src/auth.ts`、`apps/api/src/server.ts`、`apps/api/src/routes/jobs.ts`、`apps/api/src/routes/backup.ts`、`apps/api/src/routes/agents.ts`、`apps/api/src/routes/identity.ts`、`apps/api/src/routes/shared.ts`。未改代码，未 commit/push。
