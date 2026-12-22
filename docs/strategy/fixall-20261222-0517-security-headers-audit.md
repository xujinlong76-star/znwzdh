# fixall 2026-12-22 05:17 周期——安全响应头与 well-known 面深查（#844）

- 周期：2026-12-22 05:17–05:2x CST，Agent0 主协调；SEO/流量第一优先，近轮 SEO 基础面已饱和（#1182–#1212），本轮转查未覆盖的安全响应头/well-known 相邻面。
- 开工实测：main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 287（draft 10）、CodeQL 11、dependabot 0、runner 4/4 online idle；#1019 仍 open/clean 未合入（head `6d91ec28`），#1109 blocked。线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www、www 首页 200、/api/health ok、/api/hub/sites 200。流量/收录无数据源，标无。
- 认领：Issue #844 评论 7926906848。

## 线上实测（2026-12-22 05:19 CST，curl -I）

| 路径 | 结果 |
|---|---|
| `https://www.58q8.com/` | 200；nosniff、Referrer-Policy strict-origin-when-cross-origin、X-Frame-Options SAMEORIGIN、Permissions-Policy（geo/mic/camera 关）、COOP same-origin-allow-popups、CORP same-site、X-Permitted-Cross-Domain-Policies none、CSP enforce（nonce+sha256、report-uri+report-to 双通道）、Reporting-Endpoints 已声明；**无 HSTS、无 X-Powered-By** |
| `https://58q8.com/`（apex） | 301→www，**带 HSTS** max-age=31536000; includeSubDomains（nginx 层） |
| `http://www.58q8.com/` | 301→https，带 HSTS（nginx 层；http 响应上的 HSTS 浏览器忽略，仅记录） |
| `/robots.txt`、`/favicon.ico` | 200，带 HSTS（静态文件经 nginx） |
| `/api/health`、`/api/hub/sites` | 200；nosniff 等基础头齐全，无 CSP（API JSON 不需要）、无 HSTS、无 Access-Control-Allow-Origin（同源口径正确） |
| `/.well-known/security.txt` | 200 text/plain；Contact/Canonical 仍写 apex `https://58q8.com/...`，Expires 2027-06-14 未过期 |
| `/security.txt`、`/site.webmanifest` | 真 404（非软 404）；`/manifest.webmanifest` 200 |

## main 代码口径对照

- HSTS：`apps/web-overlay/next.config.js` R24（2026-12-18 深测 N1 后改）——生产构建默认下发 `max-age=31536000; includeSubDomains`，逃生门 NAVHUB_HSTS=0 / NAVHUB_PUBLIC_URL 显式 http://。**线上 www 动态响应无 HSTS 是旧部署 b3c421dc 分叉，main 已修复，重部署即收口，不新开代码切片。** 注意：headers() 构建期求值，生产构建须 NODE_ENV=production（或 NAVHUB_HSTS=1）才下发，部署验收时复测 www 首页 HSTS 为准。
- 其余头：next.config.js `/:path*` 全站下发，与线上实测一致；CSP nonce 档由 proxy 运行时下发，线上 enforce+nonce 实测成立。
- security.txt apex 残留：已被在途 **#1110**（apex 残留默认地址全改 www，含 `apps/web-overlay/public/.well-known/security.txt`）覆盖，不重复开单；#1110 验收合入+重部署后 Canonical/Contact 与 www 规范域名一致。

## 结论

- 无未覆盖漏网项，不新开代码切片；两处表观缺口（www HSTS、security.txt apex）均已有 main 修复/在途 PR 覆盖，收口条件同为部署解锁（用户项：P0-CD-0 取证、生产基线裁决、重部署）与 #1110/#1019 逐单验收。
- 部署后复测清单新增一条：www 首页与 /api/health 响应带 HSTS、security.txt Canonical 为 www。

## 台账/证据

- 本报告即本周期成果文件；生成物三件套未重生成（纯 docs 单，与近轮同口径，已标注，CI 红不冒充通过）。
- 未运行专项如实标：Agent1–6 六专项本轮未单独派发（单线深查），竞品/流量数据源无，标无。
