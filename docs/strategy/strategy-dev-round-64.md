# 战略轮次64（2026-12-19 00:28 CST）P0 SEO 承接链验收就绪审计 + CI 队列瓶颈定位

## 实测状态（00:28–00:45 CST）
- main `df7c95e463b28ceab868ad6abd2415464c98a420` 未前进（#767 合入后）；open PR 172、issue 4（#844/#752/#720/#202）。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www，www 首页 200/813913B/TTFB 1.64s，/api/health ok，/api/hub/sites 200。流量无数据源，标无。
- runner 4/4 online 且全 idle；main head check-runs 3 queued。认领评论 7846621932（#844）。
- 背景：fixall 00:17 第八批解锁刚完成；22:47–00:17 八批解锁单 CI 此前多为 queued。本轮不新开功能 PR、不重复解锁，逐单复核 P0 承接链 40 单 mergeable 与 check-runs 真实状态。

## 验收就绪结论（事实，API 实测 00:33 CST）
### 现在就能验收（clean + CI 全绿）
| PR | 内容 | CI |
|---|---|---|
| #989 | sites 筛选空态补枢纽出口 | 26 success + 1 skipped |
| #987 | tags 空态补枢纽出口 | 26 success + 1 skipped |
| #977 | compare 空态补枢纽出口 | 26 success + 1 skipped |
| #981 | marketplace 插件详情分类内链 | 26 success + 1 skipped |
| #841 | 轮次35 深研决策（docs） | clean，仅 1 check（labeler），CI 覆盖薄 |
| #845 | 轮次36 国内直连核验守卫 | clean，仅 1 check，CI 覆盖薄 |

### 差一步
- #992 marketplace 目录空态：mergeable，25 success + 1 queued + 1 skipped，队列跑完即可验收。
- #985/#984/#950/#948/#938/#935：mergeable，8 success + 17 queued + 1 skipped。

### mergeable 但 CI 全 queued（不可判定通过）
P0 核心链 23 单：#854 国内直连承接页、#864 tool-facts 30条、#830 生产 origin 守卫、#894 百度主动推送、#900 收录验收脚本、#907/#913/#912 IndexNow、#897 IndexNow 硬化、#856 内链/孤儿页、#857 canonical 仲裁、#860 llms/search 口径、#866 静态页 canonical、#881 sitemap 过滤、#971 sitemap 分页、#896 /vm 软404、#994 /brief 空态、#975 sites 页头内链、#884 /similar canonical、#903 /similar 进 sitemap、#915 /scenes 导航入口、#899 404 恢复链接、#885 Yandex/头条验证。各单 4–8 个 check 全 queued、零红。queued 不算通过。

### 红单与复 dirty
- #991 pack 错误态、#993 scenes 空态：覆盖率门禁（W1 ratchet）failure，其余 24 success；#993 另 dirty。需补覆盖或按 ratchet 口径处理，不是解锁能解决。
- #869 六类详情降级壳 noindex、#875 /sites 第1页 noindex、#993：dirty，behind main 2（23:17 解锁后 main 又前进两单）。下一解锁批候选；#993 先修覆盖率再解锁。

## CI 队列瓶颈定位（事实 + 推论分开）
事实：
- 00:33 CST queued workflow run 170–172 个（CodeQL 27 / links-pr 24 / pr-labeler 20 / DIY E2E 19 / CI 9 等，第一页口径），最老 queued 创建于 15:26Z（23:26 CST），已等约 1 小时；in_progress 近乎为零。
- 4 台自托管 runner 全 online idle，但排队 job 请求标签为 `ubuntu-26.04` / `ubuntu-latest`（GitHub 托管），自托管接不到。
- workflow 配置实测：`ci.yml` 仅 main/master push 走自托管 `znwzdh-ci-linux`，PR job 走 `ubuntu-26.04`；codeql/links-pr/pr-labeler/diy-layout-e2e 全托管标签。
- 托管队列并非全停：links-pr 一 run 15:25Z 创建、16:26Z 完成，单 run 耗时约 61 分钟（以排队为主）。
推论：瓶颈是托管 runner 吞吐远低于八批解锁 + 各线新 PR 的触发量；继续批量解锁只会加深队列、推迟 P0 核心链 CI 定型。PR 走托管应为防 fork 代码在自托管执行的既有安全取舍，不建议无守卫改自托管；若要改，须同仓分支限定 + 用户拍板（workflows 为 high 路径）。

## 价值门裁决
- 不开新功能 PR：172 单队列下 P0 五簇已被在途单覆盖，瓶颈是 CI 队列与逐单验收，不是缺切片；本轮产出为验收就绪地图 + 队列瓶颈证据。
- 建议（供各线与用户参考，不擅自执行）：① 用户先验收全绿 4 单（#989/#987/#977/#981）；② 各线暂停新一轮批量解锁，待 queued run 明显回落或 P0 核心链 CI 定型后再续；③ 不批量取消 CI（纪律）；④ #991/#993 覆盖率红单单独修。

## 同行深研（采集 2026-12-19 00:30–00:36 CST，只学方法不抄内容）
- 同行：考拉新媒体导航（kaolamedia.com，子站 ai.kaolamedia.com、场景版 /video），中文内容创作者垂直导航，与我方目标人群直接重叠；台账此前仅在场景工作流类别名单提及、无档案行。流量无官方数据、未检索到第三方估算数值，标缺失，不宣称超越。
- 结构方法：主站 + AI 子域 + /video 场景专版三入口分流，场景版独立 URL 承接短视频工作流人群——印证我方场景簇「一簇一主页面 + 独立入口」路线；其词簇承接以单页聚合为主，国内直连/平替/对比无独立承接页（深研线页面抓取结论），与我方 P0 五簇差异化不冲突。
- 反例（本轮 curl 实测）：其全站路径（含 /robots.txt、/sitemap.xml）对非浏览器请求返回 200 + JS 挑战脚本（arg1 混淆脚本、无 title），爬虫侧拿不到 robots/sitemap 正文——收录回路自断。我方口径相反：robots/sitemap/canonical 全部可抓取 + 主动推送（#894/#907/#912/#913 在途），部署后以站长平台读数验证，不学其反爬姿态。

## 八态
研究/方案完成；独立复核未完成；开发/测试无新增代码（审计轮）；本报告 PR 已创建未合并等用户验收；部署/收录读数未完成。

## 用户项
1. 先验收全绿 4 单 #989/#987/#977/#981（+ #992 队列跑完后）；P0 核心链等 CI 定型再逐单验收，queued 不作判定。
2. CI 队列处置拍板：维持托管排队 / 或授权研究 PR job 同仓限定自托管方案（high 路径，只开 PR）。
3. 生产基线裁决后重部署（线上仍 b3c421dc）；服务器 env 填值（NAVHUB_SITE_URL=https://www.58q8.com、站长验证、IndexNow/GA）与站长平台验证/sitemap 提交。
4. 密钥对齐 #752；Deploy Production 环境保护拦截 live-sync-1204 待拍板（fixall 00:17 登记）。

下一轮第一动作：先读 #844 最新认领防重复；复核 queued run 数与 P0 核心链 CI 是否定型，定型则更新验收清单，未定型则做 #991/#993 覆盖率红单修复或储备切片 /hot 空态枢纽出口（fixall 00:17 登记，分支 fix/seo-hot-empty-hub-20261219）。
