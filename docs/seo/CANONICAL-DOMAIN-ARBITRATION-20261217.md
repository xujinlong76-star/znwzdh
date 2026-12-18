# canonical 规范域名仲裁（2026-12-17，#844）

## 矛盾
- PR #846 拍板：规范域名 = 裸域 `58q8.com`，www 301 到裸域。
- fixall 台账第 4 轮记录：canonical/og/sitemap/robots 全统一 www，用户项为 apex→www 301。
- 两处口径相反，部署前必须定一处为准，否则 NAVHUB_SITE_URL、nginx 301、站长平台提交三者会互相打架，收录信号分裂。

## 实测证据（2026-12-17 21:1x CST，线上旧部署 b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f）
- `https://58q8.com/robots.txt`：Sitemap 行指向 `https://www.58q8.com/sitemap.xml` 与 `/videos/sitemap.xml`。
- `https://58q8.com/sitemap.xml`：全部 `<loc>` 为 `https://www.58q8.com/...`。
- apex 与 www 首页均 200、无 301（同大小 812,732B），双份可索引内容并存——这是当前最大的收录分裂源，与选哪边无关，必须靠 301 收口。
- 代码层（main efbe93c27fafa18742fdfc9793c41099c393589e）：origin 由 `NAVHUB_SITE_URL` 决定（apps/web-overlay/src/lib/seo/origin.ts），无硬编码域名；canonical/OG/sitemap/robots 同源取值。改口径不需要改代码，只需配置 + nginx。

## 拍板：规范域名 = www.58q8.com（推翻 #846 裸域口径）
理由：
1. 存量信号全在 www：线上 robots/sitemap/canonical 已统一 www，搜索引擎已抓取的 URL 形态以 www 为准；切裸域等于全站 URL 迁移，收录与权重需重新收敛，收益为零（www 与裸域 SEO 权重等价）。
2. 零代码、零迁移：只需 apex→www 301 + `NAVHUB_SITE_URL=https://www.58q8.com`，与台账既有用户项一致，部署解锁清单不用改向。
3. #846 裸域拍板时未核线上 sitemap/robots 实际口径，本仲裁以实测为准；#846 其余四项拍板（/search noindex+robots 放行、llms.txt 有意下线、站长验证 env、IndexNow/GA 位置）不受影响。

## 部署口径（用户项，照此执行）
1. nginx：apex `58q8.com` 301 到 `https://www.58q8.com$request_uri`（保留路径与查询串）。
2. 服务端 env：`NAVHUB_SITE_URL=https://www.58q8.com`（无尾斜杠、无路径）。
3. 站长平台（GSC/百度/Bing 等）：以 www 为主站验证与提交 sitemap；apex 只做 301，不单独提交。
4. 部署后复测：apex 任意深链 301 到 www 同路径；www 首页 canonical/og:url/sitemap/robots 四处均为 www；无 www→apex 反向跳转。

## 附：国内直连承接页核查移交（B 线 feat/seo-cn-direct-landing-20261217）
- main 无 /topic 路由；词簇已归一标签「国产直连」（tag-taxonomy.json），规范承接 URL = `/tags/国产直连`，别名 308 到规范页。
- 该页 title/H1 只有归一名「国产直连」，P0 搜索词「国内直连/国内可用」未出现；全仓零硬编码内链指向该页，孤儿风险高。
- tool-facts 27 条中 cnAvailability=direct 已核验 7 条（核验日 2026-12-17，TTL 30 天，约 2027-01-16 过期需复核），目前无聚合承接页。
- 线上旧部署 `/api/tags?view=cloud` 返回 404，标签 count 部署前无法实测；B 线落地前置门（count≥3 才可索引）须在重部署后复测，或先做数据回填。
- 建议最小切片：强化既有标签页 title/description/H1 词簇词 + 页脚锚文本「国内直连AI工具」+ 核验区块，不新建路由。双镜像（web-overlay 与 web）同步。

## 八态
研究完成、方案完成（本仲裁）、独立复核：状态线与 SEO 线双线实测交叉；批准实施：SEO 方案自主拍板（用户 2026-12-17 19:34）；开发：无代码改动（配置口径）；测试：线上 robots/sitemap/双域状态实测；PR：本文件 PR；用户验收：待（nginx/env/站长平台为用户项）。
