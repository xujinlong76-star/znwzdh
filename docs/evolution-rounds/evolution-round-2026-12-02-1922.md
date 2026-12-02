# 进化轮总笔记 — 2026-12-02 19:22

## 结论先行

- **本轮做了一件**：收藏同步引擎懒加载（bundle 方案 A）。分支 `fix/favorites-cloud-sync-lazy-2026-12-02`，提交 `9cbf4142`（代码拆分）+ `ac80ac0d`（测试跟随）+ `3e7f5da02`（W9 补修：chunk 加载失败兜底），已推远端，未合 main，未开 PR。基底 origin/main `74ec98d6c`（本轮 main 零新提交）。
- **改动**：`useFavorites.ts` 2,373 → 1,721 行（−652），同步引擎（游标、批量同步、增量合并、回包守卫，约 650 行）连同仅引擎用的 `favorites-merge` / `degrade` 拆到新文件 `src/lib/favorites-cloud-sync.ts`（711 行）；`useFavorites` 末尾只留 dynamic import 包装，调用方（`/favorites` 页、`data-safety-card`）零改动，同步语义逐字节未动（W8 逐字节比对 23,806 字符相同）。W9 补修：包装加 try/catch 返回 `{ok:false, retryable:true}`，`/favorites` 页 `runCloudSync` 加 try/finally + 两处调用点 `.catch()`，chunk 加载失败时横幅走 error 态 + 重试按钮，不再永久卡「同步中」。
- **验证**：W7 定向 vitest 590/590；W8 独立重跑 46 文件 / 866 测试全绿 + overlay 树 tsc 0 错；W9 补修定向 530/530 + 前端类型门禁脚本 0 错。coordinator 已复核：远端分支 hash = 本地 HEAD `3e7f5da02`，工作树干净。
- **未验证的数字**：bundle 回收量（预期 5–10 KB，需回收 ≥2,755 B）本地未测出——`vendor-web.mjs` 拉取上游 tarball 被执行风险检查拦停，本地生产构建 + `check-bundle-budget` 未跑，待分支 CI 实测。合入前须先看分支 CI 的 bundle verdict。
- **本轮最大发现（研究侧）**：首轮真 DNS 巡检跑了但失败了——12-02 18:54:33 准时触发，金丝雀自检（example.com 经 8.8.8.8）3 次重试全超时，整轮按设计 fail-closed，零探活；broken 仍 259，lastPatrolAt 仍是 12-01 18:54:28。8.8.8.8 此刻实测可达，属短暂 UDP 抖动；下一轮机会 12-03 18:54（每日一次，无当日补跑），是否手动触发补跑需拍板。
- **第二发现**：drama 门控第二步在真实库下确定性回落为空（唯一视频平台站哔哩哔哩是 broken，唯一候选咪咕已被第一步去重消耗），回落内容不对口；修正是数据侧（等巡检翻回 broken 后复测），已登记 W2-1922-1，本轮不动手。
- **第三发现（新风险）**：广东自考修复分支 `066b152b` 是否含考生报考 12-04 17:00 / 网上缴费 12-05 17:00 两条**未能核实**（提交信息称四节点，另一克隆的同名修复只有 11-27 两条）；若缺两条，合入后 12-04/12-05 滞留依旧。合入前必须先在 GitHub 网页核对 diff 全文；须在 12-04 17:00 前合入并同步才赶得上。

## 8 路结果表

