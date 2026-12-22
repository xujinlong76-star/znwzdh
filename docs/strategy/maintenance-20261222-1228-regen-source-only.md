# 每小时维护 2026-12-22 12:28 CST——#1019 合入后 regen 红修复（#844）

SEO/流量第一优先第 1 项（部署解锁/收录回路的门禁前置）：#1019 合入是
验收队首解锁，regen 自洽是其后所有 PR 滚动解锁的前提。
采集 2026-12-22 12:28–12:40 CST；流量/收录无数据源标无。

## 实测状态
- main `bf6edba69440be3d1ec2f87b6c35f6e55fb53639`（用户 12:28:23 CST
  合入 #1019，merge commit 即新 main）；open PR 327、open issue 4；
  dependabot 0；CodeQL open 11（均已有修复 PR 在途）；runner 4/4
  online（3 busy）。
- main 上：CI queued/in_progress 未终局不算通过；CodeQL in_progress；
  Deploy Production success 仅 plan job、真部署 skipped（不认定部署）；
  Regen Generated Docs run 50972283462 failure。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`，apex 301→www，
  www/health/hub 200。main 与线上分叉未裁决，禁止互覆。

## 根因（regen 日志实测，非 bypass）
失败在「两轮真重生成」步的 consistency，回推步 skipped——还没走到
回推/bypass。两项不一致：
1. 迁移 manifest 漂移：#1019 改了守卫文件 ci.yml，manifest 哈希未更新。
2. check 脚本数 69 vs 68：#1019 新增 check-generated-not-in-pr.mjs
   未登记进 gen-docs-index 的 CHECK_SCRIPTS（--check 对此只告警）。
设计缺口：方案 B2 把 generated-consistency 整步在 PR 事件豁免，
但 manifest/登记是源侧一致性、不依赖三件套，PR 阶段本可判红。

## 本轮修复（本 PR）
- gen-docs-index：登记 check-generated-not-in-pr.mjs（68→69）。
- check-generated-consistency：新增 --source-only（manifest +
  check 脚本登记 vs 实物逐一对应，未登记/缺失/重复均判红），全量
  模式同样加登记校验。
- ci.yml：generated-consistency 步 PR 事件跑 --source-only、
  push 跑全量（step id 不变，gates/撤防账计数不变）。
- migration-source-manifest：重算 ci.yml 与
  check-generated-consistency.mjs 两守卫哈希（其余源/守卫未动）。
- 不带三件套（遵守 B2 PR 侧闸）；合并后 regen 重出三件套，
  回推若被分支保护拒仍需用户给 github-actions 开 bypass。

## 验证
- node --check 两脚本通过；ci.yml YAML 解析通过。
- 登记校验合成树三态实测：干净 69==69 通过；加未登记探针判红；
  删已登记实物判红。
- manifest diff 仅两守卫哈希行。
- 本地未跑全仓测试（无干净克隆执行条件，如实标注）；以本 PR CI 为准，
  CI 未终局不算通过。

## 连带提醒
#1251/#1253 等 #1019 合入前开的 PR 仍带三件套，滚动解锁时须先
摘除三件套再推，否则新闸 pr-generated-artifacts 判红。

八态：研究/方案/开发/测试（合成实测）完成；已创建 PR（本单）；
独立复核待 CI；批准实施/用户验收待用户逐单验收。
下一轮：盯 main CI/regen 终局与本 PR CI；#1109 宜 12-23 stale 线前验收。
