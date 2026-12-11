# 贡献指南

> 本文件是新贡献者的入口；具体约定以 `docs/CODE-REVIEW.md`、`docs/TESTING-CONVENTIONS.md`、`docs/INDEX.md` 为准。

## 开工前

- 大需求先读 `docs/specs/` 下的立项规格（无规格不得开工）。
- 只改自己负责的文件；不要碰他人在途的改动；不要 `git add -A`（收敛期工作树混着他人的在途改动）。

## 改动规则

- 不要直接推 `main`；走 PR，PR 正文按 `.github/pull_request_template.md` 填「测试证据」一节（贴 3–10 行关键输出）。
- 生成物不要手改：`docs/metrics.json`、`docs/docs-index.json`、`docs/CODEBASE_FILE_INDEX.md`、`apps/web-overlay/src/lib/rest-contracts.generated.ts` 等由生成器产出，改完跑生成器同步。
- `apps/web` 是生成目录（overlay 镜像），不要手改；改 `apps/web-overlay` 后跑镜像同步（`pnpm check:overlay` 校验）。
- 不要改 `.env` 或提交凭据；密钥只从环境注入。

## 验证

- `pnpm verify`（全量门禁），日常快路径 `node scripts/verify.mjs --changed`。
- `pnpm test`（Vitest）、`pnpm test:e2e`（Playwright，需先停开发服务器）。
- 门禁红了先归因：对照 `main` 同期状态，确认是新增红灯还是既有红灯，再决定修还是报。

## 评审与合并

- 任何 PR 至少 1 名审查者 approve（`docs/CODE-REVIEW.md` §1）；分支保护 required checks 未绿不合入。
- 高风险改动（鉴权、金库 E2EE、SSRF、docker、workflows、DDL/迁移、`.env`）只开 PR，不自行合入。