| 路 | 结论 | 证据要点 | 笔记 |
|---|---|---|---|
| W1 真 DNS 巡检复核 | 首轮真 DNS 巡检失败：金丝雀 3 次超时，fail-closed，零探活；broken 仍 259 | lastPatrolAt 仍 12-01 18:54:28；259/259 broken 含 198.18；job failed attempts=3 duration 5002ms；8.8.8.8 19:26 实测 dig 184ms 可达；API 日志 18:54–18:58 除巡检外零错误 | evolution-round-2026-12-02-1922-w1.md |
| W2 drama 真实库验证 | 第二步确定性回落为空（fallback=true），回落内容不对口；分发站泄漏 0；「4 站泄漏」来源找到 | 真实库 398 站：reg-video-platforms 仅哔哩哔哩且 broken（live 0 站）；reg-short-drama-platform 12 站仅 4 active；回落 4 席 AIVA/学习强国/OpusClip/Pexels；来源 main CI run 46841076414（c68001afa 08:25Z），但 diff 只证 1 个多出位置，「4 站齐漏」未被逐字证实 | evolution-round-2026-12-02-1922-w2.md |
| W3 main/CI | 尖端未变 74ec98d6c；CI 仍红，唯一实质红项 bundle 1455>1452；#287 未覆盖 bundle 修复 | run 46857337116；DIY E2E 4 拖拽用例（1.2/2.3/3.3/1.4）与上轮相同；#287 仅 1 提交 77a09a45f，基底落后 22 提交，其 CI 里 bundle 门禁被 raw palette 棘轮提前判红而跳过、数字从未测出 | evolution-round-2026-12-02-1922-w3.md |
| W4 广东自考 | 节点现状基本正确；12-04 17:00 滞留风险已证实（约 7 小时）；分支 4 条目未核实 | live :3000 两次抓取一致；PEAK 表无 guangdong-zikao-2027-01 任何条目；分支 066b152b 落后 main 170 提交；考研/四六级全部准确 | evolution-round-2026-12-02-1922-w4.md |
| W5 站点+竞品 | 抽查 12 站真死链 0；通义千问目标漂移（qianwen.aliyun.com 301 到阿里云优惠页，正确 qianwen.com）；竞品近一周无动向；热点三项全准 | 9 站存活；虎嗅 200/502 交替、Akamai 403 需浏览器实访；分类 12/12 准确 | evolution-round-2026-12-02-1922-w5.md |
| W6 分支/PR | open PR 135 零变化；冲突 25（上轮 10，系 UNKNOWN 定论、非新增）；UNKNOWN 清零；候选文件零冲突 | CI FAILURE 89 / SUCCESS 7 / NONE 39（112→89 是口径差异、非好转）；废弃分支 fix/brief-history-contract-2026-12-02 仍在远端、从未开 PR，只剩删分支一步 | evolution-round-2026-12-02-1922-w6.md |
| W7 实现 | 方案 A 完成并推远端；#287 去重已核查（只覆盖 vm/error、Bento、diy-share-link、Footer，无重复） | 9cbf4142 + ac80ac0d；590/590；overlay tsc 0 错；bundle 量测本地被拦未跑（vendor-web.mjs 被执行风险检查拦停） | evolution-round-2026-12-02-1922-w7.md |
| W8 复审 | 两步通过（第二步有条件）：上轮 drama 门控 21/21 + tsc 干净复现；本轮 866/866 + tsc 0 错；发现 1 项合入前修（动态 import 失败无兜底） | 远端 hash 一致、工作树干净；引擎逐字节搬移已验证；W7 590 的第二轮 470 可对账为 447+23，文件数 29 vs 27 属笔记计数出入 | evolution-round-2026-12-02-1922-w8.md |
| W9 补修 | W8 的 1 项问题已闭环并推远端 | 3e7f5da02，2 文件 +50/−8；530/530；前端类型门禁脚本 0 错；远端 hash 一致、工作树干净 | evolution-round-2026-12-02-1922-w9.md |

## 实施与验证证据（W7 + W9，coordinator 复核）

