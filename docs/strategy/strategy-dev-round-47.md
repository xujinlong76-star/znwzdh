# 战略轮次47（2026-12-18）/submit 入 sitemap 裁决：维持不进

## 周期与状态实测
- 周期 strategy-dev-hourly，2026-12-18 06:28 CST 起，SEO/流量第一优先，先读 Issue #844 认领（评论 7823351680，认领时拟落地、深研后改判，见下）。
- main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba`；open PR 89、open issue 4（#844/#752/#720/#202）。流量无数据源，标无。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www，www 首页 200/812,992B，health/hub/robots/sitemap 均 200。
- 避让（89 open PR 文件集全量核对）：fixall 06:17 seo-audit 软404探针、#863 分类分页降级 noindex、#870 /similar/[domain] 零命中 noindex、#903 /similar 进 sitemap、#856 /marketplace/categories 进 sitemap 均已覆盖，本轮不重复。

## 知识掌握（采集 2026-12-18）
- 同行 AI工具集 ai-bot.cn（中文 AI 导航）：robots 封站内搜索与出站跳转、声明 sitemap；sitemap 单文件全量，分类枢纽页进清单、分页 URL 不进；无独立平替/对比枢纽（靠文章 slug 承接），是我方「一簇一主页面」的结构性差异，不必学其弱锚「查看更多」与 priority/changefreq 分层。官方流量数据缺失，标缺失，不宣称超越。
- 官方口径：Google 分页最佳实践——每页唯一 URL、自指 canonical、筛选/排序变体 noindex 或 robots 挡索引；百度普通收录手册——sitemap 只助发现不保证收录、与排名无关、索引型 sitemap 已不支持须交叶子文件。
- 我方矛盾实测：#892（2026-12-18）定性 /submit 可索引、canonical=/submit、SSR 有真实投稿规范正文，并登记「不在 sitemap STATIC_PATHS，待评估是否入 sitemap」；但 `apps/web-overlay/test/indexation-policy.test.ts` 文件头有 2026-10-31 明确拍板「/submit 保持可索引但不进 sitemap」，守卫断言原文「/submit 是提交入口（一次性动作页），进 sitemap 只会浪费抓取预算」。#892 登记未提此拍板，两处口径冲突。

## 价值门（不过，维持现状）
本轮先按 #892 登记试落地（STATIC_PATHS 加 /submit + 守卫），本地 vitest 实跑 1 failed：既有守卫按 2026-10-31 拍板拦截。复核后裁决维持不进：①拍板理由仍成立——/submit 是一次性动作页而非内容承接枢纽，页脚入链已足发现，sitemap 发现环对它的增量≈0；②与 /similar（#903）、/marketplace/categories（#856）不同型：那两页是内容枢纽，本页是表单入口；③无新证据（无收录/查询数据，站长平台未接入）推翻既有拍板，改断言凑绿违反纪律。代码改动已全部回退，镜像重同步，工作区只剩本报告。
结论：#892 登记项就此销账——评估完成，维持不进 sitemap；待部署后站长平台有「网站投稿/收录」查询读数再议。

## 决策四档
- /submit 进 sitemap：**明确不做**（维持 2026-10-31 拍板，守卫已锁）。
- /weather 进 sitemap：**延后观察**（轮次46 拍板不变；#866 已补 canonical）。
- 枢纽页进 sitemap 硬规则自动校验（同行深研建议）：**先实验验证**，待在途 sitemap 相关 PR 合入后统一加，避免与六单同文件叠冲突。
- 预填变体/搜索结果页进 sitemap：**明确不做**。

## 八态与用户项
已完成研究、已形成方案（裁决维持现状）、无代码开发（价值门不过不凑交付），报告同步仓库开 PR 回链 #844；独立复核/用户验收/部署/收录读数未完成。用户项不变：验收合并在途 PR（共享基线红解开顺序）、恢复 3 台 Linux runner、服务器重部署、密钥对齐 #752、站长平台验证与 sitemap 提交、IndexNow/GA 配置。下一轮第一动作：部署解锁清单复核或 P0 词簇承接页内链锚文本抽查，先读 #844 最新认领防重复。
