# Turborepo（2026-12-10 接入）

构建任务编排 + 输入哈希缓存，叠在 pnpm workspaces 之上。
只做构建编排，不碰类型门禁、lint 门禁与测试分片的既有口径。

## 本仓怎么用

- `pnpm turbo build`：按依赖图拓扑构建全部带 `build` 脚本的包
  （core → ai/store → api → mcp，navsphere 在 core 之后）。
  产物：TS 包 `dist/**`、navsphere `.next/**`（不含 `.next/cache/**`）。
- `pnpm turbo build --filter='...[origin/main]'`：只构建相对
  origin/main 改动的包（PR 用；test-sqlite 的 pkg-build 步骤就是这么跑的）。
- `pnpm turbo typecheck` / `pnpm turbo lint`：本地并行用，不缓存。
  CI 不用它们，见下。
- 远程缓存未接：`turbo login` + `turbo link` 是账号操作，需人工做；
  接入前 CI 每轮是冷缓存（必真构建），本地 `.turbo` 缓存只省重复构建。

## 刻意没改的三处（不要顺手“统一”掉）

1. `pnpm typecheck` 仍是 TS 7 原生编译器（`scripts/typecheck.mjs`），
   各包的 `typecheck` 脚本是 TS 5.9.3——换编译器等于换门禁口径。
2. `pnpm lint:backend` 仍独立：它与 `apps/api/test/backend-lint-gate.test.ts`
   配对、受 `check-ci-gate.mjs` 第 5 项守住，`turbo lint` 只跑各包脚本，
   覆盖不了这对门禁。
3. `pnpm test` 仍是根 vitest 分片 + junit 遥测：根 `test` 脚本跑全量，
   `@navhub/api` 的 `test` 脚本跑其子集，两者重叠；且分片参数与 junit
   产物路径是遥测链路的一部分，turbo 任务表达不了。`turbo.json` 因此
   没有 `test` 任务。

## 两个已知坑

- navsphere 的源码目录 `apps/web` 是 gitignore 的生成物（vendor 产物）：
  turbo 默认输入不含 gitignore 文件，所以本地反复 `turbo build` 时，
  只改 overlay、不重新 vendor 就构建会命中旧缓存。前端构建以
  `pnpm --filter navsphere build`（test-web 作业同款）为准；
  CI 每轮全新检出 + 先 vendor，冷缓存下必真构建，不受此影响。
- `@navhub/api` 与 `@navhub/mcp` 的 build 是 `--noEmit`（只校验、不产出），
  各自目录下的 `turbo.json`（`extends: ["//"]`）用
  `tasks.build.outputs: []` 压掉 "no output files found" 警告；不要把根
  `outputs` 改成空，否则真产出 `dist/` 的包失去缓存恢复。
  注意：`package.json` 里的 `turbo` 键在 Turborepo v2 已不生效，
  不要往那里写配置。
