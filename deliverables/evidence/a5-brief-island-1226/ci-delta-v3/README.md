# A5 PR#1711 CI delta 定性（v3）

- PR 原 head：`e871303ecd074a231464c05638ac4df59338b613`（INCONCLUSIVE）；main：`fc9b51f4ee5229dbd3d5666ed7500d92a3f2fdec`
- 代码修复提交：`637bb1718931c60ca382b689226d723c89817bce`（本地，**未推送**，PR CI 尚未在该 head 上跑过）
- 截图/度量绑定的代码 SHA：`637bb1718`（本目录后续只增证据文件）

## 逐名 delta（PR #1711 的 20 红 / 对 main 基线）

main 基线说明：`fc9b51f4` 的 CI #7709 仍 queued，12-26 其余 main CI 均 cancelled；最近非取消终局 #7377（45f08ef，12-24）为 runner 掉线/超时红；最近全绿 #4397 属旧工作流结构。故「同名红」无法用 main CI 终局直接对账，下表改用「本地在 e871303e 复现 + 该文件相对 main 零 diff」定性。

| PR 红灯 | 定性 | 依据 |
|---|---|---|
| 门禁接线 / file-line-ratchet | 混合：`brief-island.ts` 1413 行为**分支可归因**；其余 20 项与 main 行数完全一致（存量） | 21 项违规，已拆分 `brief-island-schema.ts`，降至 20 项（均存量；`navigation-content.tsx` A5 仅 +3 行，基线 2643 本身已被 main 超出） |
| SQLite 分片1 `site-slug-url` | **分支可归因**，已修 | `brief-island.tsx` 裸拼 `/site/${`→`siteDetailPath` |
| SQLite 分片2 `fullscan-a8-visit-reporting` | **分支可归因**，已修（snippet 白名单，口径同 `/brief`） | 3 处出站 `<a>` 无 siteId |
| SQLite 分片1 `fullscan-l-residuals` G4/G5 | 其中 `brief-island.tsx :: nextDomains[meta.id]=` 为**分支可归因**，已改 `setOwnRecordValue`；其余 96 条存量，该测试仍红 | 复跑清单不再含 brief-island |
| SQLite 分片3 `en-html-lang-changelog-1224` | **分支可归因**（A5 changelog +1 条「进行中」使计数 50→51），已改 51/15/36 | 10/10 绿 |
| SQLite 其余（a11y-contrast、ask-page、hot-*、og-metadata、route-state、seo-index、silent-catch、tw-source、url-hygiene、copilot-*、brand-58q8、field-names、list-degrade、site-detail-404、video-sitemap、marketplace-filters、content-json-strict、opaque-code-sandbox、jobs-audit-atomicity） | **存量**：被点名文件相对 main 零 diff，本地 e871303e 同样红 | `prefix-repro-shard*.txt` |
| 前端门禁 raw-palette 棘轮 | **存量**：仅 `search-palette-presentation.tsx 138→111`（A5 未触碰） | 本地复现 |
| links-pr | 未复现；README/docs/wiki/lychee.toml 相对 main 零 diff，倾向存量，**未验证** | |
| ISR 线上抽查 / E2E 8 分片（webServer 启动失败）/ 覆盖率 / 响应式 / DIY E2E 3 例 | **未本地复现，无法定性**；E2E 的 webServer 失败与 main #7377 同症状（5/6 分片），倾向环境存量，**未验证** | 需推送后看新 head CI |
| CI 整体通过 | 级联红，随上述 | |

## 修复（仅 A5 自身文件 + 2 条测试口径）
`brief-island-schema.ts`（新，582 行）/ `brief-island.ts`（1413→934）/ `brief-island.tsx` / `fullscan-a8-visit-reporting.test.ts` / `en-html-lang-changelog-1224.test.ts`；overlay→web 镜像 9875/9875 一致。保守默认未变：`expanded:false`，`hotlist/drama/favorites-health` 关，仅 `scenes` 开，`localPersonalization:false`。

## 本地实跑（`verify-a5-final.txt`）
- Vitest 10 文件 171/171，其中 `brief-island-a5.test.ts` 32/32
- 前端 tsc 0 错；后端 `typecheck.mjs` 6/6 包通过（修复后一次，见会话）；ESLint 0 错
- 真栈（隔离 API 18885 + web 13515 + scratch 自签 TLS 反代 13516，不改业务 CSP）：`metrics-v3.json`
  - 1920/1366/390 无横向溢出；默认收起态 0 次岛域请求；picker：hotlist/drama/favorites-health `aria-pressed=false`，scenes `true`；展开后仅请求 `/api/hub/scenes`；小按钮 0；SSR 不含 brief-island
  - 注：`brokenImages` 3 项为空 src（非岛内）；console 的 SSL 错误来自自签反代取脚本，非业务问题