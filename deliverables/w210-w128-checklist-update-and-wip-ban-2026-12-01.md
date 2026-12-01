# W210 · W128 清单更新到「已推送后」基线 + wip 全量快照治理禁令（2026-12-01）

> 产出：运维工程师。**只读 + 仅写本 deliverables 文件**；不改代码、不替他人做提交决策、不 commit/push。
> 上游：早会发言建议 1/2；HEAD=999ecaaf，工作树已有 6 项他人新在途（见 §4）。

## 1. 证据（命令原文 + exit code + git log）

```
$ git rev-parse --short HEAD
999ecaaf
$ (git status --porcelain).Count
6

$ git log -8 --format='%h %ad %s' --date=iso-strict
999ecaaf 2026-12-01T07:58:59+08:00 docs(perf): 性能报告改用真机 A/B 口径，修正两处被负载污染的数字
49fb999f 2026-12-01T02:25:52+08:00 perf(store): 标签云与搜索相关推荐两处查询形状重写
592004a2 2026-12-01T02:06:09+08:00 fix(api): 孤儿端点删除 + 埋点白名单缺口 + 守卫覆盖面补全
d519ee7e 2026-12-01T02:04:13+08:00 docs: 规格/ADR 裁决回写 · 消除三处自相矛盾 · 索引重出
8c0f153c 2026-12-01T02:03:09+08:00 chore(gates): 伪守卫/注释常量门禁通电 + palette 基线收紧
2e1827ff 2026-12-01T02:00:37+08:00 fix(a11y): 收藏星标对比度提档 + 零引用组件清理
c1e370a6 2026-12-01T00:59:14+08:00 wip: 工作树全量快照（2026-11-29~12-01 并行会话改动）
9092050c 2026-11-30T17:44:10+08:00 chore(gates,docs): 伪守卫判据 + 任务类型对照表 + 首轮研究交付
```

昨夜两笔 stat（`git show --stat`）：

| commit | 文件 | 变更 |
|---|---|---|
| 49fb999f (parent 592004a2) | `apps/api/src/routes/tags.ts` +9/−?、`packages/store/src/repository.ts` +4、`packages/store/src/repository/sites.ts` +13、`packages/store/src/repository/tags.ts` +47/−?、`packages/store/test/tags-taxonomy.test.ts` +27、`deliverables/performance-optimization-2026-12-01.md` +159 | 6 files, 235 insertions / 24 deletions |
| 999ecaaf (parent 49fb999f) | `deliverables/performance-optimization-2026-12-01.md` +116/−95 | 1 file, 116 insertions / 95 deletions（真机 A/B 口径修正） |

当前清单覆盖缺口（早会实测）：`grep -E "tags.ts|repository|sites.ts|performance-optimization" deliverables/w160-w128-eight-commit-verification-checklist-2026-11-30.md` → **0 命中**（清单按昨早在途文件推导，未含这两笔）。

wip 快照坑（`git show --stat c1e370a6`）：`apps/web-overlay/src/components/workspace/workspace-switcher-dialogs.tsx` **+495/−?**、`workspace-switcher-menu.tsx` +277、`workspace-switcher.tsx` +275/−?、`apps/api/src/routes/workspaces.ts` +198/−? —— 整文件大改；团队实证其中某些文件只有 1 行属本团队，整文件 add 会把他人半成品一并提交。

metrics 积压：
```
$ node -e "...docs/metrics.json..."
generatedAt=2026-11-29T14:56:45.061Z testFiles=2013 docsMd=129
$ node scripts/gen-docs-metrics.mjs --check
[docs-metrics] ✅ 数字在容差内：51006 行 api / 383 路由 / 2019 测试文件
[docs-metrics] 提示：以下计数较基线增长：testFiles 2013→2019、docsMd 129→142、apps/web-overlay/src.lines 286471→287241、packages/core/src.lines 25768→25777、packages/store/src.lines 29426→29460、scripts.files 265→269、scripts.lines 63138→63737
EXIT=0
```

## 2. W128 八段清单更新（增量，不重写 w160）

在 `deliverables/w160-w128-eight-commit-verification-checklist-2026-11-30.md` 末尾追加「§5 已推送后补记」，内容如下（本文件只给文本，由总管裁定是否并入；我不改 w160 原文以免动他人已交付产出）：

### §5 已推送后补记（8c0f153c…999ecaaf，2026-12-01）

