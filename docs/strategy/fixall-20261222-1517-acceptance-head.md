# fixall 2026-12-22 15:17 周期：#1019 合入后验收队首复测（#844）

采集：2026-12-22 15:17–15:30 CST，GitHub API 直连实测 + 线上 curl。流量无数据源，标无。

## 实测状态
- main `bf6edba69440be3d1ec2f87b6c35f6e55fb53639`（Merge PR #1019，2026-12-22 12:28 CST 合入；此前 a231a70d）。
- open PR 337、open issue 4、dependabot open 0、CodeQL open 11。
- 线上仍旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：首页 200/813911B/TTFB 1.33s，/api/health ok。main 合入 ≠ 上线，部署三门未解锁（Deploy Production 仅 plan job success、真部署 skipped）。
- runner：Windows online，3 台 Linux offline——main CI 多 job queued/cancelled，queued 不算通过。

## #1019 合入后红灯归因（run 50972283462 / 50972283531）
- Regen Generated Docs failure：生成物一致性两项漂移——迁移源码闭包 manifest 漂移 + check 脚本数 69 vs 68 vs 68。非 push 权限问题，生成步骤内判红，未走到回推。
- main CI 门禁接线 failure：file-line-ratchet 8 项违规合计超 46 行（server.ts +9、sites.ts +15 等）+ 文档索引/跨生成物一致性。
- 测试分片 1/3、2/3、E2E 1/8、4/8、响应式 failure；其余多 cancelled/queued（runner offline）。

## 验收队首（双单清门禁，均 mergeable、base main、等用户验收）
1. **#1255** fix(ci) regen 自洽修复，head `780fb58c6d`，5 文件：源侧一致性实测通过（manifest 24 依赖/38 迁移、check 登记 69）；其门禁接线红仅因 file-line-ratchet 继承债，生成物三件套步骤被跳过未跑。属 workflows 类，永不自动合。
2. **#1097** 8 个巨型文件降回棘轮基线，head `4376d4fb7644b3cdca7cb66b256f873f7c0327ca`，19 文件：门禁接线已绿；余 9 红为继承债（测试三片、前端、覆盖率、E2E 3/7/8、CI 汇总）。
- 两单都合入后 main 门禁接线 + regen 才可能转绿；测试/前端/E2E 继承红另有修复单在途，不在本双单范围。
- #1109 tool-facts 续核 head `23940a9734` mergeable，9 红继承；即梦/Vidu 价格 2026-12-23 起 stale，宜 12-23 前验收。

## 用户项（不变 + 新增确认）
- #1019 已合入，regen 红因已定位为一致性漂移而非 bypass；#1255 合入后若 regen 回推仍红，再给 github-actions 开分支保护 bypass。
- Linux runner 3 台 offline 需用户恢复，否则 CI 无法终局、验收无法验绿。
- 部署三门、P0-CD-0 取证、生产台账 CSV、CRON_SECRET 对齐、AUTH_SECRET 轮换、IndexNow/GA 配置、llms.txt 裁决：仍待用户。

## 下周期第一动作
复测 #1255/#1097 是否已验收合入；未合则继续滚动解锁 dirty 单（只推原分支），已合则盯 regen 回推与 main 门禁终局。
