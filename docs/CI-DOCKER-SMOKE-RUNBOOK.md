# Runbook · CI 镜像冒烟（docker-smoke）红灯速查

> 用途：CI `docker-smoke` job 红灯时值班按此定位，先排配置缺口再看镜像本身。
> 来源：W228 根因定位（总管实测）+ `scripts/docker-smoke.mjs` 与 `apps/api/src/config.ts` 原文。
> 纪律：本 runbook 只写排障，不改源码；改 `docker-smoke.mjs` 须由运维/总管在工单内执行。

## 1. 现象

`docker-smoke` job 在「容器根本起不来」阶段红 —— api 容器启动即退出，尚未进入它该做的镜像构建/迁移验证。
CI 日志典型线索：生产环境鉴权/身份签名校验失败（`assertIdentitySecurity` 相关）。

## 2. 根因（W228，2026-12-01 实测）

两处事实叠加：

1. **生产默认开鉴权**：`apps/api/src/config.ts:679` `authRequired: bool("NAVHUB_AUTH_REQUIRED", isProd)`；
   Docker 镜像里 `NODE_ENV=production`（`Dockerfile.api` / `Dockerfile.web` 固化），
   所以冒烟容器默认 `authRequired=true`，触发 `assertIdentitySecurity` 对 `NAVHUB_IDENTITY_SECRET` 的硬要求。
2. **冒烟脚本漏注入身份密钥**：HEAD 版 `scripts/docker-smoke.mjs` 只注入了
   `NAVHUB_SESSION_SECRET`（:36/:38/:132/:148），**没有** `NAVHUB_IDENTITY_SECRET`；
   api 与 web 两侧都缺，导致「鉴权开 + 身份签名密钥缺」→ 容器启动失败。
   注意 `config.ts:681` `identitySecret: process.env.NAVHUB_IDENTITY_SECRET || null`，
   缺失时不是告警而是随鉴权开启变为阻断。

## 3. 修复（W231，工作树在途，待 CI 验证）

在 `scripts/docker-smoke.mjs` 注入与 session secret 同式的身份密钥：

```js
const SMOKE_IDENTITY_SECRET = "ci-docker-smoke-identity-secret-0123456789abcdef";
// apiEnv（:40-42 区域）
`NAVHUB_IDENTITY_SECRET=${SMOKE_IDENTITY_SECRET}`,
// web 容器（:132 区域，"-e", NAVHUB_SESSION_SECRET 之后）
"-e", `NAVHUB_IDENTITY_SECRET=${SMOKE_IDENTITY_SECRET}`,
```

要点：
- api 与 web 必须**同值**（`apps/web-overlay/src/lib/auth.config.ts:77` 只校验存在性，
  但两侧签名链路要能互通，历史约定是共用一份）。
- 这是「显式满足生产校验」，**不是放宽校验、也不是伪造生产凭据**——冒烟用的固定串仅用于 CI 临时容器。
- 长度阈值沿用 session secret 的 ≥32 字符口径（原 30 字符串已导致过启动失败，见 docker-smoke.mjs:28-29 注释）。

## 4. 排障顺序（值班照做）

1. 先看 job 属于哪一段：容器起不来（本 runbook）vs 构建失败（见 `docs/GATES-OPERATIONS.md:408`）。
2. 容器起不来 → 查 api 容器 env 是否同时具备：
   `NAVHUB_SESSION_SECRET`（≥32）、`NAVHUB_IDENTITY_SECRET`（≥32）、
   `NAVHUB_ADMIN_TOKEN`、`NAVHUB_PUBLIC_URL=http://localhost:8787`、`NAVHUB_ALLOW_INSECURE_LOCALHOST=1`。
   缺 `NAVHUB_IDENTITY_SECRET` 即本 runbook 根因，转 W231。
3. 确认 web 容器也注入了同名同值 secret（:132-136 区域）。
4. 不要为了「修绿」把 `NAVHUB_AUTH_REQUIRED=0` 或删 `assertIdentitySecurity` —— 那会掩盖真实配置缺口。
5. 修复后本地无法完整复现 CI 的容器环境时，以 CI `docker-smoke` job 转绿为完成判据。

## 5. 怎么算收口

- `scripts/docker-smoke.mjs` 工作树 diff 含 api/web 两侧 `NAVHUB_IDENTITY_SECRET` 注入（当前已见，待提交）。
- CI run `46549840330` 之后的下一轮里 `docker-smoke` job 由红转绿。
- `docs/GATES-OPERATIONS.md:408` 的 docker-smoke 排障表无需改口径（它讲的是构建阶段，本 runbook 补的是启动阶段）。