| 已推提交 | 归属原段 | 文件 | 验证命令（已推后仍可跑） | 状态 |
|---|---|---|---|---|
| 2e1827ff | 段5（结构活 A）相关 | 收藏星标对比度 / 零引用组件清理 | `node node_modules/vitest/vitest.mjs run apps/web/test/a11y-token-contrast.test.ts` | 已推 |
| 8c0f153c | 段1（脚本治理）相关 | 伪守卫/注释常量门禁接线 + palette 基线收紧 | `node scripts/check-gates-registry.mjs`（EXIT 0）、`node scripts/check-no-raw-palette.mjs`（EXIT 0「基线保持」） | 已推 |
| d519ee7e | 段6/7（文档/ADR）相关 | 规格/ADR 回写 + 索引重出 | `node scripts/gen-docs-index.mjs --check`（EXIT 0，142 md 全登记） | 已推 |
| 592004a2 | 段2（5 真缺陷）延伸 | 孤儿端点删除 + 埋点白名单 + 守卫覆盖 | 门禁五道全绿（总管早会结论） | 已推 |
| **49fb999f（新段 A）** | **原清单未覆盖** | tags 路由 / repository(sites,tags) / tags-taxonomy.test.ts / performance 报告 | `node node_modules/vitest/vitest.mjs run packages/store/test/tags-taxonomy.test.ts`（真机 A/B 口径见 999ecaaf） | **本单补入** |
| **999ecaaf（新段 B）** | **原清单未覆盖** | performance 报告改真机 A/B 口径 | `git show 999ecaaf -- deliverables/performance-optimization-2026-12-01.md` 核对 A/B 数字；无代码验证命令（纯 docs） | **本单补入** |

新段 A/B 的完成判据：`tags-taxonomy.test.ts` exit 0；性能报告里真机 A/B 数字（top-N 31.7→17.1 ms −46% 等）与 `git show` 原文一致。两段均为**已推**，本单只补登记不回改历史。

## 3. wip 全量快照治理禁令（给可执行判据）

在 `docs/GATES-OPERATIONS.md` 追加一段（本文件给文本，由总管裁定是否落盘；GATES-OPERATIONS.md 属运维写权限边界但本单边界为只读+deliverables/docs，我不直接改）：

```
## wip 全量快照治理禁令（2026-12-01，c1e370a6 实证）

禁止：git add -A / git add . / 对带他人整文件大改的文件整文件 git add。
原因：c1e370a6（wip 全量快照）里 workspace-switcher-dialogs.tsx +495、menu +277、
switcher +275、workspaces.ts +198 —— 整文件里只有少量行属本团队，整文件 add 会把他人
在途半成品一并提交，且回退需重写历史。

可执行判据（提交前逐条）：
1. 识别：git diff --numstat HEAD -- <候选文件>，若 additions 或 deletions ≥ 50 且 git blame
   显示大部分行来自 wip 快照提交（c1e370a6）而非本团队改动 → 判定为"带他人在途大改的文件"。
2. 处理：禁止 git add <file>；改用 git add -p <file> 逐 hunk 选择，只 add 自己验证过的 hunk。
3. 自证：git diff --cached -- <file> 的 numstat 必须与本团队实际改动行数一致；
   node scripts/check-commit-closure.mjs -- <本段文件> 必须 EXIT 0（依赖闭包完整）。
4. 反例：c1e370a6 本身是 wip 全量快照（已推），不得作为"整文件 add 合法"的先例。
```

判据出处：`git show --stat c1e370a6`（上表）；`check-commit-closure.mjs -- <files>` 实测（早会：schema-migrations 单独 EXIT 1、同批 EXIT 0）。

## 4. metrics 基线刷新时机（积压 2 天的处理）

- 现状：`docs/metrics.json` generatedAt=2026-11-29T14:56Z、testFiles=2013/docsMd=129；当前实扫 2019/142，7 项规模增长；`--check` EXIT 0（增长只提示、结构字段 tables/ci.jobs/pages/bffRoutes 未变）。
- 判据出处：`gen-docs-metrics.mjs:179-184`（结构变化即红）、`:185-198`（规模回退 >10% 红、增长只提示）。
- 刷新时机：**不因"积压 2 天"单独重出**（避免把当前 6 项他人新在途的规模烤进基线）；放在下一批 docs 相关提交（段6/7）里随 `node scripts/gen-docs-metrics.mjs` 重出，且刷新前先确认工作树对相关目录干净。当前 EXIT 0 说明**不红**，积压是基线新鲜度问题不是门禁故障。
- 完成判据：重出后 `--check` EXIT 0 且 generatedAt 为当日；刷新前后 diff 只含规模数字，无手改。

## 5. 边界声明

本轮只读 + 仅写本 deliverables 文件；未改 w160/GATES-OPERATIONS.md 原文（只给可剪切文本）、未改任何代码、未 commit/push、不替他人做提交决策。当前工作树 6 项在途均为他人新改动（含 ci.yml/gates.json/verify.mjs/ci-defused.mjs 与 W199 门禁接线在跑），我未触碰。
