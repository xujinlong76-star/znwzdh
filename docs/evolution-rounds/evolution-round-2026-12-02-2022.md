# 进化轮总笔记 — 2026-12-02 20:22

## 结论先行

- **本轮做了一件**：广东自考 PEAK 修复 rebase 到当前 main，做成可合入状态。分支 `fix/exam-peak-guangdong-zikao-2026-12-02`，提交 `ab5ddfe48`（cherry-pick 自 `066b152b8`），基底 origin/main `ca028e8e8`，已推远端，未合 main，未开 PR。
- **核实闭环（19:22 轮遗留）**：`066b152b8` 的 diff 已逐字读过，确含 4 条 PEAK 表目，包括考生报考 2026-12-04 17:00 与网上缴费 2026-12-05 17:00——“分支是否含 12-04/12-05 两条未能核实”的担心消除。另一克隆“只有 11-27 两条”的说法与远端分支事实不符，以远端 diff 为准。
- **改动**：`apps/web-overlay/src/lib/exam-calendar.ts` +8 行（4 条 PEAK 表目，与原提交逐字相同）；`apps/web-overlay/test/exam-1800-cutoff.test.ts` +75 行（广东自考 6 断言）。相对 main 零删除；cherry-pick 冲突只丢了旧分支世系的 47 行「国考广东模拟核验」describe——该 describe 已由 main 的 `4eced9b93` 同步提交自行移除，节点与 PEAK 表目仍在 main，`exam-node-link-label-u124.test.ts` 等仍有覆盖，相对 main 无覆盖损失。
- **验证（coordinator 独立复核）**：远端 hash = 本地 HEAD `ab5ddfe488545d0e207de3fd33a968220c7ca3a9`；diff vs main 2 文件 +83/−0；定向测试独立重跑 `exam-1800-cutoff.test.ts` **96/96 全绿**（90 存量 + 6 新增）；工作树干净。局限：本克隆为稀疏底座，全仓 overlay tsc 跑不出（37,051 错为缺模块的环境噪声，两改动文件 0 错），真正类型门禁以开 PR 后的分支 CI 为准。
- **合入死线**：考生报考 2026-12-04 17:00、网上缴费 2026-12-05 17:00。若 12-04 17:00 前未合入并同步到 :3000，考生报考节点 17:00 后仍显示「进行中」直至午夜（与 11-27 两节点同一毛病复发），缴费节点同理。合入待 William 一句话。
- **本轮最大发现（研究侧）**：PEAK 缺条目是同类隐患，W7 全量扫出唯一新增真隐患——教资面试准考证打印 12-06 16:00（detail 为北京口径，须先核实 16:00 是否全国统一，否则不得直接入表）。另 4 项待核实时刻来源（省考三地准考证打印、考研准考证下载，均为 estimated）。
- **第二发现**：通义千问 href 漂移核实完毕，修复方案已备好但本轮未动手：必须用 `https://www.qianwen.com`（裸域 qianwen.com 会 301 到 http 且空响应）；两处 `navigation.json` 同改 href 与 icon，另有测试 fixture 须同步处理。留待下轮做。
- **第三发现**：收藏懒加载分支至今无 CI——ci.yml 只在 push 到 main/PR/workflow_dispatch 时触发，裸分支推送不触发任何 CI；想测 bundle 回收量必须开 PR。main CI 仍红，唯一实质红项仍是 `/vm/[mode]` 1455>1452 KB。

## 8 路结果表

