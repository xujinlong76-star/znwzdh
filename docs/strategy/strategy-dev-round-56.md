# 战略轮次56（2026-12-18）部署解锁与收录数据回路就绪审计

## 周期与状态实测
- 周期 strategy-dev-hourly，2026-12-18 15:28 CST 起，SEO/流量第一优先，先读 Issue #844 认领（评论 7833583655）。
- main `04a43300fa2d9e82efbfe6c5141e4b87cf54fab0`（#955 合入）；open PR 139→140（B 线全量扫描时点）、issue 4。
- 线上旧部署 b3c421dc：apex 301→www，www 首页 200/813907B/TTFB 2.19s，health ok，hub 200/112634B（15:29 CST curl 实测）。流量无数据源，标无。
- round55 排队规格前置 #866/#903/#856 仍 open（#866/#903/#856 均 dirty），weather/submit 继续排队。并发避让：维护 15:28 notifications/404/marketplace、fixall #957。

## 审计方法
A 线同行+官方深研（采集 2026-12-18）；B 线 Contents API 读 main 原文 + 140 个 open PR changed-files 全量占用扫描（#826 changed_files=8147 超 API 3000 上限，仅扫前 3000，计数为下限，如实标注）。

## 就绪判定（事实）
1. **站长验证**：代码就绪——`page.tsx` searchEngineVerification() 读五变量（Google/Bing/百度/360/搜狗）注入首页 meta，空值不输出；`.env.example` 五变量齐全（搜狗 meta 名注释与代码不一致，注释级）。**核心缺口**：`docker/docker-compose.yml` web 服务未透传五家验证变量，宿主填了进不了容器——已被 #847 完整覆盖（含 compose-env-parity 守卫测试）。
2. **真空地带（本轮新发现）**：#885 新增 `YANDEX_SITE_VERIFICATION`/`BYTEDANCE_SITE_VERIFICATION` 只改 page.tsx+.env.example+测试，不碰 compose；#847 也不含这两家。两单都合入后这两家仍进不了容器。建议在 #847 验收时追加两行透传（或 #885 自带），不新开单与两单双撞。
3. **IndexNow**：链路齐全——key 路由（运行时读 `NAVHUB_INDEXNOW_KEY`、格式守卫、未配 404）、构建期 `/{key}.txt` rewrite、提交脚本+每周 workflow+运行时提交三路。别名/keyLocation 统一已由 #913/#912/#907 在途覆盖；workflow 头注释路径过期（零占用，纯注释低价值，不单独开单，workflows 属 high 路径）。
4. **GA**：唯一注入点 layout.tsx，`GA_ID` 白名单只认 GA4，无第二注入点、无双埋点；生产是否填值仓库侧不可见，用户核对。
5. **www 口径**：代码无硬编码，canonical/sitemap/OG/robots 全走 `NAVHUB_SITE_URL` 单一来源；`docs/DEPLOYMENT-RUNBOOK.md` 仍写裸域为主域与仲裁相反，#923 在途覆盖；runbook env 清单缺四行（NAVHUB_SITE_URL/验证/IndexNow/GA），#923 是否补齐未核 diff，待确认。
6. **robots/sitemap**：就绪，口径自洽；llms.txt 已下线与既定口径一致。

## 深研证据（采集 2026-12-18）
- 官方原文已核：IndexNow（key 文件根目录、批量 POST 上限 10000、200≠收录、参与方含 Bing/Yandex/Naver/Seznam/Amazon，Google 不参与——Google 侧靠 GSC+sitemap）；GSC（Domain 属性只能 DNS 验证覆盖全部子域，URL-prefix 只认确切前缀）；GA4（gtag.js 单路注入）。
- 官方原文缺失（如实标注）：百度搜索资源平台、Bing Webmaster 帮助页。二手交叉一致：百度现行文件/HTML 标签验证、CNAME 已暂停（2023 年公告，勿按旧教程施工）；百度协议+主机即站点身份，apex 与 www 是两个站。
- 同行（台账未深研，AI工具宝箱 aitoollab.cn）：「全部工具总页→分类锚文本→详情页」三层承接、免费标签前置，只学结构；其 robots/sitemap/验证 meta 未取到原文，流量无数据标无。
- 坑（有证据）：IndexNow key 进客户端包/公开仓库可被冒名提交触发 429，须服务端提交+可轮换；验证文件须在 www 根目录 200 直达（apex 301 会使文件验证失败）；GA 双路注入 page_view 翻倍且报表表面正常。

## 价值门裁决
- **本轮不开新代码 PR**：核心缺口已被在途单覆盖（#847/#885/#913/#912/#907/#897/#894/#900/#923/#872），零占用项仅 workflow 注释级；140 个 open PR 下再叠单合并成本高于收益。真空地带（Yandex/头条透传）以验收追加建议形式回填 #844。
- 解锁口径定死：GSC 建 Domain 属性走 DNS TXT；百度文件验证+Bing meta 文件在 www 根目录 200 直达；IndexNow 只做服务端推送且不覆盖 Google/百度，三路分开记账；GA 单路注入；数据回路以「各平台出现首个读数」为通，不以「已提交」为通。

## 八态与用户项
研究/方案完成；开发/测试/PR（代码）无新增（缺口已被在途单覆盖）；本报告 PR 已创建未合并等用户验收；独立复核/部署/收录读数未完成。
用户项：验收合并在途 PR（140 单，#866/#903/#856 dirty 需先解冲突；#847 验收时追加 Yandex/头条两行透传）；服务器 env 填值（NAVHUB_SITE_URL=https://www.58q8.com、验证值、NAVHUB_INDEXNOW_KEY 与 GitHub Secret 同值、GA_ID，仓库 Variables/Secret 核对）；生产重部署；站长平台验证与 sitemap 提交；密钥对齐 #752。下一轮第一动作：先读 #844 最新认领防重复，查 #847/#885/#866 是否合入，合入则复核透传真空与 weather/submit 排队规格。