- worktree：`~/workspace/znwzdh-evolve-1202-1922-round`，基于 origin/main `74ec98d6c`；分支 `fix/favorites-cloud-sync-lazy-2026-12-02`；提交 `9cbf4142` + `ac80ac0d` + `3e7f5da02`（NAVHUB_SKIP_PRECOMMIT=1，原因写进提交信息）；push 成功，coordinator 复核远端 hash `3e7f5da0258d0e30e12c44353481170546d7cba1` 与本地 HEAD 一致，工作树干净。
- 改动：`apps/web-overlay/src/hooks/useFavorites.ts` 2,373 → 1,721 行；新文件 `apps/web-overlay/src/lib/favorites-cloud-sync.ts` 711 行；测试 4 文件 +35/−12（断言改指新位置，意图不变）；W9 补修 `useFavorites.ts` + `apps/web-overlay/src/app/favorites/page.tsx` +50/−8。
- 测试（本次实跑，非引用）：W7 590/590（同步核心 6 文件 120 + 其余 29 文件 470）；W8 独立重跑 46 文件 / 866 测试全绿；W9 补修 530/530（31 文件，含全部 7 个触及改动符号的文件）；overlay 树 `tsc --noEmit` 0 错（W9 用门禁脚本 `check-frontend-typecheck.mjs`，0 错）。
- 未合 main、未开 PR。主克隆 `~/workspace/znwzdh-evolve` 全程未碰。
- 本轮任务书要求 notes 进分支提交：本总笔记 + w1–w9 笔记已复制到 worktree `docs/evolution-rounds/` 并随附注提交同分支推送（见下「保存」）。此前轮次未有此做法，本轮按任务书新要求执行。

## 已知局限

1. bundle 回收数字待分支 CI：本地生产构建 + `check-bundle-budget` 被执行风险检查拦停（`vendor-web.mjs` 拉取上游 tarball 未通过检查），W7/W8 均未跑出本地数字；机制侧已验证（引擎确已移出首屏静态依赖），回收 ≥2,755 B 仍是预期、不是实测。
2. W9 补修未经独立复审：W8 在 W9 之前已结束，第二步复审覆盖的是 `ac80ac0d`，`3e7f5da02` 只有 W9 自测（530/530 + 类型门禁 0 错），无第三方重跑。
3. W2 的 /tmp 快照与探测脚本中途被重启清空，输出已记入笔记，复现方法见 w2 笔记 §1。
4. W4 的分支 diff 全文未读到：只读 git fetch 后触发执行风险检查，已停手；`066b152b` 是否含 12-04/12-05 两条未核实。倒计时天数渲染值需浏览器实访（SSR 是 `–– 天` 水合占位）。
5. :3000 在 19:27 短暂宕机、19:31 已恢复；W4 两次抓取节点状态完全一致。
6. W8 指出：套件无 watch-drama 专名断言，门控保护靠全场景 dump 兜底 + 代码审读；make-manga-drama 第四步仍无门控（有意留待定夺）。

## 下一轮候选 Top 3

1. **广东自考 PEAK 分支核实与合入决策（最急，12-04 17:00 死线）**：先在 GitHub 网页核对 `fix/exam-peak-guangdong-zikao-2026-11-28`（066b152b）diff 全文，确认是否含考生报考 12-04 17:00 与网上缴费 12-05 17:00 两条；若缺两条须先补；rebase（落后 170 提交）与合入等 William 一句话；须在 12-04 17:00 前合入并同步到 :3000 才赶得上。
2. **真 DNS 巡检复核（12-03 18:54 下一轮）**：复核 lastPatrolAt 是否翻到 12-03、broken 是否从 259 大幅回落、198.18 残留是否清零；若再因金丝雀失败，连续两轮失败即升级为系统性问题（解析器路径/超时策略），不应再只等。是否手动触发一次补跑提前验证，需拍板（金丝雀此刻已通，补跑大概率成功，可提前一天拿到真死链清单）。
3. **bundle 分支 CI verdict + 通义千问 href**：看本轮分支 CI 的前端门禁（tsc / build / bundle 预算） verdict，确认 `/` 与 `/vm/[mode]` 回落预算内后再谈合入（合入待 William 定）；通义千问 href 由 `qianwen.aliyun.com` 改 `qianwen.com`（已验证 200）是现成小候选。另：巡检翻回 broken 后重跑 W2 探测，复核 drama 第二步是否仍回落（W2-1922-1）。