| 路 | 结论 | 证据要点 | 笔记 |
|---|---|---|---|
| W1 rebase 实现 | 新分支已推远端；96/96；远端 hash 一致 | ab5ddfe48，基底 ca028e8e8；测试冲突只丢 main 已移除的 describe；NAVHUB_SKIP_PRECOMMIT=1 | evolution-round-2026-12-02-2022-w1.md |
| W2 线上复核 | :3000 恢复 ≤2 分 53 秒；/exam 12 场全准 | 20:25:07 首测 200；/api/health 200，sites 397、broken 259；广东自考当前无滞留 | evolution-round-2026-12-02-2022-w2.md |
| W3 main/CI | main 仍 ca028e8e8；CI 仍红；PR 135→137 | 19:22 后仅 2 测试提交；bundle 1455>1452 原样；新开 #295/#296/#297，#287 已关；#295 分支前端门禁已过但 E2E/links 仍红 | evolution-round-2026-12-02-2022-w3.md |
| W4 通义千问 | 漂移属实，修复方案备好（未动手） | 旧址 301 到阿里云营销页；新址须写 https://www.qianwen.com；两处 navigation.json；同类阿里云条目无第二处漂移 | evolution-round-2026-12-02-2022-w4.md |
| W5 站点+竞品 | 抽查 12 站真死链 0；竞品无动向 | LeetCode 国际版两次 403 需浏览器实访；速查工具箱 12-01 新增 8 本地工具；5 个大类 live 接口 0 站但首页仍渲染名称，疑似空分类壳 | evolution-round-2026-12-02-2022-w5.md |
| W6 巡检就绪 | 金丝雀 10/10 通；12-03 18:54 将准时触发 | 12-02 失败确为抖动；水位已推进、重启不漂移；建议手动补跑（需拍板，不执行）；1922 分支无 CI 的原因已定位 | evolution-round-2026-12-02-2022-w6.md |
| W7 同类隐患扫描 | 唯一新增真隐患：教资面试 12-06 16:00 | 全量 52 节点，窗口内 15 表外 = 3 真隐患（2 条已有分支）+ 4 待核实 + 8 非隐患；PEAK 过期条目无害不清理 | evolution-round-2026-12-02-2022-w7.md |
| coordinator 复审 | 独立重跑 96/96；diff 逐字核对；远端 hash 一致 | 冲突丢弃的 describe 系 main 已移除，相对 main 零损失；tsc 全仓数不可用，已如实记录 | 本笔记 |

## 实施与验证证据（W1 + coordinator 复核）

- worktree：`~/workspace/znwzdh-evolve-1202-2022-round`，基于 origin/main `ca028e8e8`；分支 `fix/exam-peak-guangdong-zikao-2026-12-02`；提交 `ab5ddfe48`（NAVHUB_SKIP_PRECOMMIT=1，原因写进提交信息）；push 成功，coordinator 复核远端 hash 与本地 HEAD 一致，工作树干净。
- 改动：`apps/web-overlay/src/lib/exam-calendar.ts` +8；`apps/web-overlay/test/exam-1800-cutoff.test.ts` +75；相对 origin/main +83/−0。
- 测试（本次实跑，非引用）：W1 定向 96/96；coordinator 独立重跑 96/96（vitest 5.1.0，806ms）。
- 未合 main、未开 PR。主克隆 `~/workspace/znwzdh-evolve` 全程未碰（内有他人未提交改动）。
- 本总笔记 + w1–w7 笔记已复制到 worktree `docs/evolution-rounds/` 并随附注提交同分支推送（沿用 19:22 轮做法）。

## 已知局限

1. 全仓 overlay tsc 在本稀疏克隆跑不出（缺 react/next/lucide 模块解析，37,051 错为环境噪声）；改动为表数据 + 测试、与邻行同形，风险低，但真正类型门禁须等开 PR 后的分支 CI。
2. W1 第一次误用 mergeConfig 跑了全套件（已杀掉），只认第二次干净的定向结果；coordinator 独立重跑 96/96 已对账。
3. 克隆来源的 broken link（commit 77287641 缺失）已忽略，未 gc，不影响本分支。
4. :3000 每 10–30 分钟重启 + 冷启动慢仍未根治，性能分支合入待用户拍板。

## 下一轮候选 Top 3

1. **广东自考合入决策（最急，12-04 17:00 死线）**：分支已就绪，等 William 一句话合入并同步到 :3000；合入后 12-04 17:00 与 12-05 17:00 各复核一次是否准时翻「已结束」。
2. **通义千问 href 修复**：按 W4 方案改两处 `navigation.json`（href + icon → `https://www.qianwen.com`），同步处理测试 fixture，定向测试 + 图标渲染复核后推分支。
3. **教资面试准考证打印 12-06 16:00 核实**：先核实 16:00 是否全国统一（各省公告为准），若统一则入 PEAK 表；同时复核 12-03 18:54 真 DNS 巡检是否成功、broken 是否从 259 大幅回落。另：空分类壳渲染（W5 C1）值得浏览器验证后排期。
