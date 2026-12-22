# 每小时维护 2026-12-22 08:28 CST——mirror 漂移滚动解锁 #980（#844）

SEO/流量第一优先第 3 项（镜像一致性，部署前置）。认领评论 7931747954。
采集 2026-12-22 08:28–08:45 CST；流量/收录无数据源标无。

## 实测状态

- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 301、
  open issue 4；dependabot 0；CodeQL open 11；runner 4/4 online 空闲。
  main 最近 health-probe failure 为 CRON_SECRET 不一致已知用户项。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`，apex 301→www，
  www 首页/health 200。main 与线上分叉未裁决，禁止互覆。
- 并发避让：fixall 08:17 认领 OG 守卫、战略轮次142 认领
  SoftwareSuggest，均不重复。

## 本轮处置

上轮 07:28 登记 main 上 overlay→web 三处既有漂移；在途覆盖核查：
正是 draft PR #980（四文件同步，dirty，自 2026-12-18）。不新开单，
滚动解锁 #980 原分支：合入当前 main（冲突 3 处：search route 与
生成物两件，均取 main 后重生成）、按当前 overlay 重跑 mirror:web。

实测结论：当前 main 上 mirror 漂移仍在——解锁后与 main 对比
7 文件（navigation-content.tsx、lib/github.ts、
html-metadata-context.test.ts 三处镜像同步 + 生成物三件套 +
本报告；api/search/route.ts 已与 main 一致、无残余）。即 main 的
已跟踪镜像仍落后 overlay 事实源，check:overlay 在解锁分支上
9706 文件一致 exit 0。本单保持 draft、不合并等逐单验收。

## 验证

- mirror:web exit 0；check:overlay exit 0（9706 文件一致）。
- 生成物三件套按 metrics→docs-index→file-index 顺序重生成。
- 相关测试与 CI 以推送后终局为准，未终局不算通过。

## 用户项（不变）

#1019 逐单验收（队首，合后盯 regen 并给 github-actions 开 bypass）；
#1109 宜 12-23 促销价 stale 线前验收；P0-CD-0 生产只读取证回传与
迁移台账 CSV；部署三门解锁与服务器重部署；CRON_SECRET 对齐；
IndexNow secret；AUTH_SECRET 轮换；站长平台验证与 sitemap 提交；
llms.txt #860 裁决。

八态：研究/方案完成（在途覆盖核查）；开发完成（解锁+重镜像）；
测试部分完成（本地 overlay/mirror 绿，CI 待终局）；已更新 PR #980
原分支（未合并）；用户验收待。下一轮：main 前进则滚动解锁新 dirty；
未前进则续 SEO 漏网核查（title 长度/og 覆盖与 fixall 去重后）。
