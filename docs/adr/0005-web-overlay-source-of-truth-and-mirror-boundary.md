# ADR-0005 · apps/web-overlay 是唯一事实源，apps/web 是生成镜像

- **状态**：accepted（2026-11-27，架构裁定；流程执行项需前端/运维落实）
- **问题**：overlay 与 `apps/web` 的边界、同步机制、以及当前 `check:overlay` 报 10 漂移 + 1 缺失时该怎么定性。

## 三条边界（判据，写死）

1. **只有 `apps/web-overlay` 可编辑。** `apps/web` 是 vendor 底座 + overlay 回放的生成物，被 gitignore（`.gitignore:36-84`），跟踪文件仅 19 个。任何直接改 `apps/web` 的自研改动都是事故，必须回移。
2. **数据流单向 overlay → web。** `pnpm mirror:web`（`scripts/generate-web-mirror.mjs`）做**合并式**拷贝：逐个 overlay 文件覆盖同名 web 文件，**不删除** web 里任何上游文件，内容一致时连 mtime 都不动（幂等，:62-73、:86-94）。`vendor:web` 是同一件事的完整版（拉上游 + 回放 overlay）。
3. **校验永远不自修。** `check:overlay` / `check:generated` 是纯校验（`package.json:44` 的注释就是这条结论：生成器会改写被判定对象，把漂移从可观测缺陷抹成临时状态）。修复必须显式跑 `mirror:web` 或 `check:overlay --fix` 后复查。

## 当前红灯怎么定性

**是「镜像落后于事实源」，不是事实源错了。** 证据：

- mtime：`route.ts` overlay 2026-11-27 22:31、web 15:52；`ssrf-guard.ts` overlay 22:46、web 11-26 00:33。
- 行数：overlay route 424 行 / web 394 行。
- 内容：overlay 用 `buildPinnedHubUrl` + `guardedFetch`；web 仍是字符串拼接（`apps/web/src/app/api/hub/[...path]/route.ts:75`）+ 裸 `fetch`（:277）。
- 失败清单里的 10 个文件全是并行会话在 overlay 侧的新改动；1 个缺失是 `test/ssrf-hub-proxy-guard.test.ts`——新写、未镜像。

`check:overlay` 正向严格、反向只告警（check-web-overlay.mjs:9-14），所以这 10+1 条是**真实缺陷**而非噪声。

## 一个不在工单里、但更严重的风险

**overlay 里新增的测试，在镜像前根本不会被执行。**
`vitest.config.ts:45-62` 把收集面定在 `apps/web/test/**`，并明确排除 `apps/web-overlay/test/**`（overlay 没有自己的 node_modules）。我实测直接指定 overlay 路径：

```
npx vitest run apps/web-overlay/test/ssrf-hub-proxy-guard.test.ts
-> No test files found, exiting with code 1
```

也就是说 `ssrf-hub-proxy-guard.test.ts` 里那批断言（`guardedFetch` 逐跳钉死、`buildPinnedHubUrl` 段校验、"hub 代理不再裸 fetch"的源码级断言，:284-311、:370-372）**现在写了但不在任何门禁里**。镜像不是卫生问题，是门禁覆盖问题。

## 候选方案

- **A（采用）CI 先 vendor 再 check**：干净检出时 `apps/web` 只剩 12 个受控文件，直接比对必然"缺失"——这正是 main 长期红灯的成因。CI 已经在 `gate-generated` 之前跑 `vendor-web`（ci.yml:721-729），这个顺序必须保住。
- **B（否决）让 `check:overlay` 自动 `--fix`**：等于让被判定者自证清白，漂移会从"可观测缺陷"退化成"临时状态"，本地绿 / CI 绿 / 实物红可以同时成立。
- **C（采用，补强）提交面拦截**：pre-commit 已有 `--staged` 口径（check-web-overlay.mjs:26-32，为避免并行会话互相阻挡）。补一条纪律并写进 ADR：**新增 overlay 测试必须同批镜像**，否则视为未交付。

## 代价 / 回滚 / 影响面

- **代价**：每次改 overlay 多一次 `pnpm mirror:web`（秒级、幂等、保 mtime）。
- **回滚**：无行为变更，纯流程约束。
- **影响面**：前端工程师的提交习惯；CI 作业 `overlay-vendor` + `gate-generated`；本地 `pnpm test` 的覆盖面。
- **证据**：`pnpm check:generated` 当前 exit 1，唯一红链是 `web-overlay-mirror`（`[check] 失败：10 个漂移，1 个缺失`），其余三条绿（core-mirrors 18 个 verbatim、hub-route-policy 389 条、rest-contracts OK）；`pnpm check:boundaries` exit 0。
