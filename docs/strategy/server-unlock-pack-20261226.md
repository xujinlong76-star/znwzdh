# 服务器解锁一页包 v2（2026-12-26 16:28 战略轮246 修订，用户照单执行）

v1→v2 修正（线⑩反方+实测）：①部署基底变量与线上 build 不一致（新硬门，见下）；②首部署首页载荷只记基线不判红（≤600KB 判据在 #1681 合并+二次部署后）；③#1674 期限绑定部署窗口不绑日历日；④#1557 并行随手关不占线性序；⑤#1662 验证加阳性对照；⑥robots 先备份、同窗口删；⑦GA 硬验不条件放行；⑧冻结部署 SHA、确认回滚件、根因处置为部署前置。

现状实测（17:28–17:32 CST，轮247 刷新）：main `fc9b51f4ee52`（#1705–#1708 并发合入+regen、授权来源未核，未真部署，最新 Deploy run 51925300811 部署 job skipped）；线上旧 build `7ba899c0` flapping 恶化，串行探测 health 200 ok（TTFB 4.96s）、首页 25s 零字节超时、sitemap 25s 只传 130,297B 未完、feed 25s 零字节超时、robots 200/200B 静态影子、apex 301→www。open PR 244（draft 81）、issue 18、runner 1/4（Linux 3 台 offline）、CodeQL open 6（#1708 icons 脚本新增竞态 #367–#369，不阻塞部署、挂账打包修）。#1662 百度门控已在 main，部署当前 main 无已知私有页外发回归；冻结部署 SHA 时须复核 16:28 后合入的 #1705–#1708 无未复核 high 面（#1707 mirror 同步含 CSP bdstatic、#1708 icons pipeline）。

## 部署机制实测（deploy.yml，消除误判）
- 真部署 = 手动 workflow_dispatch 且 dry_run=false + environment: production 审批；构建在 GitHub-hosted runner，**不依赖自托管 Linux runner**（runner 恢复只影响 CI checks，不阻塞部署）。
- 基底门禁：变量 `BASELINE_CONFIRMED=true`（已设）；`DEPLOY_BASE_SHA=aa2e2587…`，但线上 build 是 `7ba899c0…`——基底比线上旧 40 个提交（aa2e 距 main 90、7ba8 距 main 50，均为 main 祖先）。**部署前用户须核对：把 DEPLOY_BASE_SHA 更新为线上实际 build `7ba899c0971131b53fcf6c521be1da0252562521`，或确认 aa2e 为有意基底**；否则 manifest 把已上线改动重算、deletions/迁移守卫口径失真。base_sha 入参须与变量一致。

## 用户一次做完（服务器侧+部署）
1. 查旧实例/容器/反代/boot 日志并**处置根因**（清理旧实例、确认资源余量），不只查日志就往病主机部署；保留 12-25 晚至 12-26 日志。
2. 确认回滚件可用（上一构建镜像/tag 存在且可回滚；注意旧 build 本身 flapping，回滚只是止血）。
3. 备份服务器静态 `/robots.txt`（200B 影子），与部署同窗口删除，部署后验 Next 版内容（不只 200）。
4. GA_ID 填服务器部署环境（值不进聊天/文件）；部署后硬验 gtag ID 与已建 GA4 一致，缺失/不一致判红不放行。
5. 核对/更新 `DEPLOY_BASE_SHA`（见上），冻结部署 SHA（部署当刻 main，核 #1662 为其祖先、与本包基线 diff 无未复核 high 单），手动触发 Deploy（dry_run=false、base_sha 与变量一致）并过 production 审批；看 job 级结果，run success + job skipped 不算部署。
6. 可分批不阻塞部署：百度准入密钥入 Secret `NAVHUB_BAIDU_PUSH_TOKEN`、CRON_SECRET 对齐、Linux runner 恢复、AUTH_SECRET 轮换。

## 部署后我方立即复测（阶段2清单）
- #1662 双向验证（首项，失败停推回滚）：公开页应有百度推送（阳性对照）+ `/search?q=`（无害合成词）、`/admin/*`、`/me/*` 无推送脚本/外发（阴性）；HTML 无脚本不单独证明无服务端推送，结合外发观测判。
- 首页：记基线载荷/双份份数/TTFB 多样本（首部署预期仍双份约 1.13MB，不判红；≤600KB+各1份在 #1681 合并二次部署后判）；sitemap 分片 200/loc、core- Cache-Control；feed 200；health 与冻结 SHA 多端点交叉（不单看 SHA）；robots Next 版无影子文案；apex 301→www；gtag 硬验。
- 失败判据：#1662 阴性失败或 health/首页多样本仍超时 → 回滚、保留日志。

## 验收序（并行/绑定窗口，不线性排队）
- #1557 随手关（并行）：16:33 复核残值=过期 docs 快照+manifest 变体，main 已含同款 hover-seo 条目，关闭口径成立。
- #1674 绑定部署窗口：部署在 12-28 前则部署前合并搭车（合并时复核两价+刷新基线，behind 已 18、旧 checks 过期）；部署在 12-28 后则降为普通续核（即梦 promo 已 stale、Vidu 12-28 到期，均为 TTL 降级非线上故障）。
- #1681 首页瘦身：首部署基线建立后再合，效果可归因；#1416 待 Linux runner 恢复刷新；#1452/#1415 high 事件触发。

## 轮253 更新（2026-12-26 23:28 CST，覆盖上文基底口径）
- `DEPLOY_BASE_SHA` 已于 23:14 更新为线上 build 全 SHA `7ba899c0971131b53fcf6c521be1da0252562521`，`BASELINE_CONFIRMED=true`，部署基底硬门清除；上文「须核对/更新 DEPLOY_BASE_SHA」一项已完成，勿重复操作。
- 23:28 dry-run Deploy run 51968208752 plan success（部署 job skipped，非真部署）：manifest base=线上 build→head=main `fc9b51f4`，143 文件（production 81/docs 9/test 53）、deletions 1（`sitemap.ts`，manualConfirm）、requires web+api+migration，破坏性迁移守卫 success。
- 仍待用户：服务器根因处置、冻结 SHA（候选 fc9b51f4）+回滚件可部署性验证、静态 robots 同窗口备份删除、真部署时 confirm_deletions/confirm_live_compare 逐项确认+production 审批；checks queued/failure 须终局/diff/明确豁免，CodeQL #252/#359 冻结前定性。dry-run 成功不等于可直接真部署。
